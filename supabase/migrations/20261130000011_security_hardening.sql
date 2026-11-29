-- Migration 11: security hardening.
-- 1. Purchase-cost columns were readable by every signed-in staff member (an earlier blanket GRANT undid the column hiding). Hide them again.
-- 2. Remove write/truncate/trigger privileges the app never needs; row security stays as the second lock.
-- 3. Delivery-code brute force lock; sign-in attempt log for the server-side rate limiter; prescription file limits and access.

-- (1) hide cost columns: grant every column except the hidden ones
do $$
declare t text; cols text;
  hidden jsonb := '{"drugs":["cost_price"],"drug_batches":["cost_price"],"sale_items":["unit_cost"]}';
begin
  for t in select jsonb_object_keys(hidden) loop
    execute format('revoke select on public.%I from authenticated', t);
    select string_agg(format('%I', c.column_name), ',') into cols
      from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = t
        and c.column_name <> all (array(select jsonb_array_elements_text(hidden -> t)));
    execute format('grant select (%s) on public.%I to authenticated', cols, t);
  end loop;
end $$;

-- (2) least privilege
revoke truncate, references, trigger on all tables in schema public from authenticated;
revoke insert, update, delete on
  public.stock_movements, public.drug_batches, public.sales, public.sale_items, public.sale_services, public.payments, public.audit_log,
  public.sale_returns, public.sale_return_items, public.shifts, public.stock_receipts, public.stock_receipt_items,
  public.paystack_transactions, public.delivery_tracks, public.order_events, public.order_allocations,
  public.orders, public.order_items, public.delivery_jobs, public.prescriptions
  from authenticated;

-- (3a) sign-in attempt log (written only by the server-side sign-in function)
create table if not exists public.auth_attempts (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('login','reset')),
  email text not null,
  ip text,
  ok boolean not null default false,
  at timestamptz not null default now()
);
create index if not exists auth_attempts_email_at on public.auth_attempts (kind, email, at desc);
create index if not exists auth_attempts_ip_at on public.auth_attempts (kind, ip, at desc);
alter table public.auth_attempts enable row level security;     -- no policies: only the service key can touch it
revoke all on public.auth_attempts from anon, authenticated;

-- (3b) delivery code: five wrong tries lock the rider out of that delivery for 15 minutes
alter table public.delivery_jobs add column if not exists code_attempts integer not null default 0, add column if not exists code_locked_until timestamptz;
drop function if exists public.confirm_delivery(uuid, text, text, numeric, text, text, double precision, double precision, text);
create function public.confirm_delivery(p_job uuid, p_code text, p_recipient text,
  p_collected numeric default null, p_photo text default null, p_signature text default null,
  p_lat double precision default null, p_lng double precision default null, p_override_reason text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles; j public.delivery_jobs; o public.orders; v_col numeric; v_paid numeric; v_rider boolean; v_left int;
        v_note text := 'Delivered to ' || coalesce(p_recipient,'?');
begin
  me := public.assert_role('admin','pharmacist','courier','rider');
  v_rider := me.role in ('courier','rider');
  select * into j from public.delivery_jobs where id = p_job for update;
  if not found then raise exception 'Job not found'; end if;
  if v_rider and j.assigned_to is distinct from me.id then raise exception 'Not your job' using errcode = '42501'; end if;
  if me.role = 'pharmacist' and j.branch_id is distinct from me.branch_id then raise exception 'Wrong branch' using errcode = '42501'; end if;
  if j.status not in ('assigned','picked_up','in_transit') then raise exception 'Job is already %', j.status; end if;
  if coalesce(trim(p_recipient),'') = '' then raise exception 'Recipient name is required'; end if;
  if p_signature is not null and length(p_signature) > 200000 then raise exception 'The signature picture is too large'; end if;
  select * into o from public.orders where id = j.order_id;
  v_col := case when j.cod_amount > 0 then coalesce(p_collected, j.cod_amount) else null end;

  if v_rider then
    if j.code_locked_until is not null and j.code_locked_until > now() then
      return jsonb_build_object('ok', false, 'locked', true, 'error',
        'Too many wrong codes. This delivery is locked for ' || greatest(1, ceil(extract(epoch from (j.code_locked_until - now())) / 60)::int) || ' more minute(s). Please call the pharmacy.');
    end if;
    if p_code is distinct from j.delivery_code then
      update public.delivery_jobs set code_attempts = code_attempts + 1,
        code_locked_until = case when code_attempts + 1 >= 5 then now() + interval '15 minutes' end where id = p_job;
      v_left := greatest(0, 5 - (j.code_attempts + 1));
      return jsonb_build_object('ok', false, 'locked', v_left = 0, 'attempts_left', v_left, 'error',
        case when v_left = 0 then 'Incorrect code. Too many wrong tries: this delivery is locked for 15 minutes. Please call the pharmacy.'
             else 'Incorrect delivery code. ' || v_left || ' ' || case when v_left = 1 then 'try' else 'tries' end || ' left.' end);
    end if;
    if p_signature is null or length(p_signature) < 400 then raise exception 'The customer''s signature is required to confirm delivery'; end if;
    if p_lat is null or p_lng is null then raise exception 'Your location is required to confirm delivery. Allow location on your phone and try again'; end if;
  else
    if p_code is distinct from j.delivery_code then v_note := v_note || ' (confirmed by ' || me.role || ' without customer code)'; end if;
    if p_signature is null or p_lat is null or p_lng is null then
      if coalesce(trim(p_override_reason), '') = '' then raise exception 'Give a reason for confirming without the customer''s signature and location'; end if;
      select coalesce(sum(amount), 0) into v_paid from public.payments where order_id = j.order_id and status = 'verified';
      if v_paid < o.total and not (j.cod_amount > 0 and p_collected is not null and p_collected >= j.cod_amount) then
        raise exception 'The payment for this order is not confirmed yet (verified % of %). Confirm the payment first', v_paid, o.total;
      end if;
      v_note := v_note || ' (OVERRIDE by ' || me.role || ' without ' ||
        case when p_signature is null and (p_lat is null or p_lng is null) then 'signature and location' when p_signature is null then 'signature' else 'location' end ||
        ': ' || trim(p_override_reason) || ')';
    end if;
  end if;

  update public.delivery_jobs set status = 'delivered', delivered_at = now(), proof_name = trim(p_recipient),
      proof_photo_path = p_photo, proof_signature = p_signature, delivered_lat = p_lat, delivered_lng = p_lng,
      collected_amount = v_col, code_attempts = 0, code_locked_until = null where id = p_job;
  update public.orders set status = 'delivered' where id = j.order_id;
  if v_col is not null and v_col > 0 then
    insert into public.payments (order_id, branch_id, method, amount, status, reference, note, created_by)
      values (j.order_id, j.branch_id, 'cash', v_col, 'pending_verification', null,
        'COD collected by courier; verify on remittance' ||
        case when v_col <> j.cod_amount then ' (EXPECTED ' || j.cod_amount || ')' else '' end, me.id);
  end if;
  perform public.log_order_event(j.order_id, 'dispatched', 'delivered', v_note);
  return jsonb_build_object('ok', true);
end $$;
revoke execute on function public.confirm_delivery(uuid, text, text, numeric, text, text, double precision, double precision, text) from public, anon;
grant execute on function public.confirm_delivery(uuid, text, text, numeric, text, text, double precision, double precision, text) to authenticated;

-- (3c) prescriptions: only staff who handle orders can read them; size and type limits on uploads
drop policy if exists storage_staff_rx_read on storage.objects;
create policy storage_staff_rx_read on storage.objects for select to authenticated
  using (bucket_id = any (array['prescriptions','delivery-proof']) and (select public.has_role('admin','pharmacist','cashier')));
update storage.buckets set file_size_limit = 5242880, allowed_mime_types = array['image/jpeg','image/png','image/webp','application/pdf'] where id = 'prescriptions';
