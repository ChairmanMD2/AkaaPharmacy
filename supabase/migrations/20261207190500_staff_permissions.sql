-- Granular, centrally managed staff duties.
-- Existing role defaults keep every current account working. Once an administrator
-- marks a staff account as managed, the explicit permission set becomes authoritative.

create table if not exists public.staff_permission_catalog (
  permission_key text primary key,
  module text not null,
  label text not null,
  description text not null default '',
  sensitive boolean not null default false,
  sort_order integer not null default 0
);

insert into public.staff_permission_catalog(permission_key,module,label,description,sensitive,sort_order) values
('dashboard','General','View dashboard','View the operational overview',false,10),
('pos','Sales','Sell items and bill services','Create point-of-sale transactions',false,20),
('inventory','Inventory','View stock catalogue','See stock levels and batch information',false,30),
('inventory_write','Inventory','Add and edit product records','Maintain products, prices and product categories',true,40),
('wholesale','Inventory','View wholesale and purchase cost','Administrator-only chain-wide wholesale and acquisition costs',true,50),
('receiving','Inventory','Receive supplier stock','Create goods received notes and add batches',true,60),
('stock_movement_basic','Inventory','Stock movement - summary','Record permitted stock movements with limited detail',true,70),
('stock_movement_full','Inventory','Stock movement - full detail','Record stock movements with complete item details',true,80),
('stock_movement_report','Inventory','View stock movement report','Search and export stock movement history',false,90),
('expired_view','Inventory','View expired and short-dated items','View expired and approaching-expiry batches',false,100),
('expired_remove','Inventory','Remove expired stock','Write off expired items with a reason',true,110),
('low_stock','Inventory','View low stock','View products below reorder level',false,120),
('sales','Sales','View sales','View sales and transaction details',false,130),
('reports','Reports','View reports','Open authorised report dashboards',false,135),
('sales_reports_all','Reports','View all sales reports','View consolidated sales reports across staff',true,140),
('sales_reports_own','Reports','View own sales reports','View only own sales reports',false,150),
('sales_reports_shift','Reports','View shift sales reports','View sales grouped by shift',false,160),
('profit_report','Reports','View profits','View gross profit and margin reports',true,170),
('inventory_reports','Reports','View inventory reports','View inventory valuation and stock reports',false,180),
('users_performance','Reports','View staff performance','View staff productivity and performance reports',true,190),
('credit_accounts','Customers','Manage customer credit','View and manage approved customer credit accounts',true,200),
('customers_manage','Customers','Manage customers','Create and update customer records',false,210),
('orders','Orders','View and manage orders','View customer and phone orders',false,220),
('orders_create','Orders','Create orders','Create manual staff orders',false,230),
('orders_review','Orders','Review customer orders','Accept, reject or forward customer orders',true,240),
('verify_payment','Payments','Verify payments','Verify transfers, POS and pending payments',true,250),
('deliveries','Delivery','Manage deliveries','View, assign and update delivery jobs',false,260),
('tracking','Delivery','View live tracking','View live rider and courier locations',true,270),
('courier_app','Delivery','Use courier workspace','Access assigned rider/courier jobs and delivery proof',false,280),
('wishlist','Customers','View wish list','Process customer product requests',false,290),
('shifts','Cash-up','View shifts','View own and branch shift summaries',false,300),
('shifts_manage','Cash-up','Manage shifts','Open, close and amend shift records',true,310),
('expenses','Finance','Record and view expenses','Create expense entries and view own entries',false,320),
('expenses_review','Finance','Approve expenses','Review and approve expense entries',true,330),
('void','Sales','Cancel or void transactions','Void a sale or cancel a transaction with a recorded reason',true,340),
('history','Audit','View transaction history','View item and transaction history',false,350),
('backup','System','Back up databases','Create or restore an authorised database backup',true,360),
('consumption_rates','Inventory','Manage consumption rates','View and set stock consumption rates',true,370),
('services_manage','Settings','Manage service charges','Add, edit and remove sales types and service charges',true,380),
('store_issuing_voucher','Inventory','Print store issuing voucher','Print authorised store issue documents',false,390),
('purchase_edit_after_submit','Inventory','Edit submitted purchases','Amend a submitted purchase record with an audit entry',true,400),
('sales_backdate','Sales','Backdate sales and services','Enter an approved historical transaction date',true,410),
('items_edit_restricted','Inventory','Edit limited product fields','Edit allowed item fields except name and quantity',true,420),
('users','Administration','Manage staff accounts and duties','Create, suspend, reactivate and assign permissions to staff',true,430),
('settings','Administration','Manage application settings','Edit business details, payments and operational settings',true,440),
('system','Administration','Manage system controls','Maintenance, diagnostics and system-wide security controls',true,450)
on conflict(permission_key) do update set
  module=excluded.module,label=excluded.label,description=excluded.description,
  sensitive=excluded.sensitive,sort_order=excluded.sort_order;

create table if not exists public.staff_role_permissions (
  role public.app_role not null,
  permission_key text not null references public.staff_permission_catalog(permission_key) on delete cascade,
  primary key(role, permission_key)
);

-- Preserve current staff access by defining role defaults equivalent to the current
-- application navigation map, with only explicit administrator privileges assigned to admin.
insert into public.staff_role_permissions(role,permission_key)
select 'admin'::public.app_role, permission_key from public.staff_permission_catalog
on conflict do nothing;

insert into public.staff_role_permissions(role,permission_key) values
('pharmacist','dashboard'),('pharmacist','pos'),('pharmacist','inventory'),('pharmacist','inventory_write'),
('pharmacist','receiving'),('pharmacist','sales'),('pharmacist','credit_accounts'),('pharmacist','orders'),
('pharmacist','deliveries'),('pharmacist','tracking'),('pharmacist','wishlist'),('pharmacist','shifts'),
('pharmacist','expenses'),('pharmacist','expenses_review'),('pharmacist','reports'),('pharmacist','void'),
('pharmacist','verify_payment'),('pharmacist','inventory_reports'),('pharmacist','profit_report'),
('pharmacist','sales_reports_all'),('pharmacist','expired_view'),('pharmacist','low_stock'),
('cashier','dashboard'),('cashier','pos'),('cashier','inventory'),('cashier','sales'),('cashier','orders'),
('cashier','wishlist'),('cashier','shifts'),('cashier','expenses'),('cashier','verify_payment'),
('cashier','sales_reports_own'),('cashier','sales_reports_shift'),('cashier','history'),
('inventory_officer','dashboard'),('inventory_officer','inventory'),('inventory_officer','inventory_write'),
('inventory_officer','receiving'),('inventory_officer','orders'),('inventory_officer','deliveries'),
('inventory_officer','wishlist'),('inventory_officer','expenses'),('inventory_officer','tracking'),
('inventory_officer','inventory_reports'),('inventory_officer','expired_view'),('inventory_officer','expired_remove'),
('inventory_officer','low_stock'),('inventory_officer','stock_movement_basic'),('inventory_officer','stock_movement_full'),
('inventory_officer','stock_movement_report'),('inventory_officer','history'),
('courier','deliveries'),('courier','courier_app'),
('rider','deliveries'),('rider','courier_app')
on conflict do nothing;

create table if not exists public.staff_permission_profiles (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  managed boolean not null default false,
  assigned_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);

create table if not exists public.staff_permission_assignments (
  user_id uuid not null references public.profiles(id) on delete cascade,
  permission_key text not null references public.staff_permission_catalog(permission_key),
  granted boolean not null default true,
  assigned_by uuid references public.profiles(id),
  assigned_at timestamptz not null default now(),
  note text,
  primary key(user_id,permission_key)
);

alter table public.staff_permission_catalog enable row level security;
alter table public.staff_role_permissions enable row level security;
alter table public.staff_permission_profiles enable row level security;
alter table public.staff_permission_assignments enable row level security;

drop policy if exists staff_permission_catalog_read on public.staff_permission_catalog;
create policy staff_permission_catalog_read on public.staff_permission_catalog
for select to authenticated using ((select public.is_staff()));

drop policy if exists staff_role_permissions_read on public.staff_role_permissions;
create policy staff_role_permissions_read on public.staff_role_permissions
for select to authenticated using ((select public.has_role('admin')));

drop policy if exists staff_permission_profiles_admin_read on public.staff_permission_profiles;
create policy staff_permission_profiles_admin_read on public.staff_permission_profiles
for select to authenticated using ((select public.has_role('admin')));

drop policy if exists staff_permission_assignments_admin_read on public.staff_permission_assignments;
create policy staff_permission_assignments_admin_read on public.staff_permission_assignments
for select to authenticated using ((select public.has_role('admin')));

revoke all on public.staff_permission_catalog, public.staff_role_permissions,
  public.staff_permission_profiles, public.staff_permission_assignments
from anon, authenticated;
grant select on public.staff_permission_catalog to authenticated;

create or replace function public.my_staff_permissions()
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  managed_flag boolean;
  result text[];
begin
  select * into me from public.profiles where id = auth.uid() and is_active;
  if me.id is null then return array[]::text[]; end if;

  if me.role = 'admin' then
    select coalesce(array_agg(permission_key order by sort_order), array[]::text[])
      into result from public.staff_permission_catalog;
    return result;
  end if;

  select managed into managed_flag
  from public.staff_permission_profiles where user_id = me.id;

  if coalesce(managed_flag,false) then
    select coalesce(array_agg(permission_key order by permission_key), array[]::text[])
      into result
    from public.staff_permission_assignments
    where user_id = me.id and granted;
  else
    select coalesce(array_agg(permission_key order by permission_key), array[]::text[])
      into result
    from public.staff_role_permissions
    where role = me.role;
  end if;

  return coalesce(result,array[]::text[]);
end
$function$;

create or replace function public.has_staff_permission(p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(p_permission = any(public.my_staff_permissions()),false)
$function$;

create or replace function public.admin_get_staff_permissions(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  target public.profiles;
  managed_flag boolean;
  result text[];
begin
  me := public.assert_role('admin');
  select * into target from public.profiles where id = p_user;
  if target.id is null then raise exception 'Staff account not found'; end if;
  if target.role = 'admin' then
    select coalesce(array_agg(permission_key order by sort_order),array[]::text[])
      into result from public.staff_permission_catalog;
    managed_flag := false;
  else
    select managed into managed_flag from public.staff_permission_profiles where user_id = p_user;
    if coalesce(managed_flag,false) then
      select coalesce(array_agg(permission_key order by permission_key),array[]::text[])
        into result from public.staff_permission_assignments where user_id=p_user and granted;
    else
      select coalesce(array_agg(permission_key order by permission_key),array[]::text[])
        into result from public.staff_role_permissions where role=target.role;
    end if;
  end if;
  return jsonb_build_object('user_id',p_user,'role',target.role,'managed',coalesce(managed_flag,false),
    'permissions',coalesce(result,array[]::text[]));
end
$function$;

create or replace function public.admin_set_staff_permissions(
  p_user uuid,
  p_permissions text[],
  p_managed boolean default true,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
  target public.profiles;
  invalid text[];
  previous text[];
  next_permissions text[];
begin
  me := public.assert_role('admin');
  select * into target from public.profiles where id = p_user for update;
  if target.id is null or target.role = 'customer' then
    raise exception 'Select an active staff account';
  end if;
  if target.role = 'admin' then
    raise exception 'Administrator access is protected and cannot be reduced here';
  end if;

  select coalesce(array_agg(x),array[]::text[]) into next_permissions
  from (select distinct unnest(coalesce(p_permissions,array[]::text[])) x) s;

  select array_agg(x) into invalid
  from unnest(next_permissions) x
  where not exists (select 1 from public.staff_permission_catalog c where c.permission_key=x);
  if coalesce(cardinality(invalid),0)>0 then
    raise exception 'Unknown permission keys: %', array_to_string(invalid,', ');
  end if;

  select coalesce(array_agg(permission_key),array[]::text[]) into previous
  from public.staff_permission_assignments where user_id=p_user and granted;

  insert into public.staff_permission_profiles(user_id,managed,assigned_by,updated_at)
  values(p_user,coalesce(p_managed,true),me.id,now())
  on conflict(user_id) do update set managed=excluded.managed,assigned_by=excluded.assigned_by,updated_at=excluded.updated_at;

  update public.staff_permission_assignments set granted=false,assigned_by=me.id,assigned_at=now(),note=left(p_note,500)
  where user_id=p_user and granted;

  if coalesce(p_managed,true) and cardinality(next_permissions)>0 then
    insert into public.staff_permission_assignments(user_id,permission_key,granted,assigned_by,assigned_at,note)
    select p_user,x,true,me.id,now(),left(p_note,500) from unnest(next_permissions) x
    on conflict(user_id,permission_key) do update set granted=true,assigned_by=excluded.assigned_by,assigned_at=excluded.assigned_at,note=excluded.note;
  end if;

  insert into public.audit_log(actor,action,table_name,record_id,old_data,new_data)
  values(me.id,'assign_staff_permissions','staff_permission_assignments',p_user::text,
    jsonb_build_object('managed',true,'permissions',previous),
    jsonb_build_object('managed',coalesce(p_managed,true),'permissions',case when coalesce(p_managed,true) then next_permissions else null end,'note',left(p_note,500)));

  return public.admin_get_staff_permissions(p_user);
end
$function$;

revoke all on function public.my_staff_permissions() from public, anon;
revoke all on function public.has_staff_permission(text) from public, anon;
revoke all on function public.admin_get_staff_permissions(uuid) from public, anon, authenticated;
revoke all on function public.admin_set_staff_permissions(uuid,text[],boolean,text) from public, anon, authenticated;
grant execute on function public.my_staff_permissions() to authenticated;
grant execute on function public.has_staff_permission(text) to authenticated;
grant execute on function public.admin_get_staff_permissions(uuid) to authenticated;
grant execute on function public.admin_set_staff_permissions(uuid,text[],boolean,text) to authenticated;

drop trigger if exists audit_staff_permission_profiles on public.staff_permission_profiles;
create trigger audit_staff_permission_profiles after insert or update or delete on public.staff_permission_profiles
for each row execute function public.audit_row();

drop trigger if exists audit_staff_permission_assignments on public.staff_permission_assignments;
create trigger audit_staff_permission_assignments after insert or update or delete on public.staff_permission_assignments
for each row execute function public.audit_row();
