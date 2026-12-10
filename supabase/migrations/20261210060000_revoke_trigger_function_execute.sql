-- Trigger functions are run by the database itself; nobody needs to call them through the public API.
revoke execute on function public.assign_order_pickup_code() from public, anon, authenticated;
revoke execute on function public.trg_notify_order_event() from public, anon, authenticated;
revoke execute on function public.trg_staff_stock_low() from public, anon, authenticated;
