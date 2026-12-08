create or replace function public.audit_paystack_transaction()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  old_payload jsonb;
  new_payload jsonb;
  transaction_reference text;
begin
  if tg_op in ('UPDATE','DELETE') then
    old_payload := jsonb_build_object(
      'reference',old.reference,
      'branch_id',old.branch_id,
      'purpose',old.purpose,
      'amount',old.amount,
      'currency',old.currency,
      'status',old.status,
      'channel',old.channel,
      'gateway_response',old.gateway_response,
      'order_id',old.order_id,
      'claimed_order',old.claimed_order,
      'claimed_sale',old.claimed_sale,
      'initiated_by',old.initiated_by,
      'paid_at',old.paid_at,
      'verified_at',old.verified_at
    );
  end if;
  if tg_op in ('INSERT','UPDATE') then
    new_payload := jsonb_build_object(
      'reference',new.reference,
      'branch_id',new.branch_id,
      'purpose',new.purpose,
      'amount',new.amount,
      'currency',new.currency,
      'status',new.status,
      'channel',new.channel,
      'gateway_response',new.gateway_response,
      'order_id',new.order_id,
      'claimed_order',new.claimed_order,
      'claimed_sale',new.claimed_sale,
      'initiated_by',new.initiated_by,
      'paid_at',new.paid_at,
      'verified_at',new.verified_at
    );
  end if;
  transaction_reference := coalesce(
    to_jsonb(new)->>'reference',
    to_jsonb(old)->>'reference'
  );

  insert into public.audit_log(actor,action,table_name,record_id,old_data,new_data)
  values(auth.uid(),tg_op,'paystack_transactions',transaction_reference,old_payload,new_payload);
  if tg_op='DELETE' then return old; end if;
  return new;
end
$function$;
revoke all on function public.audit_paystack_transaction() from public,anon,authenticated;