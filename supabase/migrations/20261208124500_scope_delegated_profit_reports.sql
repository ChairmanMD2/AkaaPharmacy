-- Profit reporting can be delegated, but never across another branch.
-- Raw wholesale/cost-price lookup remains administrator-only in get_drug_costs().

create or replace function public.profit_report(p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  v_branch uuid;
  v_rev numeric;
  v_cogs numeric;
  v_nocost int;
  v_top jsonb;
  v_ref numeric;
  v_rec numeric;
begin
  select * into me from public.profiles where id=auth.uid() and is_active;
  if me.id is null or not public.has_staff_permission('profit_report') then
    raise exception 'You do not have permission to view profit information' using errcode='42501';
  end if;
  v_branch := case when me.role='admin' then null else me.branch_id end;

  select coalesce(sum(si.line_total),0), coalesce(sum(si.unit_cost*si.quantity),0),
    count(*) filter (where si.unit_cost=0)
  into v_rev,v_cogs,v_nocost
  from public.sale_items si
  join public.sales s on s.id=si.sale_id
  where s.status='completed' and s.sold_at between p_from and p_to
    and (v_branch is null or s.branch_id=v_branch);

  select coalesce(sum(sri.refund_amount),0),
    coalesce(sum(si.unit_cost*sri.quantity) filter (where sri.restocked),0)
  into v_ref,v_rec
  from public.sale_return_items sri
  join public.sale_returns sr on sr.id=sri.return_id
  join public.sale_items si on si.id=sri.sale_item_id
  where sr.created_at between p_from and p_to
    and (v_branch is null or sr.branch_id=v_branch);

  select coalesce(jsonb_agg(x.t order by x.p desc),'[]'::jsonb) into v_top
  from (
    select sum(si.line_total-si.unit_cost*si.quantity) as p,
      jsonb_build_object('name',d.name,'qty',sum(si.quantity),'revenue',sum(si.line_total),
        'cost',sum(si.unit_cost*si.quantity),'profit',sum(si.line_total-si.unit_cost*si.quantity)) as t
    from public.sale_items si
    join public.sales s on s.id=si.sale_id
    join public.drugs d on d.id=si.drug_id
    where s.status='completed' and s.sold_at between p_from and p_to
      and (v_branch is null or s.branch_id=v_branch)
    group by d.id,d.name order by 1 desc limit 15
  ) x;

  return jsonb_build_object('revenue',v_rev,'refunds',v_ref,'cost_of_goods',v_cogs-v_rec,
    'gross_profit',v_rev-v_ref-(v_cogs-v_rec),'lines_without_cost',v_nocost,'top_products',v_top);
end
$function$;
