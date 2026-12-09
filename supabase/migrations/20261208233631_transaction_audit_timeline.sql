create or replace function public.admin_transaction_timeline(p_order uuid)
returns table(
  event_at timestamptz,
  event_source text,
  actor_id uuid,
  actor_name text,
  event_action text,
  reference text,
  details jsonb
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
begin
  perform public.assert_staff_permission('history');

  return query
  with target as (
    select o.* from public.orders o where o.id=p_order
  ),
  events as (
    select t.created_at as event_at,'orders'::text as event_source,t.created_by as actor_id,
      'Order placed'::text as event_action,t.order_no as reference,
      jsonb_build_object('status',t.status,'total',t.total,'channel',t.channel,
        'fulfilment',t.fulfilment,'payment_mode',t.payment_mode,'customer',t.customer_name) as details
    from target t

    union all
    select e.created_at,'order_events',e.actor,'Order status: '||coalesce(e.from_status,'—')||' → '||e.to_status,
      (select order_no from target),jsonb_build_object('from_status',e.from_status,'to_status',e.to_status,'note',e.note)
    from public.order_events e where e.order_id=p_order

    union all
    select p.created_at,'payments',p.created_by,'Payment recorded: '||p.method,
      coalesce(p.receipt_no,p.reference,p.id::text),
      jsonb_build_object('amount',p.amount,'status',p.status,'reference',p.reference,'note',p.note)
    from public.payments p where p.order_id=p_order

    union all
    select p.verified_at,'payments',p.verified_by,'Payment verified',
      coalesce(p.receipt_no,p.reference,p.id::text),
      jsonb_build_object('amount',p.amount,'method',p.method,'status',p.status,'reference',p.reference)
    from public.payments p where p.order_id=p_order and p.verified_at is not null

    union all
    select x.created_at,'paystack_transactions',x.initiated_by,'Paystack checkout initiated',
      x.reference,jsonb_build_object('amount',x.amount,'currency',x.currency,'status',x.status,'purpose',x.purpose)
    from public.paystack_transactions x where x.order_id=p_order

    union all
    select x.verified_at,'paystack_transactions',x.initiated_by,'Paystack independently verified',
      x.reference,jsonb_build_object('amount',x.amount,'currency',x.currency,'status',x.status,'channel',x.channel,'gateway_response',x.gateway_response)
    from public.paystack_transactions x where x.order_id=p_order and x.verified_at is not null

    union all
    select d.assigned_at,'delivery_jobs',d.created_by,'Delivery assigned',
      d.id::text,jsonb_build_object('assigned_to',d.assigned_to,'courier_name',d.courier_name,'provider',d.provider,'status',d.status)
    from public.delivery_jobs d where d.order_id=p_order and d.assigned_at is not null

    union all
    select d.delivered_at,'delivery_jobs',d.assigned_to,'Delivery outcome: '||d.status,
      d.id::text,jsonb_build_object('status',d.status,'recipient',d.proof_name,'failure_reason',d.failure_reason,
        'collected_amount',d.collected_amount,'delivered_lat',d.delivered_lat,'delivered_lng',d.delivered_lng)
    from public.delivery_jobs d where d.order_id=p_order and d.delivered_at is not null

    union all
    select c.earned_at,'courier_commissions',c.payee_user_id,'Courier commission earned',
      c.delivery_job_id::text,jsonb_build_object('payee',c.payee_name,'role',c.payee_role,'rate',c.commission_rate,
        'base',c.commission_base,'commission',c.commission_amount,'status',c.status)
    from public.courier_commissions c where c.order_id=p_order

    union all
    select c.approved_at,'courier_commissions',c.approved_by,'Courier commission approved',
      c.delivery_job_id::text,jsonb_build_object('payee',c.payee_name,'commission',c.commission_amount,'status',c.status)
    from public.courier_commissions c where c.order_id=p_order and c.approved_at is not null

    union all
    select c.paid_at,'courier_commissions',c.paid_by,'Courier commission paid',
      c.payout_id::text,jsonb_build_object('payee',c.payee_name,'commission',c.commission_amount,'status',c.status)
    from public.courier_commissions c where c.order_id=p_order and c.paid_at is not null

    union all
    select r.created_at,'delivery_reviews',r.customer_id,'Customer rated delivery',
      r.delivery_job_id::text,jsonb_build_object('rating',r.rating,'comment',r.comment,'courier_id',r.courier_id)
    from public.delivery_reviews r where r.order_id=p_order

    union all
    select a.created_at,'audit_log',a.actor,coalesce(a.action,'Staff action'),
      a.record_id,jsonb_build_object('table_name',a.table_name,'old_data',a.old_data,'new_data',a.new_data)
    from public.audit_log a
    where a.record_id=p_order::text
      or a.old_data->>'order_id'=p_order::text
      or a.new_data->>'order_id'=p_order::text
      or a.old_data->>'related_order_id'=p_order::text
      or a.new_data->>'related_order_id'=p_order::text
  )
  select e.event_at,e.event_source,e.actor_id,
    coalesce(nullif(trim(p.full_name),''),p.email,'System / customer'),
    e.event_action,e.reference,e.details
  from events e
  left join public.profiles p on p.id=e.actor_id
  where e.event_at is not null
  order by e.event_at asc,e.event_source asc;
end
$function$;

revoke all on function public.admin_transaction_timeline(uuid) from public,anon;
grant execute on function public.admin_transaction_timeline(uuid) to authenticated;