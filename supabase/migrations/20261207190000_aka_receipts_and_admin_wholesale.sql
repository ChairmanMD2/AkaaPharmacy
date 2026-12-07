-- Unified AKAA PHARMACY receipts and administrator-only wholesale pricing.
-- Receipt sequence is global across sales and orders, while the date prefix uses
-- the transaction's Africa/Lagos calendar date. Existing historical IDs are preserved.

create sequence if not exists public.aka_receipt_seq start with 1 increment by 1;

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
  return 'AP/' || to_char(v_local, 'DD/MM/YY') || '/' || lpad(v_serial::text, 5, '0');
end
$function$;

revoke all on function public.issue_aka_receipt_no(timestamptz) from public, anon, authenticated;

create or replace function public.assign_aka_transaction_receipt()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_at timestamptz;
  v_parent_receipt text;
begin
  if tg_table_name = 'orders' then
    v_at := coalesce(new.created_at, now());
    new.order_no := public.issue_aka_receipt_no(v_at);
    return new;
  end if;

  if tg_table_name = 'sales' then
    if new.order_id is not null then
      select o.order_no into v_parent_receipt
      from public.orders o where o.id = new.order_id;
    end if;
    if v_parent_receipt is not null then
      new.receipt_no := v_parent_receipt;
    else
      v_at := coalesce(new.sold_at, now());
      new.receipt_no := public.issue_aka_receipt_no(v_at);
    end if;
    return new;
  end if;

  if tg_table_name = 'payments' then
    if new.sale_id is not null then
      select s.receipt_no into v_parent_receipt
      from public.sales s where s.id = new.sale_id;
    end if;
    if v_parent_receipt is null and new.order_id is not null then
      select o.order_no into v_parent_receipt
      from public.orders o where o.id = new.order_id;
    end if;
    new.receipt_no := v_parent_receipt;
    return new;
  end if;

  return new;
end
$function$;

revoke all on function public.assign_aka_transaction_receipt() from public, anon, authenticated;

drop trigger if exists assign_aka_order_receipt on public.orders;
create trigger assign_aka_order_receipt
before insert on public.orders
for each row execute function public.assign_aka_transaction_receipt();

drop trigger if exists assign_aka_sale_receipt on public.sales;
create trigger assign_aka_sale_receipt
before insert on public.sales
for each row execute function public.assign_aka_transaction_receipt();

alter table public.payments add column if not exists receipt_no text;

drop trigger if exists assign_aka_payment_receipt on public.payments;
create trigger assign_aka_payment_receipt
before insert on public.payments
for each row execute function public.assign_aka_transaction_receipt();

-- Attach the parent transaction receipt to all existing payment records without
-- rewriting historic sale or order receipt numbers.
update public.payments p
set receipt_no = s.receipt_no
from public.sales s
where p.sale_id = s.id
  and p.receipt_no is distinct from s.receipt_no;

update public.payments p
set receipt_no = o.order_no
from public.orders o
where p.order_id = o.id
  and p.receipt_no is distinct from o.order_no;

-- Record transaction creation as well as later changes in the append-only audit log.
drop trigger if exists audit_orders_insert on public.orders;
create trigger audit_orders_insert after insert on public.orders
for each row execute function public.audit_row();

drop trigger if exists audit_sales_insert on public.sales;
create trigger audit_sales_insert after insert on public.sales
for each row execute function public.audit_row();

drop trigger if exists audit_payments_insert on public.payments;
create trigger audit_payments_insert after insert on public.payments
for each row execute function public.audit_row();

create index if not exists payments_receipt_no_idx on public.payments (receipt_no)
where receipt_no is not null;

-- Remove the legacy paper-book receipt prompt for every installed staff client.
update public.app_settings
set value = 'false'::jsonb, updated_at = now(), updated_by = null
where key = 'require_receipt_ref';

-- Wholesale and acquisition cost are not part of a normal staff catalogue.
-- Rebuild column-level privileges so neither can be read or written directly.
do $function$
declare
  v_cols text;
begin
  revoke select on public.drugs from authenticated;
  select string_agg(format('%I', column_name), ', ' order by ordinal_position)
    into v_cols
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'drugs'
    and column_name not in ('cost_price', 'wholesale_price');
  if v_cols is not null then
    execute format('grant select (%s) on public.drugs to authenticated', v_cols);
  end if;

  revoke insert, update on public.drugs from authenticated;
  select string_agg(format('%I', column_name), ', ' order by ordinal_position)
    into v_cols
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'drugs'
    and column_name not in ('cost_price', 'wholesale_price', 'id', 'created_by', 'created_at', 'updated_at', 'import_metadata');
  if v_cols is not null then
    execute format('grant insert (%s) on public.drugs to authenticated', v_cols);
    execute format('grant update (%s) on public.drugs to authenticated', v_cols);
  end if;
end
$function$;

-- The previous cost-price RPC was available to pharmacists and inventory officers.
-- Keep its contract, but confine the returned purchase costs to administrators.
create or replace function public.get_drug_costs()
returns table(drug_id uuid, cost_price numeric)
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  perform public.assert_role('admin');
  return query select d.id, d.cost_price from public.drugs d order by d.name;
end
$function$;
revoke all on function public.get_drug_costs() from public, anon, authenticated;
grant execute on function public.get_drug_costs() to authenticated;

create or replace function public.admin_wholesale_catalog()
returns table(
  drug_id uuid,
  name text,
  category text,
  unit_type text,
  wholesale_price numeric,
  cost_price numeric,
  total_stock bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  perform public.assert_role('admin');
  return query
  select d.id, d.name, d.category, d.unit_type, d.wholesale_price, d.cost_price,
         coalesce(sum(greatest(b.quantity_remaining, 0)), 0)::bigint
  from public.drugs d
  left join public.drug_batches b on b.drug_id = d.id
  group by d.id, d.name, d.category, d.unit_type, d.wholesale_price, d.cost_price
  order by d.name;
end
$function$;
revoke all on function public.admin_wholesale_catalog() from public, anon, authenticated;
grant execute on function public.admin_wholesale_catalog() to authenticated;

create or replace function public.admin_set_wholesale_prices(
  p_drug uuid,
  p_wholesale numeric,
  p_cost numeric
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
begin
  me := public.assert_role('admin');
  if p_wholesale is not null and p_wholesale < 0 then
    raise exception 'Wholesale price cannot be negative';
  end if;
  if p_cost is null or p_cost < 0 then
    raise exception 'Enter a valid purchase cost';
  end if;

  update public.drugs
  set wholesale_price = p_wholesale, cost_price = p_cost, updated_at = now()
  where id = p_drug;

  if not found then raise exception 'Product not found'; end if;

  insert into public.audit_log(actor, action, table_name, record_id, new_data)
  values (
    me.id, 'set_wholesale_prices', 'drugs', p_drug::text,
    jsonb_build_object('wholesale_price', p_wholesale, 'cost_price', p_cost)
  );
end
$function$;
revoke all on function public.admin_set_wholesale_prices(uuid,numeric,numeric) from public, anon, authenticated;
grant execute on function public.admin_set_wholesale_prices(uuid,numeric,numeric) to authenticated;

comment on column public.payments.receipt_no is
  'AKAA PHARMACY transaction receipt (AP/DD/MM/YY/NNNNN), inherited from its sale or order.';
comment on function public.admin_wholesale_catalog() is
  'Administrator-only wholesale/cost catalogue. Never expose to normal staff or customer clients.';
