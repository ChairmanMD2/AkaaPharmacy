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
  where o.channel='online' and r.status <> 'paid'
    and (me.role='admin' or o.branch_id=me.branch_id);
  return result;
end
$function$;

create or replace function public.customer_update_refund(
  p_refund uuid, p_status text, p_method text default null, p_reference text default null, p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare me public.profiles; r public.customer_refunds; o public.orders; ref text; method_value text;
begin
  me := public.assert_role('admin','pharmacist');
  if p_status not in ('approved','processing','paid','failed') then raise exception 'Invalid refund status'; end if;
  method_value := nullif(trim(coalesce(p_method,'')),'');
  ref := nullif(trim(coalesce(p_reference,'')),'');
  select * into r from public.customer_refunds where id=p_refund for update;
  if not found then raise exception 'Refund record not found'; end if;
  select * into o from public.orders where id=r.order_id;
  if not found or o.channel <> 'online' then raise exception 'Online customer refund not found'; end if;
  if me.role <> 'admin' and o.branch_id is distinct from me.branch_id then
    raise exception 'You cannot manage refunds for another branch' using errcode='42501';
  end if;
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
  update public.customer_refunds set status=p_status, payout_method=coalesce(method_value,payout_method),
    payout_reference=coalesce(ref,payout_reference), payout_note=left(nullif(trim(coalesce(p_note,'')),''),500),
    approved_at=case when p_status='approved' and approved_at is null then now() else approved_at end,
    approved_by=case when p_status='approved' then me.id else approved_by end,
    paid_at=case when p_status='paid' then now() else paid_at end,
    paid_by=case when p_status='paid' then me.id else paid_by end, updated_at=now()
  where id=p_refund;
  if p_status='paid' then update public.orders set refund_due=false,updated_at=now() where id=r.order_id; end if;
  insert into public.order_events(order_id,from_status,to_status,note,actor)
  values(r.order_id,o.status,o.status,'CUSTOMER REFUND STATUS: '||upper(p_status)||coalesce(' · '||left(p_note,300),''),me.id);
  return jsonb_build_object('updated',true,'refund_id',p_refund,'status',p_status);
end
$function$;

revoke all on function public.customer_refund_queue() from public, anon;
revoke all on function public.customer_update_refund(uuid,text,text,text,text) from public, anon;
grant execute on function public.customer_refund_queue() to authenticated;
grant execute on function public.customer_update_refund(uuid,text,text,text,text) to authenticated;
