-- Administrator "Download a full backup": lists the business tables, reads them page by page, and records the download.
-- Secret/transient tables are never exported: push signing keys, devices registered for alerts, sign-in attempt counters.
-- New tables added later are included automatically.

create or replace function public.backup_exportable_tables()
returns setof text language sql stable security definer set search_path = ''
as $$
  select c.relname::text from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
    and c.relname not in ('push_config', 'push_subscriptions', 'auth_attempts', 'paystack_verify_attempts')
  order by c.relname
$$;
revoke all on function public.backup_exportable_tables() from public, anon, authenticated;

create or replace function public.admin_backup_tables()
returns table(table_name text, row_count bigint)
language plpgsql stable security definer set search_path = ''
as $$
declare t text; n bigint;
begin
  perform public.assert_role('admin');
  for t in select * from public.backup_exportable_tables() loop
    execute format('select count(*) from public.%I', t) into n;
    table_name := t; row_count := n; return next;
  end loop;
end $$;

create or replace function public.admin_backup_page(p_table text, p_offset integer, p_limit integer default 500)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare ord text; out jsonb;
begin
  perform public.assert_role('admin');
  if p_table is null or not exists (select 1 from public.backup_exportable_tables() x where x = p_table) then
    raise exception 'That table cannot be backed up';
  end if;
  if p_offset is null or p_offset < 0 then raise exception 'Invalid position'; end if;
  p_limit := least(greatest(coalesce(p_limit, 500), 1), 1000);
  select string_agg(quote_ident(a.attname), ',' order by k.ord) into ord
  from pg_index i
  cross join lateral unnest(i.indkey) with ordinality as k(attnum, ord)
  join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
  where i.indrelid = ('public.' || quote_ident(p_table))::regclass and i.indisprimary;
  execute format('select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from (select * from public.%I order by %s offset %s limit %s) t',
    p_table, coalesce(ord, 'ctid'), p_offset, p_limit) into out;
  return out;
end $$;

create or replace function public.admin_backup_record(p_tables integer, p_rows bigint, p_encrypted boolean default false)
returns void language plpgsql security definer set search_path = ''
as $$
declare me public.profiles;
begin
  me := public.assert_role('admin');
  insert into public.audit_log(actor, action, table_name, record_id, old_data, new_data)
  values (me.id, 'backup_downloaded', 'backup', null, null,
          jsonb_build_object('tables', p_tables, 'rows', p_rows, 'encrypted', coalesce(p_encrypted, false)));
end $$;

create or replace function public.admin_backup_last()
returns timestamptz language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.assert_role('admin');
  return (select max(created_at) from public.audit_log where action = 'backup_downloaded');
end $$;

revoke all on function public.admin_backup_tables() from public, anon;
revoke all on function public.admin_backup_page(text, integer, integer) from public, anon;
revoke all on function public.admin_backup_record(integer, bigint, boolean) from public, anon;
revoke all on function public.admin_backup_last() from public, anon;
grant execute on function public.admin_backup_tables() to authenticated;
grant execute on function public.admin_backup_page(text, integer, integer) to authenticated;
grant execute on function public.admin_backup_record(integer, bigint, boolean) to authenticated;
grant execute on function public.admin_backup_last() to authenticated;
