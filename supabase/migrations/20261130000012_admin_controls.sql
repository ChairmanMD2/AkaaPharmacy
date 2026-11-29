-- Migration 12: admin controls (suspend / delete accounts, maintenance pause, system status, sessions), receipt/book number at the till.

-- receipt / book number typed by the attendant at the till
alter table public.sales add column if not exists receipt_ref text;
create index if not exists sales_receipt_ref on public.sales (branch_id, lower(receipt_ref));
grant select (receipt_ref) on public.sales to authenticated;

insert into public.app_settings (key, value) values
  ('require_receipt_ref', 'true'),
  ('maintenance', '{"on":false,"message":""}')
on conflict (key) do nothing;

create or replace function public.process_offline_sale(p_sale jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me public.profiles; v_id uuid; v_ex public.sales%rowtype; v_branch uuid;
  v_item jsonb; v_pay jsonb; v_drug public.drugs%rowtype; v_tx public.paystack_transactions%rowtype;
  v_qty int; v_price numeric(12,2); v_need int; v_take int; b record; v_ld numeric(12,2); v_ld_left numeric(12,2); v_d numeric(12,2);
  v_sub numeric(12,2) := 0; v_ldisc numeric(12,2) := 0; v_disc numeric(12,2); v_total numeric(12,2); v_svc numeric(12,2) := 0;
  v_paid numeric(12,2) := 0; v_review boolean := false; v_note text := '';
  v_method text; v_ref text; v_amt numeric(12,2); v_status text; v_receipt text; v_pnote text;
  v_ref_book text; v_items jsonb; v_svcs jsonb; v_pol jsonb; v_maxpct numeric; v_allowed boolean; v_alldisc numeric(12,2);
begin
  v_me := public.assert_role('admin','pharmacist','cashier');
  v_id := (p_sale->>'id')::uuid;
  if v_id is null then raise exception 'Sale id is required'; end if;

  select * into v_ex from public.sales where id = v_id;
  if found then
    return jsonb_build_object('id', v_id, 'receipt_no', v_ex.receipt_no,
      'needs_review', v_ex.needs_review, 'duplicate', true);
  end if;

  v_branch := coalesce(nullif(p_sale->>'branch_id','')::uuid, v_me.branch_id);
  if v_branch is null then raise exception 'Branch is required'; end if;
  if v_me.role <> 'admin' and v_branch is distinct from v_me.branch_id then
    raise exception 'Wrong branch' using errcode = '42501';
  end if;
  v_items := case when jsonb_typeof(p_sale->'items') = 'array' then p_sale->'items' else '[]'::jsonb end;
  v_svcs  := case when jsonb_typeof(p_sale->'services') = 'array' then p_sale->'services' else '[]'::jsonb end;
  if jsonb_array_length(v_items) = 0 and jsonb_array_length(v_svcs) = 0 then
    raise exception 'Sale has no items';
  end if;

  for v_item in select * from jsonb_array_elements(v_items) loop
    select * into v_drug from public.drugs where id = (v_item->>'drug_id')::uuid;
    if not found then raise exception 'Unknown drug %', v_item->>'drug_id'; end if;
    v_qty := (v_item->>'quantity')::int;
    if v_qty is null or v_qty < 1 then raise exception 'Invalid quantity for %', v_drug.name; end if;
    v_price := coalesce(nullif(v_item->>'unit_price','')::numeric, v_drug.selling_price);
    if v_price < 0 then raise exception 'Invalid price for %', v_drug.name; end if;
    v_sub := v_sub + v_qty * v_price;
    v_ldisc := v_ldisc + least(greatest(coalesce(nullif(v_item->>'discount','')::numeric, 0), 0), v_qty * v_price);
    if v_price < v_drug.selling_price then
      v_review := true; v_note := v_note || format('Below list price: %s. ', v_drug.name);
    end if;
    if v_drug.requires_prescription and v_me.role = 'cashier' then
      v_review := true; v_note := v_note || format('Prescription item sold by cashier: %s. ', v_drug.name);
    end if;
  end loop;

  for v_item in select * from jsonb_array_elements(v_svcs) loop
    if coalesce(trim(v_item->>'description'), '') = '' then raise exception 'A service needs a description'; end if;
    v_qty := (v_item->>'quantity')::int;
    if v_qty is null or v_qty < 1 then raise exception 'Invalid number of units for service %', v_item->>'description'; end if;
    v_price := (v_item->>'unit_price')::numeric;
    if v_price is null or v_price < 0 then raise exception 'Invalid cost for service %', v_item->>'description'; end if;
    v_sub := v_sub + v_qty * v_price; v_svc := v_svc + v_qty * v_price;
    v_ldisc := v_ldisc + least(greatest(coalesce(nullif(v_item->>'discount','')::numeric, 0), 0), v_qty * v_price);
  end loop;

  v_ref_book := nullif(left(trim(p_sale->>'receipt_ref'), 60), '');
  if v_ref_book is not null and exists (select 1 from public.sales where branch_id = v_branch and lower(receipt_ref) = lower(v_ref_book)) then
    v_review := true; v_note := v_note || format('Receipt number %s was already used on another sale. ', v_ref_book);
  end if;
  v_disc := least(greatest(coalesce((p_sale->>'discount')::numeric, 0), 0), v_sub - v_ldisc);
  v_total := v_sub - v_ldisc - v_disc;
  v_alldisc := v_ldisc + v_disc;

  -- discount policy (set by the administrator): who may discount, and by how much
  if v_alldisc > 0 and v_me.role <> 'admin' then
    select value into v_pol from public.app_settings where key = 'discount_policy';
    v_allowed := coalesce((v_pol->v_me.role::text->>'allowed')::boolean, false);
    v_maxpct := coalesce((v_pol->v_me.role::text->>'max_pct')::numeric, 0);
    if not v_allowed then
      v_review := true; v_note := v_note || 'Discount given without permission. ';
    elsif v_sub > 0 and v_alldisc > v_sub * v_maxpct / 100 + 0.01 then
      v_review := true; v_note := v_note || format('Discount above the allowed %s%%. ', v_maxpct);
    end if;
  end if;

  for v_pay in select * from jsonb_array_elements(coalesce(p_sale->'payments','[]'::jsonb)) loop
    v_paid := v_paid + coalesce((v_pay->>'amount')::numeric, 0);
  end loop;
  if v_paid < v_total then
    v_review := true; v_note := v_note || format('Underpaid by %s. ', v_total - v_paid);
  end if;

  insert into public.sales (id, local_ref, branch_id, cashier_id, customer_id, subtotal, line_discount, discount,
      services_total, total, amount_paid, change_given, notes, sold_at, receipt_ref)
  values (v_id, p_sale->>'local_ref', v_branch, v_me.id, nullif(p_sale->>'customer_id','')::uuid,
      v_sub, v_ldisc, v_disc, v_svc, v_total, v_paid, greatest(v_paid - v_total, 0), p_sale->>'notes',
      coalesce(nullif(p_sale->>'sold_at','')::timestamptz, now()), v_ref_book)
  returning receipt_no into v_receipt;

  for v_item in select * from jsonb_array_elements(v_items) loop
    select * into v_drug from public.drugs where id = (v_item->>'drug_id')::uuid;
    v_qty := (v_item->>'quantity')::int;
    v_price := coalesce(nullif(v_item->>'unit_price','')::numeric, v_drug.selling_price);
    v_ld := least(greatest(coalesce(nullif(v_item->>'discount','')::numeric, 0), 0), v_qty * v_price);
    v_ld_left := v_ld;
    v_need := v_qty;
    for b in
      select id, quantity_remaining, quantity_reserved, cost_price from public.drug_batches
      where drug_id = v_drug.id and branch_id = v_branch and expiry_date >= current_date
        and quantity_remaining - quantity_reserved > 0
      order by expiry_date, received_at for update
    loop
      exit when v_need = 0;
      v_take := least(v_need, b.quantity_remaining - b.quantity_reserved);
      v_d := case when v_take = v_need then v_ld_left else round(v_ld * v_take / v_qty, 2) end;   -- the last piece takes the rounding remainder
      v_ld_left := v_ld_left - v_d;
      update public.drug_batches set quantity_remaining = quantity_remaining - v_take where id = b.id;
      insert into public.sale_items (sale_id, drug_id, batch_id, quantity, unit_price, unit_cost, discount, line_total)
        values (v_id, v_drug.id, b.id, v_take, v_price, coalesce(b.cost_price, v_drug.cost_price), v_d, v_take * v_price - v_d);
      insert into public.stock_movements (drug_id, batch_id, branch_id, movement_type, quantity, ref_type, ref_id)
        values (v_drug.id, b.id, v_branch, 'sale', -v_take, 'sale', v_id);
      v_need := v_need - v_take;
    end loop;
    if v_need > 0 then
      insert into public.sale_items (sale_id, drug_id, batch_id, quantity, unit_price, unit_cost, discount, line_total)
        values (v_id, v_drug.id, null, v_need, v_price, v_drug.cost_price, v_ld_left, v_need * v_price - v_ld_left);
      v_review := true;
      v_note := v_note || format('Stock shortfall: %s x%s. ', v_drug.name, v_need);
    end if;
  end loop;

  for v_item in select * from jsonb_array_elements(v_svcs) loop
    v_qty := (v_item->>'quantity')::int;
    v_price := (v_item->>'unit_price')::numeric;
    v_d := least(greatest(coalesce(nullif(v_item->>'discount','')::numeric, 0), 0), v_qty * v_price);
    insert into public.sale_services (sale_id, service_id, description, unit_price, quantity, discount, line_total)
      values (v_id, nullif(v_item->>'service_id','')::uuid, trim(v_item->>'description'), v_price, v_qty, v_d, v_qty * v_price - v_d);
  end loop;

  for v_pay in select * from jsonb_array_elements(coalesce(p_sale->'payments','[]'::jsonb)) loop
    v_method := coalesce(v_pay->>'method','cash');
    v_amt := (v_pay->>'amount')::numeric;
    v_ref := nullif(trim(v_pay->>'reference'), '');
    continue when v_amt is null or v_amt <= 0;
    if v_method not in ('cash','card','transfer','pos_terminal','paystack','other') then
      raise exception 'Invalid payment method %', v_method;
    end if;
    v_status := case when v_method = 'cash' then 'verified' else 'pending_verification' end;
    v_pnote := null;
    if v_method in ('transfer','pos_terminal') and v_ref is null then
      v_review := true; v_note := v_note || format('%s payment without reference. ', v_method);
    end if;
    if v_method = 'paystack' then
      select * into v_tx from public.paystack_transactions where reference = v_ref for update;
      if v_ref is not null and found and v_tx.status = 'success' and v_tx.claimed_sale is null
         and v_tx.claimed_order is null and v_tx.amount >= v_amt then
        v_status := 'verified'; v_pnote := 'Confirmed with Paystack';
        update public.paystack_transactions set claimed_sale = v_id where reference = v_ref;
      else
        v_review := true; v_note := v_note || format('Paystack payment %s could not be confirmed. ', coalesce(v_ref, '(no reference)'));
      end if;
    end if;
    begin
      insert into public.payments (sale_id, branch_id, method, amount, status, reference, note, created_by, verified_by, verified_at)
        values (v_id, v_branch, v_method, v_amt, v_status, v_ref, v_pnote, v_me.id,
          case when v_status = 'verified' and v_method <> 'paystack' then v_me.id end,
          case when v_status = 'verified' then now() end);
    exception when unique_violation then
      insert into public.payments (sale_id, branch_id, method, amount, status, reference, note, created_by)
        values (v_id, v_branch, v_method, v_amt, 'pending_verification', null,
          'DUPLICATE REFERENCE ' || coalesce(v_ref, ''), v_me.id);
      v_review := true; v_note := v_note || format('Duplicate payment reference %s. ', coalesce(v_ref, ''));
    end;
  end loop;

  update public.sales set needs_review = v_review, review_note = nullif(trim(v_note), '') where id = v_id;
  return jsonb_build_object('id', v_id, 'receipt_no', v_receipt, 'needs_review', v_review,
    'duplicate', false, 'total', v_total);
end $$;

-- maintenance pause: while on, only administrators can use the system (enforced in the database, not just the screens)
create or replace function public.is_paused() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value->>'on')::boolean from public.app_settings where key = 'maintenance'), false) $$;

create or replace function public.auth_role() returns public.app_role
language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = auth.uid() and is_active and (role = 'admin' or not public.is_paused()) $$;

create or replace function public.assert_role(variadic p_roles public.app_role[]) returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare v public.profiles;
begin
  select * into v from public.profiles where id = auth.uid() and is_active;
  if v.id is not null and v.role <> 'admin' and public.is_paused() then
    raise exception 'SYSTEM_PAUSED';
  end if;
  if v.id is null or not (v.role = any(p_roles)) then
    raise exception 'Not authorised' using errcode = '42501';
  end if;
  return v;
end $$;

-- visible to everyone (even before sign-in), carries no secrets
create or replace function public.maintenance_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'on', coalesce((select (value->>'on')::boolean from public.app_settings where key = 'maintenance'), false),
    'message', coalesce((select value->>'message' from public.app_settings where key = 'maintenance'), ''),
    'since', (select value->>'since' from public.app_settings where key = 'maintenance')) $$;
grant execute on function public.maintenance_status() to anon, authenticated;

-- administrator-only server facts
create or replace function public.system_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.assert_role('admin');
  return jsonb_build_object(
    'now', now(),
    'version', split_part(version(), ' on ', 1),
    'started_at', pg_postmaster_start_time(),
    'db_size_bytes', pg_database_size(current_database()),
    'storage_bytes', coalesce((select sum((metadata->>'size')::bigint) from storage.objects), 0),
    'connections', (select count(*) from pg_stat_activity where datname = current_database()),
    'max_connections', current_setting('max_connections')::int,
    'users_active', (select count(*) from public.profiles where is_active),
    'users_suspended', (select count(*) from public.profiles where not is_active),
    'products', (select count(*) from public.drugs where is_active),
    'batches', (select count(*) from public.drug_batches),
    'sales', (select count(*) from public.sales),
    'sales_today', (select count(*) from public.sales where sold_at >= date_trunc('day', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos'),
    'orders_open', (select count(*) from public.orders where status not in ('delivered','cancelled','returned')),
    'deliveries_active', (select count(*) from public.delivery_jobs where status in ('assigned','picked_up','in_transit')),
    'flagged_sales', (select count(*) from public.sales where needs_review and status = 'completed'),
    'failed_logins_24h', (select count(*) from public.auth_attempts where kind = 'login' and not ok and at > now() - interval '24 hours'),
    'signins_24h', (select count(*) from public.auth_attempts where kind = 'login' and ok and at > now() - interval '24 hours'));
end $$;

create or replace function public.admin_user_overview() returns table (user_id uuid, last_sign_in_at timestamptz, banned_until timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.assert_role('admin');
  return query select u.id, u.last_sign_in_at, u.banned_until, u.created_at from auth.users u;
end $$;

-- only the server-side admin function (service key) may end sessions
create or replace function public.revoke_user_sessions(p_user uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare n int;
begin delete from auth.sessions where user_id = p_user; get diagnostics n = row_count; return n; end $$;
create or replace function public.revoke_all_sessions_except(p_keep uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare n int;
begin delete from auth.sessions where user_id <> p_keep; get diagnostics n = row_count; return n; end $$;
revoke execute on function public.revoke_user_sessions(uuid), public.revoke_all_sessions_except(uuid) from public, anon, authenticated;
grant execute on function public.revoke_user_sessions(uuid), public.revoke_all_sessions_except(uuid) to service_role;

revoke execute on function public.is_paused(), public.system_status(), public.admin_user_overview(), public.process_offline_sale(jsonb) from public, anon;
grant execute on function public.is_paused(), public.system_status(), public.admin_user_overview(), public.process_offline_sale(jsonb) to authenticated;
