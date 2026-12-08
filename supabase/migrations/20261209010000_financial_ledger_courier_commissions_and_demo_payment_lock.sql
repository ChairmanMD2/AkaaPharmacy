-- AKAA PHARMACY customer payment hardening, full financial ledger and delivery settlements.

-- Never expose or accept test/demo payments from the customer storefront.
insert into public.app_settings(key,value,updated_at)
values ('customer_demo_payments_enabled','false'::jsonb,now())
on conflict(key) do update set value='false'::jsonb,updated_at=now();

insert into public.app_settings(key,value,updated_at)
values ('business_name','"AKAA PHARMACY"'::jsonb,now())
on conflict(key) do update set value='"AKAA PHARMACY"'::jsonb,updated_at=now();

insert into public.app_settings(key,value,updated_at)
values ('courier_commission_rate','0.30'::jsonb,now())
on conflict(key) do nothing;

-- Replace only the customer-facing payment-info RPC contract; keep bank information private to signed-in customers.
create or replace function public.customer_payment_info()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $function$
  select jsonb_build_object(
    'business_name',coalesce((select value #>> '{}' from public.app_settings where key='business_name'),'AKAA PHARMACY'),
    'bank_name',coalesce((select value #>> '{}' from public.app_settings where key='bank_name'),''),
    'bank_account_name',coalesce((select value #>> '{}' from public.app_settings where key='bank_account_name'),''),
    'bank_account_number',coalesce((select value #>> '{}' from public.app_settings where key='bank_account_number'),''),
    'demo_enabled',false,
    'paystack_enabled',coalesce((select (value #>> '{}')::boolean from public.app_settings where key='paystack_enabled'),false)
  )
$function$;

-- Block demo submissions even if a future settings change accidentally re-enables the old flag.
do $$
declare
  v_definition text;
  v_old text := 'p_method not in (''bank_transfer'',''demo'')';
  v_new text := 'p_method not in (''bank_transfer'')';
begin
  select pg_catalog.pg_get_functiondef('public.customer_submit_payment(uuid,text,text)'::regprocedure)
    into v_definition;
  if v_definition is null or pg_catalog.strpos(v_definition,v_old)=0 then
    raise exception 'Could not locate the current customer payment method guard';
  end if;
  if (pg_catalog.length(v_definition)-pg_catalog.length(pg_catalog.replace(v_definition,v_old,''))) / pg_catalog.length(v_old) <> 1 then
    raise exception 'Expected exactly one customer payment method guard';
  end if;
  execute pg_catalog.replace(v_definition,v_old,v_new);
end
$$;

-- Permission key for a complete ledger, distinct from the narrower sales and expense reports.
insert into public.staff_permission_catalog(permission_key,module,label,description,sensitive,sort_order)
values (
  'financial_ledger','Finance','View full financial ledger',
  'Search sales, payments, customer credit, refunds, expenses and courier commission accruals and payouts',
  true,455
)
on conflict(permission_key) do update set
  module=excluded.module,label=excluded.label,description=excluded.description,
  sensitive=excluded.sensitive,sort_order=excluded.sort_order;

create table if not exists public.courier_commissions (
  id uuid primary key default gen_random_uuid(),
  delivery_job_id uuid not null unique references public.delivery_jobs(id) on delete restrict,
  order_id uuid references public.orders(id) on delete set null,
  branch_id uuid references public.branches(id) on delete restrict,
  payee_user_id uuid references public.profiles(id) on delete set null,
  payee_name text not null,
  payee_role text,
  commission_rate numeric(6,5) not null default 0.30 check (commission_rate >= 0 and commission_rate <= 1),
  commission_base numeric(14,2) not null default 0 check (commission_base >= 0),
  commission_amount numeric(14,2) not null default 0 check (commission_amount >= 0),
  status text not null default 'earned' check (status in ('earned','approved','paid','cancelled')),
  earned_at timestamptz not null default now(),
  approved_by uuid references public.profiles(id) on delete set null,
  approved_at timestamptz,
  paid_by uuid references public.profiles(id) on delete set null,
  paid_at timestamptz,
  payout_id uuid,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists courier_commissions_payee_idx
  on public.courier_commissions(payee_user_id,status,earned_at desc);
create index if not exists courier_commissions_branch_idx
  on public.courier_commissions(branch_id,earned_at desc);

create table if not exists public.courier_commission_payouts (
  id uuid primary key default gen_random_uuid(),
  payee_user_id uuid references public.profiles(id) on delete set null,
  payee_name text not null,
  branch_id uuid references public.branches(id) on delete set null,
  amount numeric(14,2) not null check (amount > 0),
  method text not null check (method in ('cash','bank_transfer','pos_terminal','other')),
  reference text,
  note text,
  status text not null default 'paid' check (status in ('paid','reversed')),
  requested_by uuid references public.profiles(id) on delete set null,
  paid_by uuid references public.profiles(id) on delete set null,
  paid_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists courier_commission_payouts_payee_idx
  on public.courier_commission_payouts(payee_user_id,paid_at desc);

alter table public.courier_commissions
  add constraint courier_commissions_payout_fk
  foreign key (payout_id) references public.courier_commission_payouts(id) on delete set null;

alter table public.courier_commissions enable row level security;
alter table public.courier_commission_payouts enable row level security;
revoke all on public.courier_commissions from anon,authenticated;
revoke all on public.courier_commission_payouts from anon,authenticated;
grant select on public.courier_commissions to authenticated;
grant select on public.courier_commission_payouts to authenticated;

drop policy if exists courier_commissions_read_own_or_finance on public.courier_commissions;
create policy courier_commissions_read_own_or_finance
on public.courier_commissions for select to authenticated
using (payee_user_id=auth.uid() or 'financial_ledger'=any(public.my_staff_permissions()));

drop policy if exists courier_payouts_read_own_or_finance on public.courier_commission_payouts;
create policy courier_payouts_read_own_or_finance
on public.courier_commission_payouts for select to authenticated
using (payee_user_id=auth.uid() or 'financial_ledger'=any(public.my_staff_permissions()));

-- Automatically accrue 30% of the delivery charge when a job reaches Delivered.
-- The commission is based on the delivery fee, never on the value of the medicines.
create or replace function public.accrue_courier_commission()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  order_row public.orders;
  payee public.profiles;
  v_rate numeric(6,5);
  v_base numeric(14,2);
begin
  if new.status <> 'delivered' then return new; end if;
  if tg_op='UPDATE' and old.status='delivered' then return new; end if;

  select * into order_row from public.orders where id=new.order_id;
  if not found then return new; end if;

  select coalesce((value #>> '{}')::numeric,0.30)
    into v_rate from public.app_settings where key='courier_commission_rate';
  v_rate := greatest(0,least(1,coalesce(v_rate,0.30)));
  v_base := greatest(0,coalesce(order_row.delivery_fee,0));

  select * into payee from public.profiles where id=new.assigned_to;

  insert into public.courier_commissions(
    delivery_job_id,order_id,branch_id,payee_user_id,payee_name,payee_role,
    commission_rate,commission_base,commission_amount,status,earned_at,note
  ) values (
    new.id,order_row.id,new.branch_id,new.assigned_to,
    coalesce(nullif(trim(payee.full_name),''),nullif(trim(new.courier_name),''),nullif(trim(new.provider),''),'Unassigned courier'),
    payee.role::text,v_rate,v_base,round(v_base*v_rate,2),'earned',
    coalesce(new.delivered_at,now()),
    'Automatically accrued at successful delivery: commission rate applied to the delivery fee only'
  )
  on conflict(delivery_job_id) do nothing;

  return new;
end
$function$;

drop trigger if exists accrue_courier_commission_on_delivery on public.delivery_jobs;
create trigger accrue_courier_commission_on_delivery
after insert or update of status on public.delivery_jobs
for each row execute function public.accrue_courier_commission();
revoke all on function public.accrue_courier_commission() from public,anon,authenticated;

-- Single-payee settlement protects against combining different riders in one payout.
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

  select count(*),count(distinct coalesce(payee_user_id,'00000000-0000-0000-0000-000000000000'::uuid)),
         min(payee_user_id),min(payee_name),min(branch_id),sum(commission_amount)
    into v_count,v_count,v_payee,v_name,v_branch,v_amount
  from public.courier_commissions
  where id=any(p_commission_ids) and status in ('earned','approved')
  for update;

  if v_count <> cardinality(p_commission_ids) then
    raise exception 'Some selected commissions are missing or already settled';
  end if;
  if (select count(distinct coalesce(payee_user_id,'00000000-0000-0000-0000-000000000000'::uuid))
      from public.courier_commissions where id=any(p_commission_ids)) > 1 then
    raise exception 'Settle one courier or rider at a time';
  end if;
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

create table if not exists public.delivery_reviews (
  id uuid primary key default gen_random_uuid(),
  delivery_job_id uuid not null unique references public.delivery_jobs(id) on delete restrict,
  order_id uuid not null references public.orders(id) on delete restrict,
  customer_id uuid not null references public.profiles(id) on delete restrict,
  courier_id uuid references public.profiles(id) on delete set null,
  rating smallint not null check(rating between 1 and 5),
  comment text,
  created_at timestamptz not null default now()
);
create index if not exists delivery_reviews_courier_idx on public.delivery_reviews(courier_id,created_at desc);
alter table public.delivery_reviews enable row level security;
revoke all on public.delivery_reviews from anon,authenticated;
grant select on public.delivery_reviews to authenticated;
drop policy if exists delivery_reviews_read_related on public.delivery_reviews;
create policy delivery_reviews_read_related on public.delivery_reviews
for select to authenticated
using (
  customer_id=auth.uid()
  or courier_id=auth.uid()
  or 'financial_ledger'=any(public.my_staff_permissions())
);

create or replace function public.customer_rate_delivery(
  p_order uuid,
  p_rating smallint,
  p_comment text default null
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  me public.profiles;
  o public.orders;
  j public.delivery_jobs;
  v_id uuid;
begin
  me:=public.assert_role('customer');
  if p_rating is null or p_rating<1 or p_rating>5 then raise exception 'Choose a rating from 1 to 5'; end if;
  select * into o from public.orders where id=p_order and created_by=me.id and channel='online';
  if not found then raise exception 'Customer order not found'; end if;
  if o.status<>'delivered' then raise exception 'You can rate this delivery after it has been delivered'; end if;
  select * into j from public.delivery_jobs where order_id=p_order and status='delivered'
    order by delivered_at desc nulls last limit 1;
  if not found then raise exception 'No completed delivery is available to rate'; end if;
  insert into public.delivery_reviews(delivery_job_id,order_id,customer_id,courier_id,rating,comment)
  values(j.id,p_order,me.id,j.assigned_to,p_rating,left(nullif(trim(p_comment),''),1000))
  returning id into v_id;
  return v_id;
exception
  when unique_violation then raise exception 'This delivery has already been rated';
end
$function$;

revoke all on function public.customer_rate_delivery(uuid,smallint,text) from public,anon;
grant execute on function public.customer_rate_delivery(uuid,smallint,text) to authenticated;

-- Complete searchable ledger: bookings, sales, payments, credit, refunds, expenses and courier settlements.
create or replace function public.admin_financial_ledger(
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_branch uuid default null,
  p_type text default null,
  p_status text default null,
  p_staff uuid default null,
  p_query text default null,
  p_limit integer default 200,
  p_offset integer default 0
)
returns table(
  event_id text,
  occurred_at timestamptz,
  entry_type text,
  reference text,
  description text,
  direction text,
  amount numeric,
  debit numeric,
  credit numeric,
  status text,
  branch_id uuid,
  branch_name text,
  actor_id uuid,
  actor_name text,
  counterparty text,
  related_id uuid,
  is_cash_movement boolean,
  metadata jsonb,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
begin
  perform public.assert_staff_permission('financial_ledger');

  return query
  with events as (
    select
      'order:'||o.id::text as event_id,o.created_at as occurred_at,
      'customer_order'::text as entry_type,o.order_no as reference,
      'Online customer order'::text as description,'memo'::text as direction,
      o.total::numeric as amount,0::numeric as debit,0::numeric as credit,
      o.status::text as status,o.branch_id,o.created_by as actor_id,
      coalesce(o.customer_name,'Customer')::text as counterparty,o.id as related_id,
      false as is_cash_movement,
      jsonb_build_object('fulfilment',o.fulfilment,'payment_status',o.customer_payment_status,
        'payment_method',o.customer_payment_method,'review_status',o.review_status,
        'reviewed_by',o.reviewed_by,'reviewed_at',o.reviewed_at) as metadata
    from public.orders o

    union all
    select
      'sale:'||s.id::text,s.sold_at,'sale',s.receipt_no,
      case when s.channel='online' then 'Online sale' else 'POS sale' end,
      'income',s.total,0::numeric,s.total,s.status,s.branch_id,s.cashier_id,
      coalesce(s.customer_id::text,'Walk-in customer'),s.id,false,
      jsonb_build_object('channel',s.channel,'order_id',s.order_id,'subtotal',s.subtotal,
        'discount',s.discount,'services_total',s.services_total,'voided_by',s.voided_by,
        'voided_at',s.voided_at,'void_reason',s.void_reason)
    from public.sales s

    union all
    select
      'payment:'||p.id::text,p.created_at,'payment',coalesce(p.receipt_no,p.reference,p.id::text),
      'Payment received: '||p.method,
      case when p.status='verified' then 'income' else 'pending_in' end,
      p.amount,0::numeric,p.amount,p.status,p.branch_id,p.created_by,
      coalesce(o.customer_name,s.customer_id::text,'Customer / sale'),coalesce(p.order_id,p.sale_id),
      p.status='verified',
      jsonb_build_object('method',p.method,'reference',p.reference,'verified_by',p.verified_by,
        'verified_at',p.verified_at,'sale_id',p.sale_id,'order_id',p.order_id,'note',p.note)
    from public.payments p
    left join public.orders o on o.id=p.order_id
    left join public.sales s on s.id=p.sale_id

    union all
    select
      'expense:'||e.id::text,e.created_at,'expense',e.id::text,e.description,
      'outgoing',coalesce(e.total_cost,e.unit_cost*e.quantity),coalesce(e.total_cost,e.unit_cost*e.quantity),
      0::numeric,case when e.is_deleted then 'deleted' else 'recorded' end,
      e.branch_id,e.created_by,e.category,e.id,false,
      jsonb_build_object('expense_date',e.expense_date,'unit_cost',e.unit_cost,
        'quantity',e.quantity,'notes',e.notes,'deleted_by',e.deleted_by,'deleted_at',e.deleted_at)
    from public.expenses e

    union all
    select
      'credit:'||c.id::text,c.created_at,'customer_credit',c.reference,c.description,
      case when c.credit>0 then 'income' else 'credit_debit' end,
      greatest(c.debit,c.credit),c.debit,c.credit,c.entry_type,c.branch_id,c.actor_id,
      c.account_id::text,coalesce(c.sale_id,c.payment_id),c.credit>0,
      jsonb_build_object('account_id',c.account_id,'sale_id',c.sale_id,'payment_id',c.payment_id,
        'repayment_id',c.repayment_id,'due_date',c.due_date,'reverses_entry_id',c.reverses_entry_id)
    from public.customer_credit_ledger c

    union all
    select
      'refund:'||r.id::text,r.created_at,'refund',r.return_no,
      'Sale refund: '||r.reason,'outgoing',r.refund_amount,r.refund_amount,0::numeric,
      'recorded',r.branch_id,r.created_by,r.refund_method,r.sale_id,false,
      jsonb_build_object('refund_reference',r.refund_reference,'reason',r.reason)
    from public.sale_returns r

    union all
    select
      'commission:'||c.id::text,c.earned_at,'courier_commission',
      c.delivery_job_id::text,'Courier commission accrued',
      'payable',c.commission_amount,c.commission_amount,0::numeric,c.status,
      c.branch_id,c.payee_user_id,c.payee_name,c.delivery_job_id,false,
      jsonb_build_object('commission_rate',c.commission_rate,'commission_base',c.commission_base,
        'payee_role',c.payee_role,'approved_by',c.approved_by,'approved_at',c.approved_at,
        'paid_at',c.paid_at,'payout_id',c.payout_id)
    from public.courier_commissions c

    union all
    select
      'commission_payout:'||p.id::text,p.paid_at,'courier_commission_payout',
      coalesce(p.reference,p.id::text),'Courier / rider commission payout',
      'outgoing',p.amount,p.amount,0::numeric,p.status,p.branch_id,p.paid_by,p.payee_name,p.id,true,
      jsonb_build_object('payee_user_id',p.payee_user_id,'method',p.method,
        'reference',p.reference,'note',p.note,'requested_by',p.requested_by)
    from public.courier_commission_payouts p
  ),
  named as (
    select e.*,b.name as branch_name,
      coalesce(nullif(trim(a.full_name),''),a.email,'System') as actor_name
    from events e
    left join public.branches b on b.id=e.branch_id
    left join public.profiles a on a.id=e.actor_id
  ),
  filtered as (
    select *
    from named n
    where (p_from is null or n.occurred_at>=p_from)
      and (p_to is null or n.occurred_at<=p_to)
      and (p_branch is null or n.branch_id=p_branch)
      and (nullif(trim(p_type),'') is null or n.entry_type=p_type)
      and (nullif(trim(p_status),'') is null or n.status=p_status)
      and (p_staff is null or n.actor_id=p_staff)
      and (nullif(trim(p_query),'') is null or concat_ws(' ',
        n.reference,n.description,n.entry_type,n.status,n.actor_name,n.counterparty,
        n.branch_name,n.metadata::text) ilike '%'||trim(p_query)||'%')
  )
  select
    f.event_id,f.occurred_at,f.entry_type,f.reference,f.description,f.direction,
    f.amount,f.debit,f.credit,f.status,f.branch_id,f.branch_name,f.actor_id,
    f.actor_name,f.counterparty,f.related_id,f.is_cash_movement,f.metadata,
    count(*) over() as total_count
  from filtered f
  order by f.occurred_at desc,f.event_id desc
  limit greatest(1,least(coalesce(p_limit,200),500))
  offset greatest(0,coalesce(p_offset,0));
end
$function$;

revoke all on function public.admin_financial_ledger(timestamptz,timestamptz,uuid,text,text,uuid,text,integer,integer) from public,anon;
grant execute on function public.admin_financial_ledger(timestamptz,timestamptz,uuid,text,text,uuid,text,integer,integer) to authenticated;
