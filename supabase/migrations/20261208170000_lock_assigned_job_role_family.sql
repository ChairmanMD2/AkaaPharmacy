-- A job title's technical authorization family cannot change while staff are assigned.
-- The UI disables this edit, and the trigger is the authoritative database safeguard.
create or replace function public.protect_staff_job_role_base_role()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if new.base_role is distinct from old.base_role
     and exists (select 1 from public.profiles p where p.job_role_id = old.id) then
    raise exception 'Reassign staff from this job title before changing its application access family';
  end if;
  return new;
end
$function$;

drop trigger if exists protect_staff_job_role_base_role on public.staff_job_roles;
create trigger protect_staff_job_role_base_role
before update of base_role on public.staff_job_roles
for each row execute function public.protect_staff_job_role_base_role();

revoke all on function public.protect_staff_job_role_base_role() from public, anon, authenticated;