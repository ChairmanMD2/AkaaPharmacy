-- Backdated POS transactions require the explicit sales_backdate duty.
-- Ordinary offline sales remain valid with their device-recorded sold_at timestamp;
-- only transactions explicitly marked as backdated use this stricter permission gate.

do $migration$
declare
  def text;
  rewritten text;
begin
  select pg_get_functiondef('public.process_offline_sale(jsonb)'::regprocedure)
    into def;

  if def is null then
    raise exception 'Expected public.process_offline_sale(jsonb) was not found';
  end if;

  rewritten := replace(
    def,
    'v_me := public.assert_staff_permission(''pos'');',
    $replacement$
v_me := public.assert_staff_permission('pos');
  if coalesce(nullif(p_sale->>'backdate_requested','')::boolean,false) then
    perform public.assert_staff_permission('sales_backdate');
    if nullif(trim(p_sale->>'sold_at'),'') is null then
      raise exception 'A transaction date and time is required for a backdated sale';
    end if;
    if (p_sale->>'sold_at')::timestamptz >= now() then
      raise exception 'A backdated transaction must be earlier than the current time';
    end if;
  end if;
$replacement$
  );

  if rewritten = def then
    raise exception 'Could not add the sales_backdate permission guard';
  end if;

  rewritten := replace(
    rewritten,
    'update public.sales set needs_review=v_review,review_note=nullif(trim(v_note),'''') where id=v_id;',
    $audit$
update public.sales set needs_review=v_review,review_note=nullif(trim(v_note),'') where id=v_id;
  if coalesce(nullif(p_sale->>'backdate_requested','')::boolean,false) then
    insert into public.audit_log(actor,action,table_name,record_id,old_data,new_data)
    values(
      v_me.id,
      'backdate_sale',
      'sales',
      v_id::text,
      null,
      jsonb_build_object(
        'sold_at',(p_sale->>'sold_at')::timestamptz,
        'authorised_duty','sales_backdate',
        'recorded_at',now()
      )
    );
  end if;
$audit$
  );

  if position('backdate_sale' in rewritten) = 0 then
    raise exception 'Could not add the explicit backdated-sale audit event';
  end if;

  execute rewritten;
end
$migration$;

comment on function public.process_offline_sale(jsonb) is
  'Records online or queued offline sales; explicitly backdated transactions require the sales_backdate duty and create an additional audit event.';
