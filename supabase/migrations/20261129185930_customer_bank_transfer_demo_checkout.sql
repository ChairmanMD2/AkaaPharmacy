-- Customer checkout methods while Paystack credentials are not yet configured.
alter table public.orders
  add column if not exists customer_payment_method text,
  add column if not exists customer_payment_reference text,
  add column if not exists customer_payment_submitted_at timestamptz;

insert into public.app_settings(key,value) values
 ('bank_name','""'::jsonb),('bank_account_name','""'::jsonb),('bank_account_number','""'::jsonb),
 ('customer_demo_payments_enabled','true'::jsonb)
on conflict (key) do nothing;

create or replace function public.customer_payment_info()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'business_name',coalesce((select value #>> '{}' from public.app_settings where key='business_name'),'AkaaPharmacy'),
    'bank_name',coalesce((select value #>> '{}' from public.app_settings where key='bank_name'),''),
    'bank_account_name',coalesce((select value #>> '{}' from public.app_settings where key='bank_account_name'),''),
    'bank_account_number',coalesce((select value #>> '{}' from public.app_settings where key='bank_account_number'),''),
    'demo_enabled',coalesce((select (value #>> '{}')::boolean from public.app_settings where key='customer_demo_payments_enabled'),true)
  )
$$;

create or replace function public.customer_submit_payment(p_order uuid,p_method text,p_reference text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me publ¶»§q«^