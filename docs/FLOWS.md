# How work moves through AKAA PHARMACY

Three apps share one database: the **main app** (`/`, staff with duties the administrator assigns), the **courier app** (`/courier`) and the **customer app** (`/shop`). Visitors who are not signed in see the public welcome page at `/`.

## Who may do what
- One **administrator**. Everyone else works with the duties the administrator gives them (individually or by job title). A screen, button or tile a person has no duty for is not shown to them.
- The database enforces every duty too, so a hidden button is a courtesy, never the only protection.

## Customer order (online)
1. **Customer places the order** (delivery or pickup). Quantities can be changed or lines removed until the pharmacy starts reviewing it.
2. **Non-prescription + pay now (Paystack)** — automatic path. The order is approved and stock reserved for 30 minutes, the customer pays in a small window without leaving the app, the server confirms with Paystack (and the Paystack webhook is a backup), the order is marked paid, staff with order duties are alerted to pack it. Unpaid reservations are released after 30 minutes.
3. **Non-prescription + bank transfer** — a staff member with `orders_review` accepts and reserves stock, the customer transfers and sends the reference, a staff member with `verify_payment` checks the bank credit and confirms. (Needs a human on purpose: money must be seen.)
4. **Prescription orders** — always reviewed first: cashier forwards, a pharmacist or the administrator approves (the prescription file is read privately), stock reserved, then payment as above.
5. **Packing** (`orders`) → **delivery**: dispatch to a rider (`deliveries`); the customer sees a 6-digit delivery code in the app, the rider does **not**; the rider asks the customer for it, gets a signature and GPS, and the order closes. **Pickup**: the customer (or someone they share it with) shows the 6-digit pickup code; staff enter it to hand over (5 wrong tries lock handover for 15 minutes).
6. **Administrator override** (reason required, audited): accept a payment or a prescription by hand, hand over without the pickup code.

## Orders the pharmacy places (phone / walk-in)
Staff create the order; the screen then offers a ready-written message to the customer by WhatsApp (if a number is given) or email, including the pickup code for pickups. (Fully automatic sending needs a WhatsApp Business or email provider account; today it opens on the staff member's device ready to send.)

## Stock
- Imports and receiving are for the administrator and anyone given stock duties. With the **stock gate** on (Settings → Stock rules), everyone else sees and sells only what the administrator allocates to them under *Staff stock*.
- When a staff member's allocated stock runs low or finishes, the administrator and stock managers are alerted automatically; staff can also press *Ask for more*.

## Notifications
Each important event produces one notification per person who needs it (new order, prescription to review, transfer to verify, paid, ready to pack/dispatch, low stock, chat message, and for customers: reserved, paid, packed, out for delivery, delivered, cancelled). The bell shows unread items; a short chime and a message appear once; with permission the device also shows a system alert when the app is in the background.

## What still needs internet
Reviewing, paying, verifying, delivery confirmation, chat and anything that needs the server's agreement. Selling at the till, browsing the catalogue, filling a cart and saving an order for later all work offline and sync when the connection returns.

## Alerts when the app is closed (push)
Each person switches this on from the bell in their app (customer shop, courier app and staff app). The database saves every
notification as before, then a trigger asks the `push-send` edge function to deliver it to the person's phones through the phone's
own notification service. If the app is open on screen it shows the alert itself, so the phone does not show it twice. Tapping an
alert opens the right screen. Signing out stops that person's alerts reaching the device. Needs the installed web app or a browser
that supports push; on iPhone the app must be added to the Home Screen first. The Android wrapper (Capacitor) does not use this path.
The signing keys are created by the edge function on first use and kept only in the `push_config` table (server access only).

## Backups
- **System → Backup** (administrator): downloads every business table (read page by page through `admin_backup_tables` / `admin_backup_page`), optionally password-protected in the browser (AES-256-GCM). Each download is logged (`backup_downloaded`). Push keys and sign-in attempt counters are never exported.
- **Daily encrypted backup**: `.github/workflows/daily-backup.yml` runs `scripts/daily-backup.sh` (pg_dump of `public` + the `auth` accounts, integrity check, gpg AES-256) and keeps the file 30 days. It refuses to run on a public repository.
- Restore steps, setup and what is not covered: `docs/BACKUP_AND_RESTORE.md`; Backup-button files are turned into SQL with `scripts/backup-restore.mjs`.
