-- The hardening migration intentionally withholds direct EXECUTE on internal
-- helper has_staff_permission(). RLS expressions must use the approved
-- my_staff_permissions() API instead.

drop policy if exists work_shifts_read on public.work_shifts;
drop policy if exists work_shifts_insert on public.work_shifts;
drop policy if exists work_shifts_update on public.work_shifts;
drop policy if exists work_shifts_delete on public.work_shifts;

create policy work_shifts_read on public.work_shifts for select to authenticated
using (
  (select public.my_staff_permissions() && array['shifts','shifts_manage']::text[])
);
create policy work_shifts_insert on public.work_shifts for insert to authenticated
with check (
  (select 'shifts_manage' = any(public.my_staff_permissions()))
);
create policy work_shifts_update on public.work_shifts for update to authenticated
using (
  (select 'shifts_manage' = any(public.my_staff_permissions()))
)
with check (
  (select 'shifts_manage' = any(public.my_staff_permissions()))
);
create policy work_shifts_delete on public.work_shifts for delete to authenticated
using (
  (select 'shifts_manage' = any(public.my_staff_permissions()))
);

drop policy if exists settings_write on public.app_settings;
create policy settings_write on public.app_settings for all to authenticated
using (
  (select 'settings' = any(public.my_staff_permissions()))
)
with check (
  (select 'settings' = any(public.my_staff_permissions()))
);
