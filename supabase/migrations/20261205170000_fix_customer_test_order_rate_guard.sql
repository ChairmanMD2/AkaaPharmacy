-- Permit authenticated staff test orders through the dedicated, role-checked
-- create_customer_test_order RPC without weakening normal customer order controls.
-- The trigger still blocks direct staff-created online orders unless this
-- transaction-local marker has been set by that SECURITY DEFINER RPC.

create or replace function public.guard_customer_online_order_rate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_role public.app_role;
  v_recent integer;
  v_day integer;
  v_uid uuid := auth.uid();
  v_staff_test boolean := coalesce(
    pg_catalog.current_setting('app.akaa.staff_customer_test_order', true),
    ''
  ) = 'on';
begin
  if new.channel <> 'online' then
    return new;
  end if;

  if v_uid is null then
    raise exception 'Sign in to place a customer order' using errcode = '42501';
  end if;

  select p.role
    into v_role
    from public.profiles p
   where p.id = v_uid
     and p.is_active;

  if v_role is null then
    raise exception 'Your account is inactive or not authorised' using errcode = '42501';
  end if;

  if new.created_by is distinct from v_uid then
    raise exception 'Order owner mismatch' using errcode = '42501';
  end if;

  if v_staff_test then
    if v_role not in (
      'admin'::public.app_role,
      'pharmacist'::public.app_role,
      'cashier'::public.app_role,
      'inventory_officer'::public.app_role,
      'courier'::public.app_role,
      'rider'::public.app_role
    ) then
      raise exception 'Only authorised staff may submit a staff test order' using errcode = '42501';
    end if;
  elsif v_role is distinct from 'customer'::public.app_role then
    raise exception 'Only customer accounts may submit online orders' using errcode = '42501';
  end if;

  -- Idempotent retries must not consume another rate-limit slot.
  if new.client_order_id is not null and exists (
    select 1
      from public.orders o
     where o.created_by = v_uid
       and o.channel = 'online'
       and o.client_order_id = new.client_order_id
  ) then
    return new;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_uid::text, 0)
  );

  select count(*)
    into v_recent
    from public.orders o
   where o.created_by = v_uid
     and o.channel = 'online'
     and o.created_at > now() - interval '10 minutes';

  select count(*)
    into v_day
    from public.orders o
   where o.created_by = v_uid
     and o.channel = 'online'
     and o.created_at > now() - interval '24 hours';

  if v_recent >= 5 or v_day >= 20 then
    raise exception 'Order limit reached. Please wait before placing another order.'
      using errcode = 'P0001';
  end if;

  return new;
end
$function$;

create or replace function public.create_customer_test_order(p_order jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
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
  if v_client is null then
    raise exception 'Order reference is required';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(me.id::text || ':' || v_client::text, 0)
  );

  select id
    into v_existing
    from public.orders
   where created_by = me.id
     and channel = 'online'
     and client_order_id = v_client
   limit 1;

  if found then
    return v_existing;
  end if;

  v_fulfilment := coalesce(p_order->>'fulfilment','delivery');
  if v_fulfilment not in ('delivery','pickup') then
    raise exception 'Invalid fulfilment';
  end if;

  if me.role = 'admin' then
    v_branch := coalesce(nullif(p_order->>'branch_id','')::uuid, me.branch_id);
  else
    v_branch := me.branch_id;
  end if;

  if v_branch is null or not exists (
    select 1 from public.branches where id = v_branch and is_active
  ) then
    select id into v_branch
      from public.branches
     where is_active
     order by (code = 'MAIN') desc, created_at
     limit 1;
  end if;

  if v_branch is null then
    raise exception 'No active pharmacy branch is available';
  end if;

  v_name := coalesce(
    nullif(trim(p_order->>'customer_name'),''),
    nullif(trim(me.full_name),''),
    'Staff test order'
  );
  v_phone := coalesce(
    nullif(trim(p_order->>'customer_phone'),''),
    nullif(trim(me.phone),'')
  );
  v_address := nullif(trim(p_order->>'delivery_address'),'');
  v_notes := nullif(trim(p_order->>'delivery_notes'),'');

  if v_fulfilment = 'delivery' and (v_address is null or v_phone is null) then
    raise exception 'Delivery needs a phone number and address';
  end if;

  if v_fulfilment = 'delivery' then
    select coalesce((value #>> '{}')::numeric,0)
      into v_fee
      from public.app_settings
     where key = 'default_delivery_fee';
    v_fee := coalesce(v_fee,0);
  else
    v_fee := 0;
  end if;

  if v_fee < 0 or v_fee > 100000 then
    raise exception 'Invalid delivery fee';
  end if;

  -- This marker is transaction-local and is set only after the staff role and
  -- order payload have passed the checks above. The trigger independently
  -- re-checks the JWT identity and allowed staff role before permitting it.
  perform pg_catalog.set_config(
    'app.akaa.staff_customer_test_order',
    'on',
    true
  );

  insert into public.orders (
    id, branch_id, customer_id, channel, fulfilment, payment_mode,
    customer_name, customer_phone, delivery_address, delivery_notes,
    delivery_fee, client_order_id, review_status, created_by
  ) values (
    v_order, v_branch, null, 'online', v_fulfilment, 'prepaid',
    v_name, v_phone, v_address, v_notes, v_fee, v_client, 'pending', me.id
  );

  for it in select value from jsonb_array_elements(p_order->'items') loop
    select *
      into d
      from public.drugs
     where id = (it->>'drug_id')::uuid
       and is_active;

    if not found then
      raise exception 'Unknown or inactive drug';
    end if;

    v_quantity := (it->>'quantity')::integer;
    if v_quantity is null or v_quantity < 1 or v_quantity > 50 then
      raise exception 'Quantity must be between 1 and 50 for %', d.name;
    end if;

    select coalesce(sum(greatest(b.quantity_remaining-b.quantity_reserved,0)),0)::integer
      into v_available
      from public.drug_batches b
     where b.drug_id = d.id
       and b.branch_id = v_branch
       and b.expiry_date >= current_date;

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

  perform public.log_order_event(
    v_order,
    null,
    'placed',
    'Staff test order submitted from the customer storefront'
  );

  return v_order;
end
$function$;

comment on function public.create_customer_test_order(jsonb) is
  'Creates an online storefront test order for an authenticated active staff account. The orders trigger permits this path only with its transaction-local marker.';
