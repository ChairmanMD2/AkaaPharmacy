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
