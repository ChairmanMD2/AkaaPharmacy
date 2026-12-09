-- Customer app revamp support (additive; safe for the currently deployed storefront).
-- 1) customer_shop_config(): non-secret shop settings a customer needs before ordering (delivery fee, pickup).
-- 2) customer_my_delivery_code(): lets a customer see the 6-digit code to give the rider.
--    Until now the code was hidden from customers (column not granted, no RPC), so the handover could not work.
-- 3) customer_my_orders(): same output as before plus fulfilment, address, cancel reason, drug ids (for reorder),
--    the customer's own delivery rating and the delivery job id.

create or replace function public.customer_shop_config()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare me public.profiles;
begin
  me := public.assert_role('customer','admin','pharmacist','cashier','inventory_officer','courier','rider');
  return jsonb_build_object(
    'delivery_fee', coalesce((select (value #>> '{}')::numeric from public.app_settings where key = 'default_delivery_fee'), 0),
    'pickup_enabled', true,
    'max_line_quantity', 50,
    'max_lines', 40
  );
end $$;

create or replace function public.customer_my_delivery_code(p_order uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare me public.profiles; j public.delivery_jobs;
begin
  me := public.assert_role('customer','admin','pharmacist','cashier','inventory_officer','courier','rider');
  if not exists (select 1 from public.orders o where o.id = p_order and o.created_by = me.id and o.channel = 'online') then
    raise exception 'Order not found';
  end if;
  select * into j from public.delivery_jobs
   where order_id = p_order and status in ('assigned','picked_up','in_transit')
   order by assigned_at desc nulls last limit 1;
  if not found then return null; end if;
  return jsonb_build_object('code', j.delivery_code, 'locked_until', j.code_locked_until);
end $$;

revoke all on function public.customer_shop_config() from public, anon;
revoke all on function public.customer_my_delivery_code(uuid) from public, anon;
grant execute on function public.customer_shop_config() to authenticated;
grant execute on function public.customer_my_delivery_code(uuid) to authenticated;

create or replace function public.customer_my_orders()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  me public.profiles;
  result jsonb;
begin
  me := public.assert_role('customer','admin','pharmacist','cashier','inventory_officer','courier','rider');

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', o.id,
    'order_no', o.order_no,
    'fulfilment', o.fulfilment,
    'delivery_address', o.delivery_address,
    'delivery_notes', o.delivery_notes,
    'cancel_reason', o.cancel_reason,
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
    'my_rating', (select r.rating from public.delivery_reviews r where r.order_id = o.id and r.customer_id = me.id limit 1),

    'order_items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'drug_id', oi.drug_id,
        'quantity', oi.quantity,
        'unit_price', oi.unit_price,
        'line_total', oi.line_total,
        'drugs', jsonb_build_object('name', d.name)
      ) order by oi.id)
      from public.order_items oi join public.drugs d on d.id = oi.drug_id
      where oi.order_id = o.id
    ), '[]'::jsonb),

    'timeline', coalesce((
      select jsonb_agg(jsonb_build_object(
        'from_status', e.from_status,
        'to_status', e.to_status,
        'created_at', e.created_at,
        'label', case
          when e.note = 'Report received; forwarded for pharmacist review' then 'Prescription sent for pharmacist review'
          when e.note like 'CUSTOMER SUBMITTED BANK TRANSFER REFERENCE:%' then 'Bank transfer details submitted'
          when e.note like 'CUSTOMER PAYMENT SUBMISSION REJECTED:%' then 'Payment details need attention'
          when e.note like 'CUSTOMER SUBMITTED DEMO PAYMENT%' then 'Staff test payment submitted (not a real payment)'
          when e.to_status = 'placed' then 'Order received'
          when e.to_status = 'payment_confirmed' then 'Payment confirmed'
          when e.to_status = 'pharmacist_approved' then 'Prescription approved'
          when e.to_status = 'allocated' then 'Items reserved'
          when e.to_status = 'packed' then 'Order packed'
          when e.to_status = 'dispatched' then 'Order sent out for delivery'
          when e.to_status = 'delivered' then case when o.fulfilment = 'pickup' then 'Order collected' else 'Order delivered' end
          when e.to_status = 'failed_delivery' then 'Delivery issue recorded'
          when e.to_status = 'cancelled' then 'Order cancelled'
          when e.to_status = 'returned' then 'Order returned'
          else 'Order updated' end
      ) order by e.created_at, e.id)
      from public.order_events e
      where e.order_id = o.id
        and (e.from_status is distinct from e.to_status
             or e.note = 'Report received; forwarded for pharmacist review'
             or e.note like 'CUSTOMER SUBMITTED %'
             or e.note like 'CUSTOMER PAYMENT SUBMISSION REJECTED:%')
    ), '[]'::jsonb),

    'payment_history', coalesce((
      select jsonb_agg(jsonb_build_object(
        'method', p.method, 'amount', p.amount, 'status', p.status,
        'reference', case when p.method = 'other' and p.reference = 'DEMO-NOT-A-REAL-PAYMENT' then null else p.reference end,
        'created_at', p.created_at, 'verified_at', p.verified_at
      ) order by p.created_at desc)
      from public.payments p where p.order_id = o.id
    ), '[]'::jsonb),

    'delivery_jobs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', j.id,
        'status', j.status,
        'courier_name', j.courier_name,
        'courier_phone', case when j.status in ('assigned','picked_up','in_transit') then
            (select nullif(trim(p.phone),'') from public.profiles p where p.id = j.assigned_to) else null end,
        'assigned_at', j.assigned_at,
        'picked_up_at', j.picked_up_at,
        'delivered_at', j.delivered_at,
        'last_location', case when j.status in ('picked_up','in_transit') then (
            select jsonb_build_object('lat', t.lat, 'lng', t.lng, 'recorded_at', t.recorded_at)
            from public.delivery_tracks t where t.job_id = j.id order by t.recorded_at desc limit 1) else null end
      ) order by j.assigned_at desc nulls last)
      from public.delivery_jobs j where j.order_id = o.id
    ), '[]'::jsonb)
  ) order by o.created_at desc), '[]'::jsonb)
  into result
  from public.orders o
  where o.created_by = me.id and o.channel = 'online';

  return result;
end $$;

revoke all on function public.customer_my_orders() from public, anon;
grant execute on function public.customer_my_orders() to authenticated;
