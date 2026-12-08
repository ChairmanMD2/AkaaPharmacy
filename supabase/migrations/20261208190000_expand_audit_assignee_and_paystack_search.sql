-- Extend audit search to resolve linked staff names (assignees, approvers and handlers),
-- and capture the payment gateway transaction lifecycle without copying customer PII.

create or replace function public.audit_paystack_transaction()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  old_payload jsonb;
  new_payload jsonb;
begin
  if tg_op in ('UPDATE','DELETE') then
    old_payload := jsonb_build_object(
      'reference',old.reference,
      'branch_id',old.branch_id,
      'purpose',old.purpose,
      'amount',old.amount,
      'currency',old.currency,
      'status',old.status,
      'channel',old.channel,
      'gateway_response',old.gateway_response,
      'order_id',old.order_id,
      'claimed_order',old.claimed_order,
      'claimed_sale',old.claimed_sale,
      'initiated_by',old.initiated_by,
      'paid_at',old.paid_at,
      'verified_at',old.verified_at
    );
  end if;
  if tg_op in ('INSERT','UPDATE') then
    new_payload := jsonb_build_object(
      'reference',new.reference,
      'branch_id',new.branch_id,
      'purpose',new.purpose,
      'amount',new.amount,
      'currency',new.currency,
      'status',new.status,
      'channel',new.channel,
      'gateway_response',new.gateway_response,
      'order_id',new.order_id,
      'claimed_order',new.claimed_order,
      'claimed_sale',new.claimed_sale,
      'initiated_by',new.initiated_by,
      'paid_at',new.paid_at,
      'verified_at',new.verified_at
    );
  end if;

  insert into public.audit_log(actor,action,table_name,record_id,old_data,new_data)
  values(
    auth.uid(),
    tg_op,
    'paystack_transactions',
    coalesce(new.reference,old.reference),
    old_payload,
    new_payload
  );
  return coalesce(new,old);
end
$function$;

drop trigger if exists audit_paystack_transactions on public.paystack_transactions;
create trigger audit_paystack_transactions
after insert or update or delete on public.paystack_transactions
for each row execute function public.audit_paystack_transaction();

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
set search_path to ''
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
      jsonb_build_object('from_status',e.from_status) as old_data,
      jsonb_build_object('to_status',e.to_status,'note',e.note) as new_data
    from public.order_events e
  ),
  named_events as (
    select
      e.*,
      coalesce(nullif(p.full_name,''),p.email,'Unknown staff member') as actor_name,
      p.email as actor_email,
      coalesce(linked.staff_names,'') as related_staff_names
    from all_events e
    left join public.profiles p on p.id=e.actor
    left join lateral (
      select string_agg(distinct concat_ws(' ',nullif(r.full_name,''),nullif(r.email,'')),' ') as staff_names
      from public.profiles r
      where r.id::text = any(array[
        e.old_data->>'assigned_to',
        e.new_data->>'assigned_to',
        e.old_data->>'staff_id',
        e.new_data->>'staff_id',
        e.old_data->>'rider_id',
        e.new_data->>'rider_id',
        e.old_data->>'courier_id',
        e.new_data->>'courier_id',
        e.old_data->>'initiated_by',
        e.new_data->>'initiated_by',
        e.old_data->>'issued_by',
        e.new_data->>'issued_by',
        e.old_data->>'accepted_by',
        e.new_data->>'accepted_by',
        e.old_data->>'approved_by',
        e.new_data->>'approved_by',
        e.old_data->>'verified_by',
        e.new_data->>'verified_by',
        e.old_data->>'actor_id',
        e.new_data->>'actor_id',
        e.old_data->>'created_by',
        e.new_data->>'created_by'
      ])
    ) linked on true
  ),
  filtered as (
    select *
    from named_events e
    where (
      nullif(trim(p_query),'') is null
      or concat_ws(' ',
        e.actor_name,e.actor_email,e.actor::text,e.related_staff_names,
        e.action,e.table_name,e.record_id,e.old_data::text,e.new_data::text
      ) ilike '%' || trim(p_query) || '%'
    )
    and (
      nullif(trim(p_table),'') is null
      or e.table_name=p_table
    )
    and (
      nullif(trim(p_action),'') is null
      or e.action=p_action
    )
    and (
      nullif(trim(p_actor),'') is null
      or concat_ws(' ',e.actor::text,e.actor_name,e.actor_email,e.related_staff_names)
        ilike '%' || trim(p_actor) || '%'
    )
    and (
      nullif(trim(p_record),'') is null
      or e.record_id ilike '%' || trim(p_record) || '%'
    )
    and (p_from is null or e.created_at>=p_from)
    and (p_to is null or e.created_at<=p_to)
  )
  select
    f.id,f.created_at,f.actor,f.actor_name,f.actor_email,
    f.action,f.table_name,f.record_id,f.old_data,f.new_data,
    count(*) over() as total_count
  from filtered f
  order by f.created_at desc,f.id desc
  limit greatest(1,least(coalesce(p_limit,200),500))
  offset greatest(0,coalesce(p_offset,0));
end
$function$;

revoke all on function public.audit_paystack_transaction() from public,anon,authenticated;
revoke all on function public.admin_search_audit(text,text,text,text,text,timestamptz,timestamptz,integer,integer) from public,anon;
grant execute on function public.admin_search_audit(text,text,text,text,text,timestamptz,timestamptz,integer,integer) to authenticated;
