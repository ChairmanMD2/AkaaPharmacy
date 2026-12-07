-- Enforce individual staff duties in direct PostgREST access as well as
-- the UI and SECURITY DEFINER transaction functions.
-- Customer-owned policies are preserved; staff access is narrowed to duties.

create or replace function public.my_staff_permissions()
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  managed_flag boolean;
  result text[];
begin
  select * into me
  from public.profiles
  where id = auth.uid() and is_active;

  if me.id is null then return array[]::text[]; end if;

  -- Respect system maintenance for all non-admin accounts, including direct
  -- table access through policies that call this function.
  if me.role <> 'admin' and public.is_paused() then
    return array[]::text[];
  end if;

  if me.role = 'admin' then
    select coalesce(array_agg(permission_key order by sort_order), array[]::text[])
      into result from public.staff_permission_catalog;
    return result;
  end if;

  select managed into managed_flag
  from public.staff_permission_profiles where user_id = me.id;

  if coalesce(managed_flag,false) then
    select coalesce(array_agg(permission_key order by permission_key), array[]::text[])
      into result
    from public.staff_permission_assignments
    where user_id = me.id and granted;
  else
    select coalesce(array_agg(permission_key order by permission_key), array[]::text[])
      into result
    from public.staff_role_permissions
    where role = me.role;
  end if;

  return coalesce(result,array[]::text[]);
end
$function$;

revoke all on function public.my_staff_permissions() from public, anon;
grant execute on function public.my_staff_permissions() to authenticated;

-- Product catalogue and stock batches.
drop policy if exists drugs_read on public.drugs;
create policy drugs_read on public.drugs for select to authenticated
using (
  (select public.my_staff_permissions() && array[
    'inventory','pos','receiving','orders','wishlist','sales','reports',
    'inventory_reports','low_stock','expired_view'
  ]::text[])
);

drop policy if exists drugs_write on public.drugs;
create policy drugs_write on public.drugs for insert to authenticated
with check ((select 'inventory_write' = any(public.my_staff_permissions())));

drop policy if exists drugs_update on public.drugs;
create policy drugs_update on public.drugs for update to authenticated
using ((select 'inventory_write' = any(public.my_staff_permissions())))
with check ((select 'inventory_write' = any(public.my_staff_permissions())));

drop policy if exists batches_read on public.drug_batches;
create policy batches_read on public.drug_batches for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select public.my_staff_permissions() && array[
    'inventory','pos','receiving','orders','wishlist','sales','reports',
    'inventory_reports','low_stock','expired_view','expired_remove',
    'stock_movement_basic','stock_movement_full','stock_movement_report'
  ]::text[])
);

-- Suppliers are operational receiving records; they are not a general staff directory.
drop policy if exists suppliers_read on public.suppliers;
create policy suppliers_read on public.suppliers for select to authenticated
using (
  (select public.my_staff_permissions() && array['receiving','inventory_write']::text[])
);

drop policy if exists suppliers_write on public.suppliers;
create policy suppliers_write on public.suppliers for all to authenticated
using ((select 'receiving' = any(public.my_staff_permissions())))
with check ((select 'receiving' = any(public.my_staff_permissions())));

-- Customer master records needed by POS and credit/order workflows.
drop policy if exists customers_read on public.customers;
create policy customers_read on public.customers for select to authenticated
using (
  (select public.my_staff_permissions() && array[
    'customers_manage','pos','credit_accounts','sales','orders','orders_create'
  ]::text[])
);

drop policy if exists customers_write on public.customers;
create policy customers_write on public.customers for insert to authenticated
with check (
  (select public.my_staff_permissions() && array[
    'customers_manage','pos','credit_accounts'
  ]::text[])
);

drop policy if exists customers_update on public.customers;
create policy customers_update on public.customers for update to authenticated
using (
  (select public.my_staff_permissions() && array[
    'customers_manage','pos','credit_accounts'
  ]::text[])
)
with check (
  (select public.my_staff_permissions() && array[
    'customers_manage','pos','credit_accounts'
  ]::text[])
);

-- POS and sales history. A custom own-sales report duty sees only the user's sales.
drop policy if exists sales_read on public.sales;
create policy sales_read on public.sales for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (
    (select public.my_staff_permissions() && array[
      'sales','reports','sales_reports_all','sales_reports_shift','shifts',
      'verify_payment','credit_accounts','void'
    ]::text[])
    or (
      cashier_id = (select auth.uid())
      and (select 'sales_reports_own' = any(public.my_staff_permissions()))
    )
  )
);

drop policy if exists sale_items_read on public.sale_items;
create policy sale_items_read on public.sale_items for select to authenticated
using (
  exists (
    select 1 from public.sales s
    where s.id = sale_items.sale_id
      and (select public.can_see_branch(s.branch_id))
      and (
        (select public.my_staff_permissions() && array[
          'sales','reports','sales_reports_all','sales_reports_shift',
          'shifts','verify_payment','credit_accounts','void'
        ]::text[])
        or (s.cashier_id = (select auth.uid())
            and (select 'sales_reports_own' = any(public.my_staff_permissions())))
      )
  )
);

drop policy if exists sale_services_read on public.sale_services;
create policy sale_services_read on public.sale_services for select to authenticated
using (
  exists (
    select 1 from public.sales s
    where s.id = sale_services.sale_id
      and (select public.can_see_branch(s.branch_id))
      and (
        (select public.my_staff_permissions() && array[
          'sales','reports','sales_reports_all','sales_reports_shift',
          'shifts','verify_payment','credit_accounts','void'
        ]::text[])
        or (s.cashier_id = (select auth.uid())
            and (select 'sales_reports_own' = any(public.my_staff_permissions())))
      )
  )
);

drop policy if exists payments_read on public.payments;
create policy payments_read on public.payments for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select public.my_staff_permissions() && array[
    'sales','orders','deliveries','reports','sales_reports_all','sales_reports_shift',
    'shifts','verify_payment','credit_accounts'
  ]::text[])
);

-- Returns inherit their parent sale's authorised visibility.
drop policy if exists returns_read on public.sale_returns;
create policy returns_read on public.sale_returns for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select public.my_staff_permissions() && array[
    'sales','reports','sales_reports_all','sales_reports_shift','void','verify_payment'
  ]::text[])
);

drop policy if exists return_items_read on public.sale_return_items;
create policy return_items_read on public.sale_return_items for select to authenticated
using (
  exists (
    select 1 from public.sale_returns r
    where r.id = sale_return_items.return_id
      and (select public.can_see_branch(r.branch_id))
      and (select public.my_staff_permissions() && array[
        'sales','reports','sales_reports_all','sales_reports_shift','void','verify_payment'
      ]::text[])
  )
);

-- Customer orders retain their own-account policy. Staff see only assigned areas.
drop policy if exists orders_read on public.orders;
create policy orders_read on public.orders for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select public.my_staff_permissions() && array[
    'orders','deliveries','tracking'
  ]::text[])
);

drop policy if exists order_items_read on public.order_items;
create policy order_items_read on public.order_items for select to authenticated
using (
  exists (
    select 1 from public.orders o
    where o.id = order_items.order_id
      and (select public.can_see_branch(o.branch_id))
      and (select public.my_staff_permissions() && array['orders','deliveries','tracking']::text[])
  )
);

drop policy if exists order_events_read on public.order_events;
create policy order_events_read on public.order_events for select to authenticated
using (
  exists (
    select 1 from public.orders o
    where o.id = order_events.order_id
      and (select public.can_see_branch(o.branch_id))
      and (select public.my_staff_permissions() && array['orders','deliveries','tracking']::text[])
  )
);

drop policy if exists order_alloc_read on public.order_allocations;
create policy order_alloc_read on public.order_allocations for select to authenticated
using (
  exists (
    select 1 from public.orders o
    where o.id = order_allocations.order_id
      and (select public.can_see_branch(o.branch_id))
      and (select public.my_staff_permissions() && array[
        'orders','inventory','receiving','deliveries'
      ]::text[])
  )
);

-- Delivery office views are branch-scoped; riders only see jobs assigned to themselves.
drop policy if exists delivery_read on public.delivery_jobs;
create policy delivery_read on public.delivery_jobs for select to authenticated
using (
  (
    (select public.can_see_branch(branch_id))
    and (select public.my_staff_permissions() && array['deliveries','tracking']::text[])
  )
  or (
    assigned_to = (select auth.uid())
    and (select 'courier_app' = any(public.my_staff_permissions()))
  )
);

drop policy if exists tracks_read on public.delivery_tracks;
create policy tracks_read on public.delivery_tracks for select to authenticated
using (
  exists (
    select 1 from public.delivery_jobs j
    where j.id = delivery_tracks.job_id
      and (
        (
          (select public.can_see_branch(j.branch_id))
          and (select 'tracking' = any(public.my_staff_permissions()))
        )
        or (
          j.assigned_to = (select auth.uid())
          and (select 'courier_app' = any(public.my_staff_permissions()))
        )
      )
  )
);

-- Prescription documents remain customer-owned on the customer side; staff read
-- only when the clinical/order-review duty is assigned.
drop policy if exists rx_read on public.prescriptions;
create policy rx_read on public.prescriptions for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select 'orders_review' = any(public.my_staff_permissions()))
);

-- Supplier receipts are visible to receiving staff, but unit and invoice costs
-- remain protected by the column grants and the administrator history RPC.
drop policy if exists receipts_read on public.stock_receipts;
create policy receipts_read on public.stock_receipts for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select 'receiving' = any(public.my_staff_permissions()))
);

drop policy if exists receipt_items_read on public.stock_receipt_items;
create policy receipt_items_read on public.stock_receipt_items for select to authenticated
using (
  exists (
    select 1 from public.stock_receipts r
    where r.id = stock_receipt_items.receipt_id
      and (select public.can_see_branch(r.branch_id))
      and (select 'receiving' = any(public.my_staff_permissions()))
  )
);

drop policy if exists inventory_import_history_read on public.inventory_import_history;
create policy inventory_import_history_read on public.inventory_import_history for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select 'inventory_write' = any(public.my_staff_permissions()))
);

drop policy if exists movements_read on public.stock_movements;
create policy movements_read on public.stock_movements for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select public.my_staff_permissions() && array[
    'stock_movement_basic','stock_movement_full','stock_movement_report',
    'inventory_reports','receiving','expired_remove'
  ]::text[])
);

-- Credit ledger is restricted to staff explicitly assigned credit-account duties.
drop policy if exists customer_credit_accounts_read on public.customer_credit_accounts;
create policy customer_credit_accounts_read on public.customer_credit_accounts for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select 'credit_accounts' = any(public.my_staff_permissions()))
);

drop policy if exists customer_credit_ledger_read on public.customer_credit_ledger;
create policy customer_credit_ledger_read on public.customer_credit_ledger for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select 'credit_accounts' = any(public.my_staff_permissions()))
);

drop policy if exists customer_credit_repayments_read on public.customer_credit_repayments;
create policy customer_credit_repayments_read on public.customer_credit_repayments for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select 'credit_accounts' = any(public.my_staff_permissions()))
);

-- Expenses: all approved expense reviewers can view a branch; ordinary recorders
-- can see their own entries only. Mutations remain branch scoped.
drop policy if exists expenses_insert on public.expenses;
create policy expenses_insert on public.expenses for insert to authenticated
with check (
  (select public.can_see_branch(branch_id))
  and (select 'expenses' = any(public.my_staff_permissions()))
);

drop policy if exists expenses_read on public.expenses;
create policy expenses_read on public.expenses for select to authenticated
using (
  not is_deleted
  and (select public.can_see_branch(branch_id))
  and (
    (select public.my_staff_permissions() && array['expenses_review','reports']::text[])
    or (
      created_by = (select auth.uid())
      and (select 'expenses' = any(public.my_staff_permissions()))
    )
  )
);

drop policy if exists expenses_update on public.expenses;
create policy expenses_update on public.expenses for update to authenticated
using (
  not is_deleted
  and (select public.can_see_branch(branch_id))
  and (
    (select 'expenses_review' = any(public.my_staff_permissions()))
    or (
      created_by = (select auth.uid())
      and expense_date = current_date
      and (select 'expenses' = any(public.my_staff_permissions()))
    )
  )
)
with check (
  (select public.can_see_branch(branch_id))
  and (
    (select 'expenses_review' = any(public.my_staff_permissions()))
    or (
      created_by = (select auth.uid())
      and (select 'expenses' = any(public.my_staff_permissions()))
    )
  )
);

-- Shifts: an attendant sees their own shifts; assigned managers can see branch shifts.
drop policy if exists shifts_read on public.shifts;
create policy shifts_read on public.shifts for select to authenticated
using (
  (cashier_id = (select auth.uid()) and (select 'shifts' = any(public.my_staff_permissions())))
  or (
    (select public.can_see_branch(branch_id))
    and (select 'shifts_manage' = any(public.my_staff_permissions()))
  )
);

drop policy if exists work_shifts_read on public.work_shifts;
create policy work_shifts_read on public.work_shifts for select to authenticated
using (
  (select public.my_staff_permissions() && array['shifts','shifts_manage']::text[])
);

-- Service definitions are read by POS staff; only explicitly delegated service managers may edit.
drop policy if exists service_read on public.service_catalog;
create policy service_read on public.service_catalog for select to authenticated
using ((select 'pos' = any(public.my_staff_permissions())));

drop policy if exists service_insert on public.service_catalog;
create policy service_insert on public.service_catalog for insert to authenticated
with check ((select 'services_manage' = any(public.my_staff_permissions())));

drop policy if exists service_update on public.service_catalog;
create policy service_update on public.service_catalog for update to authenticated
using ((select 'services_manage' = any(public.my_staff_permissions())))
with check ((select 'services_manage' = any(public.my_staff_permissions())));

-- Payment gateway references are visible only to staff assigned to verify payments.
drop policy if exists paystack_read on public.paystack_transactions;
create policy paystack_read on public.paystack_transactions for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select 'verify_payment' = any(public.my_staff_permissions()))
);

-- Storage policies follow the same clinical/courier duties as the corresponding screens.
drop policy if exists storage_staff_rx_read on storage.objects;
create policy storage_staff_rx_read on storage.objects for select to authenticated
using (
  (bucket_id = 'prescriptions' and (select 'orders_review' = any(public.my_staff_permissions())))
  or (bucket_id = 'delivery-proof' and (select public.my_staff_permissions() && array['deliveries','tracking','courier_app']::text[]))
);

drop policy if exists storage_staff_rx_write on storage.objects;
create policy storage_staff_rx_write on storage.objects for insert to authenticated
with check (
  bucket_id = 'prescriptions'
  and (select 'orders_review' = any(public.my_staff_permissions()))
);

drop policy if exists storage_courier_proof_write on storage.objects;
create policy storage_courier_proof_write on storage.objects for insert to authenticated
with check (
  bucket_id = 'delivery-proof'
  and (select 'courier_app' = any(public.my_staff_permissions()))
);

-- Existing sales-only users still need profile names for authorised sales/history;
-- delivery/order staff need actor and assigned-rider names for their own workflows.
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated
using (
  id = (select auth.uid())
  or (
    (select public.my_staff_permissions() && array[
      'users','orders','deliveries','tracking','reports','sales_reports_all',
      'sales_reports_shift','history'
    ]::text[])
    and (select public.is_staff())
  )
);

-- Protect receipt and order sequence format against lpad truncation after 99,999.
create or replace function public.issue_aka_receipt_no(p_at timestamptz)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_serial bigint;
  v_local timestamp;
begin
  v_local := coalesce(p_at, now()) at time zone 'Africa/Lagos';
  v_serial := nextval('public.aka_receipt_seq'::regclass);
  return 'AP/' || to_char(v_local, 'DD/MM/YY') || '/' ||
    lpad(v_serial::text, greatest(5,length(v_serial::text)), '0');
end
$function$;
revoke all on function public.issue_aka_receipt_no(timestamptz) from public, anon, authenticated;

-- A handful of older privileged RPCs were not included in the first duty
-- migration. Align their entry guards while preserving their existing checks.
do $function$
declare item record; def text; rewritten text;
begin
  for item in
    select * from (values
      ('order_confirm_payment','verify_payment'),
      ('customer_reject_payment_submission','verify_payment'),
      ('get_delivery_code','deliveries'),
      ('open_shift','shifts'),
      ('close_shift','shifts'),
      ('shift_summary','shifts'),
      ('credit_account_report','credit_accounts'),
      ('report_scope','reports')
    ) as x(function_name,permission_key)
  loop
    select pg_get_functiondef(p.oid) into def
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname=item.function_name
    order by p.oid limit 1;
    if def is null then raise exception 'Expected RPC public.% was not found',item.function_name; end if;
    rewritten := regexp_replace(
      def,
      '([A-Za-z_][A-Za-z_0-9]*[[:space:]]*:=[[:space:]]*|perform[[:space:]]+)public[.]assert_role\([^;]*\);',
      chr(92)||'1public.assert_staff_permission('''||item.permission_key||''');'
    );
    if rewritten=def then raise exception 'Could not replace guard in public.%',item.function_name; end if;
    execute rewritten;
  end loop;
end
$function$;

-- Staff-created orders and staff storefront test orders require the explicit
-- orders_create duty. Customer self-service ordering remains unchanged.
do $function$
declare def text; rewritten text;
begin
  select pg_get_functiondef(p.oid) into def
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname='create_order'
  order by p.oid limit 1;
  if def is null then raise exception 'Expected RPC public.create_order was not found'; end if;
  rewritten := replace(
    def,
    'me:=public.assert_role(''admin'',''pharmacist'',''cashier'',''customer'');',
    'me:=public.assert_role(''admin'',''pharmacist'',''cashier'',''customer''); if me.role <> ''customer'' then perform public.assert_staff_permission(''orders_create''); end if;'
  );
  if rewritten=def then raise exception 'Could not add staff order creation duty'; end if;
  execute rewritten;

  select pg_get_functiondef(p.oid) into def
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname='create_customer_test_order'
  order by p.oid limit 1;
  if def is null then raise exception 'Expected RPC public.create_customer_test_order was not found'; end if;
  rewritten := replace(
    def,
    'me := public.assert_role(''admin'',''pharmacist'',''cashier'',''inventory_officer'',''courier'',''rider'');',
    'me := public.assert_role(''admin'',''pharmacist'',''cashier'',''inventory_officer'',''courier'',''rider''); perform public.assert_staff_permission(''orders_create'');'
  );
  if rewritten=def then raise exception 'Could not add staff test order creation duty'; end if;
  execute rewritten;
end
$function$;

-- Manager-level shift actions require the separately assignable shifts_manage duty.
create or replace function public.close_shift(p_shift uuid, p_counted numeric,
  p_note text default null, p_closed_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  s public.shifts;
  r jsonb;
  v_exp numeric;
  v_diff numeric;
  v_note text := nullif(trim(p_note),'');
begin
  me := public.assert_staff_permission('shifts');
  select * into s from public.shifts where id=p_shift for update;
  if not found then raise exception 'Shift not found'; end if;
  if s.cashier_id <> me.id and not (select 'shifts_manage' = any(public.my_staff_permissions())) then
    raise exception 'Not your shift' using errcode='42501';
  end if;
  if s.status <> 'open' then
    if s.status='closed' and p_closed_at is not null then return s.summary; end if;
    raise exception 'This shift is already closed';
  end if;
  if p_counted is null or p_counted < 0 then raise exception 'Enter the cash you counted'; end if;
  s.closed_at := case when p_closed_at is null then now() else least(greatest(p_closed_at,s.opened_at),now()) end;
  r := public.compute_shift(s);
  v_exp := (r->>'expected_cash')::numeric;
  v_diff := p_counted-v_exp;
  if v_diff <> 0 and v_note is null then
    if p_closed_at is null then raise exception 'The count is off by % . Please explain the difference in the note.',v_diff; end if;
    v_note := 'Closed offline; difference of '||v_diff||' was found when it uploaded.';
  end if;
  r := r||jsonb_build_object('counted_cash',p_counted,'difference',v_diff);
  update public.shifts set status='closed',closed_at=s.closed_at,closed_by=me.id,
    expected_cash=v_exp,counted_cash=p_counted,difference=v_diff,summary=r,note=v_note
  where id=p_shift;
  return r;
end
$function$;

create or replace function public.shift_summary(p_shift uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare me public.profiles; s public.shifts;
begin
  me := public.assert_staff_permission('shifts');
  select * into s from public.shifts where id=p_shift;
  if not found then raise exception 'Shift not found'; end if;
  if s.cashier_id <> me.id and not (select 'shifts_manage'=any(public.my_staff_permissions())) then
    raise exception 'Not your shift' using errcode='42501';
  end if;
  return public.compute_shift(s);
end
$function$;

-- Role defaults: pharmacists retain their existing branch-wide shift oversight.
insert into public.staff_role_permissions(role,permission_key)
values ('pharmacist','shifts_manage')
on conflict do nothing;

-- POS price overrides and service maintenance are explicit duties.
insert into public.staff_permission_catalog(
  permission_key,module,label,description,sensitive,sort_order
) values
('pos_price_override','Sales','Override listed selling prices','Change a medicine unit price in the POS; every below-list price remains reviewable',true,25),
('services_manage','Settings','Manage service charges','Create, edit and remove service charge definitions',true,380)
on conflict(permission_key) do update set
  module=excluded.module,label=excluded.label,description=excluded.description,
  sensitive=excluded.sensitive,sort_order=excluded.sort_order;

insert into public.staff_role_permissions(role,permission_key) values
('pharmacist','pos_price_override'),
('pharmacist','services_manage')
on conflict do nothing;

-- The database enforces medicine price override permission even if a caller
-- bypasses the POS input controls and invokes process_offline_sale directly.
do $function$
declare def text; rewritten text;
begin
  select pg_get_functiondef(p.oid) into def
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname='process_offline_sale'
  order by p.oid limit 1;
  if def is null then raise exception 'Expected RPC public.process_offline_sale was not found'; end if;
  rewritten := replace(
    def,
    'if v_price < 0 then raise exception ''Invalid price for %'', v_drug.name; end if;',
    'if v_price < 0 then raise exception ''Invalid price for %'', v_drug.name; end if; ' ||
    'if v_price <> v_drug.selling_price and not (''pos_price_override'' = any(public.my_staff_permissions())) then ' ||
    'raise exception ''You are not authorised to override the listed price for %'', v_drug.name using errcode=''42501''; end if;'
  );
  if rewritten=def then raise exception 'Could not add the POS price override check'; end if;
  execute rewritten;
end
$function$;

-- Profit includes hidden purchase costs and is deliberately administrator-only.
delete from public.staff_role_permissions
where role='pharmacist'::public.app_role and permission_key='profit_report';

