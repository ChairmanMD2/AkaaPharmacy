-- Security hardening (defence in depth). Nothing here changes how the apps behave for honest use.

-- 1. There is exactly one General administrator. The database now refuses a second one (before, only the screens prevented it).
create unique index if not exists profiles_single_admin on public.profiles ((true)) where role = 'admin';

-- 2. A new account starts with the least access, not as a cashier. (It also starts inactive, as before.)
alter table public.profiles alter column role set default 'customer';

-- 3. The expiry sweep is only ever run from inside other database functions, so people cannot call it directly.
revoke execute on function public.release_expired_reservations() from public, anon, authenticated;

-- 4. Uploaded files: size and type limits on the two buckets that had none.
update storage.buckets set file_size_limit = 5242880, allowed_mime_types = array['image/jpeg','image/png','image/webp']
  where id in ('delivery-proof', 'site-media');
