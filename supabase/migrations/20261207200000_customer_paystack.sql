-- Secure customer Paystack settlement for approved online orders.
-- The API secret never reaches the browser. A verified payment is attached once,
-- and both the verify endpoint and signed webhook call the same idempotent finalizer.

alter table public.paystack_transactions
  add column if not exists order_id uuid references public.orders(id);

create index if not exists paystack_transactions_order_idx
  on public.paystack_transactions(order_id,created_at desc)
  where order_id is not null;

drop trigger if exists audit_paystack_transactions on public.paystack_transactions;
create trigger audit_paystack_transactions
after insert or update on public.paystack_transactions
for each row execute function public.audit_row();

create or replace function public.finalize_customer_paystack_order(p_reference text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  tx public.paystack_transactions;
  o public.orders;
  v_existing uuid;
  v_payment uuid;
  v_amount numeric(12,2);
begin
  if coalesce(current_setting('request.jwt.claim.role',true),'') <> 'service_role' then
    raise exception 'Only the trusted payment server can settle a customer Paystack payment'
      using errcode='42501';
  end if;

  select * into tx
  from public.paystack_transactions
  where reference = nullif(trim(p_reference),'')
  for update;

  if not found or tx.status <> 'success' or tx.purpose <> 'order' or tx.order_id is null then
    raise exception 'A successful customer order payment was not found';
  end if;

  select * into o
  from public.orders
  where id = tx.order_id
  for update;

  if not found or o.created_by is distinct from tx.initiated_by or o.channel <> 'online' then
    raise exception 'The payment does not belong to this customer order' using errcode='42501';
  end if;

  if tx.amount is distinct from o.total or tx.currency <> 'NGN' then
    raise exception 'The verified Paystack amount does not match the order total';
  end if;

  select id into v_existing
  from public.payments
  where order_id = o.id and method = 'paystack' and reference = tx.reference
  limit 1;

  if v_existing is not null then
    update public.paystack_transactions
    set claimed_order = o.id
    where reference = tx.reference and claimed_order is null;
    return jsonb_build_object('ok',true,'already_recorded',true,'payment_id',v_existing);
  end if;

  if tx.claimed_sale is not null or (tx.claimed_order is not null and tx.claimed_order <> o.id) then
    raise exception 'This Paystack reference has already been used';
  end if;

  if o.customer_payment_status = 'paid' and o.customer_payment_reference is distinct from tx.reference then
    raise exception 'This order already has a different verified payment';
  end if;

  if o.status not in ('allocated','packed','dispatched','delivered') or o.review_status <> 'approved' then
    raise exception 'The pharmacy has not approved and reserved this order yet';
  end if;

  insert into public.payments(
    order_id,branch_id,method,amount,status,reference,note,created_by,verified_at
  ) values (
    o.id,o.branch_id,'paystack',o.total,'verified',tx.reference,
    'Automatically confirmed with Paystack; amount and currency independently verified',
    tx.initiated_by,coalesce(tx.verified_at,now())
  )
  returning id into v_payment;

  update public.paystack_transactions
  set claimed_order = o.id
  where reference = tx.reference and claimed_order is null;

  update public.orders
  set customer_payment_status = 'paid',
      customer_paid_at = coalesce(customer_paid_at,now()),
      customer_payment_method = 'paystack',
      customer_payment_reference = tx.reference,
      customer_payment_submitted_at = coalesce(customer_payment_submitted_at,now()),
      updated_at = now()
  where id = o.id;

  insert into public.order_events(order_id,from_status,to_status,note,actor)
  values (
    o.id,o.status,o.status,
    'CUSTOMER PAYSTACK PAYMENT VERIFIED: ' || tx.reference || '. The gateway verified amount and NGN currency.',
    tx.initiated_by
  );

  return jsonb_build_object('ok',true,'already_recorded',false,'payment_id',v_payment);
end
$function$;

revoke all on function public.finalize_customer_paystack_order(text) from public, anon, authenticated;
grant execute on function public.finalize_customer_paystack_order(text) to service_role;

comment on column public.paystack_transactions.order_id is
  'The online customer order associated with a Paystack checkout, set by the trusted payment initializer.';
comment on function public.finalize_customer_paystack_order(text) is
  'Service-role-only idempotent settlement of a successful Paystack customer order payment.';
