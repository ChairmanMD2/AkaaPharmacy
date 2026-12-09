-- Expose Paystack as a customer checkout choice only when the pharmacy enables it.
create or replace function public.customer_payment_info()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'business_name',coalesce((select value #>> '{}' from public.app_settings where key='business_name'),'AkaaPharmacy'),
    'bank_name',coalesce((select value #>> '{}' from public.app_settings where key='bank_name'),''),
    'bank_account_name',coalesce((select value #>> '{}' from public.app_settings where key='bank_account_name'),''),
    'bank_account_number',coalesce((select value #>> '{}' from public.app_settings where key='bank_account_number'),''),
    'demo_enabled',coalesce((select (value #>> '{}')::boolean from public.app_settings where key='customer_demo_payments_enabled'),true),
    'paystack_enabled',coalesce((select (value #>> '{}')::boolean from public.app_settings where key='paystack_enabled'),false)
  )
$$;
revoke all on function public.customer_payment_info() from public,anon;
grant execute on function public.customer_payment_info() to authenticated;
