-- Restrict customer-originated order creation and apply server-side rate limits.
create or replace function public.guard_customer_online_order_rate()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_role public.app_role; v_recent int; v_day int; v_uid uuid:=auth.uid();
begin
  if new.channel<>'online' then return new; end if;
  if v_uid is null then raise exception 'Sign in to place a customer order'; end if;
  select role into v_role from public.profiles where id=v_uid and is_active;
  if v_role is distinct from 'customer'::public.app_role then
    raise exception 'Only customer accounts may submit online orders' using errcode='42501';
  end if;
  if new.created_by is distinct from v_uid then raise exception 'Order owner mismatch' using errcode='42501'; end if;
  if new.client_order_id is not null and exists(
    select 1 from public.orders where customer_id=new.customer_id and client_order_id=new.client_order_id
  ) then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_uid::text,0));
  select count(*) into v_recent from public.orders where created_by=v_uid and channel='online' and created_at>now()-interval '10 minutes';
  select count(*) into v_day from public.orders where created_by=v_uid and channel='online' and created_at>now()-interval '24 hours';
  if v_recent>=5 or v_day>=20 then raise exception 'Order limit reached. Please wait before placing another order.' using errcode='P0001'; end if;
  return new;
end $$;
drop trigger if exists guard_customer_online_order_rate on public.orders;
create trigger guard_customer_online_order_rate before insert on public.orders
for each row execute function public.guard_customer_online_order_rate();
revoke all on function public.guard_customer_online_order_rate() from public,anon,authenticated;
