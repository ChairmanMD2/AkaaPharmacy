-- An order may have only one unresolved Paystack checkout at a time.
-- Successful and failed historical attempts remain available for audit/reconciliation.
-- This index also closes the race where two checkout requests arrive together.
create unique index if not exists paystack_one_initiated_order_attempt
  on public.paystack_transactions(order_id)
  where purpose = 'order'
    and order_id is not null
    and status = 'initiated';

comment on index public.paystack_one_initiated_order_attempt is
  'Prevents duplicate active Paystack checkout attempts for the same order.';
