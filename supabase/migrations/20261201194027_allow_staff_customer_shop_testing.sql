-- Allow every active staff role to use the customer storefront for end-to-end testing.
-- Staff orders stay in the online-customer queue and are owned by the staff profile that created them.
-- Pharmacy review and payment verification remain unchanged.

create or replace function public.create_customer_test_order(p_order jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me public.profiles;
  v_order uuid := gen_random_uuid();
  v_existing uuid;
  v_client uuid;
  v_branch uuid;
  v_name text;
  v_phone text;
  v_address text;
  v_notes text;
  v_fulfilment text;
  v_fee numeric(12,2) := 0;
  v_subtotal numeric(12,2) := 0;
  v_available integer;
  v_quantity integer;
  v_price numeric(12,2);
  v_requires_rx boolean := false;
  it jsonb;
  d public.drugs;
begin
  me := public.assert_role('admin','pharmacist','cashier','inventory_officer','courier','rider');

  if jsonb_typeof(p_order->'items') is distinct from 'array'
     or jsonb_array_length(p_order->'items') = 0
     or jsonb_array_length(p_order->'items') > 40 then
    raise exception 'Order must contain between 1 and 40 products';
  end if;

  v_client := nullif(p_order->>'client_order_id','')::uuid;
  if v_client is null then raise exception 'Order reference is required'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(me.id::text || ':' || v_client::text, 0));

  select id into v_existing
  from public.orders
  where created_by = me.id and channel = 'online' and client_order_id = v_client
  limit 1;
  if found then return v_existing; end if;

  v_fulfilment := coalesce(p_order->>'fulfilment','delivery');
  if v_fulfilment not in ('delivery','pickup') then raise exception 'Invalid fulfilment'; end if;

  if me.role = 'admin' then
    v_branch := coalesce(nullif(p_order->>'branch_id','')::uuid, me.branch_id);
  else
    v_branch := me.branch_id;
  end if;
  if v_branch is null or not exists (
    select 1 from public.branches where id = v_branch and is_active
  ) then
    select id into v_branch from public.branches
    where is_active order by (code = 'MAIN') desc, created_at limit 1;
  end if;
  if v_branch is null then raise exception 'No active pharmacy branch is available'; end if;

  v_name := coalesce(nullif(trim(p_order->>'customer_name'),''), nullif(trim(me.full_name),''), 'Staff test order');
  v_phone := coalesce(nullif(trim(p_order->>'customer_phone'),''), nullif(trim(me.phone),''));
  v_address := nullif(trim(p_order->>'delivery_address'),'');
  v_notes := nullif(trim(p_order->>'delivery_notes'),'');
  if v_fulfilment = 'delivery' and (v_address is null or v_phone is null) then
    raise exception 'Delivery needs a phone number and address';
  end if;

  if v_fulfilment = 'delivery' then
    select coalesce((value #>> '{}')::numeric,0) into v_fee
    from public.app_settings where key = 'default_delivery_fee';
    v_fee := coalesce(v_fee,0);
  else
    v_fee := 0;
  end if;
  if v_fee < 0 or v_fee > 100000 then raise exception 'Invalid delivery fee'; end if;

  insert into public.orders (
    id, branch_id, customer_id, channel, fulfilment, payment_mode,
    customer_name, customer_phone, delivery_address, delivery_notes,
    delivery_fee, client_order_id, review_status, created_by
  ) values (
    v_order, v_branch, null, 'online', v_fulfilment, 'prepaid',
    v_name, v_phone, v_address, v_notes, v_fee, v_client, 'pending', me.id
  );

  for it in select value from jsonb_array_elements(p_order->'items') loop
    select * into d from public.drugs where id = (it->>'drug_id')::uuid and is_active;
    if not found then raise exception 'Unknown or inactive drug'; end if;

    v_quantity := (it->>'quantity')::integer;
    if v_quantity is null or v_quantity < 1 or v_quantity > 50 then
      raise exception 'Quantity must be between 1 and 50 for %', d.name;
    end if;

    select coalesce(sum(greatest(b.quantity_remaining-b.quantity_reserved,0)),0)::integer
      into v_available
    from public.drug_batches b
    where b.drug_id = d.id and b.branch_id = v_branch and b.expiry_date >= current_date;
    if v_available < v_quantity then
      raise exception 'Insufficient available stock for %', d.name;
    end if;

    v_price := d.selling_price;
    v_subtotal := v_subtotal + v_quantity * v_price;
    v_requires_rx := v_requires_rx or d.requires_prescription;
    insert into public.order_items(order_id,drug_id,quantity,unit_price,line_total)
      values(v_order,d.id,v_quantity,v_price,v_quantity*v_price);
  end loop;

  update public.orders
  set subtotal = v_subtotal,
      total = v_subtotal + v_fee,
      requires_prescription = v_requires_rx
  where id = v_order;

  perform public.log_order_event(v_order,null,'placed','Staff test order submitted from the customer storefront');
  return v_order;
end
$$;

create or replace function public.customer_my_orders() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  me public.profiles;
  result jsonb;
begin
  me := public.assert_role('customer','admin','pharmacist','cashier','inventory_officer','courier','rider');
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',o.id,'order_no',o.order_no,'subtotal',o.subtotal,'delivery_fee',o.delivery_fee,'total',o.total,
    'status',o.status,'review_status',o.review_status,'customer_payment_status',o.customer_payment_status,
    'customer_payment_method',o.customer_payment_method,'customer_payment_reference',o.customer_payment_reference,
    'customer_payment_submitted_at',o.customer_payment_submitted_at,
    'requires_prescription',o.requires_prescription,'created_at',o.created_at,
    'order_items',coalesce((select jsonb_agg(jsonb_build_object('quantity',oi.quantity,'unit_price',oi.unit_price,'line_total',oi.line_total,'drugs',jsonb_build_object('name',d.name))) from public.order_items oi join public.drugs d on d.id=oi.drug_id where oi.order_id=o.id),'[]'::jsonb),
    'delivery_jobs',coalesce((select jsonb_agg(jsonb_build_object('status',j.status,'courier_name',j.courier_name,'assigned_at',j.assigned_at,'delivered_at',j.delivered_at)) from public.delivery_jobs j where j.order_id=o.id),'[]'::jsonb)
  ) order by o.created_at desc),'[]'::jsonb) into result
  from public.orders o
  where o.created_by=me.id and o.channel='online';
  return result;
end
$$;

create or replace function public.customer_cancel_order(p_order uuid, p_reason text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.profiles;
  o public.orders;
  a record;
begin
  me := public.assert_role('customer','admin','pharmacist','cashier','inventory_officer','courier','rider');
  select * into o from public.orders
  where id=p_order and created_by=me.id and channel='online'
  for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status not in ('placed','allocated') then raise exception 'This order can no longer be cancelled online'; end if;
  if o.customer_payment_submitted_at is not null then
    raise exception 'A payment submission is awaiting pharmacy verification. Contact the pharmacy before cancellation';
  end if;
  if exists(select 1 from public.payments where order_id=p_order and status='verified') then
    raise exception 'A paid order must be cancelled by the pharmacy';
  end if;
  if exists(select 1 from public.paystack_transactions where claimed_order=p_order and status='initiated') then
    raise exception 'An active payment session must expire or be reconciled before cancellation';
  end if;
  for a in select * from public.order_allocations where order_id=p_order and state='reserved' for update loop
    update public.drug_batches set quantity_reserved=greatest(0,quantity_reserved-a.quantity) where id=a.batch_id;
    update public.order_allocations set state='released' where id=a.id;
    insert into public.stock_movements(drug_id,batch_id,branch_id,movement_type,quantity,ref_type,ref_id)
      select b.drug_id,b.id,b.branch_id,'release',a.quantity,'order',p_order
      from public.drug_batches b where b.id=a.batch_id;
  end loop;
  update public.orders set status='cancelled',cancel_reason=left(coalesce(p_reason,'Cancelled by customer'),500) where id=p_order;
  perform public.log_order_event(p_order,o.status,'cancelled','Cancelled by customer');
end
$$;

create or replace function public.customer_submit_payment(p_order uuid, p_method text, p_reference text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  me public.profiles;
  o public.orders;
  ref text;
  recent_count int;
  day_count int;
  v_payment uuid;
begin
  me := public.assert_role('customer','admin','pharmacist','cashier','inventory_officer','courier','rider');
  if p_method is null or p_method not in ('bank_transfer','demo') then raise exception 'Unsupported payment method'; end if;
  ref := nullif(trim(coalesce(p_reference,'')),'');
  if p_method='bank_transfer' and (ref is null or length(ref)<4 or length(ref)>120) then
    raise exception 'Enter a valid bank transfer reference (4–120 characters)';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(me.id::text,1));
  select count(*) into recent_count from public.order_events
    where actor=me.id and note like 'CUSTOMER SUBMITTED %' and created_at>now()-interval '10 minutes';
  select count(*) into day_count from public.order_events
    where actor=me.id and note like 'CUSTOMER SUBMITTED %' and created_at>now()-interval '24 hours';
  if recent_count>=5 or day_count>=20 then
    raise exception 'Too many payment submissions. Please wait before trying again';
  end if;

  select * into o from public.orders
    where id=p_order and created_by=me.id and channel='online' for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status<>'allocated' or o.review_status<>'approved' then
    raise exception 'The pharmacy must approve and reserve this order before payment';
  end if;
  if o.customer_payment_status='paid' then raise exception 'This order is already paid'; end if;
  if o.customer_payment_submitted_at is not null then
    raise exception 'A payment submission is already awaiting pharmacy review';
  end if;
  if p_method='demo' and not coalesce(
    (select (value #>> '{}')::boolean from public.app_settings where key='customer_demo_payments_enabled'),true
  ) then raise exception 'Demo payment is currently disabled'; end if;

  insert into public.payments(order_id,branch_id,method,amount,status,reference,note,created_by)
  values(p_order,o.branch_id,case when p_method='bank_transfer' then 'transfer' else 'other' end,o.total,
    'pending_verification',case when p_method='demo' then 'DEMO-NOT-A-REAL-PAYMENT' else ref end,
    case when p_method='demo' then 'DEMO ONLY: no funds were transferred. Verify only in a controlled test.' else 'Customer-reported bank transfer. Verify bank credit before accepting.' end,me.id)
  returning id into v_payment;

  update public.orders set customer_payment_method=p_method,
    customer_payment_reference=case when p_method='demo' then 'DEMO PAYMENT — NOT A REAL PAYMENT' else ref end,
    customer_payment_submitted_at=now(),updated_at=now() where id=p_order;
  insert into public.order_events(order_id,from_status,to_status,note,actor)
  values(p_order,o.status,o.status,
    case when p_method='demo' then 'CUSTOMER SUBMITTED DEMO PAYMENT. NO FUNDS WERE TRANSFERRED. STAFF MUST REVIEW AND CONFIRM.' else 'CUSTOMER SUBMITTED BANK TRANSFER REFERENCE: '||ref||'. VERIFY AGAINST BANK STATEMENT BEFORE CONFIRMING.' end,
    me.id);
  return jsonb_build_object('submitted',true,'method',p_method,'payment_id',v_payment);
end
$$;

create or replace function public.add_prescription(
  p_order uuid,
  p_file_path text,
  p_prescriber text default null,
  p_note text default null,
  p_client_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me public.profiles;
  o public.orders;
  v uuid;
begin
  me := public.assert_role('admin','pharmacist','cashier','customer','inventory_officer','courier','rider');

  select * into o from public.orders
  where id=p_order and created_by=me.id and channel='online'
  for update;
  if found then
    if not o.requires_prescription then raise exception 'This order does not require a prescription'; end if;
    if p_file_path is null
       or split_part(p_file_path,'/',1)<>me.id::text
       or split_part(p_file_path,'/',2)<>p_order::text then
      raise exception 'Invalid report path';
    end if;
  else
    if me.role in ('customer','inventory_officer','courier','rider') then raise exception 'Not allowed'; end if;
    o := public.get_order_for_update(p_order,me);
  end if;

  if p_client_id is not null then
    select id into v from public.prescriptions where client_upload_id=p_client_id;
    if found then return v; end if;
  end if;
  insert into public.prescriptions(order_id,branch_id,file_path,prescriber,note,client_upload_id,created_by)
    values(p_order,o.branch_id,p_file_path,left(p_prescriber,200),left(p_note,1000),p_client_id,me.id)
  returning id into v;
  return v;
end
$$;

revoke execute on function public.create_customer_test_order(jsonb) from public, anon;
grant execute on function public.create_customer_test_order(jsonb) to authenticated;
revoke execute on function public.customer_my_orders() from public, anon;
grant execute on function public.customer_my_orders() to authenticated;
revoke execute on function public.customer_cancel_order(uuid,text) from public, anon;
grant execute on function public.customer_cancel_order(uuid,text) to authenticated;
revoke execute on function public.customer_submit_payment(uuid,text,text) from public, anon;
grant execute on function public.customer_submit_payment(uuid,text,text) to authenticated;
revoke execute on function public.add_prescription(uuid,text,text,text,uuid) from public, anon;
grant execute on function public.add_prescription(uuid,text,text,text,uuid) to authenticated;
