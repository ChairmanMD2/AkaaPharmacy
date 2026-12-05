-- Branch-scoped customer credit accounts and immutable receivable ledger.
-- All balance changes are append-only ledger entries. No client writes are granted.
create table if not exists public.customer_credit_accounts (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete restrict,
  branch_id uuid not null references public.branches(id) on delete restrict,
  credit_limit numeric(12,2) not null check (credit_limit > 0),
  is_active boolean not null default true,
  opened_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (customer_id, branch_id)
);

create table if not exists public.customer_credit_repayments (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.customer_credit_accounts(id) on delete restrict,
  branch_id uuid not null references public.branches(id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  method text not null check (method in ('cash','transfer','pos_terminal')),
  reference text,
  status text not null check (status in ('pending_verification','verified','rejected')),
  note text,
  client_id uuid not null default gen_random_uuid(),
  recorded_by uuid not null references public.profiles(id),
  verified_by uuid references public.profiles(id),
  verified_at timestamptz,
  ledger_posted_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists customer_credit_repayments_client_id
  on public.customer_credit_repayments(client_id);
create unique index if not exists customer_credit_repayments_reference
  on public.customer_credit_repayments(branch_id, reference)
  where reference is not null and btrim(reference) <> '';
create index if not exists customer_credit_repayments_branch_status
  on public.customer_credit_repayments(branch_id, status, created_at desc);

create table if not exists public.customer_credit_ledger (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.customer_credit_accounts(id) on delete restrict,
  branch_id uuid not null references public.branches(id) on delete restrict,
  sale_id uuid references public.sales(id) on delete restrict,
  repayment_id uuid references public.customer_credit_repayments(id) on delete restrict,
  payment_id uuid references public.payments(id) on delete restrict,
  entry_type text not null check (entry_type in ('sale_charge','payment','repayment','adjustment','reversal')),
  debit numeric(12,2) not null default 0 check (debit >= 0),
  credit numeric(12,2) not null default 0 check (credit >= 0),
  due_date date,
  reference text,
  description text not null,
  reverses_entry_id uuid references public.customer_credit_ledger(id) on delete restrict,
  actor_id uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check ((debit > 0 and credit = 0) or (credit > 0 and debit = 0)),
  check ((entry_type = 'sale_charge' and sale_id is not null and debit > 0)
      or (entry_type <> 'sale_charge' and (sale_id is null or entry_type = 'reversal'))),
  check ((entry_type = 'reversal') = (reverses_entry_id is not null))
);
create unique index if not exists customer_credit_ledger_sale_charge
  on public.customer_credit_ledger(sale_id) where entry_type = 'sale_charge';
create unique index if not exists customer_credit_ledger_payment
  on public.customer_credit_ledger(payment_id) where payment_id is not null;
create unique index if not exists customer_credit_ledger_repayment
  on public.customer_credit_ledger(repayment_id) where repayment_id is not null and entry_type = 'repayment';
create unique index if not exists customer_credit_ledger_reversal
  on public.customer_credit_ledger(reverses_entry_id) where reverses_entry_id is not null;
create index if not exists customer_credit_ledger_account_created
  on public.customer_credit_ledger(account_id, created_at, id);
create index if not exists customer_credit_ledger_branch_due
  on public.customer_credit_ledger(branch_id, due_date) where due_date is not null;

alter table public.customer_credit_accounts enable row level security;
alter table public.customer_credit_repayments enable row level security;
alter table public.customer_credit_ledger enable row level security;

drop policy if exists customer_credit_accounts_read on public.customer_credit_accounts;
create policy customer_credit_accounts_read on public.customer_credit_accounts
  for select to authenticated using (public.can_see_branch(branch_id));
drop policy if exists customer_credit_repayments_read on public.customer_credit_repayments;
create policy customer_credit_repayments_read on public.customer_credit_repayments
  for select to authenticated using (public.can_see_branch(branch_id));
drop policy if exists customer_credit_ledger_read on public.customer_credit_ledger;
create policy customer_credit_ledger_read on public.customer_credit_ledger
  for select to authenticated using (public.can_see_branch(branch_id));

revoke all on public.customer_credit_accounts from anon, authenticated;
revoke all on public.customer_credit_repayments from anon, authenticated;
revoke all on public.customer_credit_ledger from anon, authenticated;
grant select on public.customer_credit_accounts, public.customer_credit_repayments, public.customer_credit_ledger to authenticated;

create or replace function public.prevent_customer_credit_ledger_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  raise exception 'Customer credit ledger entries are immutable; use a reversal entry';
end
$function$;
drop trigger if exists customer_credit_ledger_immutable on public.customer_credit_ledger;
create trigger customer_credit_ledger_immutable
  before update or delete on public.customer_credit_ledger
  for each row execute function public.prevent_customer_credit_ledger_mutation();

drop trigger if exists customer_credit_accounts_audit on public.customer_credit_accounts;
create trigger customer_credit_accounts_audit after insert or update on public.customer_credit_accounts
  for each row execute function public.audit_row();
drop trigger if exists customer_credit_repayments_audit on public.customer_credit_repayments;
create trigger customer_credit_repayments_audit after insert or update on public.customer_credit_repayments
  for each row execute function public.audit_row();
drop trigger if exists customer_credit_ledger_audit on public.customer_credit_ledger;
create trigger customer_credit_ledger_audit after insert on public.customer_credit_ledger
  for each row execute function public.audit_row();

create or replace view public.customer_credit_balances
with (security_invoker = true)
as
select a.id as account_id, a.customer_id, a.branch_id, a.credit_limit, a.is_active,
       c.full_name, c.phone, c.email,
       coalesce(sum(l.debit - l.credit), 0)::numeric(12,2) as balance,
       (a.credit_limit - coalesce(sum(l.debit - l.credit), 0))::numeric(12,2) as available_credit,
       a.created_at, a.updated_at
from public.customer_credit_accounts a
join public.customers c on c.id = a.customer_id
left join public.customer_credit_ledger l on l.account_id = a.id
group by a.id, c.id, c.full_name, c.phone, c.email;

create or replace view public.customer_credit_overdue_sales
with (security_invoker = true)
as
with charges as (
  select l.account_id, l.branch_id, l.sale_id, l.due_date, l.created_at,
         l.debit as charge,
         sum(l.debit) over (partition by l.account_id order by l.created_at, l.id rows between unbounded preceding and current row) as charge_after,
         sum(l.debit) over (partition by l.account_id order by l.created_at, l.id rows between unbounded preceding and 1 preceding) as charge_before
  from public.customer_credit_ledger l
  where l.entry_type = 'sale_charge'
), credits as (
  select account_id, sum(credit) as paid from public.customer_credit_ledger group by account_id
)
select ch.account_id, ch.branch_id, ch.sale_id, s.receipt_no, ch.due_date,
       greatest(0, ch.charge_after - coalesce(cr.paid,0))
       - greatest(0, coalesce(ch.charge_before,0) - coalesce(cr.paid,0)) as outstanding
from charges ch
join public.sales s on s.id = ch.sale_id
left join credits cr on cr.account_id = ch.account_id
where ch.due_date is not null and ch.due_date < current_date
  and greatest(0, ch.charge_after - coalesce(cr.paid,0))
      - greatest(0, coalesce(ch.charge_before,0) - coalesce(cr.paid,0)) > 0
  and s.status = 'completed';

create or replace function public.search_credit_customers(
  p_query text,
  p_branch uuid default null
)
returns table (
  customer_id uuid,
  full_name text,
  phone text,
  email text,
  address text,
  account_id uuid,
  credit_limit numeric,
  balance numeric,
  is_active boolean
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles;
  v_branch uuid;
  v_query text := nullif(btrim(coalesce(p_query,'')), '');
begin
  v_me := public.assert_role('admin','pharmacist');
  v_branch := coalesce(p_branch, v_me.branch_id);
  if v_branch is null then raise exception 'Select a branch before searching credit accounts'; end if;
  if v_me.role <> 'admin' and v_branch is distinct from v_me.branch_id then
    raise exception 'Wrong branch' using errcode = '42501';
  end if;
  return query
  select c.id, c.full_name, c.phone, c.email, c.address, a.id, a.credit_limit,
         coalesce(sum(l.debit-l.credit),0)::numeric(12,2), a.is_active
  from public.customers c
  left join public.customer_credit_accounts a on a.customer_id=c.id and a.branch_id=v_branch
  left join public.customer_credit_ledger l on l.account_id=a.id
  where v_query is null
     or c.full_name ilike '%'||v_query||'%'
     or coalesce(c.phone,'') ilike '%'||v_query||'%'
     or c.id::text ilike v_query||'%'
     or coalesce(a.id::text,'') ilike v_query||'%'
  group by c.id,a.id
  order by case when c.phone = v_query then 0 when c.id::text = v_query or a.id::text = v_query then 1 else 2 end,
           c.full_name
  limit 30;
end
$function$;

create or replace function public.open_customer_credit_account(
  p_customer_id uuid,
  p_credit_limit numeric,
  p_branch uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles;
  v_branch uuid;
  v_account uuid;
  v_balance numeric(12,2);
begin
  v_me := public.assert_role('admin','pharmacist');
  v_branch := coalesce(p_branch, v_me.branch_id);
  if v_branch is null then raise exception 'A branch is required'; end if;
  if v_me.role <> 'admin' and v_branch is distinct from v_me.branch_id then
    raise exception 'Wrong branch' using errcode = '42501';
  end if;
  if p_credit_limit is null or p_credit_limit <= 0 then
    raise exception 'Credit limit must be greater than zero';
  end if;
  if not exists (select 1 from public.customers where id=p_customer_id) then
    raise exception 'Customer not found';
  end if;
  select id into v_account from public.customer_credit_accounts
    where customer_id=p_customer_id and branch_id=v_branch for update;
  if v_account is not null then
    select coalesce(sum(debit-credit),0) into v_balance from public.customer_credit_ledger where account_id=v_account;
    if p_credit_limit < v_balance then
      raise exception 'New credit limit cannot be below the current outstanding balance (%)',v_balance;
    end if;
    update public.customer_credit_accounts
      set credit_limit=p_credit_limit,is_active=true,updated_at=now()
      where id=v_account;
    return v_account;
  end if;
  insert into public.customer_credit_accounts(customer_id,branch_id,credit_limit,opened_by)
    values(p_customer_id,v_branch,p_credit_limit,v_me.id) returning id into v_account;
  return v_account;
end
$function$;

create or replace function public.process_credit_sale(p_sale jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles;
  v_branch uuid;
  v_customer uuid;
  v_account public.customer_credit_accounts;
  v_sale_id uuid;
  v_sale public.sales;
  v_result jsonb;
  v_balance numeric(12,2);
  v_verified numeric(12,2);
  v_payment_remaining numeric(12,2);
  v_applied numeric(12,2);
  v_note text;
  v_payment record;
begin
  v_me := public.assert_role('admin','pharmacist');
  v_branch := coalesce(nullif(p_sale->>'branch_id','')::uuid,v_me.branch_id);
  v_customer := nullif(p_sale->>'customer_id','')::uuid;
  v_sale_id := nullif(p_sale->>'id','')::uuid;
  if v_branch is null or v_customer is null or v_sale_id is null then
    raise exception 'Branch, customer and sale IDs are required';
  end if;
  if v_me.role <> 'admin' and v_branch is distinct from v_me.branch_id then
    raise exception 'Wrong branch' using errcode='42501';
  end if;
  select * into v_account from public.customer_credit_accounts
    where customer_id=v_customer and branch_id=v_branch and is_active for update;
  if not found then raise exception 'This customer does not have an active credit account for this branch'; end if;

  if exists(select 1 from public.sales where id=v_sale_id) then
    if exists(select 1 from public.customer_credit_ledger where sale_id=v_sale_id and entry_type='sale_charge') then
      select * into v_sale from public.sales where id=v_sale_id;
      return jsonb_build_object('id',v_sale_id,'receipt_no',v_sale.receipt_no,'total',v_sale.total,'duplicate',true,'needs_review',v_sale.needs_review);
    end if;
    raise exception 'Sale ID has already been used by a non-credit sale';
  end if;

  v_result := public.process_offline_sale(p_sale || jsonb_build_object('branch_id',v_branch,'customer_id',v_customer));
  select * into v_sale from public.sales where id=v_sale_id for update;
  if not found then raise exception 'Credit sale could not be recorded'; end if;

  select coalesce(sum(debit-credit),0) into v_balance
    from public.customer_credit_ledger where account_id=v_account.id;
  select least(v_sale.total,coalesce(sum(amount),0)) into v_verified
    from public.payments where sale_id=v_sale_id and status='verified';
  if v_balance + v_sale.total - v_verified > v_account.credit_limit then
    raise exception 'Credit limit exceeded. Available credit is %', greatest(0,v_account.credit_limit-v_balance-v_verified);
  end if;

  insert into public.customer_credit_ledger(account_id,branch_id,sale_id,entry_type,debit,credit,due_date,reference,description,actor_id)
    values(v_account.id,v_branch,v_sale_id,'sale_charge',v_sale.total,0,
      nullif(p_sale->>'due_date','')::date,v_sale.receipt_no,'Credit sale '||v_sale.receipt_no,v_me.id);

  v_payment_remaining := v_sale.total;
  for v_payment in
    select id,amount,reference from public.payments where sale_id=v_sale_id and status='verified' order by created_at,id
  loop
    v_applied := least(v_payment_remaining,v_payment.amount);
    if v_applied > 0 then
      insert into public.customer_credit_ledger(account_id,branch_id,entry_type,debit,credit,payment_id,reference,description,actor_id)
        values(v_account.id,v_branch,'payment',0,v_applied,v_payment.id,v_payment.reference,
          'Verified payment received for credit sale '||v_sale.receipt_no,v_me.id)
        on conflict do nothing;
      v_payment_remaining := v_payment_remaining - v_applied;
    end if;
  end loop;

  v_note := trim(regexp_replace(coalesce(v_sale.review_note,''),'Underpaid by [0-9]+([.][0-9]+)?[.][[:space:]]*','','g'));
  update public.sales set amount_paid=v_verified,needs_review=(v_note<>''),review_note=nullif(v_note,'')
    where id=v_sale_id;

  return coalesce(v_result,'{}'::jsonb) || jsonb_build_object('credit_sale',true,'account_id',v_account.id,'outstanding',v_balance+v_sale.total-v_verified);
end
$function$;

create or replace function public.post_verified_credit_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_account public.customer_credit_accounts;
  v_sale public.sales;
  v_actor uuid;
  v_remaining numeric(12,2);
  v_existing numeric(12,2);
begin
  if new.status <> 'verified' or (tg_op='UPDATE' and old.status='verified') or new.sale_id is null then
    return new;
  end if;
  select s.* into v_sale from public.sales s where s.id=new.sale_id and s.status='completed';
  if not found then return new; end if;
  select a.* into v_account
    from public.customer_credit_ledger l
    join public.customer_credit_accounts a on a.id=l.account_id
    where l.sale_id=new.sale_id and l.entry_type='sale_charge'
    limit 1;
  if not found then return new; end if;
  v_actor := coalesce(new.verified_by,new.created_by,auth.uid());
  select greatest(0,v_sale.total-coalesce(sum(l.credit),0)) into v_remaining
    from public.customer_credit_ledger l
    join public.payments p on p.id=l.payment_id
    where p.sale_id=new.sale_id;
  v_remaining := coalesce(v_remaining,v_sale.total);
  select coalesce(sum(l.credit),0) into v_existing
    from public.customer_credit_ledger l
    join public.payments p on p.id=l.payment_id
    where p.sale_id=new.sale_id;
  if v_remaining > 0 then
    insert into public.customer_credit_ledger(account_id,branch_id,entry_type,debit,credit,payment_id,reference,description,actor_id)
      values(v_account.id,new.branch_id,'payment',0,least(v_remaining,new.amount),new.id,new.reference,
        'Verified payment received for credit sale '||v_sale.receipt_no,v_actor)
      on conflict do nothing;
  end if;
  update public.sales set amount_paid=least(v_sale.total,(select coalesce(sum(p.amount),0) from public.payments p where p.sale_id=new.sale_id and p.status='verified'))
    where id=new.sale_id;
  return new;
end
$function$;
drop trigger if exists payments_post_credit_payment on public.payments;
create trigger payments_post_credit_payment after update of status on public.payments
  for each row when (new.status='verified')
  execute function public.post_verified_credit_payment();

create or replace function public.apply_credit_repayment(p_repayment uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_repayment public.customer_credit_repayments;
  v_account public.customer_credit_accounts;
  v_balance numeric(12,2);
begin
  select * into v_repayment from public.customer_credit_repayments where id=p_repayment for update;
  if not found or v_repayment.status<>'verified' or v_repayment.ledger_posted_at is not null then return; end if;
  select * into v_account from public.customer_credit_accounts where id=v_repayment.account_id for update;
  select coalesce(sum(debit-credit),0) into v_balance from public.customer_credit_ledger where account_id=v_account.id;
  if v_repayment.amount > v_balance then
    raise exception 'Repayment exceeds outstanding account balance (%)',v_balance;
  end if;
  insert into public.customer_credit_ledger(account_id,branch_id,repayment_id,entry_type,debit,credit,reference,description,actor_id)
    values(v_account.id,v_account.branch_id,v_repayment.id,'repayment',0,v_repayment.amount,
      v_repayment.reference,'Customer account repayment',coalesce(v_repayment.verified_by,v_repayment.recorded_by));
  update public.customer_credit_repayments set ledger_posted_at=now() where id=p_repayment;
end
$function$;

create or replace function public.record_credit_repayment(
  p_account uuid,
  p_amount numeric,
  p_method text,
  p_reference text default null,
  p_note text default null,
  p_client_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles;
  v_account public.customer_credit_accounts;
  v_balance numeric(12,2);
  v_id uuid;
  v_status text;
  v_ref text := nullif(btrim(coalesce(p_reference,'')),'');
begin
  v_me := public.assert_role('admin','pharmacist');
  if p_amount is null or p_amount<=0 then raise exception 'Enter a repayment amount greater than zero'; end if;
  if p_method not in ('cash','transfer','pos_terminal') then raise exception 'Unsupported repayment method'; end if;
  if p_method<>'cash' and v_ref is null then raise exception 'Enter the bank transfer or POS reference'; end if;
  select * into v_account from public.customer_credit_accounts where id=p_account and is_active for update;
  if not found then raise exception 'Active credit account not found'; end if;
  if v_me.role<>'admin' and v_account.branch_id is distinct from v_me.branch_id then
    raise exception 'Wrong branch' using errcode='42501';
  end if;
  if p_client_id is not null then
    select id into v_id from public.customer_credit_repayments where client_id=p_client_id;
    if v_id is not null then return v_id; end if;
  end if;
  select coalesce(sum(debit-credit),0) into v_balance from public.customer_credit_ledger where account_id=p_account;
  if p_amount>v_balance then raise exception 'Repayment exceeds outstanding balance (%)',v_balance; end if;
  v_status := case when p_method='cash' then 'verified' else 'pending_verification' end;
  insert into public.customer_credit_repayments(account_id,branch_id,amount,method,reference,status,note,client_id,recorded_by,verified_by,verified_at)
    values(p_account,v_account.branch_id,p_amount,p_method,v_ref,nullif(btrim(coalesce(p_note,'')),''),v_status,
      coalesce(p_client_id,gen_random_uuid()),v_me.id,
      case when v_status='verified' then v_me.id end,
      case when v_status='verified' then now() end)
    returning id into v_id;
  if v_status='verified' then perform public.apply_credit_repayment(v_id); end if;
  return v_id;
end
$function$;

create or replace function public.verify_credit_repayment(
  p_repayment uuid,
  p_accept boolean,
  p_note text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles;
  v_repayment public.customer_credit_repayments;
  v_balance numeric(12,2);
begin
  v_me := public.assert_role('admin','pharmacist');
  select * into v_repayment from public.customer_credit_repayments where id=p_repayment for update;
  if not found then raise exception 'Repayment not found'; end if;
  if v_me.role<>'admin' and v_repayment.branch_id is distinct from v_me.branch_id then
    raise exception 'Wrong branch' using errcode='42501';
  end if;
  if v_repayment.status<>'pending_verification' then raise exception 'Repayment already %',v_repayment.status; end if;
  if p_accept then
    select coalesce(sum(debit-credit),0) into v_balance from public.customer_credit_ledger where account_id=v_repayment.account_id;
    if v_repayment.amount>v_balance then raise exception 'This repayment now exceeds the outstanding balance (%)',v_balance; end if;
  end if;
  update public.customer_credit_repayments
    set status=case when p_accept then 'verified' else 'rejected' end,
        verified_by=v_me.id,verified_at=now(),note=coalesce(nullif(btrim(coalesce(p_note,'')),''),note)
    where id=p_repayment;
  if p_accept then perform public.apply_credit_repayment(p_repayment); end if;
end
$function$;

create or replace function public.record_customer_credit_adjustment(
  p_account uuid,
  p_debit numeric default 0,
  p_credit numeric default 0,
  p_reason text default null,
  p_due_date date default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles;
  v_account public.customer_credit_accounts;
  v_balance numeric(12,2);
  v_id uuid;
begin
  v_me := public.assert_role('admin','pharmacist');
  if nullif(btrim(coalesce(p_reason,'')),'') is null then raise exception 'An adjustment reason is required'; end if;
  if coalesce(p_debit,0)<0 or coalesce(p_credit,0)<0 or
     ((coalesce(p_debit,0)>0)::int + (coalesce(p_credit,0)>0)::int)<>1 then
    raise exception 'Enter either a debit or a credit adjustment, not both';
  end if;
  select * into v_account from public.customer_credit_accounts where id=p_account for update;
  if not found then raise exception 'Credit account not found'; end if;
  if v_me.role<>'admin' and v_account.branch_id is distinct from v_me.branch_id then raise exception 'Wrong branch' using errcode='42501'; end if;
  select coalesce(sum(debit-credit),0) into v_balance from public.customer_credit_ledger where account_id=p_account;
  if coalesce(p_credit,0)>v_balance then raise exception 'Credit adjustment exceeds the outstanding balance (%)',v_balance; end if;
  if v_balance+coalesce(p_debit,0)-coalesce(p_credit,0)>v_account.credit_limit then raise exception 'Adjustment would exceed the credit limit'; end if;
  insert into public.customer_credit_ledger(account_id,branch_id,entry_type,debit,credit,due_date,description,actor_id)
    values(p_account,v_account.branch_id,'adjustment',coalesce(p_debit,0),coalesce(p_credit,0),p_due_date,btrim(p_reason),v_me.id)
    returning id into v_id;
  return v_id;
end
$function$;

create or replace function public.reverse_customer_credit_entry(
  p_entry uuid,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles;
  v_entry public.customer_credit_ledger;
  v_id uuid;
begin
  v_me := public.assert_role('admin','pharmacist');
  if nullif(btrim(coalesce(p_reason,'')),'') is null then raise exception 'A reversal reason is required'; end if;
  select * into v_entry from public.customer_credit_ledger where id=p_entry for update;
  if not found then raise exception 'Ledger entry not found'; end if;
  if v_me.role<>'admin' and v_entry.branch_id is distinct from v_me.branch_id then raise exception 'Wrong branch' using errcode='42501'; end if;
  if v_entry.entry_type not in ('repayment','adjustment') then raise exception 'Sale charges and verified sale payments must be reversed through the related sale/payment workflow'; end if;
  if exists(select 1 from public.customer_credit_ledger where reverses_entry_id=p_entry) then raise exception 'This entry has already been reversed'; end if;
  insert into public.customer_credit_ledger(account_id,branch_id,repayment_id,entry_type,debit,credit,reference,description,reverses_entry_id,actor_id)
    values(v_entry.account_id,v_entry.branch_id,v_entry.repayment_id,'reversal',v_entry.credit,v_entry.debit,
      v_entry.reference,'Reversal: '||btrim(p_reason),p_entry,v_me.id)
    returning id into v_id;
  return v_id;
end
$function$;

create or replace function public.reverse_customer_credit_sale(
  p_sale uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles;
  v_sale public.sales;
  v_entry public.customer_credit_ledger;
begin
  v_me := public.assert_role('admin','pharmacist');
  if nullif(btrim(coalesce(p_reason,'')),'') is null then raise exception 'A reversal reason is required'; end if;
  select * into v_sale from public.sales where id=p_sale for update;
  if not found then raise exception 'Sale not found'; end if;
  if v_me.role<>'admin' and v_sale.branch_id is distinct from v_me.branch_id then raise exception 'Wrong branch' using errcode='42501'; end if;
  if not exists(select 1 from public.customer_credit_ledger where sale_id=p_sale and entry_type='sale_charge') then
    raise exception 'This is not a credit-account sale';
  end if;
  if exists(select 1 from public.customer_credit_ledger where reverses_entry_id in
      (select id from public.customer_credit_ledger where sale_id=p_sale and entry_type='sale_charge')) then
    raise exception 'Credit sale has already been reversed';
  end if;
  perform public.void_sale(p_sale,p_reason);
  select * into v_entry from public.customer_credit_ledger where sale_id=p_sale and entry_type='sale_charge';
  insert into public.customer_credit_ledger(account_id,branch_id,entry_type,debit,credit,due_date,reference,description,reverses_entry_id,actor_id)
    values(v_entry.account_id,v_entry.branch_id,'reversal',v_entry.credit,v_entry.debit,v_entry.due_date,v_entry.reference,
      'Reversal of voided credit sale: '||btrim(p_reason),v_entry.id,v_me.id);
end
$function$;

create or replace function public.credit_account_report(p_branch uuid default null)
returns table(account_count bigint, active_accounts bigint, outstanding_total numeric, overdue_accounts bigint, repayments_total numeric, credit_sales_total numeric)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles;
  v_branch uuid;
begin
  v_me := public.assert_role('admin','pharmacist');
  v_branch := coalesce(p_branch,v_me.branch_id);
  if v_branch is null then raise exception 'A branch is required'; end if;
  if v_me.role<>'admin' and v_branch is distinct from v_me.branch_id then raise exception 'Wrong branch' using errcode='42501'; end if;
  return query
  select
    (select count(*) from public.customer_credit_accounts a where a.branch_id=v_branch),
    (select count(*) from public.customer_credit_accounts a where a.branch_id=v_branch and a.is_active),
    (select coalesce(sum(b.balance),0)::numeric(12,2) from public.customer_credit_balances b where b.branch_id=v_branch),
    (select count(distinct o.account_id) from public.customer_credit_overdue_sales o where o.branch_id=v_branch),
    (select coalesce(sum(r.amount),0)::numeric(12,2) from public.customer_credit_repayments r where r.branch_id=v_branch and r.status='verified'),
    (select coalesce(sum(l.debit),0)::numeric(12,2) from public.customer_credit_ledger l join public.sales s on s.id=l.sale_id where l.branch_id=v_branch and l.entry_type='sale_charge' and s.status='completed');
end
$function$;

revoke all on function public.search_credit_customers(text,uuid) from public,anon;
revoke all on function public.open_customer_credit_account(uuid,numeric,uuid) from public,anon;
revoke all on function public.process_credit_sale(jsonb) from public,anon;
revoke all on function public.post_verified_credit_payment() from public,anon;
revoke all on function public.apply_credit_repayment(uuid) from public,anon;
revoke all on function public.record_credit_repayment(uuid,numeric,text,text,text,uuid) from public,anon;
revoke all on function public.verify_credit_repayment(uuid,boolean,text) from public,anon;
revoke all on function public.record_customer_credit_adjustment(uuid,numeric,numeric,text,date) from public,anon;
revoke all on function public.reverse_customer_credit_entry(uuid,text) from public,anon;
revoke all on function public.reverse_customer_credit_sale(uuid,text) from public,anon;
revoke all on function public.credit_account_report(uuid) from public,anon;

grant execute on function public.search_credit_customers(text,uuid) to authenticated;
grant execute on function public.open_customer_credit_account(uuid,numeric,uuid) to authenticated;
grant execute on function public.process_credit_sale(jsonb) to authenticated;
grant execute on function public.record_credit_repayment(uuid,numeric,text,text,text,uuid) to authenticated;
grant execute on function public.verify_credit_repayment(uuid,boolean,text) to authenticated;
grant execute on function public.record_customer_credit_adjustment(uuid,numeric,numeric,text,date) to authenticated;
grant execute on function public.reverse_customer_credit_entry(uuid,text) to authenticated;
grant execute on function public.reverse_customer_credit_sale(uuid,text) to authenticated;
grant execute on function public.credit_account_report(uuid) to authenticated;
