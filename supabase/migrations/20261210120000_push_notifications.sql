-- Push notifications for when the app is closed (Web Push).
-- A notification row is created by the database as before; a trigger then asks the push-send edge function to deliver it
-- to every phone or browser the person has switched alerts on for.
create extension if not exists pg_net with schema extensions;

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions(user_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;

-- One row: the signing keys the edge functions create the first time they run, and the secret the trigger uses to call them.
-- Nobody but the server (service role) can read it.
create table if not exists public.push_config (
  id boolean primary key default true check (id),
  public_key text,
  private_jwk jsonb,
  hook_secret text not null default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
);
insert into public.push_config(id) values (true) on conflict do nothing;
alter table public.push_config enable row level security;
revoke all on public.push_config from anon, authenticated;

create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_ua text default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare me uuid := auth.uid();
begin
  if me is null or not exists (select 1 from public.profiles where id = me and is_active) then raise exception 'Please sign in again'; end if;
  if length(coalesce(p_endpoint, '')) < 20 or length(coalesce(p_p256dh, '')) < 20 or length(coalesce(p_auth, '')) < 8 then raise exception 'Alerts could not be switched on for this device'; end if;
  insert into public.push_subscriptions(user_id, endpoint, p256dh, auth, user_agent)
  values (me, p_endpoint, p_p256dh, p_auth, left(p_ua, 200))
  on conflict (endpoint) do update set user_id = me, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent, last_seen_at = now();
  -- keep at most 10 devices per person
  delete from public.push_subscriptions where id in (
    select id from public.push_subscriptions where user_id = me order by last_seen_at desc offset 10);
end $$;

create or replace function public.push_unsubscribe(p_endpoint text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
end $$;

revoke all on function public.push_subscribe(text, text, text, text), public.push_unsubscribe(text) from public, anon;
grant execute on function public.push_subscribe(text, text, text, text), public.push_unsubscribe(text) to authenticated;

create or replace function public.trg_push_notification()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare v_secret text;
begin
  if not exists (select 1 from public.push_subscriptions where user_id = new.user_id) then return new; end if;
  select hook_secret into v_secret from public.push_config where id;
  perform net.http_post(
    url := 'https://ramstqwcokgxjgfmrtuh.supabase.co/functions/v1/push-send',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret),
    body := jsonb_build_object('user_id', new.user_id, 'id', new.id, 'title', new.title, 'body', new.body, 'link', new.link, 'severity', new.severity),
    timeout_milliseconds := 5000);
  return new;
exception when others then
  return new;   -- a push problem must never stop the notification itself from being saved
end $$;
revoke all on function public.trg_push_notification() from public, anon, authenticated;

drop trigger if exists trg_push_notification on public.app_notifications;
create trigger trg_push_notification after insert on public.app_notifications
  for each row execute function public.trg_push_notification();
