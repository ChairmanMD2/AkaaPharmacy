-- Keep internal ledger helpers callable only by their owning SECURITY DEFINER routines/triggers.
revoke all on function public.apply_credit_repayment(uuid) from public, anon, authenticated;
revoke all on function public.post_verified_credit_payment() from public, anon, authenticated;
revoke all on function public.prevent_customer_credit_ledger_mutation() from public, anon, authenticated;

-- Staff may read the RLS-protected account and overdue views.
revoke all on public.customer_credit_balances from public, anon;
revoke all on public.customer_credit_overdue_sales from public, anon;
grant select on public.customer_credit_balances, public.customer_credit_overdue_sales to authenticated;
