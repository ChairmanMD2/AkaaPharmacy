-- Expand transaction-chain auditing and add an indexed, filtered audit search.
-- The immutable order_events stream is included alongside row-level audit entries.

drop trigger if exists audit_delivery_jobs on public.delivery_jobs;
create trigger audit_delivery_jobs after insert or update on public.delivery_jobs
for each row execute function public.audit_row();

drop trigger if exists audit_stock_receipt_items on public.stock_receipt_items;
create trigger audit_stock_receipt_items after insert or update on public.stock_receipt_items
for each row execute function public.audit_row();

create index if not exists audit_log_created_at_id_idx
  on public.audit_log (created_at desc, id desc);
create index if not exists audit_log_actor_created_at_idx
  on public.audit_log (actor, created_at desc);
create index if not exists audit_log_record_idx
  on public.audit_log (table_name, record_id, created_at desc);
create index if not exists order_events_order_created_idx
  on public.order_events (order_id, created_at desc);

create or replace function public.admin_search_audit(
  p_query text default null,
  p_table text default null,
  p_action text default null,
  p_actor text default null,
  p_record text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_limit integer default 200,
  p_offset integer default 0
)
returns table(
  id bigint,
  created_at timestamptz,
  actor uuid,
  actor_name text,
  actor_email text,
  action text,
  table_name text,
  record_id text,
  old_data jsonb,
  new_data jsonb,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  perform public.assert_staff_permission('history');

  return query
  with all_events as (
    select
      a.id,
      a.created_at,
      a.actor,
      a.action,
      a.table_name,
      a.record_id,
      a.old_data,
      a.new_data
    from public.audit_log a

    union all

    select
      (-e.id)::bigint as id,
      e.created_at,
      e.actor,
      'order_status'::text as action,
      'order_events'::text as table_name,
      e.order_id::text as record_id,
      jsonb_build_object('from_status', e.from_status) as old_data,
      jsonb_build_object('to_status', e.to_status, 'note', e.note) as new_data
    from public.order_events e
  ), named_events as (
    select
      e.*,
      coalesce(nullif(p.full_name,''), p.email, 'Unknown staff member') as actor_name,
      p.email as actor_email
    from all_events e
    left join public.profiles p on p.id = e.actor
  ), filtered as (
    select *
    from named_events e
    where (nullif(trim(p_query),'') is null
      or concat_ws(' ',e.actor_name,e.actor_email,e.actor::text,e.action,e.table_name,e.record_id,
          e.old_data::text,e.new_data::text) ilike '%' || trim(p_query) || '%')
      and (nullif(trim(p_table),'') is null or e.table_name = p_table)
      and (nullif(trim(p_action),'') is null or e.action = p_action)
      and (nullif(trim(p_actor),'') is null or concat_ws(' ',e.actor::text,e.actor_name,e.actor_email) ilike '%' || trim(p_actor) || '%')
      and (nullif(trim(p_record),'') is null or e.record_id ilike '%' || trim(p_record) || '%')
      and (p_from is null or e.created_at >= p_from)
      and (p_to is null or e.created_at <= p_to)
  )
  select f.id,f.created_at,f.actor,f.actor_name,f.actor_email,f.action,f.table_name,f.record_id,
    f.old_data,f.new_data,count(*) over() as total_count
  from filtered f
  order by f.created_at desc,f.id desc
  limit greatest(1,least(coalesce(p_limit,200),500))
  offset greatest(0,coalesce(p_offset,0));
end
$function$;

revoke all on function public.admin_search_audit(text,text,text,text,text,timestamptz,timestamptz,integer,integer) from public, anon;
grant execute on function public.admin_search_audit(text,text,text,text,text,timestamptz,timestamptz,integer,integer) to authenticated;

comment on function public.admin_search_audit(text,text,text,text,text,timestamptz,timestamptz,integer,integer) is
  'Administrator duty-gated search across immutable row audit logs and order status events. Supports actor, action, table, record and date filters.';
