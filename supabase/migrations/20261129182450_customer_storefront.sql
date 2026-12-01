-- Customer storefront: isolated customer reads, idempotent orders, pharmacist gate and Paystack settlement.
alter table public.orders add column if not exists client_order_id uuid;
alter table public.orders add column if not exists review_status text;
alter table public.orders add column if not exists reviewed_by uuid references public.profiles(id);
alter table public.orders add column if not exists reviewed_at timestamptz;
alter table public.orders add column if not exists review_note text;
alter table public.orders add column if not exists customer_payment_status text not null default 'unpaid';
alter table public.orders add column if not exists customer_paid_at timestamptz;
create unique index if not exists orders_customer_client_id_uq on public.orders(customer_id,client_order_id) where client_order_id is not null;
create unique index if not exists customers_user_id_uq on public.customers(user_id) where user_id is not null;
alter table public.prescriptions add column if not exists client_upload_id uuid;
create unique index if not exists prescriptions_client_upload_uq on public.prescriptions(client_upload_id) where client_upload_id is not null;

create or replace function public.customer_catalog()
returns table(id uuid,name text,generic_name text,category text,unit_type text,selling_price numeric,requires_prescription boolean,available integer)
language sql stable security definer set search_path = '' as $$
  select d.id,d.name,d.generic_name,d.category,d.unit_type,d.sellin¶»§q«^