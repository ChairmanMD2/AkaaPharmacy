-- AKAA PHARMACY customer completion: safe customer data and auditable refund payouts.

create table if not exists public.customer_addresses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  label text not null default 'Home' check (length(trim(label)) between 1 and 40),
  recipient_name text not null check (length(trim(recipient_name)) between 2 and 100),
  phone text not null check (length(trim(phone)) between 7 and 24),
  address text not null check (length(trim(address)) between 5 and 500),
  city text,
  delivery_notes text,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists customer_addresses_user_idx on public.customer_addresses(user_id, is_default desc, updated_at desc);
alter table public.customer_addresses enable row level security;
revoke all on public.customer_addresses from public, anon;
grant select, insert, update, delete on public.customer_addresses to authenticated;
drop policy if exists customer_addresses_own_select on public.customer_addresses;
drop policy if exists customer_addresses_own_insert on public.customer_addresses;
drop policy if exists customer_addresses_own_update on public.customer_addresses;
drop policy if exists customer_addresses_own_delete on public.customer_addresses;
create policy customer_addresses_own_select on public.customer_addresses for select to authenticated using (user_id = (select auth.uid()));
create policy customer_addresses_own_insert on public.customer_addresses for insert to authenticated with check (user_id = (select auth.uid()));
create policy customer_addresses_own_update on public.customer_addresses for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy customer_addresses_own_delete on public.customer_addresses for delete to authenticated using (user_id = (select auth.uid()));

create table if not exists public.customer_saved_items (
  user_id uuid not null references public.profiles(id) on delete cascade,
  drug_id uuid not null references public.drugs(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key(user_id, drug_id)
);
alter table public.customer_saved_items enable row level security;
revoke all on public.customer_saved_items from public, anon;
grant select, insert, delete on public.customer_saved_items to authenticated;
drop policy if exists customer_saved_items_own_select on public.customer_saved_items;
drop policy if exists customer_saved_items_own_insert on public.customer_saved_items;
drop policy if exists customer_saved_items_own_delete on public.customer_saved_items;
create policy customer_saved_items_own_select on public.customer_saved_items for select to authenticated using (user_id = (select auth.uid()));
create policy customer_saved_items_own_insert on public.customer_saved_items for insert to authenticated with check (user_id = (select auth.uid()));
create policy customer_saved_items_own_delete on public.customer_saved_items for delete to authenticated using (user_id = (select auth.uid()));

create table if not exists public.customer_refunds (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete restrict,
  customer_id uuid not null references public.profiles(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  status text not null default 'pending' check (status in ('pending','approved','processing','paid','failed')),
  payout_method text check (payout_method in ('bank_transfer','cash','store_credit')),
  payout_reference text,
  payout_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  approved_at timestamptz,
  paid_at timestamptz,
  approved_by uuid references public.profiles(id),
  paid_by uuid references public.profiles(id)
);
create index if not exists customer_refunds_customer_idx on public.customer_refunds(customer_id, created_at desc);
create index if not exists customer_refunds_status_idx on public.customer_refunds(status, created_at);
alter table public.customer_refunds enable row level security;
revoke all on public.customer_refunds from public, anon, authenticated;

-- Create customer-visible refund records for existing orders already flagged for refund.
insert into public.customer_refunds(order_id, customer_id, amount)
select o.id, o.created_by, coalesce(sum(p.amount),0)
from public.orders o
left join public.payments p on p.order_id=o.id and p.status='verified'
where o.refund_due is true and o.channel='online' and o.created_by is not null
 group by o.id, o.created_by, o.total
having coalesce(sum(p.amount),0)>0
on conflict(order_id) do nothing;

-- Keep refund ledger creation tied to the existing failed-delivery return workflow.
create or replace function public.order_return(p_order uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare me public.profiles; o public.orders; a record; refund_amount numeric(12,2);
begin
  me := public.assert_role('admin','pharmacist','inventory_officer');
  o := public.get_order_for_update(p_order, me);
  if o.status <> 'failed_delivery' then raise exception 'Order is %, expected failed_delivery', o.status; end if;
  for a in select oa.*, oi.drug_id from public.order_allocations oa join public.order_items oi on oi.id = oa.order_item_id
           where oa.order_id = p_order and oa.state = 'issued' loop
    update public.drug_batches set quantity_remaining = quantity_remaining + a.quantity where id = a.batch_id;
    update public.order_allocations set state = 'returned' where id = a.id;
    insert into public.stock_movements (drug_id, batch_id, branch_id, movement_type, quantity, ref_type, ref_id, note)
      values (a.drug_id, a.batch_id, o.branch_id, 'return', a.quantity, 'order', p_order, p_note);
  end loop;
  update public.sales set status = 'voided', voided_by = me.id, voided_at = now(), void_reason = 'Delivery failed; goods returned'
    where order_id = p_order and status = 'completed';
  update public.delivery_jobs set status = 'returned' where order_id = p_order and status = 'failed';
  update public.orders set status = 'returned',
    refund_due = exists (select 1 from public.payments where order_id = p_order and status = 'verified')
    where id = p_order;
  select coalesce(sum(amount),0) into refund_amount from public.payments where order_id=p_order and status='verified';
  if refund_amount > 0 and o.channel='online' and o.created_by is not null then
    insert into public.customer_refunds(order_id,customer_id,amount)
    values(p_order,o.created_by,refund_amount)
    on conflict(order_id) do nothing;
  end if;
  perform public.log_order_event(p_order, 'failed_delivery', 'returned', p_note);
end $function$;

create or replace function public.customer_my_refunds()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare me public.profiles; result jsonb;
begin
  me := public.assert_role('customer','admin','pharmacist','cashier','inventory_officer','courier','rider');
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',r.id,'order_id',r.order_id,'order_no',o.order_no,'amount',r.amount,'status',r.status,
    'payout_method',r.payout_method,'payout_reference',r.payout_reference,'payout_note',r.payout_note,
    'created_at',r.created_at,'updated_at',r.updated_at,'approved_at',r.approved_at,'paid_at',r.paid_at
  ) order by r.created_at desc),'[]'::jsonb)
  into result
  from public.customer_refunds r join public.orders o on o.id=r.order_id
  where r.customer_id=me.id and o.created_by=me.id and o.channel='online';
  return result;
end
$function$;

create or replace function public.customer_refund_queue()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare me public.profiles; result jsonb;
begin
  me := public.assert_role('admin','pharmacist');
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',r.id,'order_id',r.order_id,'order_no',o.order_no,'customer_name',o.customer_name,
    'customer_phone',o.customer_phone,'amount',r.amount,'status',r.status,'payout_method',r.payout_method,
    'payout_reference',r.payout_reference,'payout_note',r.payout_note,'created_at',r.created_at
  ) order by r.created_at),'[]'::jsonb)
  into result
  from public.customer_refunds r join public.orders o on o.id=r.order_id
  where o.channel='online' and r.status <> 'paid';
  return result;
end
$function$;

create or replace function public.customer_update_refund(
  p_refund uuid,
  p_status text,
  p_method text default null,
  p_reference text default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare me public.profiles; r public.customer_refunds; ref text; method_value text;
begin
  me := public.assert_role('admin','pharmacist');
  if p_status not in ('approved','processing','paid','failed') then raise exception 'Invalid refund status'; end if;
  method_value := nullif(trim(coalesce(p_method,'')),'');
  ref := nullif(trim(coalesce(p_reference,'')),'');
  select * into r from public.customer_refunds where id=p_refund for update;
  if not found then raise exception 'Refund record not found'; end if;
  if r.status='paid' then raise exception 'This refund has already been settled'; end if;
  if p_status='approved' and r.status not in ('pending','failed') then raise exception 'Only pending or failed refunds can be approved'; end if;
  if p_status='processing' and r.status not in ('approved','processing') then raise exception 'Approve the refund before processing it'; end if;
  if p_status='paid' and r.status not in ('approved','processing') then raise exception 'Approve and process the refund before marking it paid'; end if;
  if p_status='failed' and r.status not in ('pending','approved','processing') then raise exception 'This refund cannot be marked failed'; end if;
  if method_value is not null and method_value not in ('bank_transfer','cash','store_credit') then raise exception 'Unsupported payout method'; end if;
  if p_status in ('processing','paid') and coalesce(method_value,r.payout_method) is null then raise exception 'Select a payout method'; end if;
  if p_status='paid' and coalesce(method_value,r.payout_method)='bank_transfer' and (ref is null or length(ref)<4 or length(ref)>120) then
    raise exception 'Enter the completed bank transfer reference before settling this refund';
  end if;
  update public.customer_refunds set
    status=p_status,
    payout_method=coalesce(method_value,payout_method),
    payout_reference=coalesce(ref,payout_reference),
    payout_note=left(nullif(trim(coalesce(p_note,'')),''),500),
    approved_at=case when p_status='approved' and approved_at is null then now() else approved_at end,
    approved_by=case when p_status='approved' then me.id else approved_by end,
    paid_at=case when p_status='paid' then now() else paid_at end,
    paid_by=case when p_status='paid' then me.id else paid_by end,
    updated_at=now()
  where id=p_refund;
  if p_status='paid' then update public.orders set refund_due=false,updated_at=now() where id=r.order_id; end if;
  insert into public.order_events(order_id,from_status,to_status,note,actor)
  select r.order_id,o.status,o.status,'CUSTOMER REFUND STATUS: '||upper(p_status)||coalesce(' · '||left(p_note,300),''),me.id
  from public.orders o where o.id=r.order_id;
  return jsonb_build_object('updated',true,'refund_id',p_refund,'status',p_status);
end
$function$;

revoke all on function public.customer_my_refunds() from public, anon;
revoke all on function public.customer_refund_queue() from public, anon;
revoke all on function public.customer_update_refund(uuid,text,text,text,text) from public, anon;
grant execute on function public.customer_my_refunds() to authenticated;
grant execute on function public.customer_refund_queue() to authenticated;
grant execute on function public.customer_update_refund(uuid,text,text,text,text) to authenticated;
