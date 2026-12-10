-- Fix: reading the duties of a staff member who uses a job-title template failed with
-- "column reference permission_key is ambiguous" (both joined tables have that column).
-- This broke the Duties dialog, the duty counts in the staff list, and the final step of
-- changing a person's job title. Only the column qualification changes.
create or replace function public.admin_get_staff_permissions(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare me public.profiles; target public.profiles; managed_flag boolean; result text[]; title text;
begin
  me:=public.assert_role('admin');
  select * into target from public.profiles where id=p_user;
  if target.id is null then raise exception 'Staff account not found'; end if;
  if target.role='admin' then
    select coalesce(array_agg(c.permission_key order by c.sort_order),array[]::text[]) into result from public.staff_permission_catalog c;
    managed_flag:=false;
  else
    select spp.managed into managed_flag from public.staff_permission_profiles spp where spp.user_id=p_user;
    select r.title into title from public.staff_job_roles r where r.id=target.job_role_id;
    if coalesce(managed_flag,false) then
      select coalesce(array_agg(a.permission_key order by a.permission_key),array[]::text[]) into result
      from public.staff_permission_assignments a where a.user_id=p_user and a.granted;
    elsif target.job_role_id is not null then
      select coalesce(array_agg(p.permission_key order by c.sort_order),array[]::text[]) into result
      from public.staff_job_role_permissions p join public.staff_permission_catalog c on c.permission_key=p.permission_key
      where p.job_role_id=target.job_role_id;
    else
      select coalesce(array_agg(rp.permission_key order by rp.permission_key),array[]::text[]) into result
      from public.staff_role_permissions rp where rp.role=target.role;
    end if;
  end if;
  return jsonb_build_object('user_id',p_user,'role',target.role,'job_role_id',target.job_role_id,
    'job_role_title',title,'managed',coalesce(managed_flag,false),'permissions',coalesce(result,array[]::text[]));
end $function$;
