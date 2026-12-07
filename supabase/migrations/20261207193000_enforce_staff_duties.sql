-- Enforce custom staff duties at the database RPC boundary as well as in the UI.
-- Existing role defaults are preserved in staff_role_permissions; administrators remain unrestricted.

create or replace function public.assert_staff_permission(p_permission text)
returns public.profiles
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
begin
  select * into me
  from public.profiles
  where id = auth.uid() and is_active;

  if me.id is null then
    raise exception 'An active staff account is required' using errcode = '42501';
  end if;

  if me.role <> 'admin' and public.is_paused() then
    raise exception 'SYSTEM_PAUSED';
  end if;

  if me.role <> 'admin' and not public.has_staff_permission(p_permission) then
    raise exception 'You do not have the assigned duty: %', p_permission using errcode = '42501';
  end if;

  return me;
end
$function$;

create or replace function public.assert_stock_adjustment_permission(p_type text)
returns public.profiles
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if p_type = 'expired_writeoff' then
    return public.assert_staff_permission('expired_remove');
  end if;
  return public.assert_staff_permission('stock_movement_full');
end
$function$;

revoke all on function public.assert_staff_permission(text) from public, anon;
revoke all on function public.assert_stock_adjustment_permission(text) from public, anon;
grant execute on function public.assert_staff_permission(text) to authenticated;
grant execute on function public.assert_stock_adjustment_permission(text) to authenticated;

-- Standard role defaults mirror the existing operational capabilities.
insert into public.staff_role_permissions(role,permission_key) values
('pharmacist','stock_movement_full'),
('pharmacist','expired_remove'),
('pharmacist','courier_app'),
('pharmacist','orders_review'),
('cashier','orders_review'),
('cashier','orders_create'),
('pharmacist','orders_create')
on conflict do nothing;

-- Replace the first role gate in each of the listed RPCs with its precise duty.
-- The function definitions retain their existing row checks, branch scoping,
-- validations, transactions and audit writes.
do $function$
declare
  item record;
  def text;
  rewritten text;
begin
  for item in
    select * from (values
      ('process_offline_sale','pos'),
      ('receive_stock','receiving'),
      ('receive_stock_invoice','receiving'),
      ('begin_inventory_import','inventory_write'),
      ('begin_inventory_import_v2','inventory_write'),
      ('finish_inventory_import','inventory_write'),
      ('import_inventory','inventory_write'),
      ('adjust_stock','stock_adjust'),
      ('add_order_payment','verify_payment'),
      ('verify_payment','verify_payment'),
      ('order_allocate','orders'),
      ('order_pack','orders'),
      ('order_dispatch','deliveries'),
      ('order_complete_pickup','orders'),
      ('order_cancel','orders'),
      ('order_return','stock_movement_full'),
      ('customer_order_review','orders_review'),
      ('confirm_delivery','courier_app'),
      ('courier_update_job','courier_app'),
      ('record_track','courier_app'),
      ('process_credit_sale','credit_accounts'),
      ('open_customer_credit_account','credit_accounts'),
      ('record_credit_repayment','credit_accounts'),
      ('record_customer_credit_adjustment','credit_accounts'),
      ('verify_credit_repayment','credit_accounts'),
      ('reverse_customer_credit_entry','credit_accounts'),
      ('reverse_customer_credit_sale','credit_accounts'),
      ('search_credit_customers','credit_accounts'),
      ('delete_expense','expenses_review'),
      ('delete_wishlist_item','wishlist'),
      ('void_sale','void'),
      ('process_return','void')
    ) as x(function_name, permission_key)
  loop
    select pg_get_functiondef(p.oid)
      into def
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = item.function_name
     order by p.oid
     limit 1;

    if def is null then
      raise exception 'Expected RPC public.% was not found', item.function_name;
    end if;

    if item.permission_key = 'stock_adjust' then
      rewritten := regexp_replace(
        def,
        '([A-Za-z_][A-Za-z_0-9]*[[:space:]]*:=[[:space:]]*|perform[[:space:]]+)public[.]assert_role\([^;]*\);',
        chr(92) || '1public.assert_stock_adjustment_permission(p_type);'
      );
    else
      rewritten := regexp_replace(
        def,
        '([A-Za-z_][A-Za-z_0-9]*[[:space:]]*:=[[:space:]]*|perform[[:space:]]+)public[.]assert_role\([^;]*\);',
        chr(92) || '1public.assert_staff_permission(''' || item.permission_key || ''');'
      );
    end if;

    if rewritten = def then
      raise exception 'Could not replace the role guard in public.%', item.function_name;
    end if;

    execute rewritten;
  end loop;
end
$function$;

-- The inventory importer is SECURITY DEFINER and writes cost/wholesale prices.
-- Keep the original implementation internal and expose a duty-checked wrapper
-- that strips sensitive columns unless the caller is an administrator.
alter function public.import_inventory(uuid,jsonb) rename to import_inventory_unfiltered;
revoke all on function public.import_inventory_unfiltered(uuid,jsonb) from public, anon, authenticated;

create or replace function public.import_inventory(p_branch uuid, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  safe_rows jsonb;
begin
  me := public.assert_staff_permission('inventory_write');

  if me.role = 'admin' then
    return public.import_inventory_unfiltered(p_branch,p_rows);
  end if;

  select coalesce(
    jsonb_agg(value - 'cost_price' - 'wholesale_price' order by ord),
    '[]'::jsonb
  )
  into safe_rows
  from jsonb_array_elements(coalesce(p_rows,'[]'::jsonb)) with ordinality as rows(value,ord);

  return public.import_inventory_unfiltered(p_branch,safe_rows);
end
$function$;

revoke all on function public.import_inventory(uuid,jsonb) from public, anon;
grant execute on function public.import_inventory(uuid,jsonb) to authenticated;

comment on function public.assert_staff_permission(text) is
  'Checks the active account and its centrally assigned duty before a protected RPC runs.';
comment on function public.import_inventory(uuid,jsonb) is
  'Duty-checked stock importer. Non-admin imports cannot set purchase costs or wholesale prices.';


-- Receiving history and batch purchase costs are sensitive. The normal staff
-- functions may add quantities and lots, but only an administrator may persist
-- or read purchase-cost values.
alter function public.receive_stock(
  uuid,uuid,text,date,integer,numeric,uuid,text
) rename to receive_stock_unfiltered;
revoke all on function public.receive_stock_unfiltered(
  uuid,uuid,text,date,integer,numeric,uuid,text
) from public, anon, authenticated;

create or replace function public.receive_stock(
  p_branch uuid,
  p_drug uuid,
  p_batch text,
  p_expiry date,
  p_qty integer,
  p_cost numeric default null,
  p_supplier uuid default null,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
begin
  me := public.assert_staff_permission('receiving');
  return public.receive_stock_unfiltered(
    p_branch,p_drug,p_batch,p_expiry,p_qty,
    case when me.role = 'admin' then p_cost else null end,
    p_supplier,p_note
  );
end
$function$;
revoke all on function public.receive_stock(uuid,uuid,text,date,integer,numeric,uuid,text) from public, anon;
grant execute on function public.receive_stock(uuid,uuid,text,date,integer,numeric,uuid,text) to authenticated;

alter function public.receive_stock_invoice(jsonb) rename to receive_stock_invoice_unfiltered;
revoke all on function public.receive_stock_invoice_unfiltered(jsonb) from public, anon, authenticated;

create or replace function public.receive_stock_invoice(p_receipt jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  safe_receipt jsonb;
  safe_items jsonb;
begin
  me := public.assert_staff_permission('receiving');

  if me.role = 'admin' then
    return public.receive_stock_invoice_unfiltered(p_receipt);
  end if;

  select coalesce(
    jsonb_agg(value - 'unit_cost' - 'line_total' order by ord),
    '[]'::jsonb
  )
  into safe_items
  from jsonb_array_elements(coalesce(p_receipt->'items','[]'::jsonb))
    with ordinality as rows(value,ord);

  safe_receipt := jsonb_set(
    coalesce(p_receipt,'{}'::jsonb) - 'total_cost',
    '{items}',
    safe_items,
    true
  );

  return public.receive_stock_invoice_unfiltered(safe_receipt);
end
$function$;
revoke all on function public.receive_stock_invoice(jsonb) from public, anon;
grant execute on function public.receive_stock_invoice(jsonb) to authenticated;

-- Remove direct access to acquisition-cost columns. Read-only staff history
-- remains available through the safe columns below; administrators use an RPC.
revoke select on public.stock_receipts from authenticated;
grant select (
  id,grn_no,branch_id,supplier_id,supplier_name,invoice_no,supply_date,
  received_date,note,created_by,created_at
) on public.stock_receipts to authenticated;

revoke select on public.stock_receipt_items from authenticated;
grant select (
  id,receipt_id,drug_id,batch_id,batch_number,expiry_date,quantity
) on public.stock_receipt_items to authenticated;

create or replace function public.admin_stock_receipt_history(
  p_field text default 'received_date',
  p_from date default null,
  p_to date default null,
  p_supplier uuid default null,
  p_invoice text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  result jsonb;
begin
  me := public.assert_staff_permission('wholesale');

  if p_field not in ('received_date','supply_date') then
    raise exception 'Invalid stock receipt date field';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id',r.id,'grn_no',r.grn_no,'branch_id',r.branch_id,
        'supplier_id',r.supplier_id,'supplier_name',r.supplier_name,
        'invoice_no',r.invoice_no,'supply_date',r.supply_date,
        'received_date',r.received_date,'note',r.note,
        'total_cost',r.total_cost,'created_by',r.created_by,'created_at',r.created_at,
        'stock_receipt_items',coalesce((
          select jsonb_agg(jsonb_build_object(
            'id',i.id,'quantity',i.quantity,'unit_cost',i.unit_cost,
            'line_total',i.line_total,'batch_number',i.batch_number,
            'expiry_date',i.expiry_date,'drugs',jsonb_build_object('name',d.name)
          ) order by i.id)
          from public.stock_receipt_items i
          join public.drugs d on d.id=i.drug_id
          where i.receipt_id=r.id
        ),'[]'::jsonb)
      )
      order by case when p_field='received_date' then r.received_date else r.supply_date end desc,
               r.created_at desc
    ),
    '[]'::jsonb
  )
  into result
  from public.stock_receipts r
  where (p_from is null or (case when p_field='received_date' then r.received_date else r.supply_date end)>=p_from)
    and (p_to is null or (case when p_field='received_date' then r.received_date else r.supply_date end)<=p_to)
    and (p_supplier is null or r.supplier_id=p_supplier)
    and (nullif(trim(p_invoice),'') is null or r.invoice_no ilike '%'||replace(replace(trim(p_invoice),'%',''), '_','')||'%');

  return result;
end
$function$;
revoke all on function public.admin_stock_receipt_history(text,date,date,uuid,text) from public, anon, authenticated;
grant execute on function public.admin_stock_receipt_history(text,date,date,uuid,text) to authenticated;
