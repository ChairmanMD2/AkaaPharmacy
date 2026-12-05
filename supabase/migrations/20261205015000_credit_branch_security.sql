-- Credit customer balances are sensitive financial data. Only administrators and pharmacists
-- may read the account, repayment and ledger tables, even if another staff role knows an ID.
drop policy if exists customer_credit_accounts_read on public.customer_credit_accounts;
create policy customer_credit_accounts_read on public.customer_credit_accounts
  for select to authenticated
  using (public.has_role(VARIADIC ARRAY['admin'::app_role, 'pharmacist'::app_role]) and public.can_see_branch(branch_id));

drop policy if exists customer_credit_repayments_read on public.customer_credit_repayments;
create policy customer_credit_repayments_read on public.customer_credit_repayments
  for select to authenticated
  using (public.has_role(VARIADIC ARRAY['admin'::app_role, 'pharmacist'::app_role]) and public.can_see_branch(branch_id));

drop policy if exists customer_credit_ledger_read on public.customer_credit_ledger;
create policy customer_credit_ledger_read on public.customer_credit_ledger
  for select to authenticated
  using (public.has_role(VARIADIC ARRAY['admin'::app_role, 'pharmacist'::app_role]) and public.can_see_branch(branch_id));
