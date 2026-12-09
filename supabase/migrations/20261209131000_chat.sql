-- In-app chat: one team room for staff, private staff-to-staff conversations, and a support thread per customer.
-- REQUIRES 20261209120000 (notifications). Messages are text only, 2000 characters, rate limited.
insert into public.staff_permission_catalog(permission_key, module, label, description, sensitive, sort_order)
values ('chat', 'General', 'Team chat', 'Use the staff chat room and message colleagues.', false, 5),
       ('chat_support', 'Customers', 'Answer customer chat', 'Read and answer messages sent by customers from the shop app.', false, 6)
on conflict (permission_key) do nothing;
insert into public.staff_role_permissions(role, permission_key)
select r, 'chat' from unnest(array['admin', 'pharmacist', 'cashier', 'inventory_officer', 'courier', 'rider']::public.app_role[]) r
on conflict do nothing;
insert into public.staff_role_permissions(role, permission_key)
select r, 'chat_support' from unnest(array['admin', 'pharmacist', 'cashier']::public.app_role[]) r
on conflict do nothing;

create table if not exists public.chat_rooms (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('team', 'direct', 'support')),
  customer_id uuid references public.profiles(id) on delete cascade,
  title text,
  created_at timestamptz not null default now(),
  last_message_at timestamptz not null default now()
);
create unique index if not exists chat_rooms_one_team on public.chat_rooms(kind) where kind = 'team';
create unique index if not exists chat_rooms_one_support on public.chat_rooms(customer_id) where kind = 'support';
create table if not exists public.chat_room_members (
  room_id uuid not null references public.chat_rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (room_id, user_id)
);
create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.chat_rooms(id) on delete cascade,
  sender_id uuid not null references public.profiles(id),
  body text not null check (length(trim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists chat_messages_room_created on public.chat_messages(room_id, created_at desc);

create or replace function public.chat_can_access(p_room uuid)
returns boolean language plpgsql stable security definer set search_path = ''
as $$
declare me public.profiles; r public.chat_rooms;
begin
  select * into me from public.profiles where id = auth.uid() and is_active;
  if me.id is null then return false; end if;
  select * into r from public.chat_rooms where id = p_room;
  if not found then return false; end if;
  if r.kind = 'team' then return me.role <> 'customer' and public.staff_user_has_duty(me.id, 'chat'); end if;
  if r.kind = 'direct' then return me.role <> 'customer' and exists (select 1 from public.chat_room_members m where m.room_id = p_room and m.user_id = me.id); end if;
  if r.kind = 'support' then return r.customer_id = me.id or (me.role <> 'customer' and public.staff_user_has_duty(me.id, 'chat_support')); end if;
  return false;
end $$;
revoke all on function public.chat_can_access(uuid) from public, anon;
grant execute on function public.chat_can_access(uuid) to authenticated;

alter table public.chat_rooms enable row level security;
alter table public.chat_room_members enable row level security;
alter table public.chat_messages enable row level security;
revoke all on public.chat_rooms, public.chat_room_members, public.chat_messages from anon, authenticated;
grant select on public.chat_rooms, public.chat_room_members, public.chat_messages to authenticated;
drop policy if exists chat_rooms_read on public.chat_rooms;
create policy chat_rooms_read on public.chat_rooms for select to authenticated using ((select public.chat_can_access(id)));
drop policy if exists chat_members_read on public.chat_room_members;
create policy chat_members_read on public.chat_room_members for select to authenticated using ((select public.chat_can_access(room_id)));
drop policy if exists chat_messages_read on public.chat_messages;
create policy chat_messages_read on public.chat_messages for select to authenticated using ((select public.chat_can_access(room_id)));

do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_messages') then
    alter publication supabase_realtime add table public.chat_messages;
  end if;
end $$;

create or replace function public.chat_team_room()
returns uuid language plpgsql security definer set search_path = ''
as $$
declare v uuid; me public.profiles;
begin
  me := public.assert_staff_permission('chat');
  select id into v from public.chat_rooms where kind = 'team';
  if v is null then
    insert into public.chat_rooms(kind, title) values ('team', 'Team') on conflict do nothing;
    select id into v from public.chat_rooms where kind = 'team';
  end if;
  return v;
end $$;

create or replace function public.chat_open_direct(p_user uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare me public.profiles; v uuid;
begin
  me := public.assert_staff_permission('chat');
  if p_user = me.id then raise exception 'Choose someone else'; end if;
  if not exists (select 1 from public.profiles where id = p_user and is_active and role <> 'customer') then raise exception 'That person is not available'; end if;
  select r.id into v from public.chat_rooms r
   where r.kind = 'direct'
     and exists (select 1 from public.chat_room_members m where m.room_id = r.id and m.user_id = me.id)
     and exists (select 1 from public.chat_room_members m where m.room_id = r.id and m.user_id = p_user)
   limit 1;
  if v is null then
    insert into public.chat_rooms(kind) values ('direct') returning id into v;
    insert into public.chat_room_members(room_id, user_id) values (v, me.id), (v, p_user);
  end if;
  return v;
end $$;

create or replace function public.chat_open_support()
returns uuid language plpgsql security definer set search_path = ''
as $$
declare me public.profiles; v uuid;
begin
  select * into me from public.profiles where id = auth.uid() and is_active;
  if me.id is null or me.role <> 'customer' then raise exception 'Only customers have a support thread'; end if;
  select id into v from public.chat_rooms where kind = 'support' and customer_id = me.id;
  if v is null then
    insert into public.chat_rooms(kind, customer_id, title) values ('support', me.id, me.full_name) returning id into v;
    insert into public.chat_room_members(room_id, user_id) values (v, me.id);
  end if;
  return v;
end $$;

create or replace function public.chat_send(p_room uuid, p_body text)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare me public.profiles; r public.chat_rooms; v uuid; v_body text := trim(coalesce(p_body, '')); m record; snippet text;
begin
  select * into me from public.profiles where id = auth.uid() and is_active;
  if me.id is null then raise exception 'Please sign in again'; end if;
  if not public.chat_can_access(p_room) then raise exception 'You cannot use this chat' using errcode = '42501'; end if;
  if length(v_body) < 1 or length(v_body) > 2000 then raise exception 'Messages can be 1 to 2000 characters'; end if;
  if (select count(*) from public.chat_messages where sender_id = me.id and created_at > now() - interval '1 minute') >= 20 then
    raise exception 'You are sending messages too fast. Wait a moment.';
  end if;
  select * into r from public.chat_rooms where id = p_room;
  insert into public.chat_messages(room_id, sender_id, body) values (p_room, me.id, v_body) returning id into v;
  update public.chat_rooms set last_message_at = now() where id = p_room;
  insert into public.chat_room_members(room_id, user_id, last_read_at) values (p_room, me.id, now())
    on conflict (room_id, user_id) do update set last_read_at = now();
  snippet := left(v_body, 120);
  if r.kind = 'direct' then
    for m in select user_id from public.chat_room_members where room_id = p_room and user_id <> me.id loop
      perform public.notify_user(m.user_id, 'chat', 'Message from ' || me.full_name, snippet, '/chat?room=' || p_room::text, null, 'info');
    end loop;
  elsif r.kind = 'support' then
    if me.role = 'customer' then
      perform public.notify_duty('chat_support', null, 'chat_customer', 'Customer message: ' || me.full_name, snippet, '/chat?room=' || p_room::text, null, 'urgent');
    else
      perform public.notify_user(r.customer_id, 'chat', 'Message from AKAA PHARMACY', snippet, '/shop#help', null, 'info');
    end if;
  end if;
  return v;
end $$;

create or replace function public.chat_mark_read(p_room uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not public.chat_can_access(p_room) then return; end if;
  insert into public.chat_room_members(room_id, user_id, last_read_at) values (p_room, auth.uid(), now())
    on conflict (room_id, user_id) do update set last_read_at = now();
end $$;

-- Rooms this person can open, with last message and unread count.
create or replace function public.chat_overview()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare me public.profiles;
begin
  select * into me from public.profiles where id = auth.uid() and is_active;
  if me.id is null then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(x order by (x ->> 'last_at') desc)
    from (
      select jsonb_build_object(
        'id', r.id, 'kind', r.kind,
        'title', case
          when r.kind = 'team' then 'Team'
          when r.kind = 'support' then coalesce((select full_name from public.profiles where id = r.customer_id), 'Customer')
          else coalesce((select p.full_name from public.chat_room_members m join public.profiles p on p.id = m.user_id where m.room_id = r.id and m.user_id <> me.id limit 1), 'Chat') end,
        'last_body', (select left(body, 80) from public.chat_messages where room_id = r.id order by created_at desc limit 1),
        'last_at', coalesce((select created_at from public.chat_messages where room_id = r.id order by created_at desc limit 1), r.created_at),
        'unread', (select count(*) from public.chat_messages cm where cm.room_id = r.id and cm.sender_id <> me.id
                   and cm.created_at > coalesce((select last_read_at from public.chat_room_members where room_id = r.id and user_id = me.id), 'epoch'::timestamptz))
      ) as x
      from public.chat_rooms r
      where public.chat_can_access(r.id)
    ) q
  ), '[]'::jsonb);
end $$;

-- People a staff member can message.
create or replace function public.chat_staff_directory()
returns table(id uuid, full_name text, role text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.assert_staff_permission('chat');
  return query select p.id, p.full_name, p.role::text from public.profiles p where p.is_active and p.role <> 'customer' and p.id <> auth.uid() order by p.full_name;
end $$;

revoke all on function public.chat_team_room(), public.chat_open_direct(uuid), public.chat_open_support(), public.chat_send(uuid, text),
  public.chat_mark_read(uuid), public.chat_overview(), public.chat_staff_directory() from public, anon;
grant execute on function public.chat_team_room(), public.chat_open_direct(uuid), public.chat_open_support(), public.chat_send(uuid, text),
  public.chat_mark_read(uuid), public.chat_overview(), public.chat_staff_directory() to authenticated;
