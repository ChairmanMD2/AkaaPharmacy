-- A separate restricted product-edit duty:
-- may update approved descriptive/retail fields, but never product name,
-- acquisition costs, wholesale price, identity or import metadata.
-- Product creation/import and product deletion remain stronger operations.

drop policy if exists drugs_update on public.drugs;
create policy drugs_update on public.drugs for update to authenticated
using (
  (select public.my_staff_permissions() && array[
    'inventory_write','items_edit_restricted'
  ]::text[])
)
with check (
  (select public.my_staff_permissions() && array[
    'inventory_write','items_edit_restricted'
  ]::text[])
);

create or replace function public.guard_restricted_drug_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_role text;
  v_duties text[] := public.my_staff_permissions();
begin
  select role::text into v_role
  from public.profiles
  where id = auth.uid() and is_active;

  if v_role = 'admin' or 'inventory_write' = any(v_duties) then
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

drop trigger if exists guard_restricted_drug_update on public.drugs;
create trigger guard_restricted_drug_update
before update on public.drugs
for each row execute function public.guard_restricted_drug_update();

revoke all on function public.guard_restricted_drug_update() from public, anon, authenticated;

comment on function public.guard_restricted_drug_update() is
  'Enforces the restricted product-edit duty. Full inventory writers and administrators retain full edits; restricted editors cannot change names, purchase costs, wholesale price, identity or import metadata.';
