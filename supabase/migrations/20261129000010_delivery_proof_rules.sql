-- Migration 10: proof of delivery rules.
-- Riders and couriers MUST supply the customer's signature and their location at hand-over.
-- Office staff (admin, pharmacist) may confirm without them only as an override: a reason is required and the payment must already be confirmed.
drop function if exists public.confirm_delivery(uuid, text, text, numeric, text, text, double precision, double precision);
create function public.confirm_delivery(p_job uuid, p_code text, p_recipient text,
  p_collected numeric default null, p_photo text default null, p_signature text default null,
  p_lat double precision default null, p_lng double precision default null, p_override_reason text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare me public.profiles; j public.delivery_jobs; o public.orders; v_col numeric; v_paid numeric; v_rider boolean;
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
    if p_code is distinct from j.delivery_code then raise exception 'Incorrect delivery code'; end if;
    if p_signature is null or length(p_signature) < 400 then raise exception 'The customer''s signature is required to confirm delivery'; end if;
    if p_lat is null or p_lng is null then raise exception 'Your location is required to confirm delivery. Allow location on your phone and try again'; end if;
  else
    if p_code is distinct from j.delivery_code then v_note := v_note || ' (confirmed by ' || me.role || ' without customer code)'; end if;
    if p_signature is null or p_lat is null or p_lng is null then
      -- office override of the rider's proof: only once the money is confirmed, and always with a reason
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
      collected_amount = v_col where id = p_job;
  update public.orders set status = 'delivered' where id = j.order_id;
  if v_col is not null and v_col > 0 then
    insert into public.payments (order_id, branch_id, method, amount, status, reference, note, created_by)
      values (j.order_id, j.branch_id, 'cash', v_col, 'pending_verification', null,
        'COD collected by courier; verify on remittance' ||
        case when v_col <> j.cod_amount then ' (EXPECTED ' || j.cod_amount || ')' else '' end, me.id);
  end if;
  perform public.log_order_event(j.order_id, 'dispatched', 'delivered', v_note);
end $$;
revoke execute on function public.confirm_delivery(uuid, text, text, numeric, text, text, double precision, double precision, text) from public, anon;
grant execute on function public.confirm_delivery(uuid, text, text, numeric, text, text, double precision, double precision, text) to authenticated;
