-- Customer checkout methods are written to the existing payment ledger.
create or replace function public.customer_submit_payment(p_order uuid,p_method text,p_reference text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me public.profiles; o public.orders; ref text; recent_count int; day_count int; v_payment uuid;
begin
  me:=public.assert_role('customer');
  if p_method is null or p_method not in ('bank_transfer','demo') then raise exception 'Unsupported payment method'; end if;
  ref:=nullif(trim(coalesce(p_reference,'')),'');
  if p_method='bank_transfer' and (ref is null or length(ref)<4 or length(ref)>120) then raise exception 'Enter a valid bank transfer reference (4–120 characters)'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(me.id::text,1));
  select count(*) into recent_count from public.order_events where actor=me.id and note like 'CUSTOMER SUBMITTED %' and created_at>now()-interval '10 minutes';
  select count(*) into day_count from public.order_events where actor=me.id and note like 'CUSTOMER SUBMITTED %' and created_at>now()-interval '24 hours';
  if recent_count>=5 or day_count>=20 then raise exception 'Too many payment submissions. Please wait before trying again'; end if;
  select * into o from public.orders where id=p_order and created_by=me.id and channel='online' for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status<>'allocated' or o.review_status<>'approved' then raise exception 'The pharmacy must approve and reserve this order before payment'; end if;
  if o.customer_payment_status='paid' then raise exception 'This order is already paid'; end if;
  if o.customer_payment_submitted_at is not null then raise exception 'A payment submission is already awaiting pharmacy review'; end if;
  if p_method='demo' and not coalesce((select (value #>> '{}')::boolean from public.app_settings where key='customer_demo_payments_enabled'),true) then raise exception 'Demo payment is currently disabled'; end if;
  insert into public.payments(order_id,branch_id,method,amount,status,reference,note,created_by)
  values(p_order,o.branch_id,case when p_method='bank_transfer' then 'transfer' else 'other' end,o.total,'pending_verification',
    case when p_method='demo' then 'DEMO-NOT-A-REAL-PAYMENT' else ref end,
    case when p_method='demo' then 'DEMO ONLY: no funds were transferred. Verify only in a controlled test.' else 'Customer-reported bank transfer. Verify bank credit before accepting.' end,me.id)
  returning id into v_payment;
  update public.orders set customer_payment_method=p_method,
    customer_payment_reference=case when p_method='demo' then 'DEMO PAYMENT — NOT A REAL PAYMENT' else ref end,
    customer_payment_submitted_at=now(),updated_at=now() where id=p_order;
  insert into public.order_events(order_id,from_status,to_status,note,actor)
  values(p_order,o.status,o.status,case when p_method='demo' then 'CUSTOMER SUBMITTED DEMO PAYMENT. NO FUNDS WERE TRANSFERRED. STAFF MUST REVIEW AND CONFIRM.' else 'CUSTOMER SUBMITTED BANK TRANSFER REFERENCE: '||ref||'. VERIFY AGAINST BANK STATEMENT BEFORE CONFIRMING.' end,me.id);
  return jsonb_build_object('submitted',true,'method',p_method,'payment_id',v_payment);
end
$$;

create or replace function public.verify_payment(p_payment uuid,p_accept boolean,p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me public.profiles; v_p public.payments; v_o public.orders; v_paid numeric;
begin
  v_me:=public.assert_role('admin','pharmacist','cashier');
  select * into v_p from public.payments where id=p_payment for update;
  if not found then raise exception 'Payment not found'; end if;
  if v_me.role<>'admin' and v_p.branch_id is distinct from v_me.branch_id then raise exception 'Wrong branch' using errcode='42501'; end if;
  if v_p.status<>'pending_verification' then raise exception 'Payment already %',v_p.status; end if;
  if v_p.order_id is not null then
    select * into v_o from public.orders where id=v_p.order_id for update;
    if found and v_o.channel='online' and p_accept then
      select coalesce(sum(amount),0) into v_paid from public.payments where order_id=v_p.order_id and status='verified';
      v_paid:=v_paid+v_p.amount;
      if v_paid<v_o.total then raise exception 'Verified payments (%) are below the order total (%)',v_paid,v_o.total; end if;
    end if;
  end if;
  update public.payments set status=case when p_accept then 'verified' else 'rejected' end,verified_by=v_me.id,verified_at=now(),note=coalesce(p_note,note) where id=p_payment;
  if v_p.sale_id is not null and not p_accept then
    update public.sales set needs_review=true,review_note=trim(coalesce(review_note,'')||' Payment rejected: '||coalesce(v_p.reference,'(no ref)')||'.') where id=v_p.sale_id;
  end if;
  if v_p.order_id is not null and v_o.channel='online' then
    if p_accept then
      update public.orders set customer_payment_status='paid',customer_paid_at=now(),updated_at=now() where id=v_p.order_id;
      insert into public.order_events(order_id,from_status,to_status,note,actor) values(v_p.order_id,v_o.status,v_o.status,'CUSTOMER PAYMENT VERIFIED BY '||v_me.role::text||'.',v_me.id);
    else
      update public.orders set customer_payment_method=null,customer_payment_reference=null,customer_payment_submitted_at=null,updated_at=now() where id=v_p.order_id;
      insert into public.order_events(order_id,from_status,to_status,note,actor) values(v_p.order_id,v_o.status,v_o.status,'CUSTOMER PAYMENT SUBMISSION REJECTED. Customer may submit corrected details.',v_me.id);
    end if;
  end if;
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
  update public.payments set status='rejected',verified_by=me.id,verified_at=now(),note=left(coalesce(nullif(trim(p_note),''),'Payment submission rejected by pharmacy'),300)
    where order_id=p_order and status='pending_verification' and created_by=o.created_by;
  update public.orders set customer_payment_method=null,customer_payment_reference=null,customer_payment_submitted_at=null,updated_at=now() where id=p_order;
  insert into public.order_events(order_id,from_status,to_status,note,actor) values(p_order,o.status,o.status,'CUSTOMER PAYMENT SUBMISSION REJECTED: '||left(coalesce(nullif(trim(p_note),''),'Please check the payment details and submit again.'),300),me.id);
end
$$;
