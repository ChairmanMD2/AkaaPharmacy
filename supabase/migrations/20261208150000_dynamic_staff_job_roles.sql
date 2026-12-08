-- Dynamic staff job titles and permission templates.
-- Technical app_role remains the authorization family; job titles are editable labels/templates.
-- Existing per-person overrides remain authoritative when managed=true.

create table if not exists public.staff_job_roles (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  base_role public.app_role not null check (base_role <> 'customer'),
  description text not null default '',
  is_system boolean not null default false,
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists staff_job_roles_title_ci_unique
  on public.staff_job_roles (lower(title));

create table if not exists public.staff_job_role_permissions (
  job_role_id uuid not null references public.staff_job_roles(id) on delete cascade,
  permission_key text not null references public.staff_permission_catalog(permission_key) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (job_role_id, permission_key)
);

alter table public.profiles
  add column if not exists job_role_id uuid
  references public.staff_job_roles(id) on delete restrict;

alter table public.staff_job_roles enable row level security;
alter table public.staff_job_role_permissions enable row level security;
revoke all on table public.staff_job_roles from anon, authenticated;
revoke all on table public.staff_job_role_permissions from anon, authenticated;

-- Seed the requested job titles. Existing technical roles remain unchanged.
insert into public.staff_job_roles(title, base_role, description, is_system)
select x.title, x.base_role::public.app_role, x.description, true
from (values
  ('General administrator','admin','Highest-level pharmacy administrator with unrestricted control.'),
  ('Administrator','admin','Administrator account with unrestricted operational access.'),
  ('Admin Assistant','cashier','Delegated office support role; grant only the duties required.'),
  ('Main Pharmacist','pharmacist','Lead pharmacist and clinical/dispensing oversight.'),
  ('Sup Pharmacist','pharmacist','Supervising pharmacist with delegated clinical duties.'),
  ('Pharmacist','pharmacist','Pharmacy dispensing and patient-care duties.'),
  ('Pharmacist-assist','pharmacist','Assistant pharmacy duties with limited permissions by default.'),
  ('Bulk inventory pharmacist','pharmacist','Pharmacist responsible for central stock operations.'),
  ('Bulk inventory officer','inventory_officer','Central stock receipt, movement and custody operations.'),
  ('Sales officer','cashier','Sales and customer-service duties.'),
  ('Cashier','cashier','Till, payment and cash-up duties.'),
  ('Courier','courier','Courier delivery operations.'),
  ('Courier company','courier','External courier partner account.'),
  ('Rider','rider','Individual rider delivery and proof-of-delivery duties.'),
  ('Other(s)','cashier','General staff title; duties should be individually configured.')
) as x(title,base_role,description)
where not exists (
  select 1 from public.staff_job_roles r where lower(r.title)=lower(x.title)
);

-- Seed each title from its technical role's existing permission defaults.
insert into public.staff_job_role_permissions(job_role_id, permission_key)
select r.id, p.permission_key
from public.staff_job_roles r
join public.staff_role_permissions p
  on p.role = case
    when r.title = 'Bulk inventory pharmacist' then p.role
    else r.base_role
  end
where (r.title <> 'Bulk inventory pharmacist' or p.role in ('pharmacist','inventory_officer'))
on conflict do nothing;

-- Admin Assistant is deliberately a limited office-support template, not an admin login.
delete from public.staff_job_role_permissions p
using public.staff_job_roles r
where p.job_role_id=r.id and r.title='Admin Assistant';
insert into public.staff_job_role_permissions(job_role_id,permission_key)
select r.id, x.permission_key
from public.staff_job_roles r
cross join (values
  ('dashboard'),('sales'),('orders'),('orders_create'),('customers_manage'),
  ('deliveries'),('wishlist'),('shifts'),('expenses'),('history')
) as x(permission_key)
where r.title='Admin Assistant'
  and exists(select 1 from public.staff_permission_catalog c where c.permission_key=x.permission_key)
on conflict do nothing;

-- Pharmacy assistants receive a restricted operational baseline.
delete from public.staff_job_role_permissions p
using public.staff_job_roles r
where p.job_role_id=r.id and r.title='Pharmacist-assist';
insert into public.staff_job_role_permissions(job_role_id,permission_key)
select r.id, x.permission_key
from public.staff_job_roles r
cross join (values
  ('dashboard'),('pos'),('inventory'),('sales'),('orders'),('deliveries'),
  ('wishlist'),('shifts'),('expired_view'),('low_stock')
) as x(permission_key)
where r.title='Pharmacist-assist'
  and exists(select 1 from public.staff_permission_catalog c where c.permission_key=x.permission_key)
on conflict do nothing;

-- These roles can administer assigned stock custody without seeing wholesale acquisition costs.
insert into public.staff_job_role_permissions(job_role_id,permission_key)
select r.id, x.permission_key
from public.staff_job_roles r
cross join (values ('stock_custody'),('stock_custody_manage'),('store_issuing_voucher')) x(permission_key)
where r.title in ('Bulk inventory pharmacist','Bulk inventory officer')
  and exists(select 1 from public.staff_permission_catalog c where c.permission_key=x.permission_key)
on conflict do nothing;

-- Put existing staff on the corresponding editable title without changing their authorization family.
update public.profiles p
set job_role_id = r.id
from public.staff_job_roles r
where p.job_role_id is null
  and (
    (p.role='admin' and r.title='Administrator') or
    (p.role='pharmacist' and r.title='Pharmacist') or
    (p.role='cashier' and r.title='Cashier') or
    (p.role='inventory_officer' and r.title='Bulk inventory officer') or
    (p.role='courier' and r.title='Courier') or
    (p.role='rider' and r.title='Rider')
  );

create or replace function public.my_staff_permissions()
returns text[]
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  me public.profiles;
  managed_flag boolean;
  result text[];
begin
  select * into me
  from public.profiles
  where id = auth.uid() and is_active;

  if me.id is null then return array[]::text[]; end if;

  if me.role <> 'admin' and public.is_paused() then
    return array[]::text[];
  end if;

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
  elsif me.job_role_id is not null then
    select coalesce(array_agg(p.permission_key order by c.sort_order), array[]::text[])
      into result
    from public.staff_job_role_permissions p
    join public.staff_permission_catalog c on c.permission_key=p.permission_key
    where p.job_role_id=me.job_role_id;
  else
    select coalesce(array_agg(permission_key order by permission_key), array[]::text[])
      into result
    from public.staff_role_permissions
    where role = me.role;
  end if;

  return coalesce(result,array[]::text[]);
end
$function$;

create or replace function public.admin_get_staff_permissions(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  me public.profiles;
  target public.profiles;
  managed_flag boolean;
  result text[];
  title text;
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
    select r.title into title from public.staff_job_roles r where r.id=target.job_role_id;

    if coalesce(managed_flag,false) then
      select coalesce(array_agg(permission_key order by permission_key),array[]::text[])
        into result from public.staff_permission_assignments where user_id=p_user and granted;
    elsif target.job_role_id is not null then
      select coalesce(array_agg(permission_key order by c.sort_order),array[]::text[])
        into result
      from public.staff_job_role_permissions p
      join public.staff_permission_catalog c on c.permission_key=p.permission_key
      where p.job_role_id=target.job_role_id;
    else
      select coalesce(array_agg(permission_key order by permission_key),array[]::text[])
        into result from public.staff_role_permissions where role=target.role;
    end if;
  end if;

  return jsonb_build_object(
    'user_id',p_user,
    'role',target.role,
    'job_role_id',target.job_role_id,
    'job_role_title',title,
    'managed',coalesce(managed_flag,false),
    'permissions',coalesce(result,array[]::text[])
  );
end
$function$;

create or replace function public.admin_list_staff_job_roles()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  result jsonb;
begin
  perform public.assert_role('admin');

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id',r.id,
      'title',r.title,
      'base_role',r.base_role::text,
      'description',r.description,
      'is_system',r.is_system,
      'is_active',r.is_active,
      'staff_count',(select count(*) from public.profiles p where p.job_role_id=r.id),
      'permissions',coalesce((
        select jsonb_agg(jp.permission_key order by c.sort_order)
        from public.staff_job_role_permissions jp
        join public.staff_permission_catalog c on c.permission_key=jp.permission_key
        where jp.job_role_id=r.id
      ),'[]'::jsonb)
    ) order by r.is_system desc, r.title
  ),'[]'::jsonb)
  into result
  from public.staff_job_roles r;

  return result;
end
$function$;

create or replace function public.admin_save_staff_job_role(
  p_role_id uuid default null,
  p_title text default null,
  p_base_role public.app_role default 'cashier',
  p_description text default '',
  p_permissions text[] default null,
  p_active boolean default true
)
returns uuid
language plpgsql
security definer
set search_path to ''
as $function$
declare
  me public.profiles;
  target public.staff_job_roles;
  role_id uuid;
  role_title text;
  permissions text[];
  invalid text[];
  old_data jsonb;
begin
  me := public.assert_role('admin');

  role_title := nullif(trim(p_title),'');
  if role_title is null or length(role_title)>80 then
    raise exception 'Enter a job title of 1 to 80 characters';
  end if;
  if p_base_role is null or p_base_role='customer' then
    raise exception 'Choose a valid staff access family';
  end if;

  if p_role_id is null then
    if p_base_role='admin' then
      raise exception 'Create admin-level titles only from the protected General administrator or Administrator templates';
    end if;
    insert into public.staff_job_roles(title,base_role,description,is_active,is_system,created_by,updated_by)
    values(role_title,p_base_role,left(coalesce(p_description,''),500),coalesce(p_active,true),false,me.id,me.id)
    returning id into role_id;
    if p_permissions is null then
      select coalesce(array_agg(permission_key),array[]::text[]) into permissions
      from public.staff_role_permissions where role=p_base_role;
    else
      select coalesce(array_agg(distinct x),array[]::text[]) into permissions
      from unnest(p_permissions) x;
    end if;
  else
    select * into target from public.staff_job_roles where id=p_role_id for update;
    if target.id is null then raise exception 'Job title not found'; end if;
    if target.is_system and target.base_role<>p_base_role then
      raise exception 'The access family of a protected system title cannot be changed';
    end if;
    if not target.is_system and p_base_role='admin' then
      raise exception 'Only protected administrator titles can use unrestricted administrator access';
    end if;
    role_id := target.id;
    old_data := jsonb_build_object(
      'title',target.title,'base_role',target.base_role::text,'description',target.description,
      'is_active',target.is_active
    );
    update public.staff_job_roles
    set title=role_title,base_role=p_base_role,description=left(coalesce(p_description,''),500),
        is_active=coalesce(p_active,true),updated_by=me.id,updated_at=now()
    where id=role_id;

    if p_permissions is null then
      select coalesce(array_agg(permission_key),array[]::text[]) into permissions
      from public.staff_job_role_permissions where job_role_id=role_id;
    else
      select coalesce(array_agg(distinct x),array[]::text[]) into permissions
      from unnest(p_permissions) x;
    end if;
  end if;

  select coalesce(array_agg(x),array[]::text[]) into invalid
  from unnest(coalesce(permissions,array[]::text[])) x
  where not exists(select 1 from public.staff_permission_catalog c where c.permission_key=x);
  if cardinality(invalid)>0 then
    raise exception 'Unknown permission keys: %',array_to_string(invalid,', ');
  end if;

  if p_base_role<>'admin' and coalesce(permissions,array[]::text[]) && array['users','settings','system']::text[] then
    raise exception 'Staff account and system administration duties require an administrator account';
  end if;

  delete from public.staff_job_role_permissions where job_role_id=role_id;
  insert into public.staff_job_role_permissions(job_role_id,permission_key)
  select role_id,x from unnest(coalesce(permissions,array[]::text[])) x
  on conflict do nothing;

  insert into public.audit_log(actor,action,table_name,record_id,old_data,new_data)
  values(me.id,case when p_role_id is null then 'create_staff_job_role' else 'update_staff_job_role' end,
    'staff_job_roles',role_id::text,old_data,
    jsonb_build_object('title',role_title,'base_role',p_base_role::text,
      'description',left(coalesce(p_description,''),500),'is_active',coalesce(p_active,true),
      'permissions',coalesce(permissions,array[]::text[])));

  return role_id;
end
$function$;

create or replace function public.admin_delete_staff_job_role(p_role_id uuid)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  me public.profiles;
  target public.staff_job_roles;
  assigned_count bigint;
begin
  me := public.assert_role('admin');
  select * into target from public.staff_job_roles where id=p_role_id for update;
  if target.id is null then raise exception 'Job title not found'; end if;
  if target.is_system then raise exception 'Protected system job titles cannot be deleted'; end if;

  select count(*) into assigned_count from public.profiles where job_role_id=p_role_id;
  if assigned_count>0 then
    raise exception 'This title is assigned to % staff member(s). Reassign them before deleting it.',assigned_count;
  end if;

  insert into public.audit_log(actor,action,table_name,record_id,old_data,new_data)
  values(me.id,'delete_staff_job_role','staff_job_roles',target.id::text,
    jsonb_build_object('title',target.title,'base_role',target.base_role::text,'description',target.description),
    jsonb_build_object('deleted',true));
  delete from public.staff_job_roles where id=p_role_id;
  return true;
end
$function$;

-- Prevent an ordinary staff account from being granted admin-only screens that it cannot use.
create or replace function public.admin_set_staff_permissions(
  p_user uuid,
  p_permissions text[],
  p_managed boolean default true,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  me public.profiles;
  target public.profiles;
  invalid text[];
  previous text[];
  next_permissions text[];
begin
  me := public.assert_role('admin');
  select * into target from public.profiles where id=p_user for update;
  if target.id is null or target.role='customer' then
    raise exception 'Select an active staff account';
  end if;
  if target.role='admin' then
    raise exception 'Administrator access is protected and cannot be reduced here';
  end if;

  select coalesce(array_agg(x),array[]::text[]) into next_permissions
  from (select distinct unnest(coalesce(p_permissions,array[]::text[])) x) s;

  select array_agg(x) into invalid
  from unnest(next_permissions) x
  where not exists(select 1 from public.staff_permission_catalog c where c.permission_key=x);
  if coalesce(cardinality(invalid),0)>0 then
    raise exception 'Unknown permission keys: %',array_to_string(invalid,', ');
  end if;

  if next_permissions && array['users','settings','system']::text[] then
    raise exception 'Staff account and system administration duties require an administrator account';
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

revoke all on function public.admin_list_staff_job_roles() from public, anon;
revoke all on function public.admin_save_staff_job_role(uuid,text,public.app_role,text,text[],boolean) from public, anon;
revoke all on function public.admin_delete_staff_job_role(uuid) from public, anon;
grant execute on function public.admin_list_staff_job_roles() to authenticated;
grant execute on function public.admin_save_staff_job_role(uuid,text,public.app_role,text,text[],boolean) to authenticated;
grant execute on function public.admin_delete_staff_job_role(uuid) to authenticated;

