-- Branch-scoped manual consumption-rate overrides with sales-derived usage and cover projections.
create table if not exists public.drug_consumption_rates (
  branch_id uuid not null references public.branches(id) on delete cascade,
  drug_id uuid not null references public.drugs(id) on delete cascade,
  daily_rate_override numeric(12,3) check (daily_rate_override is null or daily_rate_override >= 0),
  note text,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  primary key (branch_id, drug_id)
);

alter table public.drug_consumption_rates enable row level security;
revoke all on public.drug_consumption_rates from anon, authenticated;

create or replace function public.get_consumption_rates(
  p_branch uuid default null,
  p_days integer default 30
)
returns table (
  drug_id uuid,
  drug_name text,
  generic_name text,
  unit_type text,
  stock_available bigint,
  units_sold numeric,
  average_daily_consumption numeric,
  daily_rate_override numeric,
  effective_daily_rate numeric,
  stock_cover_days numeric,
  rate_note text,
  rate_updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  v_branch uuid;
  v_days integer := greatest(1, least(coalesce(p_days,30),365));
begin
  me := public.assert_staff_permission('consumption_rates');
  v_branch := coalesce(p_branch, me.branch_id);
  if v_branch is null then
    raise exception 'Select a branch before viewing consumption rates';
  end if;
  if me.role <> 'admin' and v_branch is distinct from me.branch_id then
    raise exception 'You can only view consumption rates for your assigned branch'
      using errcode='42501';
  end if;

  return query
  with sold as (
    select si.drug_id, sum(si.quantity)::numeric as units_sold
    from public.sale_items si
    join public.sales s on s.id=si.sale_id
    where s.branch_id=v_branch
      and s.status='completed'
      and s.sold_at >= now() - make_interval(days => v_days)
      and s.sold_at <= now()
    group by si.drug_id
  ),
  stock as (
    select b.drug_id,
      sum(greatest(b.quantity_remaining-b.quantity_reserved,0))::bigint as stock_available
    from public.drug_batches b
    where b.branch_id=v_branch and b.expiry_date >= current_date
    group by b.drug_id
  )
  select
    d.id,
    d.name,
    d.generic_name,
    d.unit_type,
    coalesce(st.stock_available,0)::bigint,
    coalesce(s.units_sold,0)::numeric,
    round(coalesce(s.units_sold,0)/v_days,3)::numeric,
    r.daily_rate_override,
    coalesce(r.daily_rate_override,round(coalesce(s.units_sold,0)/v_days,3))::numeric,
    case
      when coalesce(r.daily_rate_override,round(coalesce(s.units_sold,0)/v_days,3)) > 0
      then round(coalesce(st.stock_available,0)::numeric /
        coalesce(r.daily_rate_override,round(coalesce(s.units_sold,0)/v_days,3)),1)
      else null
    end::numeric,
    r.note,
    r.updated_at
  from public.drugs d
  left join sold s on s.drug_id=d.id
  left join stock st on st.drug_id=d.id
  left join public.drug_consumption_rates r
    on r.drug_id=d.id and r.branch_id=v_branch
  where d.is_active
  order by d.name;
end
$function$;

create or replace function public.set_consumption_rate(
  p_drug uuid,
  p_daily_rate numeric,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  v_branch uuid;
  v_old jsonb;
  v_new jsonb;
begin
  me := public.assert_staff_permission('consumption_rates');
  v_branch := me.branch_id;
  if v_branch is null then
    raise exception 'Your account has no assigned branch';
  end if;
  if p_drug is null then raise exception 'Select a product'; end if;
  if p_daily_rate is not null and (p_daily_rate < 0 or p_daily_rate > 100000000) then
    raise exception 'Enter a valid non-negative daily consumption rate';
  end if;
  if not exists(select 1 from public.drugs where id=p_drug and is_active) then
    raise exception 'Product not found or inactive';
  end if;

  select to_jsonb(r) into v_old
  from public.drug_consumption_rates r
  where r.branch_id=v_branch and r.drug_id=p_drug;

  if p_daily_rate is null then
    delete from public.drug_consumption_rates
    where branch_id=v_branch and drug_id=p_drug;
    v_new := jsonb_build_object(
      'branch_id',v_branch,'drug_id',p_drug,
      'daily_rate_override',null,'note',null,
      'updated_by',me.id,'updated_at',now()
    );
  else
    insert into public.drug_consumption_rates(
      branch_id,drug_id,daily_rate_override,note,updated_by,updated_at
    ) values (
      v_branch,p_drug,round(p_daily_rate,3),nullif(left(trim(coalesce(p_note,'')),500),''),me.id,now()
    )
    on conflict(branch_id,drug_id) do update set
      daily_rate_override=excluded.daily_rate_override,
      note=excluded.note,
      updated_by=excluded.updated_by,
      updated_at=excluded.updated_at;
    select to_jsonb(r) into v_new
    from public.drug_consumption_rates r
    where r.branch_id=v_branch and r.drug_id=p_drug;
  end if;

  insert into public.audit_log(actor,action,table_name,record_id,old_data,new_data)
  values (
    me.id,
    'set_consumption_rate',
    'drug_consumption_rates',
    v_branch::text||':'||p_drug::text,
    v_old,
    v_new
  );

  return jsonb_build_object('ok',true,'branch_id',v_branch,'drug_id',p_drug,
    'daily_rate_override',p_daily_rate,'updated_at',now());
end
$function$;

revoke all on function public.get_consumption_rates(uuid,integer) from public, anon;
revoke all on function public.set_consumption_rate(uuid,numeric,text) from public, anon;
grant execute on function public.get_consumption_rates(uuid,integer) to authenticated;
grant execute on function public.set_consumption_rate(uuid,numeric,text) to authenticated;

comment on table public.drug_consumption_rates is
  'Branch-specific manual daily consumption-rate overrides. Actual average sales rate is derived from completed sales.';
comment on function public.get_consumption_rates(uuid,integer) is
  'Returns completed-sales daily average, manual rate if set, available non-expired stock and projected days of stock cover; requires consumption_rates duty.';
comment on function public.set_consumption_rate(uuid,numeric,text) is
  'Sets or resets one branch/product daily consumption-rate override; writes an audit_log row and requires consumption_rates duty.';
