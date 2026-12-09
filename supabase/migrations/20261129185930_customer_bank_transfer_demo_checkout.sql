-- Customer checkout methods while Paystack credentials are not yet configured.
alter table public.orders
  add column if not exists customer_payment_method text,
  add column if not exists customer_payment_reference text,
  add column if not exists customer_payment_submitted_at timestamptz;

insert into public.app_settings(key,value) values
 ('bank_name','""'::jsonb),('bank_account_name','""'::jsonb),('bank_account_number','""'::jsonb),
 ('customer_demo_payments_enabled','true'::jsonb)
on conflict (key) do nothing;

create or replace function public.customer_payment_info()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'business_name',coalesce((select value #>> '{}' from public.app_settings where key='business_name'),'AkaaPharmacy'),
    'bank_name',coalesce((select value #>> '{}' from public.app_settings where key='bank_name'),''),
    'bank_account_name',coalesce((select value #>> '{}' from public.app_settings where key='bank_account_name'),''),
    'bank_account_number',coalesce((select value #>> '{}' from public.app_settings where key='bank_account_number'),''),
    'demo_enabled',coalesce((select (value #>> '{}')::boolean from public.app_settings where key='customer_demo_payments_enabled'),true)
  )
$$;

create or replace function public.customer_submit_payment(p_order uuid,p_method text,p_reference text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me public.profiles; o public.orders; ref text;
begin
  me:=public.assert_role('customer');
  if p_method not in ('bank_transfer','demo') then raise exception 'Unsupported payment method'; end if;
  ref:=nullif(trim(coalesce(p_reference,'')),'');
  if p_method='bank_transfer' and (ref is null or length(ref)<4 or length(ref)>120) then
    raise exception 'Enter a valid bank transfer reference (4–120 characters)';
  end if;
  select * into o from public.orders where id=p_order and created_by=me.id and channel='online' for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status<>'allocated' or o.review_status<>'approved' then raise exception 'The pharmacy must approve and reserve this order before payment'; end if;
  if o.customer_payment_status='paid' then raise exception 'This order is already paid'; end if;
  if o.customer_payment_submitted_at is not null then raise exception 'A payment submission is already awaiting pharmacy review'; end if;
  if p_method='demo' and not coalesce((select (value #>> '{}')::boolean from public.app_settings where key='customer_demo_payments_enabled'),true) then
    raise exception 'Demo payment is currently disabled';
  end if;
  update public.orders set customer_payment_method=p_method,
    customer_payment_reference=case when p_method='demo' then 'DEMO PAYMENT — NOT A REAL PAYMENT' else ref end,
    customer_payment_submitted_at=now(),updated_at=now() where id=p_order;
  insert into public.order_events(order_id,from_status,to_status,note,actor)
  values(p_order,o.status,o.status,
    case when p_method='demo' then 'CUSTOMER SUBMITTED DEMO PAYMENT. NO FUNDS WERE TRANSFERRED. STAFF MUST REVIEW AND CONFIRM.' else 'CUSTOMER SUBMITTED BANK TRANSFER REFERENCE: '||ref||'. VERIFY AGAINST BANK STATEMENT BEFORE CONFIRMING.' end,
    me.id);
  return jsonb_build_object('submitted',true,'method',p_method);
end
$$;

create or replace function public.customer_my_orders()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles; result jsonb;
begin
  me:=public.assert_role('customer');
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',o.id,'order_no',o.order_no,'subtotal',o.subtotal,'delivery_fee',o.delivery_fee,'total',o.total,
    'status',o.status,'review_status',o.review_status,'customer_payment_status',o.customer_payment_status,
    'customer_payment_method',o.customer_payment_method,'customer_payment_reference',o.customer_payment_reference,
    'customer_payment_submitted_at',o.customer_payment_submitted_at,
    'requires_prescription',o.requires_prescription,'created_at',o.created_at,
    'order_items',coalesce((select jsonb_agg(jsonb_build_object('quantity',oi.quantity,'unit_price',oi.unit_price,'line_total',oi.line_total,'drugs',jsonb_build_object('name',d.name))) from public.order_items oi join public.drugs d on d.id=oi.drug_id where oi.order_id=o.id),'[]'::jsonb),
    'delivery_jobs',coalesce((select jsonb_agg(jsonb_build_object('status',j.status,'courier_name',j.courier_name,'assigned_at',j.assigned_at,'delivered_at',j.delivered_at)) from public.delivery_jobs j where j.order_id=o.id),'[]'::jsonb)
  ) order by o.created_at desc),'[]'::jsonb) into result
  from public.orders o where o.created_by=me.id and o.channel='online';
  return result;
end
$$;

create or replace function public.customer_reject_payment_submission(p_order uuid,p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare me public.profiles; o public.orders;
begin
  me:=public.assert_role('admin','cashier');
  select * into o from public.orders where id=p_order and channel='online' for update;
  if not found then raise exception 'Customer order not found'; end if;
  if o.customer_payment_status='paid' then raise exception 'A confirmed payment cannot be rejected here'; end if;
  if o.customer_payment_submitted_at is null then raise exception 'No pending customer payment submission'; end if;
  update public.orders set customer_payment_method=null,customer_payment_reference=null,
    customer_payment_submitted_at=null,updated_at=now() where id=p_order;
  insert into public.order_events(order_id,from_status,to_status,note,actor)
  values(p_order,o.status,o.status,'CUSTOMER PAYMENT SUBMISSION REJECTED: '||left(coalesce(nullif(trim(p_note),''),'Please check the payment details and submit again.'),300),me.id);
end
$$;

create or replace function public.customer_cancel_order(p_order uuid,p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare me public.profiles; o public.orders; a record;
begin
  me:=public.assert_role('customer');
  select * into o from public.orders where id=p_order and created_by=me.id and channel='online' for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status not in ('placed','allocated') then raise exception 'This order can no longer be cancelled online'; end if;
  if o.customer_payment_submitted_at is not null then raise exception 'A payment submission is awaiting pharmacy verification. Contact the pharmacy before cancellation'; end if;
  if exists(select 1 from public.payments where order_id=p_order and status='verified') then raise exception 'A paid order must be cancelled by the pharmacy'; end if;
  if exists(select 1 from public.paystack_transactions where claimed_order=p_order and status='initiated') then raise exception 'An active payment session must expire or be reconciled before cancellation'; end if;
  for a in select * from public.order_allocations where order_id=p_order and state='reserved' for update loop
    update public.drug_batches set quantity_reserved=greatest(0,quantity_reserved-a.quantity) where id=a.batch_id;
    update public.order_allocations set state='released' where id=a.id;
    insert into public.stock_movements(drug_id,batch_id,branch_id,movement_type,quantity,ref_type,ref_id)
      select b.drug_id,b.id,b.branch_id,'release',a.quantity,'order',p_order from public.drug_batches b where b.id=a.batch_id;
  end loop;
  update public.orders set status='cancelled',cancel_reason=left(coalesce(p_reason,'Cancelled by customer'),500) where id=p_order;
  perform public.log_order_event(p_order,o.status,'cancelled','Cancelled by customer');
end
$$;

revoke all on function public.customer_payment_info() from public,anon;
revoke all on function public.customer_submit_payment(uuid,text,text) from public,anon;
revoke all on function public.customer_my_orders() from public,anon;
revoke all on function public.customer_reject_payment_submission(uuid,text) from public,anon;
grant execute on function public.customer_payment_info() to authenticated;
grant execute on function public.customer_submit_payment(uuid,text,text) to authenticated;
grant execute on function public.customer_my_orders() to authenticated;
grant execute on function public.customer_reject_payment_submission(uuid,text) to authenticated;
