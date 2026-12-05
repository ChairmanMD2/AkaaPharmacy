-- Correct the no-prior-payment case when a transfer is first verified.
-- GREATEST(0, amount - NULL) returns 0 in PostgreSQL; sum must be coalesced first.
create or replace function public.post_verified_credit_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_account public.customer_credit_accounts;
  v_sale public.sales;
  v_actor uuid;
  v_remaining numeric(12,2);
begin
  if new.status <> 'verified' or (tg_op='UPDATE' and old.status='verified') or new.sale_id is null then
    return new;
  end if;
  select s.* into v_sale from public.sales s where s.id=new.sale_id;
  if not found then return new; end if;
  select a.* into v_account
    from public.customer_credit_ledger l
    join public.customer_credit_accounts a on a.id=l.account_id
    where l.sale_id=new.sale_id and l.entry_type='sale_charge'
    limit 1;
  if not found then return new; end if;

  v_actor := coalesce(new.verified_by,new.created_by,auth.uid());
  select greatest(0,v_sale.total-coalesce(sum(l.credit),0)) into v_remaining
    from public.customer_credit_ledger l
    join public.payments p on p.id=l.payment_id
    where p.sale_id=new.sale_id;

  if coalesce(v_remaining,0) > 0 then
    insert into public.customer_credit_ledger(account_id,branch_id,entry_type,debit,credit,payment_id,reference,description,actor_id)
      values(v_account.id,new.branch_id,'payment',0,least(v_remaining,new.amount),new.id,new.reference,
        'Verified payment received for credit sale '||v_sale.receipt_no,v_actor)
      on conflict do nothing;
  end if;
  update public.sales
     set amount_paid=least(v_sale.total,(select coalesce(sum(p.amount),0) from public.payments p where p.sale_id=new.sale_id and p.status='verified'))
   where id=new.sale_id;
  return new;
end
$function$;

revoke all on function public.post_verified_credit_payment() from public,anon,authenticated;
