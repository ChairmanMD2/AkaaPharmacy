-- Customer storefront: isolated customer reads, idempotent orders, pharmacist gate and Paystack settlement.
alter table public.orders add column if not exists client_order_id uuid;
alter table public.orders add column if not exists review_status text;
alter table public.orders add column if not exists reviewed_by uuid references public.profiles(id);
alter table public.orders add column if not exists reviewed_at timestamptz;
alter table public.orders add column if not exists review_note text;
alter table public.orders add column if not exists customer_payment_status text not null default 'unpaid';
alter table public.orders add column if not exists customer_paid_at timestamptz;
create unique index if not exists orders_customer_client_id_uq on public.orders(customer_id,client_order_id) where client_order_id is not null;
create unique index if not exists customers_user_id_uq on public.customers(user_id) where user_id is not null;
alter table public.prescriptions add column if not exists client_upload_id uuid;
create unique index if not exists prescriptions_client_upload_uq on public.prescriptions(client_upload_id) where client_upload_id is not null;

create or replace function public.customer_catalog()
returns table(id uuid,name text,generic_name text,category text,unit_type text,selling_price numeric,requires_prescription boolean,available integer)
language sql stable security definer set search_path = '' as $$
  select d.id,d.name,d.generic_name,d.category,d.unit_type,d.selling_price,d.requires_prescription,
    coalesce(sum(greatest(b.quantity_remaining-b.quantity_reserved,0)),0)::integer
  from public.drugs d
  left join public.drug_batches b on b.drug_id=d.id and b.branch_id=(select id from public.branches where is_active order by (code='MAIN') desc,created_at limit 1) and b.expiry_date>=current_date
  where d.is_active group by d.id,d.name,d.generic_name,d.category,d.unit_type,d.selling_price,d.requires_prescription
  having coalesce(sum(greatest(b.quantity_remaining-b.quantity_reserved,0)),0)>0 order by d.category nulls last,d.name
$$;
revoke all on function public.customer_catalog() from public,anon;
grant execute on function public.customer_catalog() to authenticated;

create or replace function public.create_order(p_order jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me public.profiles; v_id uuid:=gen_random_uuid(); v_branch uuid; v_customer uuid;
  it jsonb; d public.drugs; q int; sub numeric(12,2):=0; rx boolean:=false;
  fee numeric(12,2); ful text; mode text; v_client uuid; v_name text; v_phone text;
begin
  me:=public.assert_role('admin','pharmacist','cashier','customer');
  if jsonb_typeof(p_order->'items') is distinct from 'array' or jsonb_array_length(p_order->'items')=0 or jsonb_array_length(p_order->'items')>40 then
    raise exception 'Order must contain between 1 and 40 products';
  end if;
  ful:=coalesce(p_order->>'fulfilment','delivery');
  if ful not in ('delivery','pickup') then raise exception 'Invalid fulfilment'; end if;
  if me.role='customer' then
    v_client:=nullif(p_order->>'client_order_id','')::uuid;
    if v_client is null then raise exception 'Order reference is required'; end if;
    select id into v_customer from public.customers where user_id=me.id;
    if v_customer is null then
      insert into public.customers(full_name,phone,email,user_id) values(me.full_name,me.phone,me.email,me.id) returning id into v_customer;
    end if;
    select id into v_branch from public.branches where is_active order by (code='MAIN') desc,created_at limit 1;
    if v_branch is null then raise exception 'No active pharmacy branch'; end if;
    v_name:=me.full_name; v_phone:=coalesce(nullif(trim(p_order->>'customer_phone'),''),me.phone);
    mode:='prepaid';
    select coalesce((value #>> '{}')::numeric,0) into fee from public.app_settings where key='default_delivery_fee';
    fee:=case when ful='delivery' then coalesce(fee,0) else 0 end;
    if ful='delivery' and (coalesce(trim(p_order->>'delivery_address'),'')='' or coalesce(v_phone,'')='') then raise exception 'Delivery needs a phone number and address'; end if;
    select id into v_id from public.orders where customer_id=v_customer and client_order_id=v_client;
    if found then return v_id; end if;
  else
    v_branch:=coalesce(nullif(p_order->>'branch_id','')::uuid,me.branch_id);
    if me.role<>'admin' and v_branch is distinct from me.branch_id then raise exception 'Wrong branch' using errcode='42501'; end if;
    mode:=coalesce(p_order->>'payment_mode','prepaid');
    if mode not in ('prepaid','cod') then raise exception 'Invalid payment mode'; end if;
    v_name:=trim(p_order->>'customer_name'); v_phone:=nullif(trim(p_order->>'customer_phone'),'');
    fee:=case when ful='delivery' then coalesce((p_order->>'delivery_fee')::numeric,0) else 0 end;
    if coalesce(v_name,'')='' then raise exception 'Customer name is required'; end if;
    if ful='delivery' and (coalesce(trim(p_order->>'delivery_address'),'')='' or coalesce(v_phone,'')='') then raise exception 'Delivery needs a phone number and address'; end if;
    v_customer:=nullif(p_order->>'customer_id','')::uuid;
  end if;
  if fee<0 or fee>100000 then raise exception 'Invalid delivery fee'; end if;
  insert into public.orders(id,branch_id,customer_id,channel,fulfilment,payment_mode,customer_name,customer_phone,
    delivery_address,delivery_notes,delivery_fee,client_order_id,review_status)
  values(v_id,v_branch,v_customer,case when me.role='customer' then 'online' else coalesce(p_order->>'channel','phone') end,
    ful,mode,v_name,v_phone,nullif(trim(p_order->>'delivery_address'),''),nullif(trim(p_order->>'delivery_notes'),''),
    fee,v_client,case when me.role='customer' then 'pending' else null end)
  on conflict (customer_id,client_order_id) where client_order_id is not null do nothing returning id into v_id;
  if v_id is null then select id into v_id from public.orders where customer_id=v_customer and client_order_id=v_client; return v_id; end if;
  for it in select value from jsonb_array_elements(p_order->'items') loop
    select * into d from public.drugs where id=(it->>'drug_id')::uuid and is_active;
    if not found then raise exception 'Unknown or inactive drug'; end if;
    q:=(it->>'quantity')::int;
    if q is null or q<1 or q>50 then raise exception 'Quantity must be between 1 and 50 for %',d.name; end if;
    if me.role='customer' and coalesce((select sum(b.quantity_remaining-b.quantity_reserved) from public.drug_batches b where b.drug_id=d.id and b.branch_id=v_branch and b.expiry_date>=current_date),0)<q then
      raise exception 'Insufficient available stock for %',d.name;
    end if;
    insert into public.order_items(order_id,drug_id,quantity,unit_price,line_total) values(v_id,d.id,q,d.selling_price,q*d.selling_price);
    sub:=sub+q*d.selling_price; rx:=rx or d.requires_prescription;
  end loop;
  update public.orders set subtotal=sub,total=sub+fee,requires_prescription=rx where id=v_id;
  perform public.log_order_event(v_id,null,'placed',case when me.role='customer' then 'Customer order submitted' else 'Order created' end);
  return v_id;
end $$;
revoke all on function public.create_order(jsonb) from public,anon;
grant execute on function public.create_order(jsonb) to authenticated;

create or replace function public.customer_order_review(p_order uuid,p_action text,p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare me public.profiles; o public.orders;
begin
  me:=public.assert_role('admin','pharmacist','cashier');
  o:=public.get_order_for_update(p_order,me);
  if o.channel<>'online' or o.status<>'placed' then raise exception 'This is not an awaiting customer order'; end if;
  if p_action not in ('accept','forward','approve_rx','reject') then raise exception 'Invalid review action'; end if;
  if p_action in ('approve_rx','accept') and me.role not in ('admin','pharmacist') then raise exception 'Only a pharmacist or administrator may approve and reserve a customer order'; end if;
  if p_action='approve_rx' and not o.requires_prescription then raise exception 'This order does not require a prescription'; end if;
  if p_action='accept' and o.requires_prescription then raise exception 'Prescription orders must be clinically reviewed by a pharmacist'; end if;
  if p_action='forward' and (not o.requires_prescription or me.role not in ('admin','pharmacist','cashier')) then raise exception 'This order cannot be forwarded'; end if;
  if p_action='approve_rx' and not exists(select 1 from public.prescriptions where order_id=p_order and status='submitted') then raise exception 'A submitted medical report is required before approval'; end if;
  if p_action='reject' and o.requires_prescription and me.role not in ('admin','pharmacist') then raise exception 'Only a pharmacist or administrator may reject a prescription'; end if;
  if p_action='reject' then
    update public.orders set review_status='rejected',reviewed_by=me.id,reviewed_at=now(),review_note=left(coalesce(p_note,'Order rejected'),500),status='cancelled',cancel_reason=left(coalesce(p_note,'Order rejected'),500) where id=p_order;
    update public.prescriptions set status='rejected',verified_by=me.id,verified_at=now() where order_id=p_order and status='submitted';
    perform public.log_order_event(p_order,'placed','cancelled',coalesce(p_note,'Customer order rejected'));
  elsif p_action='forward' then
    update public.orders set review_status='needs_pharmacist',reviewed_by=me.id,reviewed_at=now(),review_note=left(coalesce(p_note,'Forwarded for pharmacist review'),500) where id=p_order;
    perform public.log_order_event(p_order,'placed','placed','Report received; forwarded for pharmacist review');
  elsif p_action='approve_rx' then
    update public.prescriptions set status='verified',verified_by=me.id,verified_at=now() where order_id=p_order and status='submitted';
    update public.orders set review_status='approved',reviewed_by=me.id,reviewed_at=now(),review_note=left(p_note,500),status='pharmacist_approved' where id=p_order;
    perform public.order_allocate(p_order);
  else
    update public.orders set review_status='approved',reviewed_by=me.id,reviewed_at=now(),review_note=left(p_note,500),status='payment_confirmed' where id=p_order;
    perform public.order_allocate(p_order);
  end if;
end $$;
revoke all on function public.customer_order_review(uuid,text,text) from public,anon;
grant execute on function public.customer_order_review(uuid,text,text) to authenticated;

drop function if exists public.add_prescription(uuid,text,text,text);
create or replace function public.add_prescription(p_order uuid,p_file_path text,p_prescriber text default null,p_note text default null,p_client_id uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare me public.profiles; o public.orders; v uuid;
begin
  me:=public.assert_role('admin','pharmacist','cashier','customer');
  if me.role='customer' then
    select * into o from public.orders where id=p_order and created_by=me.id for update;
    if not found or o.channel<>'online' or not o.requires_prescription then raise exception 'Not allowed'; end if;
  else
    o:=public.get_order_for_update(p_order,me);
  end if;
    if split_part(p_file_path,'/',1)<>me.id::text or split_part(p_file_path,'/',2)<>p_order::text then raise exception 'Invalid report path'; end if;
  end if;
  if p_client_id is not null then select id into v from public.prescriptions where client_upload_id=p_client_id; if found then return v; end if; end if;
  insert into public.prescriptions(order_id,branch_id,file_path,prescriber,note,client_upload_id,created_by)
    values(p_order,o.branch_id,p_file_path,left(p_prescriber,200),left(p_note,1000),p_client_id,me.id) returning id into v;
  return v;
end $$;
revoke all on function public.add_prescription(uuid,text,text,text,uuid) from public,anon;
grant execute on function public.add_prescription(uuid,text,text,text,uuid) to authenticated;


create or replace function public.claim_customer_paystack_order(p_order uuid,p_reference text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.orders; tx public.paystack_transactions; v_payment uuid;
begin
  select * into o from public.orders where id=p_order for update;
  if not found or o.channel<>'online' or o.status<>'allocated' or o.review_status<>'approved' then raise exception 'Order is not approved for payment'; end if;
  select * into tx from public.paystack_transactions where reference=p_reference for update;
  if not found or tx.status<>'success' or tx.purpose<>'order' or tx.claimed_order is distinct from p_order or tx.claimed_sale is not null then raise exception 'Payment is not confirmed for this order'; end if;
  if tx.amount<>o.total or tx.currency<>'NGN' then raise exception 'Payment amount does not match the approved order'; end if;
  select id into v_payment from public.payments where reference=p_reference;
  if v_payment is not null then return jsonb_build_object('ok',true,'duplicate',true); end if;
  insert into public.payments(order_id,branch_id,method,amount,status,reference,note,created_by,verified_at)
    values(p_order,o.branch_id,'paystack',tx.amount,'verified',p_reference,'Customer Paystack payment verified by gateway',tx.initiated_by,now()) returning id into v_payment;
  update public.orders set status='allocated',customer_payment_status='paid',customer_paid_at=now() where id=p_order;
  perform public.log_order_event(p_order,'placed',case when o.requires_prescription then 'pharmacist_approved' else 'payment_confirmed' end,'Customer Paystack payment verified');
  return jsonb_build_object('ok',true,'payment_id',v_payment);
end $$;
revoke all on function public.claim_customer_paystack_order(uuid,text) from public,anon,authenticated;
grant execute on function public.claim_customer_paystack_order(uuid,text) to service_role;


create or replace function public.customer_my_orders()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles; result jsonb;
begin
  me:=public.assert_role('customer');
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',o.id,'order_no',o.order_no,'subtotal',o.subtotal,'delivery_fee',o.delivery_fee,'total',o.total,
    'status',o.status,'review_status',o.review_status,'customer_payment_status',o.customer_payment_status,
    'requires_prescription',o.requires_prescription,'created_at',o.created_at,
    'order_items',coalesce((select jsonb_agg(jsonb_build_object('quantity',oi.quantity,'unit_price',oi.unit_price,'line_total',oi.line_total,'drugs',jsonb_build_object('name',d.name))) from public.order_items oi join public.drugs d on d.id=oi.drug_id where oi.order_id=o.id),'[]'::jsonb),
    'delivery_jobs',coalesce((select jsonb_agg(jsonb_build_object('status',j.status,'courier_name',j.courier_name,'assigned_at',j.assigned_at,'delivered_at',j.delivered_at)) from public.delivery_jobs j where j.order_id=o.id),'[]'::jsonb)
  ) order by o.created_at desc),'[]'::jsonb) into result
  from public.orders o where o.created_by=me.id and o.channel='online';
  return result;
end $$;
revoke all on function public.customer_my_orders() from public,anon;
grant execute on function public.customer_my_orders() to authenticated;

create policy orders_customer_read on public.orders for select to authenticated using (created_by=(select auth.uid()) and channel='online');
create policy order_items_customer_read on public.order_items for select to authenticated using (exists(select 1 from public.orders o where o.id=order_items.order_id and o.created_by=(select auth.uid()) and o.channel='online'));
create policy order_events_customer_read on public.order_events for select to authenticated using (exists(select 1 from public.orders o where o.id=order_events.order_id and o.created_by=(select auth.uid()) and o.channel='online'));
create policy prescriptions_customer_read on public.prescriptions for select to authenticated using (created_by=(select auth.uid()) and exists(select 1 from public.orders o where o.id=prescriptions.order_id and o.created_by=(select auth.uid())));
create policy delivery_jobs_customer_read on public.delivery_jobs for select to authenticated using (exists(select 1 from public.orders o where o.id=delivery_jobs.order_id and o.created_by=(select auth.uid()) and o.channel='online'));
create policy customers_customer_read on public.customers for select to authenticated using (user_id=(select auth.uid()));
grant select on public.orders,public.order_items,public.order_events,public.prescriptions,public.customers to authenticated;

create policy storage_customer_rx_upload on storage.objects for insert to authenticated
  with check (bucket_id='prescriptions' and (storage.foldername(name))[1]=(select auth.uid())::text);

do $$ declare t text; begin
  foreach t in array array['order_events','prescriptions'] loop
    if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I',t);
    end if;
  end loop;
end $$;

-- Customer cancellation is allowed only before payment and delivery. Release FEFO reservations atomically.
create or replace function public.customer_cancel_order(p_order uuid,p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare me public.profiles; o public.orders; a record;
begin
  me:=public.assert_role('customer');
  select * into o from public.orders where id=p_order and created_by=me.id and channel='online' for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status not in ('placed','allocated') then raise exception 'This order can no longer be cancelled online'; end if;
  if exists(select 1 from public.payments where order_id=p_order and status='verified') then raise exception 'A paid order must be cancelled by the pharmacy'; end if;
  for a in select * from public.order_allocations where order_id=p_order and state='reserved' for update loop
    update public.drug_batches set quantity_reserved=greatest(0,quantity_reserved-a.quantity) where id=a.batch_id;
    update public.order_allocations set state='released' where id=a.id;
    insert into public.stock_movements(drug_id,batch_id,branch_id,movement_type,quantity,ref_type,ref_id)
      select b.drug_id,b.id,b.branch_id,'release',a.quantity,'order',p_order from public.drug_batches b where b.id=a.batch_id;
  end loop;
  update public.orders set status='cancelled',cancel_reason=left(coalesce(p_reason,'Cancelled by customer'),500) where id=p_order;
  perform public.log_order_event(p_order,o.status,'cancelled','Cancelled by customer');
end $$;
revoke all on function public.customer_cancel_order(uuid,text) from public,anon;
grant execute on function public.customer_cancel_order(uuid,text) to authenticated;

-- A reserved customer order must be paid before packing or dispatch (except COD).
create or replace function public.order_pack(p_order uuid,p_note text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare me public.profiles; o public.orders; v_paid numeric;
begin
  me:=public.assert_role('admin','pharmacist','inventory_officer');
  o:=public.get_order_for_update(p_order,me);
  if o.status<>'allocated' then raise exception 'Order is %, expected allocated',o.status; end if;
  if o.channel='online' and o.payment_mode='prepaid' then
    select coalesce(sum(amount),0) into v_paid from public.payments where order_id=p_order and status='verified';
    if v_paid<o.total then raise exception 'Customer payment is not confirmed yet'; end if;
  end if;
  update public.orders set status='packed' where id=p_order;
  perform public.log_order_event(p_order,'allocated','packed',p_note);
end $$;
revoke all on function public.order_pack(uuid,text) from public,anon;
grant execute on function public.order_pack(uuid,text) to authenticated;
