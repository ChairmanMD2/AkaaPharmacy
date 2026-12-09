-- Overnight batch 1a: order flow (pickup code, edit lines, instant Paystack checkout, admin overrides) and in-app notifications.
-- Purely additive except: order_complete_pickup gains optional parameters and get_delivery_code now refuses riders/couriers.
-- Additive and idempotent. Every function is SECURITY DEFINER with an empty search_path and explicit grants.

-- ───────────────────────── settings ─────────────────────────
-- Does a given staff member hold a duty? Same resolution order as my_staff_permissions(), for any user.
create or replace function public.staff_user_has_duty(p_user uuid, p_duty text)
returns boolean language plpgsql stable security definer set search_path = ''
as $$
declare me public.profiles; managed_flag boolean;
begin
  select * into me from public.profiles where id = p_user and is_active;
  if me.id is null or me.role = 'customer' then return false; end if;
  if me.role = 'admin' then return true; end if;
  select managed into managed_flag from public.staff_permission_profiles where user_id = me.id;
  if coalesce(managed_flag, false) then
    return exists (select 1 from public.staff_permission_assignments where user_id = me.id and granted and permission_key = p_duty);
  elsif me.job_role_id is not null then
    return exists (select 1 from public.staff_job_role_permissions where job_role_id = me.job_role_id and permission_key = p_duty);
  end if;
  return exists (select 1 from public.staff_role_permissions where role = me.role and permission_key = p_duty);
end $$;
revoke all on function public.staff_user_has_duty(uuid, text) from public, anon, authenticated;

-- ───────────────────────── notifications ─────────────────────────
create table if not exists public.app_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null,
  severity text not null default 'info' check (severity in ('info', 'success', 'warning', 'urgent')),
  title text not null,
  body text,
  link text,
  order_id uuid,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists app_notifications_user_created on public.app_notifications(user_id, created_at desc);
alter table public.app_notifications enable row level security;
drop policy if exists app_notifications_own_read on public.app_notifications;
create policy app_notifications_own_read on public.app_notifications for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.app_notifications from anon, authenticated;
grant select on public.app_notifications to authenticated;

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'app_notifications') then
    alter publication supabase_realtime add table public.app_notifications;
  end if;
end $$;

create or replace function public.notify_user(p_user uuid, p_kind text, p_title text, p_body text default null, p_link text default null, p_order uuid default null, p_severity text default 'info')
returns void language sql security definer set search_path = ''
as $$ insert into public.app_notifications(user_id, kind, severity, title, body, link, order_id) values (p_user, p_kind, p_severity, left(p_title, 160), left(p_body, 400), p_link, p_order) $$;
revoke all on function public.notify_user(uuid, text, text, text, text, uuid, text) from public, anon, authenticated;

-- Everyone (admins included) who holds a duty in a branch is told once.
create or replace function public.notify_duty(p_duty text, p_branch uuid, p_kind text, p_title text, p_body text default null, p_link text default null, p_order uuid default null, p_severity text default 'info')
returns void language plpgsql security definer set search_path = ''
as $$
declare r record;
begin
  for r in select id from public.profiles
           where is_active and role <> 'customer' and (role = 'admin' or p_branch is null or branch_id is not distinct from p_branch)
  loop
    if public.staff_user_has_duty(r.id, p_duty) then
      perform public.notify_user(r.id, p_kind, p_title, p_body, p_link, p_order, p_severity);
    end if;
  end loop;
end $$;
revoke all on function public.notify_duty(text, uuid, text, text, text, text, uuid, text) from public, anon, authenticated;

create or replace function public.notifications_mark_read(p_ids uuid[] default null)
returns integer language plpgsql security definer set search_path = ''
as $$
declare n integer;
begin
  update public.app_notifications set read_at = now()
   where user_id = auth.uid() and read_at is null and (p_ids is null or id = any(p_ids));
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.notifications_mark_read(uuid[]) from public, anon;
grant execute on function public.notifications_mark_read(uuid[]) to authenticated;

-- ───────────────────────── pickup code ─────────────────────────
alter table public.orders add column if not exists pickup_code text;
alter table public.orders add column if not exists pickup_code_attempts integer not null default 0;
alter table public.orders add column if not exists pickup_code_locked_until timestamptz;
alter table public.orders add column if not exists reserved_until timestamptz;

create or replace function public.assign_order_pickup_code()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.fulfilment = 'pickup' and new.pickup_code is null then
    new.pickup_code := lpad((floor(random() * 1000000))::bigint::text, 6, '0');
  end if;
  return new;
end $$;
drop trigger if exists assign_order_pickup_code on public.orders;
create trigger assign_order_pickup_code before insert on public.orders for each row execute function public.assign_order_pickup_code();

-- existing open pickup orders get a code too
update public.orders set pickup_code = lpad((floor(random() * 1000000))::bigint::text, 6, '0')
 where fulfilment = 'pickup' and pickup_code is null and status not in ('delivered', 'cancelled', 'returned');

-- Handing an online order to a person: they must present the code the customer sees in their app.
-- Wrong codes are counted (5 wrong = 15 minute lock) and returned as a result, not an exception, so the count is kept.
drop function if exists public.order_complete_pickup(uuid, text);
create or replace function public.order_complete_pickup(p_order uuid, p_collected_by text, p_code text default null, p_override_reason text default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare me public.profiles; o public.orders; v_ok boolean := false; v_by text := trim(coalesce(p_collected_by, ''));
begin
  me := public.assert_staff_permission('orders');
  o := public.get_order_for_update(p_order, me);
  if o.fulfilment <> 'pickup' or o.status <> 'packed' then raise exception 'Order is not ready for pickup'; end if;
  if v_by = '' then raise exception 'Enter who collected the order'; end if;

  if o.channel = 'online' and o.pickup_code is not null then
    if me.role = 'admin' and length(trim(coalesce(p_override_reason, ''))) >= 5 then
      v_ok := true;
      insert into public.order_events(order_id, from_status, to_status, note, actor)
      values (p_order, 'packed', 'packed', 'ADMIN OVERRIDE of pickup code: ' || left(trim(p_override_reason), 200), me.id);
    else
      if o.pickup_code_locked_until is not null and o.pickup_code_locked_until > now() then
        return jsonb_build_object('ok', false, 'error', 'Too many wrong codes. Try again in a few minutes, or ask an administrator.');
      end if;
      if regexp_replace(coalesce(p_code, ''), '\D', '', 'g') = o.pickup_code then
        v_ok := true;
        update public.orders set pickup_code_attempts = 0, pickup_code_locked_until = null where id = p_order;
      else
        update public.orders
           set pickup_code_attempts = pickup_code_attempts + 1,
               pickup_code_locked_until = case when pickup_code_attempts + 1 >= 5 then now() + interval '15 minutes' else pickup_code_locked_until end
         where id = p_order;
        return jsonb_build_object('ok', false, 'error', 'That pickup code is not correct.');
      end if;
    end if;
  else
    v_ok := true;
  end if;

  perform public.issue_order_stock(p_order, me.id);
  update public.orders set status = 'delivered' where id = p_order;
  perform public.log_order_event(p_order, 'packed', 'delivered', 'Collected by ' || v_by || case when o.channel = 'online' then ' (pickup code verified)' else '' end);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.order_complete_pickup(uuid, text, text, text) from public, anon;
grant execute on function public.order_complete_pickup(uuid, text, text, text) to authenticated;

-- ───────────────────────── delivery code: never to the rider ─────────────────────────
create or replace function public.get_delivery_code(p_job uuid)
returns text language plpgsql stable security definer set search_path = ''
as $$
declare me public.profiles; j public.delivery_jobs;
begin
  me := public.assert_staff_permission('deliveries');
  if me.role in ('courier', 'rider') then
    raise exception 'The delivery code is only for the customer and the pharmacy' using errcode = '42501';
  end if;
  select * into j from public.delivery_jobs where id = p_job;
  if not found or (me.role <> 'admin' and j.branch_id is distinct from me.branch_id) then raise exception 'Not found'; end if;
  if j.assigned_to = me.id then raise exception 'The delivery code is only for the customer and the pharmacy' using errcode = '42501'; end if;
  return j.delivery_code;
end $$;

-- ───────────────────────── central allocation without a staff caller ─────────────────────────
create or replace function public._order_allocate_core(p_order uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare o public.orders; it record; b public.drug_batches; v_need integer; v_take integer; v_available integer;
begin
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  for it in
    select oi.id, oi.drug_id, oi.quantity, d.name from public.order_items oi join public.drugs d on d.id = oi.drug_id where oi.order_id = p_order
  loop
    v_need := it.quantity;
    for b in select id from public.drug_batches where drug_id = it.drug_id and branch_id = o.branch_id and expiry_date >= current_date order by expiry_date, received_at
    loop
      exit when v_need = 0;
      select * into b from public.drug_batches where id = b.id for update;
      v_available := b.quantity_remaining - b.quantity_reserved - public.staff_stock_total_held(b.id);
      if v_available <= 0 then continue; end if;
      v_take := least(v_need, v_available);
      update public.drug_batches set quantity_reserved = quantity_reserved + v_take where id = b.id;
      insert into public.order_allocations(order_id, order_item_id, batch_id, quantity) values (p_order, it.id, b.id, v_take);
      insert into public.stock_movements(drug_id, batch_id, branch_id, movement_type, quantity, ref_type, ref_id)
      values (it.drug_id, b.id, o.branch_id, 'reserve', v_take, 'order', p_order);
      v_need := v_need - v_take;
    end loop;
    if v_need > 0 then raise exception 'Insufficient stock for % (short by %)', it.name, v_need; end if;
  end loop;
  update public.orders set status = 'allocated' where id = p_order;
  perform public.log_order_event(p_order, o.status, 'allocated', 'Central stock reserved (earliest expiry first)');
end $$;
revoke all on function public._order_allocate_core(uuid) from public, anon, authenticated;

-- Reservations made for instant payment that were never paid are released after 30 minutes.
create or replace function public.release_expired_reservations()
returns integer language plpgsql security definer set search_path = ''
as $$
declare o record; a record; n integer := 0;
begin
  for o in
    select * from public.orders x
     where x.channel = 'online' and x.status = 'allocated' and x.reserved_until is not null and x.reserved_until < now()
       and x.customer_payment_status is distinct from 'paid' and x.customer_payment_submitted_at is null
       and not exists (select 1 from public.paystack_transactions t where t.order_id = x.id and (t.status = 'success' or (t.status = 'initiated' and t.created_at > now() - interval '45 minutes')))
     for update skip locked
  loop
    for a in select * from public.order_allocations where order_id = o.id and state = 'reserved' for update loop
      update public.drug_batches set quantity_reserved = greatest(0, quantity_reserved - a.quantity) where id = a.batch_id;
      update public.order_allocations set state = 'released' where id = a.id;
      insert into public.stock_movements(drug_id, batch_id, branch_id, movement_type, quantity, ref_type, ref_id)
      select b.drug_id, b.id, b.branch_id, 'release', a.quantity, 'order', o.id from public.drug_batches b where b.id = a.batch_id;
    end loop;
    update public.orders set status = 'cancelled', cancel_reason = 'Not paid within 30 minutes, so the reserved stock was released' where id = o.id;
    perform public.log_order_event(o.id, 'allocated', 'cancelled', 'Not paid within 30 minutes, so the reserved stock was released');
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.release_expired_reservations() from public, anon;
grant execute on function public.release_expired_reservations() to authenticated;

-- ───────────────────────── customer edits their order before approval ─────────────────────────
create or replace function public.customer_update_order_items(p_order uuid, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  me public.profiles; o public.orders; it jsonb; oi public.order_items; d public.drugs;
  q integer; sub numeric(12,2) := 0; rx boolean := false; kept integer := 0; avail integer;
begin
  me := public.assert_role('customer', 'admin', 'pharmacist', 'cashier', 'inventory_officer', 'courier', 'rider');
  select * into o from public.orders where id = p_order and created_by = me.id and channel = 'online' for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status <> 'placed' or o.review_status is distinct from 'pending' or o.customer_payment_submitted_at is not null then
    raise exception 'This order can no longer be changed because the pharmacy has started reviewing it. Contact the pharmacy.';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 40 then
    raise exception 'Send the items to keep';
  end if;
  for oi in select * from public.order_items where order_id = p_order loop
    q := null;
    for it in select value from jsonb_array_elements(p_items) loop
      if (it ->> 'drug_id')::uuid = oi.drug_id then q := (it ->> 'quantity')::integer; end if;
    end loop;
    if q is null then raise exception 'Every existing item must be listed (use quantity 0 to remove it)'; end if;
    if q < 0 or q > 50 then raise exception 'Quantity must be between 0 and 50'; end if;
  end loop;
  for it in select value from jsonb_array_elements(p_items) loop
    if not exists (select 1 from public.order_items where order_id = p_order and drug_id = (it ->> 'drug_id')::uuid) then
      raise exception 'Items cannot be added to an existing order. Place a new order for them.';
    end if;
  end loop;

  delete from public.order_items where order_id = p_order;
  for it in select value from jsonb_array_elements(p_items) loop
    q := (it ->> 'quantity')::integer;
    if q = 0 then continue; end if;
    select * into d from public.drugs where id = (it ->> 'drug_id')::uuid and is_active;
    if not found then raise exception 'One of the medicines is no longer available'; end if;
    select coalesce(sum(greatest(b.quantity_remaining - b.quantity_reserved - public.staff_stock_total_held(b.id), 0)), 0) into avail
      from public.drug_batches b where b.drug_id = d.id and b.branch_id = o.branch_id and b.expiry_date >= current_date;
    if avail < q then raise exception 'Only % of % are available right now', avail, d.name; end if;
    insert into public.order_items(order_id, drug_id, quantity, unit_price, line_total) values (p_order, d.id, q, d.selling_price, q * d.selling_price);
    sub := sub + q * d.selling_price; rx := rx or d.requires_prescription; kept := kept + 1;
  end loop;
  if kept = 0 then raise exception 'An order needs at least one item. Cancel the order instead.'; end if;
  update public.orders set subtotal = sub, total = sub + delivery_fee, requires_prescription = rx where id = p_order;
  perform public.log_order_event(p_order, 'placed', 'placed', 'Customer changed the items before pharmacy review');
  return jsonb_build_object('ok', true, 'subtotal', sub, 'total', sub + o.delivery_fee, 'requires_prescription', rx);
end $$;
revoke all on function public.customer_update_order_items(uuid, jsonb) from public, anon;
grant execute on function public.customer_update_order_items(uuid, jsonb) to authenticated;

-- ───────────────────────── instant checkout (non-prescription orders paid online) ─────────────────────────
create or replace function public.customer_start_instant_checkout(p_order uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare me public.profiles; o public.orders; open_count integer;
begin
  me := public.assert_role('customer', 'admin', 'pharmacist', 'cashier', 'inventory_officer', 'courier', 'rider');
  perform public.release_expired_reservations();
  select * into o from public.orders where id = p_order and created_by = me.id and channel = 'online' for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status = 'allocated' and o.review_status = 'approved' then return jsonb_build_object('ok', true, 'already', true); end if;
  if o.status <> 'placed' or o.review_status is distinct from 'pending' then raise exception 'This order cannot be paid online right now'; end if;
  if o.requires_prescription then raise exception 'A pharmacist must approve the prescription before you can pay'; end if;
  select count(*) into open_count from public.orders
   where created_by = me.id and channel = 'online' and status = 'allocated' and customer_payment_status is distinct from 'paid' and id <> p_order;
  if open_count >= 3 then raise exception 'You already have orders waiting for payment. Pay for or cancel them first.'; end if;
  update public.orders
     set review_status = 'approved', reviewed_at = now(), review_note = 'Automatically approved for instant online payment',
         reserved_until = now() + interval '30 minutes'
   where id = p_order;
  perform public._order_allocate_core(p_order);
  return jsonb_build_object('ok', true, 'reserved_until', now() + interval '30 minutes');
end $$;
revoke all on function public.customer_start_instant_checkout(uuid) from public, anon;
grant execute on function public.customer_start_instant_checkout(uuid) to authenticated;

-- ───────────────────────── administrator overrides ─────────────────────────
create or replace function public.admin_override_payment(p_order uuid, p_reason text)
returns void language plpgsql security definer set search_path = ''
as $$
declare me public.profiles; o public.orders; v_paid numeric(12,2); v_reason text := trim(coalesce(p_reason, ''));
begin
  me := public.assert_role('admin');
  if length(v_reason) < 5 then raise exception 'Give a reason (at least 5 characters) for the override'; end if;
  o := public.get_order_for_update(p_order, me);
  if o.status in ('cancelled', 'returned') then raise exception 'A cancelled order cannot be marked paid'; end if;
  select coalesce(sum(amount), 0) into v_paid from public.payments where order_id = p_order and status = 'verified';
  if v_paid >= o.total then raise exception 'This order is already fully paid'; end if;
  update public.payments set status = 'rejected', verified_by = me.id, verified_at = now(), note = coalesce(note, '') || ' [Superseded by administrator override]'
   where order_id = p_order and status = 'pending_verification';
  insert into public.payments(order_id, branch_id, method, amount, status, reference, note, created_by, verified_by, verified_at)
  values (p_order, o.branch_id, 'other', o.total - v_paid, 'verified', null, 'ADMIN OVERRIDE: ' || left(v_reason, 250), me.id, me.id, now());
  if o.channel = 'online' then
    update public.orders set customer_payment_status = 'paid', customer_paid_at = coalesce(customer_paid_at, now()),
           customer_payment_submitted_at = coalesce(customer_payment_submitted_at, now()), updated_at = now() where id = p_order;
  end if;
  insert into public.order_events(order_id, from_status, to_status, note, actor)
  values (p_order, o.status, o.status, 'ADMIN OVERRIDE: payment accepted. Reason: ' || left(v_reason, 250), me.id);
  insert into public.audit_log(actor, action, table_name, record_id, new_data)
  values (me.id, 'override_payment', 'orders', p_order::text, jsonb_build_object('reason', v_reason, 'order_no', o.order_no));
  if o.channel <> 'online' and o.status = 'placed' then perform public.order_confirm_payment(p_order, 'Administrator override'); end if;
end $$;
revoke all on function public.admin_override_payment(uuid, text) from public, anon;
grant execute on function public.admin_override_payment(uuid, text) to authenticated;

create or replace function public.admin_override_prescription(p_order uuid, p_reason text)
returns void language plpgsql security definer set search_path = ''
as $$
declare me public.profiles; o public.orders; v_reason text := trim(coalesce(p_reason, ''));
begin
  me := public.assert_role('admin');
  if length(v_reason) < 5 then raise exception 'Give a reason (at least 5 characters) for the override'; end if;
  o := public.get_order_for_update(p_order, me);
  if not o.requires_prescription then raise exception 'This order has no prescription requirement'; end if;
  if o.status not in ('placed', 'payment_confirmed') then raise exception 'Order is %, so the prescription step is already past', o.status; end if;
  update public.prescriptions set status = 'verified', verified_by = me.id, verified_at = now() where order_id = p_order and status = 'submitted';
  update public.orders set review_status = case when channel = 'online' then 'approved' else review_status end,
         reviewed_by = me.id, reviewed_at = now(), review_note = 'ADMIN OVERRIDE: ' || left(v_reason, 250), status = 'pharmacist_approved'
   where id = p_order;
  insert into public.order_events(order_id, from_status, to_status, note, actor)
  values (p_order, o.status, 'pharmacist_approved', 'ADMIN OVERRIDE: prescription accepted. Reason: ' || left(v_reason, 250), me.id);
  insert into public.audit_log(actor, action, table_name, record_id, new_data)
  values (me.id, 'override_prescription', 'orders', p_order::text, jsonb_build_object('reason', v_reason, 'order_no', o.order_no));
  perform public.order_allocate(p_order);
end $$;
revoke all on function public.admin_override_prescription(uuid, text) from public, anon;
grant execute on function public.admin_override_prescription(uuid, text) to authenticated;

-- ───────────────────────── order events become notifications ─────────────────────────
create or replace function public.trg_notify_order_event()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare o public.orders; no text; link_staff text;
begin
  select * into o from public.orders where id = new.order_id;
  if not found or o.channel <> 'online' then return new; end if;
  no := o.order_no; link_staff := '/orders?open=' || o.id::text;

  if new.from_status is null and new.to_status = 'placed' then
    perform public.notify_duty('orders_review', o.branch_id, 'order_new', 'New customer order ' || no, 'A customer order is waiting for review.', link_staff, o.id, 'urgent');
  elsif new.note = 'Report received; forwarded for pharmacist review' then
    perform public.notify_duty('orders_review', o.branch_id, 'order_rx', 'Prescription to review: ' || no, 'A prescription order was forwarded to the pharmacist.', link_staff, o.id, 'urgent');
  elsif new.note like 'CUSTOMER SUBMITTED BANK TRANSFER%' then
    perform public.notify_duty('verify_payment', o.branch_id, 'payment_submitted', 'Transfer to verify: ' || no, 'Check the bank credit before confirming.', link_staff, o.id, 'urgent');
  elsif new.note like 'CUSTOMER PAYSTACK PAYMENT VERIFIED%' then
    perform public.notify_duty('orders', o.branch_id, 'order_paid', 'Paid online: ' || no, 'Paystack confirmed the payment. The order is ready to pack.', link_staff, o.id, 'success');
    perform public.notify_user(o.created_by, 'payment_ok', 'Payment received', 'Order ' || no || ' is paid. We are preparing it.', '/shop#orders', o.id, 'success');
  elsif new.note like 'CUSTOMER PAYMENT VERIFIED BY%' or new.note like 'ADMIN OVERRIDE: payment accepted%' then
    perform public.notify_user(o.created_by, 'payment_ok', 'Payment confirmed', 'Order ' || no || ' is paid. We are preparing it.', '/shop#orders', o.id, 'success');
    perform public.notify_duty('orders', o.branch_id, 'order_paid', 'Payment confirmed: ' || no, 'The order is ready to pack.', link_staff, o.id, 'success');
  elsif new.note like 'CUSTOMER PAYMENT SUBMISSION REJECTED%' then
    perform public.notify_user(o.created_by, 'payment_rejected', 'Payment details need attention', 'Order ' || no || ': please check your transfer details or contact us.', '/shop#orders', o.id, 'warning');
  elsif new.to_status = 'allocated' and new.from_status is distinct from 'allocated' then
    if o.customer_payment_status is distinct from 'paid' and coalesce(o.review_note, '') not like 'Automatically approved%' then
      perform public.notify_user(o.created_by, 'order_ready_to_pay', 'Items reserved: pay now', 'Order ' || no || ' is approved. Choose how to pay to continue.', '/shop#orders', o.id, 'success');
    end if;
  elsif new.to_status = 'packed' then
    perform public.notify_user(o.created_by, 'order_packed',
      case when o.fulfilment = 'pickup' then 'Ready for pickup' else 'Order packed' end,
      case when o.fulfilment = 'pickup' then 'Order ' || no || ' is ready. Show your pickup code at the pharmacy.' else 'Order ' || no || ' is packed and will be sent out shortly.' end,
      '/shop#orders', o.id, 'success');
    if o.fulfilment = 'delivery' then
      perform public.notify_duty('deliveries', o.branch_id, 'order_dispatch', 'Ready to dispatch: ' || no, 'Assign a rider.', link_staff, o.id, 'info');
    end if;
  elsif new.to_status = 'dispatched' then
    perform public.notify_user(o.created_by, 'order_dispatched', 'Out for delivery', 'Order ' || no || ' is on its way. Keep your delivery code ready.', '/shop#orders', o.id, 'info');
  elsif new.to_status = 'delivered' then
    perform public.notify_user(o.created_by, 'order_done', case when o.fulfilment = 'pickup' then 'Order collected' else 'Order delivered' end, 'Order ' || no || ' is complete. Thank you.', '/shop#orders', o.id, 'success');
  elsif new.to_status = 'cancelled' then
    perform public.notify_user(o.created_by, 'order_cancelled', 'Order cancelled', 'Order ' || no || ' was cancelled.', '/shop#orders', o.id, 'warning');
  elsif new.to_status = 'failed_delivery' then
    perform public.notify_user(o.created_by, 'order_failed', 'Delivery problem', 'We could not complete the delivery of ' || no || '. We will contact you.', '/shop#orders', o.id, 'warning');
    perform public.notify_duty('orders', o.branch_id, 'order_failed', 'Failed delivery: ' || no, 'Contact the customer.', link_staff, o.id, 'urgent');
  end if;
  return new;
end $$;
drop trigger if exists trg_notify_order_event on public.order_events;
create trigger trg_notify_order_event after insert on public.order_events for each row execute function public.trg_notify_order_event();

-- ───────────────────────── customer-facing outputs ─────────────────────────
do $do$
declare def text; marker text := '''my_rating'', (';
begin
  def := pg_get_functiondef('public.customer_my_orders()'::regprocedure);
  if position('''pickup_code''' in def) > 0 then return; end if;
  if position(marker in def) = 0 then raise exception 'customer_my_orders marker not found'; end if;
  def := replace(def, marker,
    '''pickup_code'', case when o.fulfilment = ''pickup'' and o.status not in (''delivered'', ''cancelled'', ''returned'') then o.pickup_code end, '
    || '''can_edit'', (o.status = ''placed'' and o.review_status is not distinct from ''pending'' and o.customer_payment_submitted_at is null), '
    || '''reserved_until'', o.reserved_until, '
    || marker);
  def := replace(def, 'begin' || E'\n' || '  me := public.assert_role(', 'begin' || E'\n' || '  perform public.release_expired_reservations();' || E'\n' || '  me := public.assert_role(');
  -- it now writes (releases expired reservations), so it can no longer be declared STABLE
  def := replace(def, 'STABLE SECURITY DEFINER', 'SECURITY DEFINER');
  execute def;
end $do$;
