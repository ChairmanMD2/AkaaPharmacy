-- Customer storefront improvements:
-- 1) expose only product in-stock state, never exact stock counts or batch details;
-- 2) return customer-owned order/payment progress and only the customer's own active courier location;
-- 3) restrict prescription approval to a pharmacist or administrator;
-- 4) keep demo payments out of customer accounts.

-- Keep the previous RPC contract temporarily compatible with already-open
-- storefront sessions, but reduce its quantity field to a boolean-like 0/1.
create or replace function public.customer_catalog()
returns table (
  id uuid,
  name text,
  generic_name text,
  category text,
  unit_type text,
  selling_price numeric,
  requires_prescription boolean,
  available integer
)
language sql
stable
security definer
set search_path = ''
as $function$
  select
    d.id,
    d.name,
    d.generic_name,
    d.category,
    d.unit_type,
    d.selling_price,
    d.requires_prescription,
    case when exists (
      select 1
      from public.drug_batches b
      where b.drug_id = d.id
        and b.branch_id = (
          select br.id
          from public.branches br
          where br.is_active
          order by (br.code = 'MAIN') desc, br.created_at
          limit 1
        )
        and b.expiry_date >= current_date
        and greatest(b.quantity_remaining - b.quantity_reserved, 0) > 0
    ) then 1 else 0 end::integer as available
  from public.drugs d
  where d.is_active
  order by d.category nulls last, d.name
$function$;

revoke all on function public.customer_catalog() from public, anon;
grant execute on function public.customer_catalog() to authenticated;

-- New customer-facing contract: expose a boolean, never exact inventory counts.
create or replace function public.customer_public_catalog()
returns table (
  id uuid,
  name text,
  generic_name text,
  category text,
  unit_type text,
  selling_price numeric,
  requires_prescription boolean,
  in_stock boolean,
  nafdac_number text
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
begin
  me := public.assert_role('customer','admin','pharmacist','cashier','inventory_officer','courier','rider');
  return query
  select
    d.id,
    d.name,
    d.generic_name,
    d.category,
    d.unit_type,
    d.selling_price,
    d.requires_prescription,
    exists (
      select 1
      from public.drug_batches b
      where b.drug_id = d.id
        and b.branch_id = (
          select br.id
          from public.branches br
          where br.is_active
          order by (br.code = 'MAIN') desc, br.created_at
          limit 1
        )
        and b.expiry_date >= current_date
        and greatest(b.quantity_remaining - b.quantity_reserved, 0) > 0
    ) as in_stock,
    d.nafdac_number
  from public.drugs d
  where d.is_active
  order by d.category nulls last, d.name;
end
$function$;

revoke all on function public.customer_public_catalog() from public, anon;
grant execute on function public.customer_public_catalog() to authenticated;

create or replace function public.customer_my_orders()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  result jsonb;
begin
  me := public.assert_role('customer','admin','pharmacist','cashier','inventory_officer','courier','rider');

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', o.id,
        'order_no', o.order_no,
        'subtotal', o.subtotal,
        'delivery_fee', o.delivery_fee,
        'total', o.total,
        'status', o.status,
        'review_status', o.review_status,
        'customer_payment_status', o.customer_payment_status,
        'customer_payment_method', o.customer_payment_method,
        'customer_payment_reference', o.customer_payment_reference,
        'customer_payment_submitted_at', o.customer_payment_submitted_at,
        'requires_prescription', o.requires_prescription,
        'refund_due', o.refund_due,
        'created_at', o.created_at,

        'order_items', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'quantity', oi.quantity,
              'unit_price', oi.unit_price,
              'line_total', oi.line_total,
              'drugs', jsonb_build_object('name', d.name)
            )
            order by oi.id
          )
          from public.order_items oi
          join public.drugs d on d.id = oi.drug_id
          where oi.order_id = o.id
        ), '[]'::jsonb),

        'timeline', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'from_status', e.from_status,
              'to_status', e.to_status,
              'created_at', e.created_at,
              'label', case
                when e.note = 'Report received; forwarded for pharmacist review'
                  then 'Prescription sent for pharmacist review'
                when e.note like 'CUSTOMER SUBMITTED BANK TRANSFER REFERENCE:%'
                  then 'Bank transfer details submitted'
                when e.note like 'CUSTOMER PAYMENT SUBMISSION REJECTED:%'
                  then 'Payment details need attention'
                when e.note like 'CUSTOMER SUBMITTED DEMO PAYMENT%'
                  then 'Staff test payment submitted (not a real payment)'
                when e.to_status = 'placed' then 'Order received'
                when e.to_status = 'payment_confirmed' then 'Payment confirmed'
                when e.to_status = 'pharmacist_approved' then 'Prescription approved'
                when e.to_status = 'allocated' then 'Items reserved'
                when e.to_status = 'packed' then 'Order packed'
                when e.to_status = 'dispatched' then 'Order sent out for delivery'
                when e.to_status = 'delivered' then 'Order delivered'
                when e.to_status = 'failed_delivery' then 'Delivery issue recorded'
                when e.to_status = 'cancelled' then 'Order cancelled'
                when e.to_status = 'returned' then 'Order returned'
                else 'Order updated'
              end
            )
            order by e.created_at, e.id
          )
          from public.order_events e
          where e.order_id = o.id
            and (
              e.from_status is distinct from e.to_status
              or e.note = 'Report received; forwarded for pharmacist review'
              or e.note like 'CUSTOMER SUBMITTED %'
              or e.note like 'CUSTOMER PAYMENT SUBMISSION REJECTED:%'
            )
        ), '[]'::jsonb),

        'payment_history', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'method', p.method,
              'amount', p.amount,
              'status', p.status,
              'reference', case
                when p.method = 'other' and p.reference = 'DEMO-NOT-A-REAL-PAYMENT' then null
                else p.reference
              end,
              'created_at', p.created_at,
              'verified_at', p.verified_at
            )
            order by p.created_at desc
          )
          from public.payments p
          where p.order_id = o.id
        ), '[]'::jsonb),

        'delivery_jobs', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'status', j.status,
              'courier_name', j.courier_name,
              'assigned_at', j.assigned_at,
              'picked_up_at', j.picked_up_at,
              'delivered_at', j.delivered_at,
              'last_location', case
                when j.status in ('picked_up','in_transit') then (
                  select jsonb_build_object(
                    'lat', t.lat,
                    'lng', t.lng,
                    'recorded_at', t.recorded_at
                  )
                  from public.delivery_tracks t
                  where t.job_id = j.id
                  order by t.recorded_at desc
                  limit 1
                )
                else null
              end
            )
            order by j.assigned_at desc nulls last
          )
          from public.delivery_jobs j
          where j.order_id = o.id
        ), '[]'::jsonb)
      )
      order by o.created_at desc
    ),
    '[]'::jsonb
  )
  into result
  from public.orders o
  where o.created_by = me.id
    and o.channel = 'online';

  return result;
end
$function$;


create or replace function public.customer_order_review(
  p_order uuid,
  p_action text,
  p_note text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  o public.orders;
begin
  me := public.assert_role('admin','pharmacist','cashier');
  o := public.get_order_for_update(p_order,me);

  if o.channel <> 'online' or o.status <> 'placed' then
    raise exception 'This is not an awaiting customer order';
  end if;

  if p_action not in ('accept','forward','approve_rx','reject') then
    raise exception 'Invalid review action';
  end if;

  if p_action = 'approve_rx' and me.role not in ('admin','pharmacist') then
    raise exception 'Only a pharmacist or administrator may approve a prescription';
  end if;

  if p_action = 'approve_rx' and not o.requires_prescription then
    raise exception 'This order does not require a prescription';
  end if;

  if p_action = 'accept' and o.requires_prescription then
    raise exception 'Prescription orders must be clinically reviewed by a pharmacist';
  end if;

  if p_action = 'forward' and (not o.requires_prescription or me.role not in ('admin','pharmacist','cashier')) then
    raise exception 'This order cannot be forwarded';
  end if;

  if p_action = 'approve_rx' and not exists(
    select 1 from public.prescriptions
    where order_id = p_order and status = 'submitted'
  ) then
    raise exception 'A submitted medical report is required before approval';
  end if;

  if p_action = 'reject' and o.requires_prescription and me.role not in ('admin','pharmacist') then
    raise exception 'Only a pharmacist or administrator may reject a prescription';
  end if;

  if p_action = 'reject' then
    update public.orders
    set review_status = 'rejected',
        reviewed_by = me.id,
        reviewed_at = now(),
        review_note = left(coalesce(p_note,'Order rejected'),500),
        status = 'cancelled',
        cancel_reason = left(coalesce(p_note,'Order rejected'),500)
    where id = p_order;

    update public.prescriptions
    set status = 'rejected', verified_by = me.id, verified_at = now()
    where order_id = p_order and status = 'submitted';

    perform public.log_order_event(p_order,'placed','cancelled',coalesce(p_note,'Customer order rejected'));

  elsif p_action = 'forward' then
    update public.orders
    set review_status = 'needs_pharmacist',
        reviewed_by = me.id,
        reviewed_at = now(),
        review_note = left(coalesce(p_note,'Forwarded for pharmacist review'),500)
    where id = p_order;

    perform public.log_order_event(p_order,'placed','placed','Report received; forwarded for pharmacist review');

  elsif p_action = 'approve_rx' then
    update public.prescriptions
    set status = 'verified', verified_by = me.id, verified_at = now()
    where order_id = p_order and status = 'submitted';

    update public.orders
    set review_status = 'approved',
        reviewed_by = me.id,
        reviewed_at = now(),
        review_note = left(p_note,500),
        status = 'pharmacist_approved'
    where id = p_order;

    perform public.order_allocate(p_order);

  else
    update public.orders
    set review_status = 'approved',
        reviewed_by = me.id,
        reviewed_at = now(),
        review_note = left(p_note,500),
        status = 'payment_confirmed'
    where id = p_order;

    perform public.order_allocate(p_order);
  end if;
end
$function$;


create or replace function public.customer_submit_payment(
  p_order uuid,
  p_method text,
  p_reference text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  o public.orders;
  ref text;
  recent_count int;
  day_count int;
  v_payment uuid;
begin
  me := public.assert_role('customer','admin','pharmacist','cashier','inventory_officer','courier','rider');

  if p_method is null or p_method not in ('bank_transfer','demo') then
    raise exception 'Unsupported payment method';
  end if;

  if p_method = 'demo' and me.role = 'customer' then
    raise exception 'Demo payment is only available in staff testing mode';
  end if;

  ref := nullif(trim(coalesce(p_reference,'')),'');
  if p_method = 'bank_transfer' and (ref is null or length(ref) < 4 or length(ref) > 120) then
    raise exception 'Enter a valid bank transfer reference (4–120 characters)';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(me.id::text,1));

  select count(*) into recent_count
  from public.order_events
  where actor = me.id
    and note like 'CUSTOMER SUBMITTED %'
    and created_at > now() - interval '10 minutes';

  select count(*) into day_count
  from public.order_events
  where actor = me.id
    and note like 'CUSTOMER SUBMITTED %'
    and created_at > now() - interval '24 hours';

  if recent_count >= 5 or day_count >= 20 then
    raise exception 'Too many payment submissions. Please wait before trying again';
  end if;

  select * into o
  from public.orders
  where id = p_order and created_by = me.id and channel = 'online'
  for update;

  if not found then raise exception 'Order not found'; end if;
  if o.status <> 'allocated' or o.review_status <> 'approved' then
    raise exception 'The pharmacy must approve and reserve this order before payment';
  end if;
  if o.customer_payment_status = 'paid' then raise exception 'This order is already paid'; end if;
  if o.customer_payment_submitted_at is not null then
    raise exception 'A payment submission is already awaiting pharmacy review';
  end if;

  if p_method = 'demo' and not coalesce(
    (select (value #>> '{}')::boolean from public.app_settings where key = 'customer_demo_payments_enabled'),
    true
  ) then
    raise exception 'Demo payment is currently disabled';
  end if;

  insert into public.payments(
    order_id,branch_id,method,amount,status,reference,note,created_by
  )
  values (
    p_order,
    o.branch_id,
    case when p_method = 'bank_transfer' then 'transfer' else 'other' end,
    o.total,
    'pending_verification',
    case when p_method = 'demo' then 'DEMO-NOT-A-REAL-PAYMENT' else ref end,
    case when p_method = 'demo'
      then 'DEMO ONLY: no funds were transferred. Verify only in a controlled test.'
      else 'Customer-reported bank transfer. Verify bank credit before accepting.'
    end,
    me.id
  )
  returning id into v_payment;

  update public.orders
  set customer_payment_method = p_method,
      customer_payment_reference = case when p_method = 'demo' then 'DEMO PAYMENT — NOT A REAL PAYMENT' else ref end,
      customer_payment_submitted_at = now(),
      updated_at = now()
  where id = p_order;

  insert into public.order_events(order_id,from_status,to_status,note,actor)
  values(
    p_order,
    o.status,
    o.status,
    case when p_method = 'demo'
      then 'CUSTOMER SUBMITTED DEMO PAYMENT. NO FUNDS WERE TRANSFERRED. STAFF MUST REVIEW AND CONFIRM.'
      else 'CUSTOMER SUBMITTED BANK TRANSFER REFERENCE: ' || ref || '. VERIFY AGAINST BANK STATEMENT BEFORE CONFIRMING.'
    end,
    me.id
  );

  return jsonb_build_object('submitted',true,'method',p_method,'payment_id',v_payment);
end
$function$;
