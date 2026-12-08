-- Make the existing screenshot-style duty catalogue effective in both UI and database.
-- Keep wholesale costs and destructive stock operations protected by their specific duties.

create or replace function public.report_scope(p_branch uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  duties text[] := public.my_staff_permissions();
begin
  select * into me from public.profiles where id = auth.uid() and is_active;
  if me.id is null then
    raise exception 'An active staff account is required' using errcode='42501';
  end if;
  if not (duties && array[
    'reports','sales_reports_all','sales_reports_own','sales_reports_shift',
    'inventory_reports','stock_movement_report','stock_movement_full','low_stock','expired_view',
    'users_performance','profit_report','shifts','shifts_manage'
  ]::text[]) then
    raise exception 'You do not have an assigned reporting duty' using errcode='42501';
  end if;
  if me.role = 'admin' then return p_branch; end if;
  return me.branch_id;
end
$function$;

create or replace function public.report_sales_by_period(
  p_from timestamptz,
  p_to timestamptz,
  p_bucket text default 'day',
  p_branch uuid default null
)
returns table(
  bucket_start date,
  sales_count bigint,
  gross numeric,
  discounts numeric,
  total numeric,
  cash numeric,
  non_cash numeric,
  services numeric,
  voided_count bigint,
  voided_total numeric
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_duties text[] := public.my_staff_permissions();
  v_branch uuid := public.report_scope(p_branch);
  v_own_only boolean;
begin
  if not (v_duties && array['reports','sales_reports_all','sales_reports_own']::text[]) then
    raise exception 'You do not have an assigned sales-report duty' using errcode='42501';
  end if;
  if p_bucket not in ('day','week','month') then raise exception 'Invalid grouping'; end if;
  v_own_only := not (v_duties && array['reports','sales_reports_all']::text[]);
  return query
  with s as (
    select x.*, date_trunc(p_bucket, x.sold_at at time zone 'Africa/Lagos')::date as bk
    from public.sales x
    where x.sold_at between p_from and p_to
      and (v_branch is null or x.branch_id = v_branch)
      and (not v_own_only or x.cashier_id = auth.uid())
  ), pay as (
    select p.sale_id,
      sum(p.amount) filter (where p.method = 'cash') as cash_in,
      sum(p.amount) filter (where p.method <> 'cash') as other_in
    from public.payments p
    where p.status <> 'rejected' and p.sale_id in (select id from s)
    group by p.sale_id
  )
  select s.bk,
    count(*) filter (where s.status = 'completed'),
    coalesce(sum(s.subtotal) filter (where s.status = 'completed'), 0),
    coalesce(sum(s.line_discount + s.discount) filter (where s.status = 'completed'), 0),
    coalesce(sum(s.total) filter (where s.status = 'completed'), 0),
    coalesce(sum(least(coalesce(pay.cash_in, 0), s.total)) filter (where s.status = 'completed'), 0),
    coalesce(sum(coalesce(pay.other_in, 0)) filter (where s.status = 'completed'), 0),
    coalesce(sum(s.services_total) filter (where s.status = 'completed'), 0),
    count(*) filter (where s.status = 'voided'),
    coalesce(sum(s.total) filter (where s.status = 'voided'), 0)
  from s left join pay on pay.sale_id = s.id
  group by s.bk order by s.bk;
end
$function$;

create or replace function public.report_window_summary(
  p_from timestamptz,
  p_to timestamptz,
  p_branch uuid default null,
  p_cashier uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_duties text[] := public.my_staff_permissions();
  v_branch uuid := public.report_scope(p_branch);
  v_cashier uuid := p_cashier;
  v_staff_detail boolean;
  r jsonb;
begin
  if not (v_duties && array[
    'reports','sales_reports_all','sales_reports_own','sales_reports_shift',
    'users_performance','shifts','shifts_manage'
  ]::text[]) then
    raise exception 'You do not have an assigned sales or shift-report duty' using errcode='42501';
  end if;

  v_staff_detail := v_duties && array['reports','sales_reports_all','users_performance']::text[];

  -- Own-sales and ordinary attendant access cannot select another cashier or
  -- receive the branch-wide cashier breakdown.
  if not v_staff_detail then
    if p_cashier is not null and p_cashier <> auth.uid() then
      raise exception 'You may only view your own sales report' using errcode='42501';
    end if;
    if v_duties && array['sales_reports_shift','shifts_manage']::text[] then
      v_cashier := null; -- shift totals only; staff detail is omitted below
    else
      v_cashier := auth.uid();
    end if;
  end if;

  with s as (
    select * from public.sales x
    where x.sold_at between p_from and p_to
      and (v_branch is null or x.branch_id = v_branch)
      and (v_cashier is null or x.cashier_id = v_cashier)
  ), done as (
    select * from s where status = 'completed'
  ), meth as (
    select p.method, sum(p.amount) amt
    from public.payments p
    where p.sale_id in (select id from done) and p.status <> 'rejected'
    group by p.method
  ), staff as (
    select d.cashier_id, coalesce(pr.full_name, '—') as name,
      count(*) n, sum(d.subtotal) gross, sum(d.line_discount + d.discount) disc,
      sum(d.total) total, sum(d.services_total) services,
      min(d.sold_at) first_at, max(d.sold_at) last_at,
      count(*) filter (where d.needs_review) reviews
    from done d left join public.profiles pr on pr.id = d.cashier_id
    group by d.cashier_id, pr.full_name
  ), items as (
    select dr.name, sum(si.quantity) qty, sum(si.line_total) revenue
    from public.sale_items si
    join done d on d.id = si.sale_id
    join public.drugs dr on dr.id = si.drug_id
    group by dr.name order by sum(si.line_total) desc limit 10
  )
  select jsonb_build_object(
    'sales_count', (select count(*) from done),
    'gross', coalesce((select sum(subtotal) from done), 0),
    'discounts', coalesce((select sum(line_discount + discount) from done), 0),
    'services', coalesce((select sum(services_total) from done), 0),
    'total', coalesce((select sum(total) from done), 0),
    'voided_count', (select count(*) from s where status = 'voided'),
    'voided_total', coalesce((select sum(total) from s where status = 'voided'), 0),
    'needs_review', (select count(*) from done where needs_review),
    'by_method', coalesce((select jsonb_object_agg(method, amt) from meth), '{}'::jsonb),
    'by_staff', case when v_staff_detail then
      coalesce((select jsonb_agg(jsonb_build_object(
        'cashier_id', cashier_id, 'name', name, 'sales_count', n, 'gross', gross,
        'discounts', disc, 'total', total, 'services', services,
        'first_sale', first_at, 'last_sale', last_at, 'needs_review', reviews
      ) order by total desc) from staff), '[]'::jsonb)
      else '[]'::jsonb end,
    'top_items', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'qty', qty, 'revenue', revenue)) from items), '[]'::jsonb)
  ) into r;
  return r;
end
$function$;

create or replace function public.report_stock_performance(
  p_from timestamptz,
  p_to timestamptz,
  p_branch uuid default null
)
returns table(
  drug_id uuid, name text, category text, unit_type text, on_hand bigint,
  sold_qty bigint, sold_value numeric, received_qty bigint, adjusted_qty bigint,
  returned_qty bigint, last_sold_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare v_branch uuid;
begin
  if not public.has_staff_permission('inventory_reports') and not public.has_staff_permission('reports') then
    raise exception 'You do not have the inventory-report duty' using errcode='42501';
  end if;
  v_branch := public.report_scope(p_branch);
  return query
  select d.id, d.name, d.category, d.unit_type,
    coalesce((select sum(b.quantity_remaining) from public.drug_batches b where b.drug_id=d.id and (v_branch is null or b.branch_id=v_branch)),0)::bigint,
    coalesce((select -sum(m.quantity) from public.stock_movements m where m.drug_id=d.id and m.movement_type='sale' and m.created_at between p_from and p_to and (v_branch is null or m.branch_id=v_branch)),0)::bigint,
    coalesce((select sum(si.line_total) from public.sale_items si join public.sales s on s.id=si.sale_id where si.drug_id=d.id and s.status='completed' and s.sold_at between p_from and p_to and (v_branch is null or s.branch_id=v_branch)),0),
    coalesce((select sum(m.quantity) from public.stock_movements m where m.drug_id=d.id and m.movement_type in ('receipt','import','opening') and m.created_at between p_from and p_to and (v_branch is null or m.branch_id=v_branch)),0)::bigint,
    coalesce((select sum(m.quantity) from public.stock_movements m where m.drug_id=d.id and m.movement_type in ('adjustment','expired_writeoff') and m.created_at between p_from and p_to and (v_branch is null or m.branch_id=v_branch)),0)::bigint,
    coalesce((select sum(m.quantity) from public.stock_movements m where m.drug_id=d.id and m.movement_type in ('return','sale_void') and m.created_at between p_from and p_to and (v_branch is null or m.branch_id=v_branch)),0)::bigint,
    (select max(s.sold_at) from public.sale_items si join public.sales s on s.id=si.sale_id where si.drug_id=d.id and s.status='completed' and (v_branch is null or s.branch_id=v_branch))
  from public.drugs d where d.is_active order by d.name;
end
$function$;

create or replace function public.report_stock_history(
  p_from timestamptz,
  p_to timestamptz,
  p_drug uuid default null,
  p_branch uuid default null
)
returns table(
  moved_at timestamptz, product text, batch_number text, movement_type text,
  quantity integer, note text, by_user text
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare v_branch uuid;
begin
  if not (public.has_staff_permission('stock_movement_report')
      or public.has_staff_permission('stock_movement_full')
      or public.has_staff_permission('reports')) then
    raise exception 'You do not have the stock-movement report duty' using errcode='42501';
  end if;
  v_branch := public.report_scope(p_branch);
  return query
  select m.created_at, d.name, b.batch_number, m.movement_type, m.quantity,
    m.note, coalesce(pr.full_name, '—')
  from public.stock_movements m
  join public.drugs d on d.id=m.drug_id
  left join public.drug_batches b on b.id=m.batch_id
  left join public.profiles pr on pr.id=m.actor
  where m.created_at between p_from and p_to
    and (p_drug is null or m.drug_id=p_drug)
    and (v_branch is null or m.branch_id=v_branch)
    and m.movement_type not in ('reserve','release')
  order by m.created_at desc limit 20000;
end
$function$;

create or replace function public.report_stock_asat(
  p_at timestamptz,
  p_branch uuid default null
)
returns table(
  drug_id uuid, name text, category text, unit_type text,
  reorder_level integer, qty_asat bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare v_branch uuid;
begin
  if not (public.has_staff_permission('low_stock')
      or public.has_staff_permission('inventory_reports')
      or public.has_staff_permission('reports')) then
    raise exception 'You do not have the low-stock reporting duty' using errcode='42501';
  end if;
  v_branch := public.report_scope(p_branch);
  return query
  select d.id, d.name, d.category, d.unit_type, d.reorder_level,
    (coalesce((select sum(b.quantity_remaining) from public.drug_batches b where b.drug_id=d.id and (v_branch is null or b.branch_id=v_branch)),0)
     - coalesce((select sum(m.quantity) from public.stock_movements m where m.drug_id=d.id and m.created_at>p_at and m.movement_type not in ('reserve','release') and (v_branch is null or m.branch_id=v_branch)),0))::bigint
  from public.drugs d where d.is_active order by d.name;
end
$function$;

create or replace function public.profit_report(p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare v_rev numeric; v_cogs numeric; v_nocost int; v_top jsonb; v_ref numeric; v_rec numeric;
begin
  if not public.has_staff_permission('profit_report') then
    raise exception 'You do not have permission to view profit information' using errcode='42501';
  end if;
  select coalesce(sum(si.line_total),0), coalesce(sum(si.unit_cost*si.quantity),0),
    count(*) filter (where si.unit_cost=0)
  into v_rev,v_cogs,v_nocost
  from public.sale_items si join public.sales s on s.id=si.sale_id
  where s.status='completed' and s.sold_at between p_from and p_to;

  select coalesce(sum(sri.refund_amount),0),
    coalesce(sum(si.unit_cost*sri.quantity) filter (where sri.restocked),0)
  into v_ref,v_rec
  from public.sale_return_items sri
  join public.sale_returns sr on sr.id=sri.return_id
  join public.sale_items si on si.id=sri.sale_item_id
  where sr.created_at between p_from and p_to;

  select coalesce(jsonb_agg(x.t order by x.p desc),'[]'::jsonb) into v_top
  from (
    select sum(si.line_total-si.unit_cost*si.quantity) as p,
      jsonb_build_object('name',d.name,'qty',sum(si.quantity),'revenue',sum(si.line_total),
        'cost',sum(si.unit_cost*si.quantity),'profit',sum(si.line_total-si.unit_cost*si.quantity)) as t
    from public.sale_items si
    join public.sales s on s.id=si.sale_id
    join public.drugs d on d.id=si.drug_id
    where s.status='completed' and s.sold_at between p_from and p_to
    group by d.id,d.name order by 1 desc limit 15
  ) x;

  return jsonb_build_object('revenue',v_rev,'refunds',v_ref,'cost_of_goods',v_cogs-v_rec,
    'gross_profit',v_rev-v_ref-(v_cogs-v_rec),'lines_without_cost',v_nocost,'top_products',v_top);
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
  elsif p_type = 'return' then
    return public.assert_staff_permission('stock_movement_full');
  elsif p_type = 'adjustment' then
    if public.has_staff_permission('stock_movement_full') then
      return public.assert_staff_permission('stock_movement_full');
    end if;
    return public.assert_staff_permission('stock_movement_basic');
  end if;
  raise exception 'Invalid stock movement type';
end
$function$;

-- A manager may manage working-shift definitions only when shifts_manage is assigned.
drop policy if exists work_shifts_admin on public.work_shifts;
drop policy if exists work_shifts_read on public.work_shifts;
create policy work_shifts_read on public.work_shifts for select to authenticated
using (public.has_staff_permission('shifts') or public.has_staff_permission('shifts_manage'));
create policy work_shifts_insert on public.work_shifts for insert to authenticated
with check (public.has_staff_permission('shifts_manage'));
create policy work_shifts_update on public.work_shifts for update to authenticated
using (public.has_staff_permission('shifts_manage'))
with check (public.has_staff_permission('shifts_manage'));
create policy work_shifts_delete on public.work_shifts for delete to authenticated
using (public.has_staff_permission('shifts_manage'));

-- Application settings can be delegated through the explicit settings duty.
drop policy if exists settings_write on public.app_settings;
create policy settings_write on public.app_settings for all to authenticated
using (public.has_staff_permission('settings'))
with check (public.has_staff_permission('settings'));

-- Allow own-sales reporting users to read only their own payment and return rows.
drop policy if exists payments_read on public.payments;
create policy payments_read on public.payments for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select public.my_staff_permissions() && array[
    'sales','orders','deliveries','reports','sales_reports_all','sales_reports_own',
    'sales_reports_shift','shifts','verify_payment','credit_accounts'
  ]::text[])
);

drop policy if exists returns_read on public.sale_returns;
create policy returns_read on public.sale_returns for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select public.my_staff_permissions() && array[
    'sales','reports','sales_reports_all','sales_reports_own','sales_reports_shift',
    'void','verify_payment'
  ]::text[])
);

-- Staff-performance access also needs to resolve employee display names.
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated
using (
  id = (select auth.uid())
  or (
    (select public.my_staff_permissions() && array[
      'users','orders','deliveries','tracking','reports','sales_reports_all',
      'sales_reports_shift','users_performance','history'
    ]::text[])
    and (select public.is_staff())
  )
);
