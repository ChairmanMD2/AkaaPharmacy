-- Resolve the effective duties inside the trigger directly. This avoids relying
-- on a nested permission-helper call while a SECURITY DEFINER trigger is active.

create or replace function public.guard_restricted_drug_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid := auth.uid();
  v_role text;
  v_managed boolean;
  v_duties text[] := array[]::text[];
begin
  select role::text into v_role
  from public.profiles
  where id = v_user and is_active;

  if v_role = 'admin' then
    return new;
  end if;

  if v_role is null then
    raise exception 'An active staff account is required'
      using errcode='42501';
  end if;

  select coalesce(managed,false) into v_managed
  from public.staff_permission_profiles
  where user_id = v_user;

  if coalesce(v_managed,false) then
    select coalesce(array_agg(permission_key),array[]::text[])
      into v_duties
    from public.staff_permission_assignments
    where user_id = v_user and granted;
  else
    select coalesce(array_agg(permission_key),array[]::text[])
      into v_duties
    from public.staff_role_permissions
    where role = v_role::public.app_role;
  end if;

  if 'inventory_write' = any(v_duties) then
    return new;
  end if;

  if not ('items_edit_restricted' = any(v_duties)) then
    raise exception 'You do not have permission to edit product records'
      using errcode='42501';
  end if;

  if new.id is distinct from old.id
     or new.name is distinct from old.name
     or new.cost_price is distinct from old.cost_price
     or new.wholesale_price is distinct from old.wholesale_price
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at
     or new.import_metadata is distinct from old.import_metadata then
    raise exception 'Restricted product editing cannot change the product name, purchase cost, wholesale price or protected metadata'
      using errcode='42501';
  end if;

  return new;
end
$function$;
