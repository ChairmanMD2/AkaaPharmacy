-- 1. Job titles created before chat existed never got the chat duties. Give every title team chat, and the titles whose
--    base role answers customers (cashier, pharmacist, admin) the customer-chat duty, matching the role defaults.
insert into public.staff_job_role_permissions(job_role_id, permission_key)
select r.id, 'chat' from public.staff_job_roles r
where not exists (select 1 from public.staff_job_role_permissions p where p.job_role_id = r.id and p.permission_key = 'chat');

insert into public.staff_job_role_permissions(job_role_id, permission_key)
select r.id, 'chat_support' from public.staff_job_roles r
where r.base_role in ('cashier', 'pharmacist', 'admin')
  and not exists (select 1 from public.staff_job_role_permissions p where p.job_role_id = r.id and p.permission_key = 'chat_support');

-- 2. Staff who open the shop in testing mode can now try the help chat too (their own thread, answered by the chat team).
create or replace function public.chat_open_support()
returns uuid language plpgsql security definer set search_path = ''
as $$
declare me public.profiles; v uuid;
begin
  select * into me from public.profiles where id = auth.uid() and is_active;
  if me.id is null then raise exception 'Please sign in again'; end if;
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
    if me.id = r.customer_id then
      perform public.notify_duty('chat_support', null, 'chat_customer', 'Customer message: ' || me.full_name, snippet, '/chat?room=' || p_room::text, null, 'urgent');
    else
      perform public.notify_user(r.customer_id, 'chat', 'Message from AKAA PHARMACY', snippet, '/shop#help', null, 'info');
    end if;
  end if;
  return v;
end $$;
