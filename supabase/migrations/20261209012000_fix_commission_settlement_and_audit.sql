-- Correct the commission settlement routine, backfill demo delivery commission records,
-- and ensure the new financial records are also present in the immutable audit log.

create or replace function public.admin_settle_courier_commissions(
  p_commission_ids uuid[],
  p_method text,
  p_reference text default null,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  me public.profiles;
  v_payee uuid;
  v_name text;
  v_branch uuid;
  v_amount numeric(14,2);
  v_count integer;
  v_payee_count integer;
  v_payout uuid;
  v_reference text := nullif(trim(p_reference),'');
begin
  me := public.assert_role('admin');
  if p_commission_ids is null or cardinality(p_commission_ids)=0 then
    raise exception 'Select at least one earned commission';
  end if;
  if p_method not in ('cash','bank_transfer','pos_terminal','other') then
    raise exception 'Select a valid payout method';
  end if;

  select count(*) into v_count
  from public.courier_commissions
  where id=any(p_commission_ids) and status in ('earned','approved');

  if v_count <> cardinality(p_commission_ids) then
    raise exception 'Some selected commissions are missing or already settled';
  end if;

  select count(distinct coalesce(payee_user_id,'00000000-0000-0000-0000-000000000000'::uuid))
    into v_payee_count
  from public.courier_commissions
  where id=any(p_commission_ids) and status in ('earned','approved');
  if v_payee_count <> 1 then raise exception 'Settle one courier or rider at a time'; end if;

  select payee_user_id,payee_name,branch_id
    into v_payee,v_name,v_branch
  from public.courier_commissions
  where id=any(p_commission_ids) and status in ('earned','approved')
  order by created_at
  limit 1;

  select sum(commission_amount) into v_amount
  from public.courier_commissions
  where id=any(p_commission_ids) and status in ('earned','approved');

  if v_amount is null or v_amount<=0 then raise exception 'The selected commissions have no payable balance'; end if;

  insert into public.courier_commission_payouts(
    payee_user_id,payee_name,branch_id,amount,method,reference,note,status,requested_by,paid_by,paid_at
  ) values (
    v_payee,coalesce(v_name,'Courier'),v_branch,v_amount,p_method,v_reference,
    left(coalesce(p_note,''),500),'paid',me.id,me.id,now()
  ) returning id into v_payout;

  update public.courier_commissions
  set status='paid',payout_id=v_payout,paid_by=me.id,paid_at=now(),updated_at=now()
  where id=any(p_commission_ids) and status in ('earned','approved');

  insert into public.audit_log(actor,action,table_name,record_id,old_data,new_data)
  values(me.id,'settle_courier_commissions','courier_commission_payouts',v_payout::text,
    jsonb_build_object('commission_ids',p_commission_ids),
    jsonb_build_object('payee',coalesce(v_name,'Courier'),'amount',v_amount,'method',p_method,'reference',v_reference));

  return v_payout;
end
$function$;

revoke all on function public.admin_settle_courier_commissions(uuid[],text,text,text) from public,anon;
grant execute on function public.admin_settle_courier_commissions(uuid[],text,text,text) to authenticated;

-- Existing completed demo deliveries predate the commission table; give them an auditable 30% accrual too.
insert into public.courier_commissions(
  delivery_job_id,order_id,branch_id,payee_user_id,payee_name,payee_role,
  commission_rate,commission_base,commission_amount,status,earned_at,note
)
select
  j.id,o.id,j.branch_id,j.assigned_to,
  coalesce(nullif(trim(p.full_name),''),nullif(trim(j.courier_name),''),nullif(trim(j.provider),''),'Unassigned courier'),
  p.role::text,
  coalesce((select (value #>> '{}')::numeric from public.app_settings where key='courier_commission_rate'),0.30),
  greatest(0,coalesce(o.delivery_fee,0)),
  round(greatest(0,coalesce(o.delivery_fee,0))*coalesce((select (value #>> '{}')::numeric from public.app_settings where key='courier_commission_rate'),0.30),2),
  'earned',coalesce(j.delivered_at,now()),
  'Backfilled for a successful delivery before commission tracking was enabled'
from public.delivery_jobs j
join public.orders o on o.id=j.order_id
left join public.profiles p on p.id=j.assigned_to
where j.status='delivered'
on conflict(delivery_job_id) do nothing;

-- Keep commission and payout mutations in the same immutable audit stream as other staff actions.
drop trigger if exists audit_courier_commissions on public.courier_commissions;
create trigger audit_courier_commissions
after insert or update or delete on public.courier_commissions
for each row execute function public.audit_row();

drop trigger if exists audit_courier_commission_payouts on public.courier_commission_payouts;
create trigger audit_courier_commission_payouts
after insert or update or delete on public.courier_commission_payouts
for each row execute function public.audit_row();

drop trigger if exists audit_delivery_reviews on public.delivery_reviews;
create trigger audit_delivery_reviews
after insert or update or delete on public.delivery_reviews
for each row execute function public.audit_row();
