-- Exported from the live database's migration history (applied as 20261129190807).
-- Superseded later by duty-based versions of customer_reject_payment_submission; kept so a fresh database replays in order.
create or replace function public.customer_reject_payment_submission(p_order uuid,p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare me public.profiles; o public.orders;
begin
  me:=public.assert_role('admin','cashier');
  select * into o from public.orders where id=p_order and channel='online' for update;
  if not found then raise exception 'Customer order not found'; end if;
  if o.customer_payment_status='paid' then raise exception 'A confirmed payment cannot be rejected here'; end if;
  if o.customer_payment_submitted_at is null then raise exception 'No pending customer payment submission'; end if;
  update public.orders set customer_payment_method=null,customer_payment_reference=null,
    customer_payment_submitted_at=null,updated_at=now() where id=p_order;
  insert into public.order_events(order_id,from_status,to_status,note,actor)
  values(p_order,o.status,o.status,'CUSTOMER PAYMENT SUBMISSION REJECTED: '||left(coalesce(nullif(trim(p_note),''),'Please check the payment details and submit again.'),300),me.id);
end
$$;
create or replace function public.customer_cancel_order(p_order uuid,p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare me public.profiles; o public.orders; a record;
begin
  me:=public.assert_role('customer');
  select * into o from public.orders where id=p_order and created_by=me.id and channel='online' for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status not in ('placed','allocated') then raise exception 'This order can no longer be cancelled online'; end if;
  if o.customer_payment_submitted_at is not null then raise exception 'A payment submission is awaiting pharmacy verification. Contact the pharmacy before cancellation'; end if;
  if exists(select 1 from public.payments where order_id=p_order and status='verified') then raise exception 'A paid order must be cancelled by the pharmacy'; end if;
  if exists(select 1 from public.paystack_transactions where claimed_order=p_order and status='initiated') then raise exception 'An active payment session must expire or be reconciled before cancellation'; end if;
  for a in select * from public.order_allocations where order_id=p_order and state='reserved' for update loop
    update public.drug_batches set quantity_reserved=greatest(0,quantity_reserved-a.quantity) where id=a.batch_id;
    update public.order_allocations set state='released' where id=a.id;
    insert into public.stock_movements(drug_id,batch_id,branch_id,movement_type,quantity,ref_type,ref_id)
      select b.drug_id,b.id,b.branch_id,'release',a.quantity,'order',p_order from public.drug_batches b where b.id=a.batch_id;
  end loop;
  update public.orders set status='cancelled',cancel_reason=left(coalesce(p_reason,'Cancelled by customer'),500) where id=p_order;
  perform public.log_order_event(p_order,o.status,'cancelled','Cancelled by customer');
end
$$;
revoke all on function public.customer_reject_payment_submission(uuid,text) from public,anon;
grant execute on function public.customer_reject_payment_submission(uuid,text) to authenticated;
