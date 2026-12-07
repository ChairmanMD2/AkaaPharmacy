-- Narrow default audit visibility to administrators.
-- An administrator may still grant the dedicated history duty to a named staff member.
delete from public.staff_role_permissions
where role <> 'admin'::public.app_role and permission_key='history';

-- These are internal authorization helpers called from SECURITY DEFINER RPCs.
-- Do not expose the helpers themselves as direct PostgREST endpoints.
revoke all on function public.assert_staff_permission(text) from public, anon, authenticated;
revoke all on function public.assert_stock_adjustment_permission(text) from public, anon, authenticated;
revoke all on function public.has_staff_permission(text) from public, anon, authenticated;

-- Index the new RBAC foreign-key columns for assignment, audit and deletion paths.
create index if not exists staff_role_permissions_permission_idx
  on public.staff_role_permissions(permission_key);
create index if not exists staff_permission_profiles_assigned_by_idx
  on public.staff_permission_profiles(assigned_by);
create index if not exists staff_permission_assignments_permission_idx
  on public.staff_permission_assignments(permission_key);
create index if not exists staff_permission_assignments_assigned_by_idx
  on public.staff_permission_assignments(assigned_by);
create index if not exists order_events_actor_created_idx
  on public.order_events(actor,created_at desc);
create index if not exists stock_receipts_created_by_idx
  on public.stock_receipts(created_by,created_at desc);

comment on function public.assert_staff_permission(text) is
  'Internal duty guard; intended to be called from server-side SECURITY DEFINER RPCs only.';
comment on function public.assert_stock_adjustment_permission(text) is
  'Internal stock movement guard; intended to be called from server-side SECURITY DEFINER RPCs only.';
