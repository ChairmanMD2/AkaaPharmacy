-- Staff stock custody: branch stock remains physical stock, while accepted staff allocations
-- are reserved against individual batches and are only sellable by that staff member.
-- Pending issues and returns remain unavailable until accepted/reconciled.

create table if not exists public.staff_stock_issues (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  staff_id uuid not null references public.profiles(id),
  issued_by uuid not null references public.profiles(id),
  status text not null default 'pending_acceptance'
    check (status in ('pending_acceptance','accepted','rejected','cancelled')),
  note text,
  resolution_note text,
  accepted_by uuid references public.profiles(id),
  accepted_at timestamptz,
  rejected_by uuid references public.profiles(id),
  rejected_at timestamptz,
  cancelled_by uuid references public.profiles(id),
  cancelled_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.staff_stock_issue_items (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null references public.staff_stock_issues(id) on delete cascade,
  batch_id uuid not null references public.drug_batches(id),
  drug_id uuid not null references public.drugs(id),
  quantity integer not null check (quantity > 0),
  created_at timestamptz not null default now(),
  unique(issue_id,batch_id)
);

create table if not exists public.staff_stock_returns (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  staff_id uuid not null references public.profiles(id),
  requested_by uuid not null references public.profiles(id),
  status text not null default 'pending'
    check (status in ('pending','accepted','rejected','cancelled')),
  note text,
  resolution_note text,
  resolved_by uuid references public.profiles(id),
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.staff_stock_return_items (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null references public.staff_stock_returns(id) on delete cascade,
  batch_id uuid not null references public.drug_batches(id),
  drug_id uuid not null references public.drugs(id),
  quantity integer not null check (quantity > 0),
  created_at timestamptz not null default now(),
  unique(return_id,batch_id)
);

create table if not exists public.staff_stock_movements (
  id uuid primary key default gen_random_uuid(),
  branch_id uuid not null references public.branches(id),
  staff_id uuid not null references public.profiles(id),
  batch_id uuid not null references public.drug_batches(id),
  drug_id uuid not null references public.drugs(id),
  movement_type text not null check (movement_type in ('issue','sale','return','adjustment')),
  quantity_delta integer not null check (quantity_delta <> 0),
  issue_id uuid references public.staff_stock_issues(id),
  return_id uuid references public.staff_stock_returns(id),
  sale_id uuid references public.sales(id),
  note text,
  actor_id uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

create index if not exists staff_stock_issues_branch_status_created
  on public.staff_stock_issues(branch_id,status,created_at desc);
create index if not exists staff_stock_issues_staff_status_created
  on public.staff_stock_issues(staff_id,status,created_at desc);
create index if not exists staff_stock_issue_items_batch
  on public.staff_stock_issue_items(batch_id,issue_id);
create index if not exists staff_stock_returns_branch_status_created
  on public.staff_stock_returns(branch_id,status,created_at desc);
create index if not exists staff_stock_returns_staff_status_created
  on public.staff_stock_returns(staff_id,status,created_at desc);
create index if not exists staff_stock_return_items_batch
  on public.staff_stock_return_items(batch_id,return_id);
create index if not exists staff_stock_movements_batch_staff
  on public.staff_stock_movements(batch_id,staff_id,created_at desc);
create index if not exists staff_stock_movements_staff_created
  on public.staff_stock_movements(staff_id,created_at desc);
create index if not exists staff_stock_movements_sale
  on public.staff_stock_movements(sale_id) where sale_id is not null;

alter table public.staff_stock_issues enable row level security;
alter table public.staff_stock_issue_items enable row level security;
alter table public.staff_stock_returns enable row level security;
alter table public.staff_stock_return_items enable row level security;
alter table public.staff_stock_movements enable row level security;

grant select on public.staff_stock_issues,public.staff_stock_issue_items,
  public.staff_stock_returns,public.staff_stock_return_items,
  public.staff_stock_movements to authenticated;
revoke insert,update,delete on public.staff_stock_issues,public.staff_stock_issue_items,
  public.staff_stock_returns,public.staff_stock_return_items,
  public.staff_stock_movements from anon,authenticated;

drop policy if exists staff_stock_issues_read on public.staff_stock_issues;
create policy staff_stock_issues_read on public.staff_stock_issues
for select to authenticated
using (
  (staff_id = (select auth.uid()) and (select public.my_staff_permissions() && array['stock_custody','stock_custody_manage']::text[]))
  or (
    (select public.can_see_branch(branch_id))
    and (select 'stock_custody_manage' = any(public.my_staff_permissions()))
  )
);

drop policy if exists staff_stock_issue_items_read on public.staff_stock_issue_items;
create policy staff_stock_issue_items_read on public.staff_stock_issue_items
for select to authenticated
using (
  exists (
    select 1 from public.staff_stock_issues i
    where i.id = staff_stock_issue_items.issue_id
      and (
        (i.staff_id = (select auth.uid()) and (select public.my_staff_permissions() && array['stock_custody','stock_custody_manage']::text[]))
        or (
          (select public.can_see_branch(i.branch_id))
          and (select 'stock_custody_manage' = any(public.my_staff_permissions()))
        )
      )
  )
);

drop policy if exists staff_stock_returns_read on public.staff_stock_returns;
create policy staff_stock_returns_read on public.staff_stock_returns
for select to authenticated
using (
  (staff_id = (select auth.uid()) and (select public.my_staff_permissions() && array['stock_custody','stock_custody_manage']::text[]))
  or (
    (select public.can_see_branch(branch_id))
    and (select 'stock_custody_manage' = any(public.my_staff_permissions()))
  )
);

drop policy if exists staff_stock_return_items_read on public.staff_stock_return_items;
create policy staff_stock_return_items_read on public.staff_stock_return_items
for select to authenticated
using (
  exists (
    select 1 from public.staff_stock_returns r
    where r.id = staff_stock_return_items.return_id
      and (
        (r.staff_id = (select auth.uid()) and (select public.my_staff_permissions() && array['stock_custody','stock_custody_manage']::text[]))
        or (
          (select public.can_see_branch(r.branch_id))
          and (select 'stock_custody_manage' = any(public.my_staff_permissions()))
        )
      )
  )
);

drop policy if exists staff_stock_movements_read on public.staff_stock_movements;
create policy staff_stock_movements_read on public.staff_stock_movements
for select to authenticated
using (
  (staff_id = (select auth.uid()) and (select public.my_staff_permissions() && array['stock_custody','stock_custody_manage']::text[]))
  or (
    (select public.can_see_branch(branch_id))
    and (select 'stock_custody_manage' = any(public.my_staff_permissions()))
  )
);

-- Internal, security-definer calculation helpers. Pending issues reserve central stock;
-- pending returns remain held and cannot be sold until a manager accepts them.
create or replace function public.staff_stock_total_held(p_batch uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $function$
  select (
    coalesce((
      select sum(greatest(0,x.balance))
      from (
        select m.staff_id,sum(m.quantity_delta)::integer as balance
        from public.staff_stock_movements m
        where m.batch_id = p_batch
        group by m.staff_id
      ) x
    ),0)
    +
    coalesce((
      select sum(i.quantity)
      from public.staff_stock_issue_items i
      join public.staff_stock_issues h on h.id = i.issue_id
      where i.batch_id = p_batch and h.status = 'pending_acceptance'
    ),0)
  )::integer;
$function$;

create or replace function public.staff_stock_my_sellable(p_batch uuid,p_staff uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $function$
  select case when b.expiry_date < current_date then 0 else greatest(
    0,
    coalesce((
      select sum(m.quantity_delta)::integer
      from public.staff_stock_movements m
      where m.batch_id = p_batch and m.staff_id = p_staff
    ),0)
    -
    coalesce((
      select sum(i.quantity)
      from public.staff_stock_return_items i
      join public.staff_stock_returns h on h.id = i.return_id
      where i.batch_id = p_batch and h.staff_id = p_staff and h.status = 'pending'
    ),0)
  ) end
  from public.drug_batches b where b.id=p_batch;
$function$;

revoke all on function public.staff_stock_total_held(uuid) from public,anon,authenticated;
revoke all on function public.staff_stock_my_sellable(uuid,uuid) from public,anon,authenticated;

create or replace function public.staff_stock_snapshot()
returns table(batch_id uuid,drug_id uuid,branch_id uuid,total_held integer,my_held integer)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare me public.profiles;
begin
  select * into me from public.profiles where id = auth.uid() and is_active;
  if me.id is null or me.role not in ('admin','pharmacist','cashier','inventory_officer') then
    raise exception 'Staff stock snapshot is only available to active branch staff' using errcode='42501';
  end if;
  if not (
    'stock_custody' = any(public.my_staff_permissions())
    or 'stock_custody_manage' = any(public.my_staff_permissions())
    or 'inventory' = any(public.my_staff_permissions())
    or 'pos' = any(public.my_staff_permissions())
  ) then
    raise exception 'You do not have permission to view stock availability' using errcode='42501';
  end if;
  return query
    select b.id,b.drug_id,b.branch_id,
      public.staff_stock_total_held(b.id),
      public.staff_stock_my_sellable(b.id,me.id)
    from public.drug_batches b
    where b.branch_id = me.branch_id
    order by b.expiry_date,b.received_at;
end
$function$;

create or replace function public.staff_stock_balances()
returns table(
  staff_id uuid,full_name text,role public.app_role,batch_id uuid,drug_id uuid,
  branch_id uuid,batch_number text,expiry_date date,quantity_held integer,
  pending_return integer,returnable_quantity integer,sellable_quantity integer
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare me public.profiles;
begin
  me := public.assert_staff_permission('stock_custody_manage');
  return query
  with balances as (
    select m.staff_id,m.batch_id,m.drug_id,m.branch_id,
      sum(m.quantity_delta)::integer as qty
    from public.staff_stock_movements m
    where (me.role='admin' or m.branch_id=me.branch_id)
    group by m.staff_id,m.batch_id,m.drug_id,m.branch_id
    having sum(m.quantity_delta) > 0
  ), pending_returns as (
    select h.staff_id,i.batch_id,sum(i.quantity)::integer as qty
    from public.staff_stock_returns h
    join public.staff_stock_return_items i on i.return_id=h.id
    where h.status='pending' and (me.role='admin' or h.branch_id=me.branch_id)
    group by h.staff_id,i.batch_id
  )
  select x.staff_id,p.full_name,p.role,x.batch_id,x.drug_id,x.branch_id,
    b.batch_number,b.expiry_date,x.qty,
    coalesce(r.qty,0),
    greatest(0,x.qty-coalesce(r.qty,0)),
    case when b.expiry_date < current_date then 0 else greatest(0,x.qty-coalesce(r.qty,0)) end
  from balances x
  join public.profiles p on p.id=x.staff_id
  join public.drug_batches b on b.id=x.batch_id
  left join pending_returns r on r.staff_id=x.staff_id and r.batch_id=x.batch_id
  order by p.full_name,b.expiry_date,b.batch_number;
end
$function$;

create or replace function public.staff_stock_people()
returns table(id uuid,full_name text,role public.app_role,branch_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare me public.profiles;
begin
  me := public.assert_staff_permission('stock_custody_manage');
  return query
    select p.id,p.full_name,p.role,p.branch_id
    from public.profiles p
    where p.is_active
      and p.role in ('admin','pharmacist','cashier','inventory_officer')
      and (me.role='admin' or p.branch_id=me.branch_id)
    order by p.full_name;
end
$function$;

create or replace function public.issue_staff_stock(p_staff uuid,p_items jsonb,p_note text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  target public.profiles;
  h uuid := gen_random_uuid();
  x record;
  b public.drug_batches;
  available integer;
begin
  me := public.assert_staff_permission('stock_custody_manage');
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) < 1
    or jsonb_array_length(p_items) > 100 then
    raise exception 'Choose between 1 and 100 batch lines';
  end if;
  select * into target from public.profiles
  where id=p_staff and is_active and role in ('admin','pharmacist','cashier','inventory_officer');
  if not found then raise exception 'The selected staff member is not active or cannot hold stock'; end if;
  if me.role <> 'admin' and target.branch_id is distinct from me.branch_id then
    raise exception 'You can issue stock only to staff in your own branch' using errcode='42501';
  end if;
  if target.branch_id is null then raise exception 'The selected staff member has no branch assigned'; end if;

  insert into public.staff_stock_issues(id,branch_id,staff_id,issued_by,status,note)
  values(h,target.branch_id,target.id,me.id,'pending_acceptance',nullif(trim(p_note),''));

  for x in
    select (e.value->>'batch_id')::uuid as batch_id,
      sum((e.value->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(p_items) e
    group by (e.value->>'batch_id')::uuid
  loop
    if x.quantity is null or x.quantity < 1 then raise exception 'Issue quantity must be a positive whole number'; end if;
    select * into b from public.drug_batches where id=x.batch_id for update;
    if not found or b.branch_id is distinct from target.branch_id then
      raise exception 'A selected batch does not belong to the destination branch';
    end if;
    if b.expiry_date < current_date then raise exception 'Expired stock cannot be issued to a staff member'; end if;
    available := b.quantity_remaining - b.quantity_reserved - public.staff_stock_total_held(b.id);
    if available < x.quantity then
      raise exception 'Insufficient central stock for batch % (available %, requested %)',b.batch_number,greatest(0,available),x.quantity;
    end if;
    insert into public.staff_stock_issue_items(issue_id,batch_id,drug_id,quantity)
    values(h,b.id,b.drug_id,x.quantity);
  end loop;

  return h;
end
$function$;

create or replace function public.accept_staff_stock_issue(p_issue uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  h public.staff_stock_issues;
  x record;
  b public.drug_batches;
begin
  me := public.assert_role('admin','pharmacist','cashier','inventory_officer');
  if not (public.my_staff_permissions() && array['stock_custody','stock_custody_manage']::text[]) then
    raise exception 'You do not have the stock custody duty' using errcode='42501';
  end if;
  select * into h from public.staff_stock_issues where id=p_issue for update;
  if not found then raise exception 'Stock issue not found'; end if;
  if h.staff_id is distinct from me.id then raise exception 'Only the named recipient can accept this issue' using errcode='42501'; end if;
  if h.status <> 'pending_acceptance' then raise exception 'This stock issue is no longer awaiting acceptance'; end if;
  if h.branch_id is distinct from me.branch_id then raise exception 'This issue belongs to another branch' using errcode='42501'; end if;

  update public.staff_stock_issues
  set status='accepted',accepted_by=me.id,accepted_at=now()
  where id=p_issue;

  for x in select * from public.staff_stock_issue_items where issue_id=p_issue loop
    select * into b from public.drug_batches where id=x.batch_id for update;
    if not found or b.expiry_date < current_date then
      raise exception 'Batch % has expired or is no longer available. Reject or cancel this issue instead',coalesce(b.batch_number,x.batch_id::text);
    end if;
    insert into public.staff_stock_movements(
      branch_id,staff_id,batch_id,drug_id,movement_type,quantity_delta,issue_id,note,actor_id
    ) values (
      h.branch_id,me.id,x.batch_id,x.drug_id,'issue',x.quantity,p_issue,'Accepted staff stock issue',me.id
    );
  end loop;
  return jsonb_build_object('ok',true,'issue_id',p_issue,'status','accepted');
end
$function$;

create or replace function public.reject_staff_stock_issue(p_issue uuid,p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare me public.profiles; h public.staff_stock_issues;
begin
  me := public.assert_role('admin','pharmacist','cashier','inventory_officer');
  if not (public.my_staff_permissions() && array['stock_custody','stock_custody_manage']::text[]) then
    raise exception 'You do not have the stock custody duty' using errcode='42501';
  end if;
  if nullif(trim(p_reason),'') is null then raise exception 'Give a reason for rejecting this stock issue'; end if;
  select * into h from public.staff_stock_issues where id=p_issue for update;
  if not found or h.staff_id is distinct from me.id then
    raise exception 'Only the named recipient can reject this issue' using errcode='42501';
  end if;
  if h.status <> 'pending_acceptance' then raise exception 'This stock issue is no longer awaiting acceptance'; end if;
  update public.staff_stock_issues
  set status='rejected',rejected_by=me.id,rejected_at=now(),resolution_note=left(trim(p_reason),500)
  where id=p_issue;
end
$function$;

create or replace function public.cancel_staff_stock_issue(p_issue uuid,p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare me public.profiles; h public.staff_stock_issues;
begin
  me := public.assert_staff_permission('stock_custody_manage');
  if nullif(trim(p_reason),'') is null then raise exception 'Give a reason for cancelling this issue'; end if;
  select * into h from public.staff_stock_issues where id=p_issue for update;
  if not found then raise exception 'Stock issue not found'; end if;
  if me.role <> 'admin' and h.branch_id is distinct from me.branch_id then
    raise exception 'Wrong branch' using errcode='42501';
  end if;
  if h.status <> 'pending_acceptance' then raise exception 'Only pending issues can be cancelled'; end if;
  update public.staff_stock_issues
  set status='cancelled',cancelled_by=me.id,cancelled_at=now(),resolution_note=left(trim(p_reason),500)
  where id=p_issue;
end
$function$;

create or replace function public.request_staff_stock_return(p_items jsonb,p_note text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  h uuid := gen_random_uuid();
  x record;
  b public.drug_batches;
  available integer;
begin
  me := public.assert_role('admin','pharmacist','cashier','inventory_officer');
  if not (public.my_staff_permissions() && array['stock_custody','stock_custody_manage']::text[]) then
    raise exception 'You do not have the stock custody duty' using errcode='42501';
  end if;
  if me.branch_id is null then raise exception 'Your account has no branch assigned'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)<1
    or jsonb_array_length(p_items)>100 then raise exception 'Choose between 1 and 100 batch lines'; end if;

  insert into public.staff_stock_returns(id,branch_id,staff_id,requested_by,status,note)
  values(h,me.branch_id,me.id,me.id,'pending',nullif(trim(p_note),''));

  for x in
    select (e.value->>'batch_id')::uuid as batch_id,
      sum((e.value->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(p_items) e
    group by (e.value->>'batch_id')::uuid
  loop
    if x.quantity is null or x.quantity<1 then raise exception 'Return quantity must be a positive whole number'; end if;
    select * into b from public.drug_batches where id=x.batch_id for update;
    if not found or b.branch_id is distinct from me.branch_id then raise exception 'A selected batch does not belong to your branch'; end if;
    select greatest(0,
      coalesce((select sum(m.quantity_delta)::integer
        from public.staff_stock_movements m where m.batch_id=b.id and m.staff_id=me.id),0)
      - coalesce((select sum(i.quantity)::integer
        from public.staff_stock_return_items i
        join public.staff_stock_returns h on h.id=i.return_id
        where i.batch_id=b.id and h.staff_id=me.id and h.status='pending'),0)
    ) into available;
    if available < x.quantity then
      raise exception 'You hold only % returnable unit(s) of batch %',greatest(0,available),b.batch_number;
    end if;
    insert into public.staff_stock_return_items(return_id,batch_id,drug_id,quantity)
    values(h,b.id,b.drug_id,x.quantity);
  end loop;
  return h;
end
$function$;

create or replace function public.resolve_staff_stock_return(p_return uuid,p_accept boolean,p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  h public.staff_stock_returns;
  x record;
  b public.drug_batches;
  balance integer;
begin
  me := public.assert_staff_permission('stock_custody_manage');
  select * into h from public.staff_stock_returns where id=p_return for update;
  if not found then raise exception 'Stock return request not found'; end if;
  if me.role <> 'admin' and h.branch_id is distinct from me.branch_id then raise exception 'Wrong branch' using errcode='42501'; end if;
  if h.status <> 'pending' then raise exception 'This return request has already been resolved'; end if;
  if not p_accept and nullif(trim(p_note),'') is null then raise exception 'Give a reason for rejecting this return'; end if;

  if p_accept then
    for x in select * from public.staff_stock_return_items where return_id=p_return loop
      select * into b from public.drug_batches where id=x.batch_id for update;
      select coalesce(sum(m.quantity_delta),0)::integer into balance
      from public.staff_stock_movements m
      where m.batch_id=x.batch_id and m.staff_id=h.staff_id;
      if balance < x.quantity then
        raise exception 'Staff-held balance changed before this return was accepted (batch %)',b.batch_number;
      end if;
      insert into public.staff_stock_movements(
        branch_id,staff_id,batch_id,drug_id,movement_type,quantity_delta,return_id,note,actor_id
      ) values (
        h.branch_id,h.staff_id,x.batch_id,x.drug_id,'return',-x.quantity,p_return,
        coalesce(nullif(trim(p_note),''),'Returned to central store'),me.id
      );
    end loop;
    update public.staff_stock_returns
    set status='accepted',resolved_by=me.id,resolved_at=now(),resolution_note=nullif(left(trim(p_note),500),'')
    where id=p_return;
  else
    update public.staff_stock_returns
    set status='rejected',resolved_by=me.id,resolved_at=now(),resolution_note=left(trim(p_note),500)
    where id=p_return;
  end if;
end
$function$;

create or replace function public.staff_stock_enforce_batch_floor()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare held integer;
begin
  if new.quantity_remaining < new.quantity_reserved then
    raise exception 'Batch quantity cannot fall below stock already reserved for orders';
  end if;
  held := public.staff_stock_total_held(new.id);
  if new.quantity_remaining < new.quantity_reserved + held then
    raise exception 'Batch quantity cannot fall below reserved orders plus staff-held stock (% units)',new.quantity_reserved+held;
  end if;
  return new;
end
$function$;

drop trigger if exists staff_stock_batch_floor on public.drug_batches;
create trigger staff_stock_batch_floor
before update of quantity_remaining,quantity_reserved on public.drug_batches
for each row execute function public.staff_stock_enforce_batch_floor();

-- The administrator/manager may only issue against free central stock. The batch row
-- is locked before calculating held balances, serialising issue, sale and order allocation.
create or replace function public.order_allocate(p_order uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  o public.orders;
  it record;
  b public.drug_batches;
  v_need integer;
  v_take integer;
  v_available integer;
begin
  me := public.assert_staff_permission('orders');
  o := public.get_order_for_update(p_order,me);
  if me.role = 'cashier' and not (
    o.channel='online' and o.review_status='approved' and not o.requires_prescription
  ) then
    raise exception 'Cashiers may reserve only approved non-prescription customer orders';
  end if;
  if not (
    (o.status='payment_confirmed' and not o.requires_prescription)
    or o.status='pharmacist_approved'
    or (o.channel='online' and o.status='placed' and o.review_status='approved' and not o.requires_prescription)
  ) then
    raise exception 'Order is % and cannot be allocated yet',o.status;
  end if;

  for it in
    select oi.id,oi.drug_id,oi.quantity,d.name
    from public.order_items oi join public.drugs d on d.id=oi.drug_id
    where oi.order_id=p_order
  loop
    v_need:=it.quantity;
    for b in
      select id from public.drug_batches
      where drug_id=it.drug_id and branch_id=o.branch_id and expiry_date>=current_date
      order by expiry_date,received_at
    loop
      exit when v_need=0;
      select * into b from public.drug_batches where id=b.id for update;
      v_available:=b.quantity_remaining-b.quantity_reserved-public.staff_stock_total_held(b.id);
      if v_available<=0 then continue; end if;
      v_take:=least(v_need,v_available);
      update public.drug_batches set quantity_reserved=quantity_reserved+v_take where id=b.id;
      insert into public.order_allocations(order_id,order_item_id,batch_id,quantity)
      values(p_order,it.id,b.id,v_take);
      insert into public.stock_movements(drug_id,batch_id,branch_id,movement_type,quantity,ref_type,ref_id)
      values(it.drug_id,b.id,o.branch_id,'reserve',v_take,'order',p_order);
      v_need:=v_need-v_take;
    end loop;
    if v_need>0 then
      raise exception 'Insufficient central stock for % (short by %). Staff-held stock is not available for customer orders',it.name,v_need;
    end if;
  end loop;
  update public.orders set status='allocated' where id=p_order;
  perform public.log_order_event(p_order,o.status,'allocated','Central stock reserved (earliest expiry first); staff-held stock is excluded');
end
$function$;

-- POS consumes the authenticated cashier's own staff-held allocation first, then
-- free central stock. Stock held by other staff or awaiting acceptance/return is excluded.
create or replace function public.process_offline_sale(p_sale jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles; v_id uuid; v_ex public.sales%rowtype; v_branch uuid;
  v_item jsonb; v_pay jsonb; v_drug public.drugs%rowtype; v_tx public.paystack_transactions%rowtype;
  v_qty int; v_price numeric(12,2); v_need int; v_take int; b record; v_batch public.drug_batches%rowtype;
  v_ld numeric(12,2); v_ld_left numeric(12,2); v_d numeric(12,2);
  v_sub numeric(12,2) := 0; v_ldisc numeric(12,2) := 0; v_disc numeric(12,2); v_total numeric(12,2); v_svc numeric(12,2) := 0;
  v_paid numeric(12,2) := 0; v_review boolean := false; v_note text := '';
  v_method text; v_ref text; v_amt numeric(12,2); v_status text; v_receipt text; v_pnote text;
  v_ref_book text; v_items jsonb; v_svcs jsonb; v_pol jsonb; v_maxpct numeric; v_allowed boolean; v_alldisc numeric(12,2);
  v_held integer; v_my_held integer; v_available integer; v_custody_take integer;
begin
  v_me := public.assert_staff_permission('pos');
  v_id := (p_sale->>'id')::uuid;
  if v_id is null then raise exception 'Sale id is required'; end if;

  select * into v_ex from public.sales where id=v_id;
  if found then
    return jsonb_build_object('id',v_id,'receipt_no',v_ex.receipt_no,
      'needs_review',v_ex.needs_review,'duplicate',true);
  end if;

  v_branch := coalesce(nullif(p_sale->>'branch_id','')::uuid,v_me.branch_id);
  if v_branch is null then raise exception 'Branch is required'; end if;
  if v_me.role<>'admin' and v_branch is distinct from v_me.branch_id then
    raise exception 'Wrong branch' using errcode='42501';
  end if;
  v_items := case when jsonb_typeof(p_sale->'items')='array' then p_sale->'items' else '[]'::jsonb end;
  v_svcs := case when jsonb_typeof(p_sale->'services')='array' then p_sale->'services' else '[]'::jsonb end;
  if jsonb_array_length(v_items)=0 and jsonb_array_length(v_svcs)=0 then raise exception 'Sale has no items'; end if;

  for v_item in select * from jsonb_array_elements(v_items) loop
    select * into v_drug from public.drugs where id=(v_item->>'drug_id')::uuid;
    if not found then raise exception 'Unknown drug %',v_item->>'drug_id'; end if;
    v_qty := (v_item->>'quantity')::int;
    if v_qty is null or v_qty<1 then raise exception 'Invalid quantity for %',v_drug.name; end if;
    v_price := coalesce(nullif(v_item->>'unit_price','')::numeric,v_drug.selling_price);
    if v_price<0 then raise exception 'Invalid price for %',v_drug.name; end if;
    if v_price<>v_drug.selling_price and not ('pos_price_override'=any(public.my_staff_permissions())) then
      raise exception 'You are not authorised to override the listed price for %',v_drug.name using errcode='42501';
    end if;
    v_sub:=v_sub+v_qty*v_price;
    v_ldisc:=v_ldisc+least(greatest(coalesce(nullif(v_item->>'discount','')::numeric,0),0),v_qty*v_price);
    if v_price<v_drug.selling_price then v_review:=true; v_note:=v_note||format('Below list price: %s. ',v_drug.name); end if;
    if v_drug.requires_prescription and v_me.role='cashier' then
      v_review:=true; v_note:=v_note||format('Prescription item sold by cashier: %s. ',v_drug.name);
    end if;
  end loop;

  for v_item in select * from jsonb_array_elements(v_svcs) loop
    if coalesce(trim(v_item->>'description'),'')='' then raise exception 'A service needs a description'; end if;
    v_qty := (v_item->>'quantity')::int;
    if v_qty is null or v_qty<1 then raise exception 'Invalid number of units for service %',v_item->>'description'; end if;
    v_price := (v_item->>'unit_price')::numeric;
    if v_price is null or v_price<0 then raise exception 'Invalid cost for service %',v_item->>'description'; end if;
    v_sub:=v_sub+v_qty*v_price; v_svc:=v_svc+v_qty*v_price;
    v_ldisc:=v_ldisc+least(greatest(coalesce(nullif(v_item->>'discount','')::numeric,0),0),v_qty*v_price);
  end loop;

  v_ref_book := nullif(left(trim(p_sale->>'receipt_ref'),60),'');
  if v_ref_book is not null and exists(
    select 1 from public.sales where branch_id=v_branch and lower(receipt_ref)=lower(v_ref_book)
  ) then
    v_review:=true; v_note:=v_note||format('Receipt number %s was already used on another sale. ',v_ref_book);
  end if;
  v_disc:=least(greatest(coalesce((p_sale->>'discount')::numeric,0),0),v_sub-v_ldisc);
  v_total:=v_sub-v_ldisc-v_disc;
  v_alldisc:=v_ldisc+v_disc;

  if v_alldisc>0 and v_me.role<>'admin' then
    select value into v_pol from public.app_settings where key='discount_policy';
    v_allowed:=coalesce((v_pol->v_me.role::text->>'allowed')::boolean,false);
    v_maxpct:=coalesce((v_pol->v_me.role::text->>'max_pct')::numeric,0);
    if not v_allowed then v_review:=true; v_note:=v_note||'Discount given without permission. ';
    elsif v_sub>0 and v_alldisc>v_sub*v_maxpct/100+0.01 then
      v_review:=true; v_note:=v_note||format('Discount above the allowed %s%%. ',v_maxpct);
    end if;
  end if;

  for v_pay in select * from jsonb_array_elements(coalesce(p_sale->'payments','[]'::jsonb)) loop
    v_paid:=v_paid+coalesce((v_pay->>'amount')::numeric,0);
  end loop;
  if v_paid<v_total then v_review:=true; v_note:=v_note||format('Underpaid by %s. ',v_total-v_paid); end if;

  insert into public.sales(
    id,local_ref,branch_id,cashier_id,customer_id,subtotal,line_discount,discount,
    services_total,total,amount_paid,change_given,notes,sold_at,receipt_ref
  ) values (
    v_id,p_sale->>'local_ref',v_branch,v_me.id,nullif(p_sale->>'customer_id','')::uuid,
    v_sub,v_ldisc,v_disc,v_svc,v_total,v_paid,greatest(v_paid-v_total,0),p_sale->>'notes',
    coalesce(nullif(p_sale->>'sold_at','')::timestamptz,now()),v_ref_book
  ) returning receipt_no into v_receipt;

  for v_item in select * from jsonb_array_elements(v_items) loop
    select * into v_drug from public.drugs where id=(v_item->>'drug_id')::uuid;
    v_qty := (v_item->>'quantity')::int;
    v_price := coalesce(nullif(v_item->>'unit_price','')::numeric,v_drug.selling_price);
    v_ld:=least(greatest(coalesce(nullif(v_item->>'discount','')::numeric,0),0),v_qty*v_price);
    v_ld_left:=v_ld;
    v_need:=v_qty;

    for b in
      select id from public.drug_batches
      where drug_id=v_drug.id and branch_id=v_branch and expiry_date>=current_date
      order by expiry_date,received_at
    loop
      exit when v_need=0;
      select * into v_batch from public.drug_batches where id=b.id for update;
      v_held:=public.staff_stock_total_held(v_batch.id);
      v_my_held:=public.staff_stock_my_sellable(v_batch.id,v_me.id);
      v_available:=greatest(0,v_batch.quantity_remaining-v_batch.quantity_reserved-v_held+v_my_held);
      if v_available<1 then continue; end if;

      v_take:=least(v_need,v_available);
      v_custody_take:=least(v_take,v_my_held);
      v_d:=case when v_take=v_need then v_ld_left else round(v_ld*v_take/v_qty,2) end;
      v_ld_left:=v_ld_left-v_d;

      if v_custody_take>0 then
        insert into public.staff_stock_movements(
          branch_id,staff_id,batch_id,drug_id,movement_type,quantity_delta,sale_id,note,actor_id
        ) values (
          v_branch,v_me.id,v_batch.id,v_drug.id,'sale',-v_custody_take,v_id,
          'Staff-held stock consumed by POS sale',v_me.id
        );
      end if;

      update public.drug_batches
      set quantity_remaining=quantity_remaining-v_take
      where id=v_batch.id;

      insert into public.sale_items(sale_id,drug_id,batch_id,quantity,unit_price,unit_cost,discount,line_total)
      values(v_id,v_drug.id,v_batch.id,v_take,v_price,coalesce(v_batch.cost_price,v_drug.cost_price),v_d,v_take*v_price-v_d);
      insert into public.stock_movements(drug_id,batch_id,branch_id,movement_type,quantity,ref_type,ref_id)
      values(v_drug.id,v_batch.id,v_branch,'sale',-v_take,'sale',v_id);
      v_need:=v_need-v_take;
    end loop;

    if v_need>0 then
      raise exception 'Insufficient available stock for % (short by %). Stock may be held by another staff member or reserved for an order',
        v_drug.name,v_need;
    end if;
  end loop;

  for v_item in select * from jsonb_array_elements(v_svcs) loop
    v_qty:=(v_item->>'quantity')::int;
    v_price:=(v_item->>'unit_price')::numeric;
    v_d:=least(greatest(coalesce(nullif(v_item->>'discount','')::numeric,0),0),v_qty*v_price);
    insert into public.sale_services(sale_id,service_id,description,unit_price,quantity,discount,line_total)
    values(v_id,nullif(v_item->>'service_id','')::uuid,trim(v_item->>'description'),v_price,v_qty,v_d,v_qty*v_price-v_d);
  end loop;

  for v_pay in select * from jsonb_array_elements(coalesce(p_sale->'payments','[]'::jsonb)) loop
    v_method:=coalesce(v_pay->>'method','cash');
    v_amt:=(v_pay->>'amount')::numeric;
    v_ref:=nullif(trim(v_pay->>'reference'),'');
    continue when v_amt is null or v_amt<=0;
    if v_method not in ('cash','card','transfer','pos_terminal','paystack','other') then raise exception 'Invalid payment method %',v_method; end if;
    v_status:=case when v_method='cash' then 'verified' else 'pending_verification' end;
    v_pnote:=null;
    if v_method in ('transfer','pos_terminal') and v_ref is null then v_review:=true; v_note:=v_note||format('%s payment without reference. ',v_method); end if;
    if v_method='paystack' then
      select * into v_tx from public.paystack_transactions where reference=v_ref for update;
      if v_ref is not null and found and v_tx.status='success' and v_tx.claimed_sale is null
        and v_tx.claimed_order is null and v_tx.amount>=v_amt then
        v_status:='verified'; v_pnote:='Confirmed with Paystack';
        update public.paystack_transactions set claimed_sale=v_id where reference=v_ref;
      else
        v_review:=true; v_note:=v_note||format('Paystack payment %s could not be confirmed. ',coalesce(v_ref,'(no reference)'));
      end if;
    end if;
    begin
      insert into public.payments(sale_id,branch_id,method,amount,status,reference,note,created_by,verified_by,verified_at)
      values(v_id,v_branch,v_method,v_amt,v_status,v_ref,v_pnote,v_me.id,
        case when v_status='verified' and v_method<>'paystack' then v_me.id end,
        case when v_status='verified' then now() end);
    exception when unique_violation then
      insert into public.payments(sale_id,branch_id,method,amount,status,reference,note,created_by)
      values(v_id,v_branch,v_method,v_amt,'pending_verification',null,'DUPLICATE REFERENCE '||coalesce(v_ref,''),v_me.id);
      v_review:=true; v_note:=v_note||format('Duplicate payment reference %s. ',coalesce(v_ref,''));
    end;
  end loop;

  update public.sales set needs_review=v_review,review_note=nullif(trim(v_note),'') where id=v_id;
  return jsonb_build_object('id',v_id,'receipt_no',v_receipt,'needs_review',v_review,'duplicate',false,'total',v_total);
end
$function$;

create or replace function public.customer_catalog()
returns table(id uuid,name text,generic_name text,category text,unit_type text,selling_price numeric,requires_prescription boolean,available integer)
language sql
stable
security definer
set search_path = ''
as $function$
  select d.id,d.name,d.generic_name,d.category,d.unit_type,d.selling_price,d.requires_prescription,
    case when exists (
      select 1 from public.drug_batches b
      where b.drug_id=d.id
        and b.branch_id=(
          select br.id from public.branches br
          where br.is_active order by (br.code='MAIN') desc,br.created_at limit 1
        )
        and b.expiry_date>=current_date
        and greatest(b.quantity_remaining-b.quantity_reserved-public.staff_stock_total_held(b.id),0)>0
    ) then 1 else 0 end::integer as available
  from public.drugs d
  where d.is_active
  order by d.category nulls last,d.name
$function$;

create or replace function public.customer_public_catalog()
returns table(id uuid,name text,generic_name text,category text,unit_type text,selling_price numeric,requires_prescription boolean,in_stock boolean,nafdac_number text)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare me public.profiles;
begin
  me:=public.assert_role('customer','admin','pharmacist','cashier','inventory_officer','courier','rider');
  return query
  select d.id,d.name,d.generic_name,d.category,d.unit_type,d.selling_price,d.requires_prescription,
    exists (
      select 1 from public.drug_batches b
      where b.drug_id=d.id
        and b.branch_id=(
          select br.id from public.branches br
          where br.is_active order by (br.code='MAIN') desc,br.created_at limit 1
        )
        and b.expiry_date>=current_date
        and greatest(b.quantity_remaining-b.quantity_reserved-public.staff_stock_total_held(b.id),0)>0
    ) as in_stock,
    d.nafdac_number
  from public.drugs d
  where d.is_active
  order by d.category nulls last,d.name;
end
$function$;

-- Keep branch physical on-hand quantities above reservations and all accepted/pending custody.
insert into public.staff_permission_catalog(permission_key,module,label,description,sensitive,sort_order)
values
  ('stock_custody','Inventory','View personal stock custody','View assigned stock, pending issues, and return requests',false,395),
  ('stock_custody_manage','Inventory','Issue and reconcile staff stock','Issue batch stock to staff, review returns, and reconcile custody balances',true,396)
on conflict(permission_key) do nothing;

insert into public.staff_role_permissions(role,permission_key)
values
  ('cashier','stock_custody'),
  ('pharmacist','stock_custody'),
  ('pharmacist','stock_custody_manage'),
  ('pharmacist','store_issuing_voucher'),
  ('inventory_officer','stock_custody'),
  ('inventory_officer','stock_custody_manage'),
  ('inventory_officer','store_issuing_voucher')
on conflict(role,permission_key) do nothing;

-- Audit every issue, return, and custody ledger entry.
drop trigger if exists audit_staff_stock_issues on public.staff_stock_issues;
create trigger audit_staff_stock_issues after insert or update on public.staff_stock_issues
for each row execute function public.audit_row();
drop trigger if exists audit_staff_stock_returns on public.staff_stock_returns;
create trigger audit_staff_stock_returns after insert or update on public.staff_stock_returns
for each row execute function public.audit_row();
drop trigger if exists audit_staff_stock_movements on public.staff_stock_movements;
create trigger audit_staff_stock_movements after insert on public.staff_stock_movements
for each row execute function public.audit_row();

comment on table public.staff_stock_issues is
  'Staff stock issue documents. Pending acceptance quantities reserve branch stock; accepted issues post custody ledger movements.';
comment on table public.staff_stock_movements is
  'Append-only staff custody sub-ledger. Quantities are included within drug_batches physical on-hand and are never double-counted.';
comment on function public.process_offline_sale(jsonb) is
  'Creates POS sales from the cashier own accepted custody first, then unassigned central batch stock; server validates all available quantities.';
comment on function public.order_allocate(uuid) is
  'Reserves central branch stock only; staff-held and pending-issue stock cannot be allocated to customer orders.';

-- Expose the custody workflow only to authenticated staff. Sensitive writes happen
-- through SECURITY DEFINER RPCs that validate both the actor and branch.
revoke all on function public.staff_stock_snapshot() from public,anon;
revoke all on function public.staff_stock_balances() from public,anon;
revoke all on function public.staff_stock_people() from public,anon;
revoke all on function public.issue_staff_stock(uuid,jsonb,text) from public,anon;
revoke all on function public.accept_staff_stock_issue(uuid) from public,anon;
revoke all on function public.reject_staff_stock_issue(uuid,text) from public,anon;
revoke all on function public.cancel_staff_stock_issue(uuid,text) from public,anon;
revoke all on function public.request_staff_stock_return(jsonb,text) from public,anon;
revoke all on function public.resolve_staff_stock_return(uuid,boolean,text) from public,anon;
revoke all on function public.staff_stock_enforce_batch_floor() from public,anon,authenticated;

grant execute on function public.staff_stock_snapshot() to authenticated;
grant execute on function public.staff_stock_balances() to authenticated;
grant execute on function public.staff_stock_people() to authenticated;
grant execute on function public.issue_staff_stock(uuid,jsonb,text) to authenticated;
grant execute on function public.accept_staff_stock_issue(uuid) to authenticated;
grant execute on function public.reject_staff_stock_issue(uuid,text) to authenticated;
grant execute on function public.cancel_staff_stock_issue(uuid,text) to authenticated;
grant execute on function public.request_staff_stock_return(jsonb,text) to authenticated;
grant execute on function public.resolve_staff_stock_return(uuid,boolean,text) to authenticated;


create or replace function public.staff_stock_my_balances()
returns table(
  batch_id uuid,drug_id uuid,branch_id uuid,batch_number text,expiry_date date,
  quantity_held integer,pending_return integer,returnable_quantity integer,sellable_quantity integer
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare me public.profiles;
begin
  me := public.assert_role('admin','pharmacist','cashier','inventory_officer');
  if not (public.my_staff_permissions() && array['stock_custody','stock_custody_manage']::text[]) then
    raise exception 'You do not have the stock custody duty' using errcode='42501';
  end if;
  return query
  with balances as (
    select m.batch_id,m.drug_id,m.branch_id,sum(m.quantity_delta)::integer as qty
    from public.staff_stock_movements m
    where m.staff_id=me.id
    group by m.batch_id,m.drug_id,m.branch_id
    having sum(m.quantity_delta)>0
  ), pending_returns as (
    select h.staff_id,i.batch_id,sum(i.quantity)::integer as qty
    from public.staff_stock_returns h
    join public.staff_stock_return_items i on i.return_id=h.id
    where h.staff_id=me.id and h.status='pending'
    group by h.staff_id,i.batch_id
  )
  select x.batch_id,x.drug_id,x.branch_id,b.batch_number,b.expiry_date,
    x.qty,coalesce(r.qty,0),greatest(0,x.qty-coalesce(r.qty,0)),
    case when b.expiry_date < current_date then 0 else greatest(0,x.qty-coalesce(r.qty,0)) end
  from balances x
  join public.drug_batches b on b.id=x.batch_id
  left join pending_returns r on r.batch_id=x.batch_id
  order by b.expiry_date,b.batch_number;
end
$function$;

revoke all on function public.staff_stock_my_balances() from public,anon;
grant execute on function public.staff_stock_my_balances() to authenticated;

-- Revoke/scope custody functions on the database API, not only in the application.
revoke all on function public.staff_stock_total_held(uuid) from public,anon,authenticated;
revoke all on function public.staff_stock_my_sellable(uuid,uuid) from public,anon,authenticated;

-- A void restores the custody units to the same staff member that sold them.
create or replace function public.void_sale(p_sale uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_me public.profiles;
  v_s public.sales;
  i record;
  custody_sold integer;
  custody_reversed integer;
  custody_restore integer;
begin
  v_me := public.assert_staff_permission('void');
  if coalesce(trim(p_reason),'') = '' then raise exception 'A reason is required'; end if;
  select * into v_s from public.sales where id=p_sale for update;
  if not found then raise exception 'Sale not found'; end if;
  if v_me.role <> 'admin' and v_s.branch_id is distinct from v_me.branch_id then
    raise exception 'Wrong branch' using errcode='42501';
  end if;
  if v_s.status='voided' then raise exception 'Sale already voided'; end if;
  if exists(select 1 from public.sale_returns where sale_id=p_sale) then
    raise exception 'This sale already has a processed return. Reconcile the return instead of voiding the full sale';
  end if;

  for i in select * from public.sale_items where sale_id=p_sale and batch_id is not null order by id loop
    update public.drug_batches
      set quantity_remaining=quantity_remaining+i.quantity
      where id=i.batch_id;

    insert into public.stock_movements(drug_id,batch_id,branch_id,movement_type,quantity,ref_type,ref_id,note)
      values(i.drug_id,i.batch_id,v_s.branch_id,'sale_void',i.quantity,'sale',p_sale,p_reason);

    select coalesce(-sum(m.quantity_delta),0)::integer
      into custody_sold
    from public.staff_stock_movements m
    where m.sale_id=p_sale and m.batch_id=i.batch_id and m.movement_type='sale';

    select coalesce(sum(m.quantity_delta),0)::integer
      into custody_reversed
    from public.staff_stock_movements m
    where m.sale_id=p_sale and m.batch_id=i.batch_id
      and m.movement_type='return' and m.quantity_delta>0;

    custody_restore := least(i.quantity,greatest(0,custody_sold-custody_reversed));
    if custody_restore>0 then
      insert into public.staff_stock_movements(
        branch_id,staff_id,batch_id,drug_id,movement_type,quantity_delta,sale_id,note,actor_id
      ) values(
        v_s.branch_id,v_s.cashier_id,i.batch_id,i.drug_id,'return',custody_restore,p_sale,
        'Voided POS sale: restored original staff-held stock',v_me.id
      );
    end if;
  end loop;

  update public.sales set status='voided',voided_by=v_me.id,voided_at=now(),void_reason=p_reason
  where id=p_sale;
end
$function$;

-- Customer returns restore custody-sourced units to the original selling staff member;
-- the rest of each returned quantity becomes unassigned central stock.
create or replace function public.process_return(
  p_sale uuid,
  p_items jsonb,
  p_reason text,
  p_method text,
  p_reference text default null,
  p_restock boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  s public.sales;
  it jsonb;
  si public.sale_items;
  b public.drug_batches;
  q integer;
  already integer;
  ratio numeric;
  line numeric(12,2);
  total numeric(12,2):=0;
  rid uuid:=gen_random_uuid();
  rn text;
  did_restock boolean;
  custody_sold integer;
  custody_returned integer;
  custody_restore integer;
begin
  me:=public.assert_staff_permission('void');
  select * into s from public.sales where id=p_sale for update;
  if not found then raise exception 'Sale not found'; end if;
  if me.role<>'admin' and s.branch_id is distinct from me.branch_id then
    raise exception 'Wrong branch' using errcode='42501';
  end if;
  if s.status<>'completed' then raise exception 'Only completed sales can have items returned (this one is %)',s.status; end if;
  if coalesce(trim(p_reason),'')='' then raise exception 'A reason is required'; end if;
  if p_method not in ('cash','transfer','pos_terminal','store_credit','other') then raise exception 'Invalid refund method'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)=0 then
    raise exception 'Choose at least one item to return';
  end if;

  ratio:=case when s.subtotal-s.line_discount>0 then s.total/(s.subtotal-s.line_discount) else 1 end;
  insert into public.sale_returns(id,sale_id,branch_id,reason,refund_method,refund_reference,created_by)
    values(rid,p_sale,s.branch_id,trim(p_reason),p_method,nullif(trim(p_reference),''),me.id)
    returning return_no into rn;

  for it in select * from jsonb_array_elements(p_items) loop
    select * into si from public.sale_items
      where id=(it->>'sale_item_id')::uuid and sale_id=p_sale for update;
    if not found then raise exception 'An item does not belong to this sale'; end if;
    q:=(it->>'quantity')::integer;
    if q is null or q<1 then raise exception 'Invalid return quantity'; end if;
    select coalesce(sum(quantity),0) into already
      from public.sale_return_items where sale_item_id=si.id;
    if q+already>si.quantity then
      raise exception 'Cannot return % (only % of % left to return)',q,si.quantity-already,si.quantity;
    end if;
    line:=round(si.line_total/si.quantity*q*ratio,2);
    did_restock:=false;

    if p_restock and si.batch_id is not null then
      select * into b from public.drug_batches where id=si.batch_id for update;
      if found and b.expiry_date>=current_date then
        update public.drug_batches set quantity_remaining=quantity_remaining+q where id=b.id;
        insert into public.stock_movements(drug_id,batch_id,branch_id,movement_type,quantity,ref_type,ref_id,note)
          values(si.drug_id,b.id,s.branch_id,'return',q,'return',rid,'Customer return '||rn);

        select coalesce(-sum(m.quantity_delta),0)::integer
          into custody_sold
        from public.staff_stock_movements m
        where m.sale_id=p_sale and m.batch_id=si.batch_id and m.movement_type='sale';

        select coalesce(sum(m.quantity_delta),0)::integer
          into custody_returned
        from public.staff_stock_movements m
        where m.sale_id=p_sale and m.batch_id=si.batch_id
          and m.movement_type='return' and m.quantity_delta>0;

        custody_restore:=least(q,greatest(0,custody_sold-custody_returned));
        if custody_restore>0 then
          insert into public.staff_stock_movements(
            branch_id,staff_id,batch_id,drug_id,movement_type,quantity_delta,sale_id,note,actor_id
          ) values(
            s.branch_id,s.cashier_id,si.batch_id,si.drug_id,'return',custody_restore,p_sale,
            'Customer return '||rn||': restored to original staff custody',me.id
          );
        end if;
        did_restock:=true;
      end if;
    end if;

    insert into public.sale_return_items(return_id,sale_item_id,drug_id,batch_id,quantity,unit_price,refund_amount,restocked)
      values(rid,si.id,si.drug_id,si.batch_id,q,si.unit_price,line,did_restock);
    total:=total+line;
  end loop;

  update public.sale_returns set refund_amount=total where id=rid;
  return jsonb_build_object('id',rid,'return_no',rn,'refund_amount',total);
end
$function$;

comment on function public.void_sale(uuid,text) is
  'Voids sale and restores stock to original staff custody where the sale consumed staff-held items; other units return to central stock.';
comment on function public.process_return(uuid,jsonb,text,text,text,boolean) is
  'Customer returns restock the same batch and restore custody-sourced quantities to the original selling staff member.';

create or replace function public.manager_recall_staff_stock(p_staff uuid,p_items jsonb,p_note text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  target public.profiles;
  h uuid:=gen_random_uuid();
  x record;
  b public.drug_batches;
  available integer;
begin
  me:=public.assert_staff_permission('stock_custody_manage');
  if nullif(trim(p_note),'') is null then raise exception 'Give a reason for the stock recall'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)<1
    or jsonb_array_length(p_items)>100 then
    raise exception 'Choose between 1 and 100 batch lines';
  end if;
  select * into target from public.profiles where id=p_staff;
  if not found or target.branch_id is null then raise exception 'The staff member or their branch could not be found'; end if;
  if me.role<>'admin' and target.branch_id is distinct from me.branch_id then
    raise exception 'You can recall stock only within your own branch' using errcode='42501';
  end if;

  insert into public.staff_stock_returns(
    id,branch_id,staff_id,requested_by,status,note,resolution_note,resolved_by,resolved_at
  ) values(
    h,target.branch_id,target.id,me.id,'accepted',
    'Manager recall: '||left(trim(p_note),450),left(trim(p_note),500),me.id,now()
  );

  for x in
    select (e.value->>'batch_id')::uuid as batch_id,
      sum((e.value->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(p_items) e
    group by (e.value->>'batch_id')::uuid
  loop
    if x.quantity is null or x.quantity<1 then raise exception 'Recall quantity must be a positive whole number'; end if;
    select * into b from public.drug_batches where id=x.batch_id for update;
    if not found or b.branch_id is distinct from target.branch_id then
      raise exception 'A selected batch does not belong to the staff member branch';
    end if;
    select greatest(0,
      coalesce((select sum(m.quantity_delta)::integer
        from public.staff_stock_movements m where m.batch_id=b.id and m.staff_id=target.id),0)
      - coalesce((select sum(i.quantity)::integer
        from public.staff_stock_return_items i
        join public.staff_stock_returns r on r.id=i.return_id
        where i.batch_id=b.id and r.staff_id=target.id and r.status='pending'),0)
    ) into available;
    if available<x.quantity then
      raise exception 'Only % returnable unit(s) of batch % remain with this staff member',available,b.batch_number;
    end if;
    insert into public.staff_stock_return_items(return_id,batch_id,drug_id,quantity)
      values(h,b.id,b.drug_id,x.quantity);
    insert into public.staff_stock_movements(
      branch_id,staff_id,batch_id,drug_id,movement_type,quantity_delta,return_id,note,actor_id
    ) values(
      target.branch_id,target.id,b.id,b.drug_id,'return',-x.quantity,h,
      'Manager-recalled stock: '||left(trim(p_note),400),me.id
    );
  end loop;
  return h;
end
$function$;

revoke all on function public.manager_recall_staff_stock(uuid,jsonb,text) from public,anon;
grant execute on function public.manager_recall_staff_stock(uuid,jsonb,text) to authenticated;


create or replace function public.writeoff_staff_stock_custody(
  p_staff uuid,p_batch uuid,p_quantity integer,p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  target public.profiles;
  b public.drug_batches;
  balance integer;
  pending_return integer;
  available integer;
  movement_id uuid;
begin
  me := public.assert_staff_permission('stock_custody_manage');
  if p_quantity is null or p_quantity<1 then raise exception 'Write-off quantity must be a positive whole number'; end if;
  if nullif(trim(p_reason),'') is null then raise exception 'A reason is required for a custody write-off'; end if;
  select * into target from public.profiles where id=p_staff;
  if not found then raise exception 'Staff member not found'; end if;
  if me.role<>'admin' and target.branch_id is distinct from me.branch_id then
    raise exception 'You can write off staff stock only within your branch' using errcode='42501';
  end if;

  select * into b from public.drug_batches where id=p_batch for update;
  if not found or b.branch_id is distinct from target.branch_id then
    raise exception 'The batch does not belong to the staff member branch';
  end if;

  select coalesce(sum(m.quantity_delta),0)::integer
    into balance
  from public.staff_stock_movements m
  where m.staff_id=p_staff and m.batch_id=p_batch;
  select coalesce(sum(i.quantity),0)::integer
    into pending_return
  from public.staff_stock_return_items i
  join public.staff_stock_returns r on r.id=i.return_id
  where r.staff_id=p_staff and r.status='pending' and i.batch_id=p_batch;
  available := greatest(0,balance-pending_return);
  if available<p_quantity then
    raise exception 'Only % unit(s) can be written off; % are committed to pending return requests',
      available,pending_return;
  end if;

  insert into public.staff_stock_movements(
    branch_id,staff_id,batch_id,drug_id,movement_type,quantity_delta,note,actor_id
  ) values (
    b.branch_id,p_staff,p_batch,b.drug_id,'adjustment',-p_quantity,
    'STAFF CUSTODY WRITE-OFF: '||left(trim(p_reason),450),me.id
  ) returning id into movement_id;

  update public.drug_batches
  set quantity_remaining=quantity_remaining-p_quantity
  where id=p_batch;

  insert into public.stock_movements(
    drug_id,batch_id,branch_id,movement_type,quantity,ref_type,ref_id,note
  ) values (
    b.drug_id,b.id,b.branch_id,'adjustment',-p_quantity,'staff_stock_writeoff',movement_id,
    'Custody write-off for '||target.full_name||': '||left(trim(p_reason),400)
  );

  return movement_id;
end
$function$;

revoke all on function public.writeoff_staff_stock_custody(uuid,uuid,integer,text) from public,anon;
grant execute on function public.writeoff_staff_stock_custody(uuid,uuid,integer,text) to authenticated;

