-- Change the credit limit (and switch on or off) of a customer's credit account from the Customer credit page, with an audit entry.
create or replace function public.update_credit_account(p_account uuid, p_credit_limit numeric, p_is_active boolean default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare me public.profiles; a public.customer_credit_accounts; v_balance numeric(12,2); v_active boolean;
begin
  me := public.assert_staff_permission('credit_accounts');
  select * into a from public.customer_credit_accounts where id = p_account for update;
  if not found then raise exception 'Credit account not found'; end if;
  if me.role <> 'admin' and a.branch_id is distinct from me.branch_id then raise exception 'Wrong branch' using errcode = '42501'; end if;
  if p_credit_limit is null or p_credit_limit <= 0 then raise exception 'The credit limit must be more than zero'; end if;
  select coalesce(sum(debit - credit), 0) into v_balance from public.customer_credit_ledger where account_id = p_account;
  if p_credit_limit < greatest(v_balance, 0) then
    raise exception 'The limit cannot be below what the customer currently owes (%)', greatest(v_balance, 0);
  end if;
  v_active := coalesce(p_is_active, a.is_active);
  update public.customer_credit_accounts set credit_limit = p_credit_limit, is_active = v_active, updated_at = now() where id = p_account;
  insert into public.audit_log(actor, action, table_name, record_id, old_data, new_data)
  values (me.id, 'credit_limit_change', 'customer_credit_accounts', p_account::text,
          jsonb_build_object('credit_limit', a.credit_limit, 'is_active', a.is_active),
          jsonb_build_object('credit_limit', p_credit_limit, 'is_active', v_active, 'note', left(coalesce(trim(p_note), ''), 300)));
  return jsonb_build_object('ok', true, 'credit_limit', p_credit_limit, 'is_active', v_active);
end $$;
revoke all on function public.update_credit_account(uuid, numeric, boolean, text) from public, anon;
grant execute on function public.update_credit_account(uuid, numeric, boolean, text) to authenticated;
