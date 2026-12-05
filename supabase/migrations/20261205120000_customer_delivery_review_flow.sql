-- Align online customer order intake with the customer payment sequence.
-- Courier contact is returned only by the authenticated customer's own-order RPC.

create or replace function public.order_allocate(p_order uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  o public.orders;
  it record;
  b record;
  v_need int;
  v_take int;
begin
  me := public.assert_role('admin','pharmacist','inventory_officer','cashier');
  o := public.get_order_for_update(p_order,me);
  if me.role = 'cashier' and not (
    o.channel = 'online' and o.review_status = 'approved' and not o.requires_prescription
  ) then
    raise exception 'Cashiers may reserve only approved non-prescription customer orders';
  end if;
  if not (
    (o.status = 'payment_confirmed' and not o.requires_prescription)
    or o.status = 'pharmacist_approved'
    or (o.channel = 'online' and o.status = 'placed' and o.review_status = 'approved' and not o.requires_prescription)
  ) then
    raise exception 'Order is % and cannot be allocated yet',o.status;
  end if;
  for it in
    select oi.id,oi.drug_id,oi.quantity,d.name
    from public.order_items oi join public.drugs d on d.id = oi.drug_id
    where oi.order_id = p_order
  loop
    v_need := it.quantity;
    for b in
      select id,quantity_remaining,quantity_reserved
      from public.drug_batches
      where drug_id = it.drug_id and branch_id = o.branch_id
        and expiry_date >= current_date and quantity_remaining - quantity_reserved > 0
      order by expiry_date,received_at
      for update
    loop
      exit when v_need = 0;
      v_take := least(v_need,b.quantity_remaining-b.quantity_reserved);
      update public.drug_batches set quantity_reserved = quantity_reserved + v_take where id = b.id;
      insert into public.order_allocations(order_id,order_item_id,batch_id,quantity)
      values(p_order,it.id,b.id,v_take);
      insert into public.stock_movements(drug_id,batch_id,branch_id,movement_type,quantity,ref_type,ref_id)
      values(it.drug_id,b.id,o.branch_id,'reserve',v_take,'order',p_order);
      v_need := v_need - v_take;
    end loop;
    if v_need > 0 then
      raise exception 'Insufficient in-date stock for % (short by %)',it.name,v_need;
    end if;
  end loop;
  update public.orders set status = 'allocated' where id = p_order;
  perform public.log_order_event(p_order,o.status,'allocated','Stock reserved (earliest expiry first)');
end
$function$;

-- Accepting a customer order is a review action, not proof of payment.
-- Keep the full existing function/permission checks and replace only the false payment state.
do $$
declare
  v_definition text;
  v_old text := 'status = ''payment_confirmed''';
  v_new text := 'status = ''placed''';
begin
  select pg_catalog.pg_get_functiondef('public.customer_order_review(uuid,text,text)'::regprocedure)
    into v_definition;
  if v_definition is null or pg_catalog.strpos(v_definition,v_old) = 0 then
    raise exception 'Expected customer_order_review accept status assignment was not found';
  end if;
  if (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition,v_old,''))) / pg_catalog.length(v_old) <> 1 then
    raise exception 'Expected exactly one customer_order_review payment_confirmed assignment';
  end if;
  execute pg_catalog.replace(v_definition,v_old,v_new);
end
$$;

-- customer_my_orders already filters to created_by = current user and channel = online.
-- Add the assigned courier's phone only while the job is active.
do $$
declare
  v_definition text;
  v_old text := '''courier_name'', j.courier_name,';
  v_new text := '''courier_name'', j.courier_name,
              ''courier_phone'', case
                when j.status in (''assigned'',''picked_up'',''in_transit'') then
                  (select nullif(trim(p.phone),'''') from public.profiles p where p.id = j.assigned_to)
                else null
              end,';
begin
  select pg_catalog.pg_get_functiondef('public.customer_my_orders()'::regprocedure)
    into v_definition;
  if v_definition is null or pg_catalog.strpos(v_definition,v_old) = 0 then
    raise exception 'Could not find courier_name field in customer_my_orders';
  end if;
  execute pg_catalog.replace(v_definition,v_old,v_new);
end
$$;
