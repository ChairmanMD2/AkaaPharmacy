-- Signed-in users may update only their own display name and contact phone.
-- Role, branch, active status, email, and user ID are never accepted as inputs.
create or replace function public.customer_update_profile(
  p_full_name text,
  p_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor_id uuid := auth.uid();
  clean_name text := nullif(btrim(coalesce(p_full_name, '')), '');
  clean_phone text := nullif(btrim(coalesce(p_phone, '')), '');
begin
  if actor_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if clean_name is null or char_length(clean_name) < 2 or char_length(clean_name) > 100 then
    raise exception 'Display name must contain between 2 and 100 characters';
  end if;
  if clean_phone is not null and char_length(clean_phone) > 40 then
    raise exception 'Phone number is too long';
  end if;

  update public.profiles
     set full_name = clean_name,
         phone = clean_phone,
         updated_at = now()
   where id = actor_id;
  if not found then raise exception 'Profile not found'; end if;

  return jsonb_build_object('updated', true, 'full_name', clean_name, 'phone', clean_phone);
end
$function$;

revoke all on function public.customer_update_profile(text, text) from public, anon;
grant execute on function public.customer_update_profile(text, text) to authenticated;
