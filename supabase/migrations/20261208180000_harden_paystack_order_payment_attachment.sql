-- Enforce exact Paystack reference-to-order binding before a staff payment is recorded.
-- The gateway's successful transaction must have been initialized for this order and exact amount.
create or replace function public.add_order_payment(
  p_order uuid,
  p_method text,
  p_amount numeric,
  p_reference text default null,
  p_client_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  me public.profiles;
  o public.orders;
  v uuid;
  v_ref text := nullif(trim(p_reference),'');
  v_tx public.paystack_transactions%rowtype;
  v_status text;
  v_note text;
begin
  me := public.assert_staff_permission('verify_payment');

  if p_client_id is not null then
    select id into v from public.payments where client_id = p_client_id;
    if found then return v; end if;
  end if;

  o := public.get_order_for_update(p_order, me);
  if o.status in ('cancelled','returned') then raise exception 'Order is %', o.status; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Invalid amount'; end if;
  if p_method not in ('cash','card','transfer','pos_terminal','paystack','other') then raise exception 'Invalid method'; end if;
  if p_method in ('transfer','pos_terminal') and v_ref is null then
    raise exception 'A payment reference is required for %', p_method;
  end if;

  v_status := case when p_method = 'cash' then 'verified' else 'pending_verification' end;

  if p_method = 'paystack' then
    select * into v_tx
    from public.paystack_transactions
    where reference = v_ref
    for update;

    if v_ref is null or not found
       or v_tx.status <> 'success'
       or v_tx.purpose <> 'order'
       or v_tx.order_id is distinct from p_order
       or v_tx.currency <> 'NGN'
       or v_tx.amount is distinct from p_amount
       or v_tx.claimed_sale is not null
       or v_tx.claimed_order is not null then
      raise exception 'This Paystack payment is not verified for this exact order and amount, or it has already been used. Complete the correct payment first.';
    end if;

    v_status := 'verified';
    v_note := 'Confirmed with Paystack; reference, order, amount and NGN currency matched';
    update public.paystack_transactions
    set claimed_order = p_order
    where reference = v_ref and status = 'success' and claimed_order is null;
    if not found then raise exception 'This Paystack reference has already been attached to a payment'; end if;
  end if;

  insert into public.payments (
    order_id, branch_id, method, amount, status, reference, note,
    created_by, verified_by, verified_at, client_id
  ) values (
    p_order, o.branch_id, 'paystack'::text,
    p_amount, v_status, v_ref, v_note, me.id,
    case when v_status = 'verified' and p_method <> 'paystack' then me.id end,
    case when v_status = 'verified' then now() end, p_client_id
  )
  returning id into v;

  return v;
exception
  when unique_violation then
    raise exception 'This payment reference has already been used';
end
$function$;

revoke all on function public.add_order_payment(uuid,text,numeric,text,uuid) from public, anon;
grant execute on function public.add_order_payment(uuid,text,numeric,text,uuid) to authenticated;