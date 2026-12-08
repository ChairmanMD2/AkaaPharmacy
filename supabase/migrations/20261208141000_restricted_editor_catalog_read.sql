-- Restricted product editors need read visibility for the catalogue rows
-- they are permitted to update. This does not grant product creation or full write.

drop policy if exists drugs_read on public.drugs;
create policy drugs_read on public.drugs for select to authenticated
using (
  (select public.my_staff_permissions() && array[
    'inventory','pos','receiving','orders','wishlist','sales','reports',
    'inventory_reports','low_stock','expired_view','items_edit_restricted'
  ]::text[])
);
