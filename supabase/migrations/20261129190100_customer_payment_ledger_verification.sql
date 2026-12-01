-- Customer checkout methods are written to the existing payment ledger.
create or replace function public.customer_submit_payment(p_order uuid,p_method text,p_reference text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me public.profiles; o public.orders; ref text; recent_count int; day_count int; v_payment uuid;
begin
  me:=public.assert_role('customer');
  if p_method is null or p_method not in ('bank_transfer','demo') then raise exception 'Unsupported payment method'; end if;
  ref:=nullif(trim(coalesce(p_reference,'')),'');
  if p_method='bank_transfer' and (ref is null or length(ref)<4 or length(ref)>120) then raise exception 'Enter a valid bank transfer reference (4â€“120 characters)'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(me.id::text,1));
  select count(*) into recent_count from public.order_events where actor=me.id and note like 'CUSTOMER SUBMITTED %' and created_at>now()-interval '10 minutes';
  select count(*) into day_count from public.order_events where actor=me.id and note like 'CUSTOMER SUBMITTED %' and created_at>now()-interval '24 hours';
  if recent_count>=5 or day_count>=20 then raise exception 'Too many payment submissions. Please wait before trying again'; end if;
  select * into o from public.orders where id=p_order and created_by=me.id and channel='online' for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status<>'allocated' or o.¶»§q«^