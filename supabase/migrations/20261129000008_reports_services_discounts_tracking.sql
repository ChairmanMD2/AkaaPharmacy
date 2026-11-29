-- Migration 8: exportable reports, work shifts, service charges, discounts (with access control), live delivery tracking.

-- ───────────── settings: who may give discounts, and how much ─────────────
insert into public.app_settings (key, value) values
  ('discount_policy', '{"cashier":{"allowed":true,"max_pct":10},"pharmacist":{"allowed":true,"max_pct":30}}')
on conflict (key) do nothing;

-- ───────────── work shifts (named time ranges used for shift reports) ─────────────
create table public.work_shifts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  start_time time not null,
  end_time time not null,                       -- an end earlier than the start means the shift runs past midnight
  is_active boolean not null default true,
  created_by uuid default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now()
);
create unique index work_shifts_name_uq on public.work_shifts (lower(name));
alter table public.work_shifts enable row level security;
create policy work_shifts_read on public.work_shifts for select to authenticated using ((select public.is_staff()));
create policy work_shifts_admin on public.work_shifts for all to authenticated
  using ((select public.has_role('admin'))) with check ((select public.has_role('admin')));

-- ───────────── service charges (saved and recalled) ─────────────
create table public.service_catalog (
  id uuid primary key default gen_random_uuid(),     -- may be generated on the device, so saving offline is safe to retry
  description text not null check (length(trim(description)) > 0),
  unit_cost numeric(12,2) not null check (unit_cost >= 0),
  is_active boolean not null default true,
  created_by uuid default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index service_catalog_desc_uq on public.service_catalog (lower(description)) where is_active;
alter table public.service_catalog enable row level security;
create policy service_read on public.service_catalog for select to authenticated using ((select public.has_role('admin','pharmacist','cashier')));
create policy service_insert on public.service_catalog for insert to authenticated with check ((select public.has_role('admin','pharmacist','cashier')));
create policy service_update on public.service_catalog for update to authenticated
  using ((select public.has_role('admin','pharmacist'))) with check ((select public.has_role('admin','pharmacist')));
create policy service_delete on public.service_catalog for delete to authenticated using ((select public.has_role('admin')));

-- ───────────── sales: line discounts and service lines ─────────────
alter table public.sale_items add column discount numeric(12,2) not null default 0 check (discount >= 0);
alter table public.sales add column line_discount numeric(12,2) not null default 0 check (line_discount >= 0);
alter table public.sales add column services_total numeric(12,2) not null default 0;
grant select (discount) on public.sale_items to authenticated;

create table public.sale_services (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id) on delete cascade,
  service_id uuid references public.service_catalog(id),
  description text not null,
  unit_price numeric(12,2) not null check (unit_price >= 0),
  quantity integer not null check (quantity > 0),
  discount numeric(12,2) not null default 0 check (discount >= 0),
  line_total numeric(12,2) not null
);
create index sale_services_sale on public.sale_services (sale_id);
create index sale_services_service on public.sale_services (service_id);
alter table public.sale_services enable row level security;
create policy sale_services_read on public.sale_services for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_id and (select public.can_see_branch(s.branch_id))));
revoke insert, update, delete on public.sale_services from authenticated;
revoke all on public.sale_services from anon;

-- Atomic, idempotent sale (v3): line discounts, service lines, discount policy. Never rejects a sale that already happened.
create or replace function public.process_offline_sale(p_sale jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles; v_id uuid; v_ex public.sales%rowtype; v_branch uuid;
  v_item jsonb; v_pay jsonb; v_drug public.drugs%rowtype; v_tx public.paystack_transactions%rowtype;
  v_qty int; v_price numeric(12,2); v_need int; v_take int; b record; v_ld numeric(12,2); v_ld_left numeric(12,2); v_d numeric(12,2);
  v_sub numeric(12,2) := 0; v_ldisc numeric(12,2) := 0; v_disc numeric(12,2); v_total numeric(12,2); v_svc numeric(12,2) := 0;
  v_paid numeric(12,2) := 0; v_review boolean := false; v_note text := '';
  v_method text; v_ref text; v_amt numeric(12,2); v_status text; v_receipt text; v_pnote text;
  v_items jsonb; v_svcs jsonb; v_pol jsonb; v_maxpct numeric; v_allowed boolean; v_alldisc numeric(12,2);
begin
  v_me := public.assert_role('admin','pharmacist','cashier');
  v_id := (p_sale->>'id')::uuid;
  if v_id is null then raise exception 'Sale id is required'; end if;

  select * into v_ex from public.sales where id = v_id;
  if found then
    return jsonb_build_object('id', v_id, 'receipt_no', v_ex.receipt_no,
      'needs_review', v_ex.needs_review, 'duplicate', true);
  end if;

  v_branch := coalesce(nullif(p_sale->>'branch_id','')::uuid, v_me.branch_id);
  if v_branch is null then raise exception 'Branch is required'; end if;
  if v_me.role <> 'admin' and v_branch is distinct from v_me.branch_id then
    raise exception 'Wrong branch' using errcode = '42501';
  end if;
  v_items := case when jsonb_typeof(p_sale->'items') = 'array' then p_sale->'items' else '[]'::jsonb end;
  v_svcs  := case when jsonb_typeof(p_sale->'services') = 'array' then p_sale->'services' else '[]'::jsonb end;
  if jsonb_array_length(v_items) = 0 and jsonb_array_length(v_svcs) = 0 then
    raise exception 'Sale has no items';
  end if;

  for v_item in select * from jsonb_array_elements(v_items) loop
    select * into v_drug from public.drugs where id = (v_item->>'drug_id')::uuid;
    if not found then raise exception 'Unknown drug %', v_item->>'drug_id'; end if;
    v_qty := (v_item->>'quantity')::int;
    if v_qty is null or v_qty < 1 then raise exception 'Invalid quantity for %', v_drug.name; end if;
    v_price := coalesce(nullif(v_item->>'unit_price','')::numeric, v_drug.selling_price);
    if v_price < 0 then raise exception 'Invalid price for %', v_drug.name; end if;
    v_sub := v_sub + v_qty * v_price;
    v_ldisc := v_ldisc + least(greatest(coalesce(nullif(v_item->>'discount','')::numeric, 0), 0), v_qty * v_price);
    if v_price < v_drug.selling_price then
      v_review := true; v_note := v_note || format('Below list price: %s. ', v_drug.name);
    end if;
    if v_drug.requires_prescription and v_me.role = 'cashier' then
      v_review := true; v_note := v_note || format('Prescription item sold by cashier: %s. ', v_drug.name);
    end if;
  end loop;

  for v_item in select * from jsonb_array_elements(v_svcs) loop
    if coalesce(trim(v_item->>'description'), '') = '' then raise exception 'A service needs a description'; end if;
    v_qty := (v_item->>'quantity')::int;
    if v_qty is null or v_qty < 1 then raise exception 'Invalid number of units for service %', v_item->>'description'; end if;
    v_price := (v_item->>'unit_price')::numeric;
    if v_price is null or v_price < 0 then raise exception 'Invalid cost for service %', v_item->>'description'; end if;
    v_sub := v_sub + v_qty * v_price; v_svc := v_svc + v_qty * v_price;
    v_ldisc := v_ldisc + least(greatest(coalesce(nullif(v_item->>'discount','')::numeric, 0), 0), v_qty * v_price);
  end loop;

  v_disc := least(greatest(coalesce((p_sale->>'discount')::numeric, 0), 0), v_sub - v_ldisc);
  v_total := v_sub - v_ldisc - v_disc;
  v_alldisc := v_ldisc + v_disc;

  -- discount policy (set by the administrator): who may discount, and by how much
  if v_alldisc > 0 and v_me.role <> 'admin' then
    select value into v_pol from public.app_settings where key = 'discount_policy';
    v_allowed := coalesce((v_pol->v_me.role::text->>'allowed')::boolean, false);
    v_maxpct := coalesce((v_pol->v_me.role::text->>'max_pct')::numeric, 0);
    if not v_allowed then
      v_review := true; v_note := v_note || 'Discount given without permission. ';
    elsif v_sub > 0 and v_alldisc > v_sub * v_maxpct / 100 + 0.01 then
      v_review := true; v_note := v_note || format('Discount above the allowed %s%%. ', v_maxpct);
    end if;
  end if;

  for v_pay in select * from jsonb_array_elements(coalesce(p_sale->'payments','[]'::jsonb)) loop
    v_paid := v_paid + coalesce((v_pay->>'amount')::numeric, 0);
  end loop;
  if v_paid < v_total then
    v_review := true; v_note := v_note || format('Underpaid by %s. ', v_total - v_paid);
  end if;

  insert into public.sales (id, local_ref, branch_id, cashier_id, customer_id, subtotal, line_discount, discount,
      services_total, total, amount_paid, change_given, notes, sold_at)
  values (v_id, p_sale->>'local_ref', v_branch, v_me.id, nullif(p_sale->>'customer_id','')::uuid,
      v_sub, v_ldisc, v_disc, v_svc, v_total, v_paid, greatest(v_paid - v_total, 0), p_sale->>'notes',
      coalesce(nullif(p_sale->>'sold_at','')::timestamptz, now()))
  returning receipt_no into v_receipt;

  for v_item in select * from jsonb_array_elements(v_items) loop
    select * into v_drug from public.drugs where id = (v_item->>'drug_id')::uuid;
    v_qty := (v_item->>'quantity')::int;
    v_price := coalesce(nullif(v_item->>'unit_price','')::numeric, v_drug.selling_price);
    v_ld := least(greatest(coalesce(nullif(v_item->>'discount','')::numeric, 0), 0), v_qty * v_price);
    v_ld_left := v_ld;
    v_need := v_qty;
    for b in
      select id, quantity_remaining, quantity_reserved, cost_price from public.drug_batches
      where drug_id = v_drug.id and branch_id = v_branch and expiry_date >= current_date
        and quantity_remaining - quantity_reserved > 0
      order by expiry_date, received_at for update
    loop
      exit when v_need = 0;
      v_take := least(v_need, b.quantity_remaining - b.quantity_reserved);
      v_d := case when v_take = v_need then v_ld_left else round(v_ld * v_take / v_qty, 2) end;   -- the last piece takes the rounding remainder
      v_ld_left := v_ld_left - v_d;
      update public.drug_batches set quantity_remaining = quantity_remaining - v_take where id = b.id;
      insert into public.sale_items (sale_id, drug_id, batch_id, quantity, unit_price, unit_cost, discount, line_total)
        values (v_id, v_drug.id, b.id, v_take, v_price, coalesce(b.cost_price, v_drug.cost_price), v_d, v_take * v_price - v_d);
      insert into public.stock_movements (drug_id, batch_id, branch_id, movement_type, quantity, ref_type, ref_id)
        values (v_drug.id, b.id, v_branch, 'sale', -v_take, 'sale', v_id);
      v_need := v_need - v_take;
    end loop;
    if v_need > 0 then
      insert into public.sale_items (sale_id, drug_id, batch_id, quantity, unit_price, unit_cost, discount, line_total)
        values (v_id, v_drug.id, null, v_need, v_price, v_drug.cost_price, v_ld_left, v_need * v_price - v_ld_left);
      v_review := true;
      v_note := v_note || format('Stock shortfall: %s x%s. ', v_drug.name, v_need);
    end if;
  end loop;

  for v_item in select * from jsonb_array_elements(v_svcs) loop
    v_qty := (v_item->>'quantity')::int;
    v_price := (v_item->>'unit_price')::numeric;
    v_d := least(greatest(coalesce(nullif(v_item->>'discount','')::numeric, 0), 0), v_qty * v_price);
    insert into public.sale_services (sale_id, service_id, description, unit_price, quantity, discount, line_total)
      values (v_id, nullif(v_item->>'service_id','')::uuid, trim(v_item->>'description'), v_price, v_qty, v_d, v_qty * v_price - v_d);
  end loop;

  for v_pay in select * from jsonb_array_elements(coalesce(p_sale->'payments','[]'::jsonb)) loop
    v_method := coalesce(v_pay->>'method','cash');
    v_amt := (v_pay->>'amount')::numeric;
    v_ref := nullif(trim(v_pay->>'reference'), '');
    continue when v_amt is null or v_amt <= 0;
    if v_method not in ('cash','card','transfer','pos_terminal','paystack','other') then
      raise exception 'Invalid payment method %', v_method;
    end if;
    v_status := case when v_method = 'cash' then 'verified' else 'pending_verification' end;
    v_pnote := null;
    if v_method in ('transfer','pos_terminal') and v_ref is null then
      v_review := true; v_note := v_note || format('%s payment without reference. ', v_method);
    end if;
    if v_method = 'paystack' then
      select * into v_tx from public.paystack_transactions where reference = v_ref for update;
      if v_ref is not null and found and v_tx.status = 'success' and v_tx.claimed_sale is null
         and v_tx.claimed_order is null and v_tx.amount >= v_amt then
        v_status := 'verified'; v_pnote := 'Confirmed with Paystack';
        update public.paystack_transactions set claimed_sale = v_id where reference = v_ref;
      else
        v_review := true; v_note := v_note || format('Paystack payment %s could not be confirmed. ', coalesce(v_ref, '(no reference)'));
      end if;
    end if;
    begin
      insert into public.payments (sale_id, branch_id, method, amount, status, reference, note, created_by, verified_by, verified_at)
        values (v_id, v_branch, v_method, v_amt, v_status, v_ref, v_pnote, v_me.id,
          case when v_status = 'verified' and v_method <> 'paystack' then v_me.id end,
          case when v_status = 'verified' then now() end);
    exception when unique_violation then
      insert into public.payments (sale_id, branch_id, method, amount, status, reference, note, created_by)
        values (v_id, v_branch, v_method, v_amt, 'pending_verification', null,
          'DUPLICATE REFERENCE ' || coalesce(v_ref, ''), v_me.id);
      v_review := true; v_note := v_note || format('Duplicate payment reference %s. ', coalesce(v_ref, ''));
    end;
  end loop;

  update public.sales set needs_review = v_review, review_note = nullif(trim(v_note), '') where id = v_id;
  return jsonb_build_object('id', v_id, 'receipt_no', v_receipt, 'needs_review', v_review,
    'duplicate', false, 'total', v_total);
end $$;

-- refunds follow what was actually paid: line price after the line discount, then the invoice-level discount
create or replace function public.process_return(p_sale uuid, p_items jsonb, p_reason text, p_method text,
  p_reference text default null, p_restock boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.profiles; s public.sales; it jsonb; si public.sale_items; b public.drug_batches;
  q int; already int; ratio numeric; line numeric(12,2); total numeric(12,2) := 0; rid uuid := gen_random_uuid();
  rn text; did_restock boolean;
begin
  me := public.assert_role('admin','pharmacist');
  select * into s from public.sales where id = p_sale for update;
  if not found then raise exception 'Sale not found'; end if;
  if me.role <> 'admin' and s.branch_id is distinct from me.branch_id then raise exception 'Wrong branch' using errcode = '42501'; end if;
  if s.status <> 'completed' then raise exception 'Only completed sales can have items returned (this one is %)', s.status; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'A reason is required'; end if;
  if p_method not in ('cash','transfer','pos_terminal','store_credit','other') then raise exception 'Invalid refund method'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Choose at least one item to return'; end if;

  ratio := case when s.subtotal - s.line_discount > 0 then s.total / (s.subtotal - s.line_discount) else 1 end;
  insert into public.sale_returns (id, sale_id, branch_id, reason, refund_method, refund_reference, created_by)
    values (rid, p_sale, s.branch_id, trim(p_reason), p_method, nullif(trim(p_reference), ''), me.id)
    returning return_no into rn;

  for it in select * from jsonb_array_elements(p_items) loop
    select * into si from public.sale_items where id = (it->>'sale_item_id')::uuid and sale_id = p_sale for update;
    if not found then raise exception 'An item does not belong to this sale'; end if;
    q := (it->>'quantity')::int;
    if q is null or q < 1 then raise exception 'Invalid return quantity'; end if;
    select coalesce(sum(quantity), 0) into already from public.sale_return_items where sale_item_id = si.id;
    if q + already > si.quantity then
      raise exception 'Cannot return % (only % of % left to return)', q, si.quantity - already, si.quantity;
    end if;
    line := round(si.line_total / si.quantity * q * ratio, 2);
    did_restock := false;
    if p_restock and si.batch_id is not null then
      select * into b from public.drug_batches where id = si.batch_id for update;
      if found and b.expiry_date >= current_date then
        update public.drug_batches set quantity_remaining = quantity_remaining + q where id = b.id;
        insert into public.stock_movements (drug_id, batch_id, branch_id, movement_type, quantity, ref_type, ref_id, note)
          values (si.drug_id, b.id, s.branch_id, 'return', q, 'return', rid, 'Customer return ' || rn);
        did_restock := true;
      end if;
    end if;
    insert into public.sale_return_items (return_id, sale_item_id, drug_id, batch_id, quantity, unit_price, refund_amount, restocked)
      values (rid, si.id, si.drug_id, si.batch_id, q, si.unit_price, line, did_restock);
    total := total + line;
  end loop;

  update public.sale_returns set refund_amount = total where id = rid;
  return jsonb_build_object('id', rid, 'return_no', rn, 'refund_amount', total);
end $$;

-- ───────────── reports ─────────────
create or replace function public.report_scope(p_branch uuid) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles;
begin
  me := public.assert_role('admin','pharmacist');
  if me.role = 'admin' then return p_branch; end if;       -- null = every branch
  return me.branch_id;                                     -- a pharmacist only ever sees their own branch
end $$;

create or replace function public.report_sales_by_period(p_from timestamptz, p_to timestamptz, p_bucket text default 'day', p_branch uuid default null)
returns table (bucket_start date, sales_count bigint, gross numeric, discounts numeric, total numeric, cash numeric, non_cash numeric, services numeric, voided_count bigint, voided_total numeric)
language plpgsql stable security definer set search_path = '' as $$
declare v_branch uuid := public.report_scope(p_branch);
begin
  if p_bucket not in ('day','week','month') then raise exception 'Invalid grouping'; end if;
  return query
  with s as (
    select x.*, date_trunc(p_bucket, x.sold_at at time zone 'Africa/Lagos')::date as bk
    from public.sales x where x.sold_at between p_from and p_to and (v_branch is null or x.branch_id = v_branch)
  ), pay as (
    select p.sale_id, sum(p.amount) filter (where p.method = 'cash') as cash_in, sum(p.amount) filter (where p.method <> 'cash') as other_in
    from public.payments p where p.status <> 'rejected' and p.sale_id in (select id from s) group by p.sale_id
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
  from s left join pay on pay.sale_id = s.id group by s.bk order by s.bk;
end $$;

-- one window (a day, a work shift, a custom date and time range), optionally for a single cashier
create or replace function public.report_window_summary(p_from timestamptz, p_to timestamptz, p_branch uuid default null, p_cashier uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_branch uuid := public.report_scope(p_branch); r jsonb;
begin
  with s as (
    select * from public.sales x where x.sold_at between p_from and p_to and (v_branch is null or x.branch_id = v_branch)
      and (p_cashier is null or x.cashier_id = p_cashier)
  ), done as (select * from s where status = 'completed'),
  meth as (select p.method, sum(p.amount) amt from public.payments p where p.sale_id in (select id from done) and p.status <> 'rejected' group by p.method),
  staff as (
    select d.cashier_id, coalesce(pr.full_name, '—') as name, count(*) n, sum(d.subtotal) gross, sum(d.line_discount + d.discount) disc, sum(d.total) total,
           sum(d.services_total) services, min(d.sold_at) first_at, max(d.sold_at) last_at, count(*) filter (where d.needs_review) reviews
    from done d left join public.profiles pr on pr.id = d.cashier_id group by d.cashier_id, pr.full_name),
  items as (
    select dr.name, sum(si.quantity) qty, sum(si.line_total) revenue
    from public.sale_items si join done d on d.id = si.sale_id join public.drugs dr on dr.id = si.drug_id group by dr.name order by sum(si.line_total) desc limit 10)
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
    'by_staff', coalesce((select jsonb_agg(jsonb_build_object('cashier_id', cashier_id, 'name', name, 'sales_count', n, 'gross', gross, 'discounts', disc,
        'total', total, 'services', services, 'first_sale', first_at, 'last_sale', last_at, 'needs_review', reviews) order by total desc) from staff), '[]'::jsonb),
    'top_items', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'qty', qty, 'revenue', revenue)) from items), '[]'::jsonb)
  ) into r;
  return r;
end $$;

-- stock performance: what moved, per product, over a period
create or replace function public.report_stock_performance(p_from timestamptz, p_to timestamptz, p_branch uuid default null)
returns table (drug_id uuid, name text, category text, unit_type text, on_hand bigint, sold_qty bigint, sold_value numeric, received_qty bigint, adjusted_qty bigint, returned_qty bigint, last_sold_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_branch uuid := public.report_scope(p_branch);
begin
  return query
  select d.id, d.name, d.category, d.unit_type,
    coalesce((select sum(b.quantity_remaining) from public.drug_batches b where b.drug_id = d.id and (v_branch is null or b.branch_id = v_branch)), 0)::bigint,
    coalesce((select -sum(m.quantity) from public.stock_movements m where m.drug_id = d.id and m.movement_type = 'sale' and m.created_at between p_from and p_to and (v_branch is null or m.branch_id = v_branch)), 0)::bigint,
    coalesce((select sum(si.line_total) from public.sale_items si join public.sales s on s.id = si.sale_id where si.drug_id = d.id and s.status = 'completed' and s.sold_at between p_from and p_to and (v_branch is null or s.branch_id = v_branch)), 0),
    coalesce((select sum(m.quantity) from public.stock_movements m where m.drug_id = d.id and m.movement_type in ('receipt','import','opening') and m.created_at between p_from and p_to and (v_branch is null or m.branch_id = v_branch)), 0)::bigint,
    coalesce((select sum(m.quantity) from public.stock_movements m where m.drug_id = d.id and m.movement_type in ('adjustment','expired_writeoff') and m.created_at between p_from and p_to and (v_branch is null or m.branch_id = v_branch)), 0)::bigint,
    coalesce((select sum(m.quantity) from public.stock_movements m where m.drug_id = d.id and m.movement_type in ('return','sale_void') and m.created_at between p_from and p_to and (v_branch is null or m.branch_id = v_branch)), 0)::bigint,
    (select max(s.sold_at) from public.sale_items si join public.sales s on s.id = si.sale_id where si.drug_id = d.id and s.status = 'completed' and (v_branch is null or s.branch_id = v_branch))
  from public.drugs d where d.is_active order by d.name;
end $$;

-- stock history: every movement (received, sold, adjusted, returned…) in the period
create or replace function public.report_stock_history(p_from timestamptz, p_to timestamptz, p_drug uuid default null, p_branch uuid default null)
returns table (moved_at timestamptz, product text, batch_number text, movement_type text, quantity integer, note text, by_user text)
language plpgsql stable security definer set search_path = '' as $$
declare v_branch uuid := public.report_scope(p_branch);
begin
  return query
  select m.created_at, d.name, b.batch_number, m.movement_type, m.quantity, m.note, coalesce(pr.full_name, '—')
  from public.stock_movements m join public.drugs d on d.id = m.drug_id
  left join public.drug_batches b on b.id = m.batch_id left join public.profiles pr on pr.id = m.actor
  where m.created_at between p_from and p_to and (p_drug is null or m.drug_id = p_drug) and (v_branch is null or m.branch_id = v_branch)
    and m.movement_type not in ('reserve','release')
  order by m.created_at desc limit 20000;
end $$;

-- ───────────── delivery tracking and customer sign-off ─────────────
alter table public.delivery_jobs add column proof_signature text, add column delivered_lat double precision, add column delivered_lng double precision;
grant select (delivered_lat, delivered_lng) on public.delivery_jobs to authenticated;
-- the signature picture is fetched only when a delivery's details are opened
grant select (proof_signature) on public.delivery_jobs to authenticated;

create table public.delivery_tracks (
  id bigint generated always as identity primary key,
  job_id uuid not null references public.delivery_jobs(id) on delete cascade,
  rider uuid default auth.uid() references public.profiles(id),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  accuracy real, speed real, heading real,
  recorded_at timestamptz not null,
  received_at timestamptz not null default now()
);
create unique index delivery_tracks_point_uq on public.delivery_tracks (job_id, recorded_at);
create index delivery_tracks_rider on public.delivery_tracks (rider);
alter table public.delivery_tracks enable row level security;
create policy tracks_read on public.delivery_tracks for select to authenticated
  using (exists (select 1 from public.delivery_jobs j where j.id = job_id
    and (((select public.has_role('admin','pharmacist','inventory_officer','cashier')) and (select public.can_see_branch(j.branch_id))) or j.assigned_to = (select auth.uid()))));
revoke insert, update, delete on public.delivery_tracks from authenticated;
revoke all on public.delivery_tracks from anon;

-- the rider's phone sends its position in small batches (it can also send a backlog after being offline); resending is harmless
create function public.record_track(p_job uuid, p_points jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare me public.profiles; j public.delivery_jobs; pt jsonb; n int := 0; v_at timestamptz;
begin
  me := public.assert_role('admin','pharmacist','rider','courier');
  select * into j from public.delivery_jobs where id = p_job;
  if not found then raise exception 'Job not found'; end if;
  if me.role in ('rider','courier') and j.assigned_to is distinct from me.id then raise exception 'Not your job' using errcode = '42501'; end if;
  if j.status not in ('assigned','picked_up','in_transit') then return 0; end if;           -- tracking stops when the job is finished
  if jsonb_typeof(p_points) is distinct from 'array' then raise exception 'Invalid points'; end if;
  for pt in select * from jsonb_array_elements(p_points) limit 300 loop
    v_at := least((pt->>'t')::timestamptz, now() + interval '5 minutes');
    insert into public.delivery_tracks (job_id, rider, lat, lng, accuracy, speed, heading, recorded_at)
      values (p_job, me.id, (pt->>'lat')::double precision, (pt->>'lng')::double precision,
              nullif(pt->>'acc','')::real, nullif(pt->>'spd','')::real, nullif(pt->>'hdg','')::real, v_at)
    on conflict (job_id, recorded_at) do nothing;
    n := n + 1;
  end loop;
  return n;
end $$;

drop function if exists public.confirm_delivery(uuid, text, text, numeric, text);
create function public.confirm_delivery(p_job uuid, p_code text, p_recipient text,
  p_collected numeric default null, p_photo text default null, p_signature text default null,
  p_lat double precision default null, p_lng double precision default null) returns void
language plpgsql security definer set search_path = '' as $$
declare me public.profiles; j public.delivery_jobs; v_col numeric; v_note text := 'Delivered to ' || coalesce(p_recipient,'?');
begin
  me := public.assert_role('admin','pharmacist','courier','rider');
  select * into j from public.delivery_jobs where id = p_job for update;
  if not found then raise exception 'Job not found'; end if;
  if me.role in ('courier','rider') and j.assigned_to is distinct from me.id then
    raise exception 'Not your job' using errcode = '42501';
  end if;
  if me.role = 'pharmacist' and j.branch_id is distinct from me.branch_id then
    raise exception 'Wrong branch' using errcode = '42501';
  end if;
  if j.status not in ('assigned','picked_up','in_transit') then raise exception 'Job is already %', j.status; end if;
  if coalesce(trim(p_recipient),'') = '' then raise exception 'Recipient name is required'; end if;
  if p_signature is not null and length(p_signature) > 200000 then raise exception 'The signature picture is too large'; end if;
  if me.role in ('courier','rider') then
    if p_code is distinct from j.delivery_code then raise exception 'Incorrect delivery code'; end if;
  elsif p_code is distinct from j.delivery_code then
    v_note := v_note || ' (confirmed by ' || me.role || ' without customer code)';
  end if;
  v_col := case when j.cod_amount > 0 then coalesce(p_collected, j.cod_amount) else null end;
  update public.delivery_jobs set status = 'delivered', delivered_at = now(), proof_name = trim(p_recipient),
      proof_photo_path = p_photo, proof_signature = p_signature, delivered_lat = p_lat, delivered_lng = p_lng,
      collected_amount = v_col where id = p_job;
  update public.orders set status = 'delivered' where id = j.order_id;
  if v_col is not null and v_col > 0 then
    insert into public.payments (order_id, branch_id, method, amount, status, reference, note, created_by)
      values (j.order_id, j.branch_id, 'cash', v_col, 'pending_verification', null,
        'COD collected by courier; verify on remittance' ||
        case when v_col <> j.cod_amount then ' (EXPECTED ' || j.cod_amount || ')' else '' end, me.id);
  end if;
  perform public.log_order_event(j.order_id, 'dispatched', 'delivered', v_note);
end $$;

-- ───────────── grants and realtime ─────────────
revoke execute on function public.report_scope(uuid), public.report_sales_by_period(timestamptz, timestamptz, text, uuid),
  public.report_window_summary(timestamptz, timestamptz, uuid, uuid), public.report_stock_performance(timestamptz, timestamptz, uuid),
  public.report_stock_history(timestamptz, timestamptz, uuid, uuid), public.record_track(uuid, jsonb),
  public.confirm_delivery(uuid, text, text, numeric, text, text, double precision, double precision),
  public.process_offline_sale(jsonb), public.process_return(uuid, jsonb, text, text, text, boolean) from public, anon;
grant execute on function public.report_sales_by_period(timestamptz, timestamptz, text, uuid),
  public.report_window_summary(timestamptz, timestamptz, uuid, uuid), public.report_stock_performance(timestamptz, timestamptz, uuid),
  public.report_stock_history(timestamptz, timestamptz, uuid, uuid), public.record_track(uuid, jsonb),
  public.confirm_delivery(uuid, text, text, numeric, text, text, double precision, double precision),
  public.process_offline_sale(jsonb), public.process_return(uuid, jsonb, text, text, text, boolean) to authenticated;
revoke execute on function public.report_scope(uuid) from authenticated;

do $$
declare t text;
begin
  foreach t in array array['delivery_tracks','service_catalog','work_shifts'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
