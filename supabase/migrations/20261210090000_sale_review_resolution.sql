-- 1. A flagged sale can now be reviewed and cleared, with a note, and the clearing is recorded.
create or replace function public.resolve_sale_review(p_sale uuid, p_note text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare me public.profiles; s public.sales; v_note text := trim(coalesce(p_note, ''));
begin
  me := public.assert_staff_permission('void');
  if length(v_note) < 3 then raise exception 'Write a short note saying what you checked'; end if;
  select * into s from public.sales where id = p_sale for update;
  if not found then raise exception 'Sale not found'; end if;
  if me.role <> 'admin' and s.branch_id is distinct from me.branch_id then raise exception 'Wrong branch' using errcode = '42501'; end if;
  if not s.needs_review then return jsonb_build_object('ok', true, 'already', true); end if;
  update public.sales
     set needs_review = false,
         review_note = trim(coalesce(review_note, '') || ' [Reviewed by ' || coalesce(me.full_name, 'staff') || ': ' || left(v_note, 300) || ']')
   where id = p_sale;
  insert into public.audit_log(actor, action, table_name, record_id, old_data, new_data)
  values (me.id, 'review_sale', 'sales', p_sale::text,
          jsonb_build_object('needs_review', true, 'review_note', s.review_note),
          jsonb_build_object('needs_review', false, 'note', left(v_note, 300)));
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.resolve_sale_review(uuid, text) from public, anon;
grant execute on function public.resolve_sale_review(uuid, text) to authenticated;

-- 2. The system numbers every receipt, so re-using the optional paper-book number no longer sends a sale to review.
do $patch$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'process_offline_sale';
  if d like '%was already used on another sale%' then
    d := replace(d, 'v_review:=true; v_note:=v_note||format(''Receipt number %s was already used on another sale. '',v_ref_book);', 'null;');
    execute d;
  end if;
end $patch$;
