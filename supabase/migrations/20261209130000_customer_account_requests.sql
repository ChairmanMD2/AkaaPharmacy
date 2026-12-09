-- Customers can ask for an app account from the shop sign-in page; the administrator accepts or declines.
-- Sign-ups stay closed: acceptance creates the account through the admin-users function.
create table if not exists public.customer_account_requests (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(trim(full_name)) between 2 and 100),
  phone text check (phone is null or length(phone) <= 40),
  email text not null check (email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' and length(email) <= 200),
  message text check (message is null or length(message) <= 500),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  decided_by uuid references public.profiles(id),
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now()
);
create index if not exists customer_account_requests_status on public.customer_account_requests(status, created_at desc);
alter table public.customer_account_requests enable row level security;
revoke all on public.customer_account_requests from anon, authenticated;
grant select on public.customer_account_requests to authenticated;
drop policy if exists customer_account_requests_staff_read on public.customer_account_requests;
create policy customer_account_requests_staff_read on public.customer_account_requests for select to authenticated
  using ((select 'customers_manage' = any(public.my_staff_permissions())));

-- Open to visitors, but limited: 3 requests per email per day and 60 per day overall.
create or replace function public.request_customer_account(p_name text, p_phone text, p_email text, p_message text default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_email text := lower(trim(coalesce(p_email, '')));
begin
  if length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter your name'; end if;
  if v_email !~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'Enter a valid email address'; end if;
  if exists (select 1 from public.profiles where lower(email) = v_email) then
    return jsonb_build_object('ok', true, 'existing', true);
  end if;
  if (select count(*) from public.customer_account_requests where lower(email) = v_email and created_at > now() - interval '1 day') >= 3
     or (select count(*) from public.customer_account_requests where created_at > now() - interval '1 day') >= 60 then
    raise exception 'Too many requests. Please try again tomorrow or call the pharmacy.';
  end if;
  insert into public.customer_account_requests(full_name, phone, email, message)
  values (left(trim(p_name), 100), left(nullif(trim(coalesce(p_phone, '')), ''), 40), v_email, left(nullif(trim(coalesce(p_message, '')), ''), 500));
  perform public.notify_duty('customers_manage', null, 'account_request', 'New customer account request', left(trim(p_name), 80) || ' asked for an app account.', '/customers?tab=requests', null, 'info');
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.request_customer_account(text, text, text, text) from public;
grant execute on function public.request_customer_account(text, text, text, text) to anon, authenticated;

create or replace function public.decide_customer_account_request(p_id uuid, p_accept boolean, p_note text default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare me public.profiles;
begin
  me := public.assert_staff_permission('customers_manage');
  update public.customer_account_requests
     set status = case when p_accept then 'accepted' else 'declined' end, decided_by = me.id, decided_at = now(), decision_note = left(nullif(trim(coalesce(p_note, '')), ''), 300)
   where id = p_id and status = 'pending';
  if not found then raise exception 'Request not found or already decided'; end if;
  insert into public.audit_log(actor, action, table_name, record_id, new_data)
  values (me.id, case when p_accept then 'accept_customer_request' else 'decline_customer_request' end, 'customer_account_requests', p_id::text, jsonb_build_object('note', p_note));
end $$;
revoke all on function public.decide_customer_account_request(uuid, boolean, text) from public, anon;
grant execute on function public.decide_customer_account_request(uuid, boolean, text) to authenticated;
