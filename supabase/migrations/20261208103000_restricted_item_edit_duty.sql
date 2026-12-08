-- Make the screenshot's "Edit items except item name and quantity" duty usable.
-- Restricted item editors can view the stock context, edit non-name catalogue fields,
-- but cannot rename a product or change acquisition/wholesale costs.
-- Batch quantities remain controlled exclusively by stock RPCs and their movement checks.

drop policy if exists batches_read on public.drug_batches;
create policy batches_read on public.drug_batches
for select to authenticated
using (
  (select public.can_see_branch(branch_id))
  and (select public.my_staff_permissions() && array[
    'inventory','pos','receiving','orders','wishlist','sales','reports',
    'inventory_reports','low_stock','expired_view','expired_remove',
    'stock_movement_basic','stock_movement_full','stock_movement_report',
    'items_edit_restricted'
  ]::text[])
);

create or replace function public.guard_restricted_drug_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  me public.profiles;
begin
  select * into me
  from public.profiles
  where id = (select auth.uid()) and is_active;

  if me.id is null then
    raise exception 'An active staff account is required'
      using errcode = '42501';
  end if;

  if me.role = 'admin' or public.has_staff_permission('inventory_write') then
    return new;
  end if;

  if not public.has_staff_permission('items_edit_restricted') then
    raise exception 'You do not have the assigned duty to edit product records'
      using errcode = '42501';
  end if;

  if new.name is distinct from old.name then
    raise exception 'Your assigned duty does not allow changing a product name'
      using errcode = '42501';
  end if;

  if new.cost_price is distinct from old.cost_price
     or new.wholesale_price is distinct from old.wholesale_price
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at
     or new.import_metadata is distinct from old.import_metadata
     or new.id is distinct from old.id then
    raise exception 'Your assigned duty does not allow changing acquisition, wholesale or system fields'
      using errcode = '42501';
  end if;

  -- Quantity is not stored on public.drugs. Physical quantity is held by batches
  -- and can only be changed through the separately permission-checked stock RPCs.
  return new;
end
$function$;

revoke all on function public.guard_restricted_drug_update() from public, anon, authenticated;

drop trigger if exists guard_restricted_drug_update on public.drugs;
create trigger guard_restricted_drug_update
before update on public.drugs
for each row execute function public.guard_restricted_drug_update();

comment on function public.guard_restricted_drug_update() is
  'Enforces restricted item editing: name and acquisition/wholesale/system fields are protected; batch quantity remains stock-RPC-only.';
