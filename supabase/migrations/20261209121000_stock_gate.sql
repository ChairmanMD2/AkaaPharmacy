-- Overnight batch 1b: the stock gate. REQUIRES 20261209120000 (notifications) first.
-- Behaviour change: with stock_gate on (default), only the administrator and holders of central-stock duties
-- see central batches, and everyone except the administrator can sell only stock allocated to them.
-- Turn it off any time: update public.app_settings set value='false'::jsonb where key='stock_gate';

insert into public.app_settings(key, value) values ('stock_gate', 'true'::jsonb) on conflict (key) do nothing;
insert into public.app_settings(key, value) values ('staff_low_stock_threshold', '5'::jsonb) on conflict (key) do nothing;

create or replace function public.stock_gate_on()
returns boolean language sql stable security definer set search_path = ''
as $$ select coalesce((select (value #>> '{}')::boolean from public.app_settings where key = 'stock_gate'), true) $$;
revoke all on function public.stock_gate_on() from public, anon;
grant execute on function public.stock_gate_on() to authenticated;

-- ───────────────────────── stock gate ─────────────────────────
-- Central stock (imports/receiving) is for the administrator and holders of central-stock duties.
-- Everyone else sees, and sells, only what has been allocated to them.
create or replace function public.batch_visible_to_me(p_batch uuid)
returns boolean language plpgsql stable security definer set search_path = ''
as $$
declare me public.profiles;
begin
  select * into me from public.profiles where id = auth.uid() and is_active;
  if me.id is null then return false; end if;
  if me.role = 'admin' or not public.stock_gate_on() then return true; end if;
  if exists (select 1 from unnest(public.my_staff_permissions()) k where k in
      ('receiving', 'inventory_write', 'stock_custody_manage', 'stock_movement_full', 'stock_movement_basic', 'store_issuing_voucher', 'purchase_edit_after_submit', 'expired_remove', 'consumption_rates')) then
    return true;
  end if;
  return public.staff_stock_my_sellable(p_batch, me.id) > 0;
end $$;
revoke all on function public.batch_visible_to_me(uuid) from public, anon;
grant execute on function public.batch_visible_to_me(uuid) to authenticated;

do $do$
declare q text; before_def text;
begin
  select qual into q from pg_policies where schemaname = 'public' and tablename = 'drug_batches' and policyname = 'batches_read';
  if q is null then raise exception 'batches_read policy not found'; end if;
  if q not like '%batch_visible_to_me%' then
    execute 'drop policy batches_read on public.drug_batches';
    execute 'create policy batches_read on public.drug_batches for select to authenticated using ((' || q || ') and (select public.batch_visible_to_me(drug_batches.id)))';
  end if;
end $do$;

-- POS: with the gate on, anyone except the administrator can sell only their own allocated stock.
do $do$
declare def text; old_line text; new_line text; old_msg text; new_msg text;
begin
  def := pg_get_functiondef('public.process_offline_sale(jsonb)'::regprocedure);
  old_line := 'v_available:=greatest(0,v_batch.quantity_remaining-v_batch.quantity_reserved-v_held+v_my_held);';
  new_line := 'v_available:=case when public.stock_gate_on() and v_me.role<>''admin'' then least(v_my_held,greatest(0,v_batch.quantity_remaining-v_batch.quantity_reserved)) else greatest(0,v_batch.quantity_remaining-v_batch.quantity_reserved-v_held+v_my_held) end;';
  if position(old_line in def) = 0 then
    if position('stock_gate_on()' in def) > 0 then return; end if;
    raise exception 'process_offline_sale availability line not found';
  end if;
  def := replace(def, old_line, new_line);
  old_msg := 'Stock may be held by another staff member or reserved for an order';
  new_msg := 'This stock may not be allocated to you yet, may be held by another staff member, or may be reserved for an order';
  def := replace(def, old_msg, new_msg);
  execute def;
end $do$;

-- Staff signal the administrator automatically when their allocated stock runs low or finishes.
create or replace function public.trg_staff_stock_low()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare bal integer; prev integer; thr integer; dname text; sname text; br uuid;
begin
  if new.movement_type <> 'sale' then return new; end if;
  select coalesce(sum(quantity_delta), 0)::integer into bal from public.staff_stock_movements where staff_id = new.staff_id and drug_id = new.drug_id;
  prev := bal - new.quantity_delta;
  thr := coalesce((select (value #>> '{}')::integer from public.app_settings where key = 'staff_low_stock_threshold'), 5);
  select name into dname from public.drugs where id = new.drug_id;
  select full_name, branch_id into sname, br from public.profiles where id = new.staff_id;
  if bal <= 0 and prev > 0 then
    perform public.notify_duty('stock_custody_manage', br, 'stock_finished', coalesce(dname, 'An item') || ' is finished', coalesce(sname, 'A staff member') || ' has sold all the ' || coalesce(dname, 'item') || ' allocated to them.', '/staff-stock', null, 'urgent');
  elsif bal <= thr and prev > thr then
    perform public.notify_duty('stock_custody_manage', br, 'stock_low', coalesce(dname, 'An item') || ' is running low', coalesce(sname, 'A staff member') || ' has ' || bal || ' of ' || coalesce(dname, 'item') || ' left.', '/staff-stock', null, 'warning');
  end if;
  return new;
end $$;
drop trigger if exists trg_staff_stock_low on public.staff_stock_movements;
create trigger trg_staff_stock_low after insert on public.staff_stock_movements for each row execute function public.trg_staff_stock_low();

create or replace function public.staff_request_restock(p_drug uuid, p_note text default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare me public.profiles; dname text;
begin
  me := public.assert_staff_permission('stock_custody');
  select name into dname from public.drugs where id = p_drug;
  if dname is null then raise exception 'Unknown item'; end if;
  if exists (select 1 from public.app_notifications n where n.kind = 'restock_request' and n.body like me.full_name || ' needs more ' || dname || '%' and n.created_at > now() - interval '1 hour') then
    return;
  end if;
  perform public.notify_duty('stock_custody_manage', me.branch_id, 'restock_request', 'Restock request: ' || dname,
    me.full_name || ' needs more ' || dname || '.' || coalesce(' Note: ' || nullif(left(trim(p_note), 200), ''), ''), '/staff-stock', null, 'warning');
end $$;
revoke all on function public.staff_request_restock(uuid, text) from public, anon;
grant execute on function public.staff_request_restock(uuid, text) to authenticated;

