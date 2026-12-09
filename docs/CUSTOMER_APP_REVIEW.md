# Customer app review and revamp (2026-12-09)

## What was wrong (verified in the repo and the live database)
1. **Build hack.** The customer app only existed after `scripts/restore-customer-payloads.mjs` unpacked gzip/base64 payloads over `src/`. Fixed: the real files are now normal source, the payloads, restore script and custom `buildCommand` are gone. `npm run build` works on its own.
2. **Customers could never see their delivery code.** `delivery_jobs.delivery_code` is not readable by customers and `customer_my_orders` did not return it, so the rider's compulsory code check could not be completed by a customer. Fix: `customer_my_delivery_code(order)` (migration `20261209100000_customer_app_revamp_support.sql`).
3. **Delivery only.** `create_order` already supports `pickup`, but the shop hard-coded `delivery`. Now the customer chooses.
4. **Delivery fee hidden.** The server adds `app_settings.default_delivery_fee` at order creation, but the checkout said "confirmed by pharmacy". New `customer_shop_config()` exposes the fee; the UI shows it and the total.
5. Order list lacked address, fulfilment, cancel reason, item ids (needed for "Order again") and the customer's own delivery rating. Added to `customer_my_orders()` (same keys as before plus new ones, so the old UI keeps working).
6. Delivery rating (`customer_rate_delivery`) existed on the server with no UI. Added.
7. Staff "waiting for activation" screen showed literal quote marks (`'Waiting for activation'`). Fixed.
8. One 650-line component with everything in it. Split into `src/shop/*` (hooks + screens).

## Still true / for you to decide
- The live database has migrations that are not in `supabase/migrations/` (e.g. `customer_signup_rate_limit`, `financial_ledger_courier_commissions_and_demo_payment_lock`, `fix_commission_settlement_and_audit`, `transaction_audit_timeline`, `general_admin_and_courier_commission`, `protect_general_admin_title`, `enforce_restricted_product_edit`, `harden_restricted_edit_trigger`, `restricted_editor_catalog_read`). Their SQL can be exported from `supabase_migrations.schema_migrations` into the repo.
- New migration `20261209100000_customer_app_revamp_support.sql` has NOT been applied to the live database (the tool was blocked). Until it is applied, the new UI still works: the delivery code box shows a "ask the pharmacy" note, the fee shows "confirmed by pharmacy", and "Order again" is hidden.
- Security checks on the existing design (read from live policies): customers can only read their own orders/items/addresses/saved items/prescriptions/delivery jobs; purchase-cost columns and the delivery code columns are not granted; catalogue RPC returns only name, price, stock flag; prices are taken from `drugs` at order time (the client cannot set them).
