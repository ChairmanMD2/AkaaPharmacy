# AkaaPharmacy

Offline-first pharmacy POS, inventory, orders and delivery-handoff system (installable PWA).

**Stack:** React 19 + Vite + TypeScript + Tailwind v4 · Dexie (IndexedDB) for offline · Supabase (Postgres, Auth, RLS, Storage, Edge Functions) · `vite-plugin-pwa` · Vercel.

## The three apps (one codebase)

| App | Where | Who | Source |
|---|---|---|---|
| **Main (staff) app** | `/` | The one main administrator, plus staff whose job titles and duties the administrator assigns | `src/App.tsx`, `src/pages/*`, `src/components/Layout.tsx`, duties in `src/lib/permissions.ts` |
| **Courier app** | `/courier` | Riders and couriers (delivery code, signature, GPS) | `src/pages/Courier.tsx` |
| **Customer app** | `/shop` | Customers (phone first, installable) | `src/pages/CustomerShop.tsx` + `src/shop/*` |

The customer app can also be wrapped for Android: `customer.html` + `src/main-customer.tsx` + `vite.customer.config.ts`
(`npm run build:customer-android`, see `docs/CUSTOMER_ANDROID_APP.md`). It mounts only the shop; the staff screens are not bundled.

**Build and deploy.** There is one normal pipeline: `npm run build` (tests, type check, Vite build) and Vercel's default
build from `main`. There is no restore or patch step; everything under `src/` and `supabase/` is ordinary source.
Customer-order screens for staff live in `src/pages/Orders.tsx` and follow the same duty checks as the server
(`orders_review`, `verify_payment`).

## Install on a Windows PC
The staff app is installable as it is: open the site in Chrome or Edge, click the install icon at the right of the address bar (or menu → *Install AKAA PHARMACY*). It then opens in its own window with a desktop shortcut and keeps the till working offline. A packaged `.exe` installer (Electron) is possible later; it is not needed for this.

See [docs/FLOWS.md](docs/FLOWS.md) for how orders, payments, stock and notifications move between roles.

## Design priorities

* **Primarily a computer app.** The main use is on the pharmacy's Windows counter PC and on office computers (keyboard and mouse, barcode scanner, thermal printer). Screens are designed desktop-first. Phone and tablet layouts are supported and kept usable (riders and quick admin checks), but desktop speed and ergonomics come first when there is a trade-off.
* **Fast and reliable beats flashy.** Motion is CSS-only and subtle, and it switches off for people who prefer reduced motion.
* **Works offline like a standalone app**: see "How offline works" below.

## Who can sign in and what they can do

Everyone uses the **same web address**. An administrator creates each account in **Users → Add user** (name, email, role, branch). The app shows a one-time **temporary password**; the person signs in with their email and that password, and is made to **choose their own password** straight away. Forgotten password: *Forgot password?* on the sign-in page (needs email set up), or an admin gives a new temporary password (Users → key icon). A person with no branch assigned cannot sell, so always choose a branch.

| Role | Sees in the menu | Can do |
|---|---|---|
| **Administrator** | everything | all of the below, plus Users, Settings, Reports and profit, voids, view audit data, any branch |
| **Pharmacist** | Dashboard, POS, Inventory, Receiving, Sales, Orders, Deliveries, Wish List, Cash-up, Expenses, Reports | sell, approve prescription orders, receive stock, adjust stock, void sales, refund returns, review expenses (own branch) |
| **Cashier** | Dashboard, POS, Inventory (view), Sales, Orders, Wish List, Cash-up, Expenses | sell and take payments, record wish-list items and expenses, verify payments, open/close own shift; **cannot** change stock, void or refund |
| **Inventory officer** | Dashboard, Inventory, Receiving, Orders, Live tracking, Wish List, Expenses | receive and adjust stock, import stock, reserve/pack/dispatch orders; **cannot** sell or see sales |
| **Rider / Courier** | only *My deliveries* | see only their own jobs, mark picked up / failed, confirm delivery with the customer's code; **no** access to stock, sales or other customers |

These limits are enforced in the database (row-level security and checked functions), not only by hiding menu items.

## How offline works

* **Selling** (POS): works fully offline. Sales are saved on the device, stock is deducted locally (earliest expiry first), receipts print with a provisional number, and everything uploads automatically in order when the connection returns. Uploads are idempotent, so a retry never double-posts.
* **Offline sales show up everywhere that matters:** they appear at the top of **Sales** (marked "Waiting to sync"), in **today's sales** on the Dashboard, and in the **Cash-up** figures. Reports show a notice that waiting sales are not yet in the totals.
* **Pages** (dashboard, sales, orders, reports, users, wish list, expenses, receiving history, …) show the **last saved data** when offline instead of an error, and refresh by themselves the moment the connection is back.
* **Saving without internet:** expenses, wish-list entries and edits, new suppliers, **stock receipts**, **order payments** (cash / transfer / POS terminal) and **opening and closing a cash-up shift** are stored on the device and uploaded automatically, in order (sales first, so a shift always closes after its sales). Stock received offline is sellable straight away.
* **Needs a connection by nature (kept online-only on purpose):** creating, reserving and dispatching orders (stock and prices must be decided by the server, and several people work on the same order), delivery confirmation with the customer's code, refunds and voids, payment verification, Paystack, and user management. These pages still *show* saved data offline; the action buttons say they need the internet.
* **Live updates (Supabase Realtime):** when another device changes stock, sales, orders, deliveries, the wish list, expenses or receipts, open screens refresh within a couple of seconds. If the live channel drops, the 60-second refresh and the reconnect sync still keep everything correct.
* **Reconnecting is automatic.** The app does not rely on the browser's "online" flag alone (Wi-Fi without internet still reads as online): it checks the server itself, looks every few seconds while offline, and syncs the instant the server answers. The status pill (top right) shows Online / Offline and how many items are waiting; click it for the list and a manual **Sync now**.
* Data is cached per signed-in user and wiped on sign-out.

## What's in the box

| Module | Notes |
|---|---|
| Point of Sale | Barcode scanner works from anywhere on the screen (see below); hold and resume sales; split payments; cash / transfer / POS-terminal (with required reference) / Paystack; 80 mm receipt. |
| Inventory | Batches and expiry, adjustments, CSV/Excel bulk import with validation. |
| **Receiving** | Receive stock from a supplier: pick or type the supplier, supplier invoice/receipt number, date of supply, date received, many products per invoice. **History** by period (date received or date of supply), by invoice number and by supplier, with totals per supplier and CSV export. Suppliers list. Duplicate supplier invoices are refused. |
| Wish List | Unmet-demand register with insights. **Select several requests → Create invoice** (matches each to a product, shows price and stock, printable) → **Proceed to payment** at the till; paid items are marked fulfilled automatically. |
| Sales | Receipts and reprints, payment verification, voids, customer returns/refunds (discount-aware, expired goods never restocked). |
| Cash-up | Per-cashier shifts: float, expected cash, counted cash, difference with required explanation, printable report. |
| Orders / Deliveries | placed → payment → pharmacist (Rx) → reserved → packed → dispatched → delivered; riders/couriers see only their jobs and confirm with the customer's one-time code. |
| Expenses | S/No., description, unit cost, quantity, auto total; month / date-range reports, CSV, print. |
| Reports, Users, Settings | Sales summary and admin-only profit; staff roles; business details, Paystack switch, printing help. |

## Administrator controls

* **Accounts (Users):** the administrator can **suspend** (blocks sign-in and signs the person out on every device at once, reversible), **reactivate**, **sign a person out everywhere**, and **delete** an account. Deleting needs the administrator's **password again** plus typing the person's email. A person who already has sales, deliveries or stock entries on record cannot be erased (those records must be kept), so their account is **closed** instead. The last active administrator can never be suspended or deleted, and nobody can do this to their own account. The Users list shows each person's **last sign-in**.
* **System page (administrator only):** server status and uptime, data and file sizes, connections, today's sales and open orders, sign-ins and wrong passwords in the last 24 hours, and a **connection speed test** (time to reach the server, the database and the sign-in service, plus this device's network type). It also has the **activity log** (who did what and when, exportable) and:
  * **Pause the system:** with the administrator's password, everyone except administrators is locked out **at the database level**. Staff see a notice and can keep selling; their sales are saved on the device and upload by themselves when the system is resumed. Nothing is lost.
  * **Sign everyone else out** (password required).
* **Starting or stopping the hosting server itself** (the Supabase project) cannot be done from inside the software: it needs a high-privilege key that must never be stored in an app, and a stopped server cannot restart itself. It is done by technical support from the hosting dashboard. **Pause the system** is the safe in-app equivalent for planned maintenance.
* **Receipt number at the till:** by default the attendant must type the number from the receipt book / invoice before a sale can be completed and printed (switch under Settings → Receipt numbers at the till). It is printed on the receipt, searchable under Sales, and a number used twice is flagged for review.

## Security

What is enforced **on the server** (not just hidden in the screens):

* **Row-level security on every table**, and signed-in users can only *read* the ledger tables (stock, sales, payments, orders, deliveries). Every change goes through checked functions that verify the person's role and branch.
* **Purchase costs are hidden** from everyone except the administrator (and, for stock screens, the inventory officer and pharmacist through a checked function). A signed-in cashier cannot read cost columns, even by calling the data service directly. (Fixed in migration 11: an earlier blanket permission had re-exposed them.)
* **Sign-in rate limiting:** wrong passwords are counted on the server: **5 per email and 30 per network address in 15 minutes**, then a lock until the oldest failure ages out. Reset-email requests are limited to 3 per email and 20 per network address per hour. The messages never reveal whether an email has an account.
* **Delivery-code lock:** five wrong customer codes lock that delivery for the rider for 15 minutes.
* **Proof of delivery** is compulsory for riders and couriers; office overrides need a confirmed payment and a recorded reason.
* **Payments:** each payment reference can be used once; Paystack payments are confirmed with Paystack by the server, never trusted from the browser.
* **Uploads:** prescriptions are private, limited to 5 MB and to JPG / PNG / WebP / PDF, readable only by administrator, pharmacist and cashier, and opened inside the app.
* **Browser protection** (set in `vercel.json`): strict Content-Security-Policy (only this site's code may run), no framing, no MIME sniffing, HSTS, a tight Referrer and Permissions policy.
* **Exports** neutralise spreadsheet formulas (a cell starting with `=`, `+`, `-` or `@` is written as text).
* **Error messages** shown to staff are plain sentences; technical details are never displayed.

Settings to switch on in the **Supabase dashboard** (these cannot be set from the app or this repository):

1. *Authentication → Rate Limits*: keep the sign-in, token-refresh and email limits tight. The app's own limiter protects the app's sign-in screen; Supabase's limits protect the underlying sign-in address.
2. *Authentication → Attack Protection*: switch on **CAPTCHA** (Turnstile or hCaptcha) if you see abuse.
3. *Authentication → Passwords*: raise the **minimum length to 10** and require letters and numbers (the app already asks for this when people set a password); switch on **leaked-password protection** if your plan includes it.
4. *Authentication → Providers → Email*: keep **sign-ups disabled** (accounts are created only by the administrator).
5. Use a **strong, unique password** for each administrator and enable the Google account's 2-Step Verification for the sender mailbox.

## Reports (exportable)

**Reports** (administrator and pharmacist) has one tab per report. Every report can be **exported to Excel (CSV)** and **printed / saved as PDF**, and every date range takes a **date and time**.

| Tab | What it gives |
|---|---|
| Sales performance | Daily, weekly or monthly (or any selected range): sales, gross, discounts, net, cash vs other payments, service charges, voids |
| Staff performance | Each person's sales on a chosen date-and-time range (or everyone side by side): count, net, discounts given, average sale, first and last sale, flagged sales; plus payment methods and best sellers |
| Work shifts | The administrator names working shifts (e.g. Morning 08:00–16:00, Night 20:00–08:00). Report one shift on a day or on every day of a range, or any custom date-and-time window; staff totals included. A shift ending earlier than it starts runs past midnight |
| Stock performance | Per product over a period: in stock now, received, sold, sales value, returned, adjusted, days of stock left at that pace, last sold |
| Stock history | Every stock movement (received, sold, returned, adjusted, written off) with who and when, for all products or one |
| Inventory | Everything on the shelf with prices, stock, reorder level, nearest expiry and status (administrators also see cost price and stock value) |
| Expiry list | Batches expiring between two dates you choose (default: next 90 days, including those already expired) |
| Low stock / Out of stock | Now, or **as at a past date and time** (worked out from today's stock and every movement since). Includes how much to order to reach the reorder level |
| Summary & profit | The earlier summary: revenue, refunds, expenses and (administrator only) profit |

Sales and staff figures come from the server (one query per report, so they stay fast with a lot of history). Inventory, expiry, low and out-of-stock for *now* come from the stock on the device, so they also work offline.

## Service charges and discounts

* **Service charges** (consultation, injection, blood-pressure check, delivery…): in the point of sale press **Service** to pick a saved service or type a new one (description, unit cost, number of units; the total is worked out). Tick *Save for next time* to keep it in the saved list, which works offline too. A service can be on an invoice with products, or **alone**.
* **Print invoice** (before payment) prints the cart as an invoice with the invoice number, products, services and discounts.
* **Discounts** can be set **per product line, per service line and on the whole invoice**, each as a **naira amount or a percentage** (the ₦ / % switch beside the box). Line discounts are taken first, then the invoice discount applies to what is left.
* **Who may discount** is controlled in **Settings → Discount permissions**: for cashiers and pharmacists, switch discounts on or off and set the highest percentage on one invoice. Administrators are unlimited. The till stops anything above the limit; the server also flags any sale that goes over it for review. Refunds are worked out from what was actually paid, including discounts.

## Delivery tracking and the courier app

* **Live tracking** (administrator, pharmacist, inventory officer): a map of Nigeria with every rider on the road, the route taken so far, and where each delivery was handed over. It updates by itself within seconds.
* **Akaa Courier app** at `/courier` (for example `https://your-site/courier`): riders sign in with their own account and see only their jobs. They tap *Picked up* and *On the way*; **Directions** opens Google Maps to the address; **Delivered** asks for the customer's 6-digit code, the receiver's name and the customer's **signature**, and records where it was delivered. The office can open the signature from Deliveries → *View sign-off*.
* **Proof of delivery is compulsory for riders and couriers:** the server refuses a rider's confirmation unless it has the customer's code, the **customer's signature** and the rider's **location**. Office staff (administrator, pharmacist) can confirm from Deliveries **without** the signature and location only as an **override**: the order's payment must already be confirmed, a reason is required, and the override is written on the order's history under their name.
* **Install on the phone:** open `/courier` in Chrome and use ⋮ → *Install app* / *Add to Home screen*; it installs as "Akaa Courier" on its own.
* **Location is shared only while the app is open with the screen on** (a web page cannot read GPS in the background). The app keeps the screen awake while a delivery is on the road. With no signal the trail is saved on the phone and uploaded afterwards.
* Maps use **OpenStreetMap** (free, no account or key). Google Maps' map would need your own Google Cloud billing account and API key; the tracking data (`delivery_tracks`) is independent of the map, so the map can be swapped later.

## Barcode scanner

A USB or Bluetooth scanner is used like a keyboard: just point it at a pack. The app tells a scan from typing by speed, so it works **without clicking the search box first**, and the barcode never ends up in a text box.

* **Point of Sale:** each scan adds the product to the cart (a second scan adds one more). A high beep means accepted, a low beep means no product has that barcode.
* **Inventory:** a scan finds the product; an unknown barcode (for people allowed to add products) opens "Add product" with the barcode already filled in.
* **Receiving:** a scan puts the product on the next empty row of the invoice.
* **Camera scanning** (Camera button) is offered only where the browser has the built-in `BarcodeDetector` (Chrome/Edge on Android, and some desktop builds). It does not exist in every browser, so a USB scanner is the dependable way on the counter PC.
* Scanners that drop or add a leading zero (UPC-A vs EAN-13) are matched too. If your scanner does not send Enter after each code, set it to "add Enter / CR suffix" (see its manual).

## Paystack

Payments are handled by Supabase Edge Functions. **Never put a Paystack secret in the browser, a Vercel environment variable, this repository, or a chat message.** This integration uses Paystack-hosted checkout, so it does not need a Paystack public key in the frontend.

### Test-mode setup

1. In the Paystack Dashboard, select **Test mode**. Copy the test secret key (it starts with `sk_test_`).
2. Open Supabase → **Edge Functions → Secrets** for this project and add both:
   - `PAYSTACK_SECRET_KEY` = your Paystack test secret key (`sk_test_...`).
   - `PAYSTACK_WEBHOOK_SECRET` = the test-mode webhook signing secret generated under Paystack **Developers → API configuration → Webhook signing secret** (`whsec_...`).
3. In the Paystack Test-mode Dashboard, configure the webhook URL as:
   `https://ramstqwcokgxjgfmrtuh.supabase.co/functions/v1/paystack-webhook`
   The webhook URL is the same endpoint for both environments, but configure it separately in Test mode and Live mode.
4. Sign in to the main AKAA PHARMACY app as an administrator. Open **Settings → Card and online payments (Paystack)** and select **Check the connection**. This checks that `PAYSTACK_SECRET_KEY` is present; it does not validate the webhook signing secret.
5. Only after the connection check succeeds and the webhook signing secret is saved, tick **Accept Paystack payments** and press **Save settings**.
6. Make a test sale/order and complete checkout while the Paystack Dashboard is still in Test mode. For a simulated successful card payment, Paystack currently documents card `4084 0840 8408 4081`, CVV `408`, and any future expiry date. No real money moves in Test mode.

The Supabase Edge Functions read saved secrets immediately; adding or changing them does not require redeploying the functions. The deployed webhook verifies Paystack's modern `Paystack-Signature` using `PAYSTACK_WEBHOOK_SECRET`; a legacy `X-Paystack-Signature` verification fallback remains available.

### Moving to real payments

After Paystack has approved and activated the business for Live mode, replace the Supabase secrets with the **Live-mode** values:
- `PAYSTACK_SECRET_KEY` = Live secret key (`sk_live_...`).
- `PAYSTACK_WEBHOOK_SECRET` = Live-mode webhook signing secret (`whsec_...`).

Then configure the same webhook URL in the Paystack **Live-mode** Dashboard, run another small real payment under controlled conditions, and confirm it in both Paystack and AKAA PHARMACY before relying on it for customer orders. Test-mode and Live-mode keys/signing secrets are separate and must never be mixed.

Flow: the till calls `paystack-init`, opens Paystack-hosted checkout, then `paystack-verify` asks **Paystack directly** whether the payment succeeded (amount in kobo and currency must match exactly). A sale or order only counts a Paystack payment the server confirmed and that has not been used before. The webhook is a backup reconciliation path, not the source of truth: it verifies the signature and then independently checks the transaction with Paystack.

## Develop

```bash
cp .env.example .env     # public Supabase URL + publishable key
npm install
npm run dev              # http://localhost:5173
npm run typecheck && npm test && npm run build
```

## Database

SQL lives in `supabase/migrations/` (applied in filename order); `supabase/schema.sql` is a complete copy for reference. Edge functions are in `supabase/functions/`. Key rules:

* Row-level security on every table; stock, sales, payments and receipts change **only** through checked database functions (`process_offline_sale`, `receive_stock_invoice`, `order_*`, …), so the stock ledger cannot be bypassed.
* `process_offline_sale` is idempotent (device-generated sale id). It never rejects a sale that already happened; problems (stock shortfall, duplicate payment reference, below-list price, underpayment, unconfirmed Paystack payment) are flagged for review.
* Cost prices are hidden from direct reads; use `get_drug_costs()`.
* The stock ledger and audit log are append-only.

## Operations

* **Add staff:** Users → Add user (see the roles table above).
* **Public sign-ups** are disabled in Supabase Auth settings.
* **Email (SMTP):** Supabase's built-in email only delivers to your own Supabase team members; connect your official email for reset-link emails to reach staff.

## Deploy (Vercel)

Import the GitHub repo, framework **Vite**, and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. `vercel.json` already contains the SPA rewrite. Add the custom domain in Vercel (use the DNS records Vercel shows for your project), then set the Supabase Auth Site URL and redirect URLs to it. A merge to `main` deploys to production automatically.

## Installing on the counter PC (Windows)

Open the site in **Chrome or Edge**, click **Install app** in the address bar, and pin it to the taskbar. For one-click silent receipt printing: right-click the desktop shortcut → Properties → add ` --kiosk-printing` at the end of **Target**, and make the thermal printer the Windows default printer. (Also shown in Settings.)

## Matches the architecture guide (PDF v3)

| Guide requirement | Status |
|---|---|
| React (Vite) + Tailwind, `vite-plugin-pwa` (`registerType: 'autoUpdate'`, standalone, offline caching, icons) | Done. App name is "AkaaPharmacy" instead of the guide's sample name; theme colour `#0f766e` as in the guide. |
| Dexie mirrors drugs, drug_batches and branches | Done (plus a read cache, an outbox and held sales). |
| Offline sales queued in `pending_sales`, local stock deducted immediately | Done. |
| Online/Offline pill with pending count, manual **Sync Now**, auto-sync on reconnect | Done; reconnect detection now probes the server itself. |
| Supabase tables: branches, profiles with roles, drugs (NAFDAC, barcode, cost, selling, wholesale price), drug_batches, sales, sale_items, stock_movements | Done. |
| Atomic `process_offline_sale` that logs negative `stock_movements` and decrements batches safely | Done (row locks, earliest-expiry-first, idempotent). |
| RLS: admin manages all branches; pharmacist and cashier only their assigned branch | Done and tested. |
| `supabase/schema.sql` | Done (`supabase/schema.sql`, generated from the migrations). |
| Bulk Import (CSV / Excel) with template, row validation, batch upsert | Done. Uses **`read-excel-file`** + `papaparse` instead of `xlsx`, because `xlsx` on npm has known high-severity vulnerabilities with no fix. |
| 80 mm thermal receipt `@media print` | Done. |
| Optional `--kiosk-printing` shortcut | Documented here and in Settings. |
| `.env` with `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` | Done. |
| Vercel from GitHub, custom domain, Supabase Auth URL configuration, first admin | Done except the custom domain (pending). |
| "Real-time sync" (Supabase) | Done: Supabase Realtime pushes stock, sales, orders and list changes to open screens within seconds, backed by a 60-second refresh and a sync on reconnect. |

## Known gaps / roadmap

Customer storefront · courier mobile app (the restricted rider/courier role already exists) · customers screen · purchase orders · stock-take screen · client receipt template · logo/icons (placeholders in `public/`).

## Stock import format (CSV or .xlsx)

One row per **batch**. Header row required. Columns (only `name` is mandatory; `selling_price` is required for new products):

`name, generic_name, category, nafdac_number, barcode, unit_type, cost_price, selling_price, wholesale_price, reorder_level, requires_prescription, batch_number, expiry_date, quantity`

* `expiry_date` as `YYYY-MM-DD`; `quantity` is the physical count for that batch (re-importing the same file never double-counts).
* `requires_prescription`: yes/no. Existing products are matched by barcode, then name, and updated.
* Format the barcode column as **Text** in Excel to keep leading zeros. Download the template from Inventory → Bulk import.

## Testing

* `npm test` runs the unit tests (stock allocation, import validation, password rules, permissions, sync guard, the offline outbox and read cache, offline stock receiving).
* `samples/demo-inventory.csv` is **demo data only** (illustrative prices and quantities, not market prices). Import it from Inventory → Bulk import to try the system; it includes an expired batch, items expiring soon, low-stock and out-of-stock items, and prescription items so every alert can be seen. Remove or overwrite it before real use.
