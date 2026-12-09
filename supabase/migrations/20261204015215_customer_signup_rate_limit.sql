-- Exported from the live database's migration history (applied as 20261204015215).
alter table public.auth_attempts
  drop constraint if exists auth_attempts_kind_check;

alter table public.auth_attempts
  add constraint auth_attempts_kind_check
  check (kind = any (array['login'::text, 'reset'::text, 'signup'::text]));
