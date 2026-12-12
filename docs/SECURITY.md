# Security notes

No system can honestly be called "100% attack proof". This records what protects AKAA PHARMACY, what was checked on 12 December 2026, and what still depends on people or on Supabase settings.

## What protects the system
- **Every table has row-level security.** Nothing is readable or writable by signed-out visitors. The only calls open to visitors are the public website data, the maintenance flag and the customer account request form (limited to 3 per email and 60 per day).
- **Duties are enforced in the database**, not only on screen. Staff-only functions check the caller's duty inside the function.
- **Secrets stay on the server.** The service key, Paystack keys and push-signing keys are never sent to a browser. No secrets were found in the code or in the git history (scanned for Paystack, webhook, service-role, private-key, GitHub and AWS key patterns; the only token in the repository is the public "anon" key, which is meant to be public).
- **Payments** are never trusted from the browser or the webhook body: the server asks Paystack directly and checks the amount and currency. Webhook signatures are verified (with a 5-minute freshness check).
- **Sign-in** is rate-limited (5 wrong passwords per email, 30 per network address, per 15 minutes). Dangerous administrator actions ask for the administrator's password again.
- **Web headers:** a strict content-security policy (no inline scripts), no framing, HSTS, no sniffing, and a tight referrer and permissions policy.
- **Uploads:** prescriptions are private (5 MB; JPG, PNG, WebP, PDF). Delivery-proof and website pictures are limited to 5 MB and JPG, PNG or WebP.
- **Audit trail** cannot be edited or deleted.
- npm audit of the production dependencies: 0 known vulnerabilities (12 Dec 2026).

## Changed on 12 December 2026
- The database now refuses a second General administrator (before, only the screens prevented it).
- New accounts start with the least access (customer role, inactive) instead of cashier.
- The expiry sweep function can no longer be called directly by signed-in users.
- Size and type limits on the delivery-proof and website-media storage buckets.
- Resetting someone's password now signs them out everywhere and is written to the audit trail; creating an account is also recorded.
- Password-reset links can only point back to this site's own addresses.
- Saved stock-in-hand figures are cleared on sign-out together with the other saved screens.
- The two accounts that were given a known password during testing were switched to "must change password at next sign-in".

## What still depends on you or on Supabase settings
- **Direct sign-in attempts.** The app's sign-in route is rate-limited, but anyone who knows the public project address can also call Supabase's own sign-in endpoint, which is limited only by Supabase's built-in rate limits. Strong, private passwords are the real protection. Leaked-password checking is a Supabase Pro feature that is currently off.
- **Supabase Auth settings** (public sign-ups, email confirmation, password length, allowed redirect addresses) are dashboard settings that this review could not read. Please check them: sign-ups should be **off** (the shop's accounts are created by the administrator) and the redirect list should contain only this site's addresses.
- **Locking out a person on purpose** is possible for someone who knows an email address (5 wrong tries lock it for 15 minutes). This is the usual trade-off of rate limiting.
- **Passwords you hand out.** Temporary passwords must be changed at first sign-in; do not reuse patterns based on the business name or year.
- **Free plan:** no automatic backups, and low-activity projects can be paused. Use the Backup tab weekly (see BACKUP_AND_RESTORE.md).
- **Storage files** (prescriptions) are not part of the database backups.
