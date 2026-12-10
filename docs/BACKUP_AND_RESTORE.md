# Backup and restore

Your Supabase project is on the **Free plan**. Supabase does not take automatic backups on that plan
([FAQ](https://supabase.com/kb/faqs/platform/free-plan-backups), [pricing](https://supabase.com/pricing)),
so the copies below are your safety net. Upgrading to Pro adds daily backups, but these copies are still worth keeping
because they live outside Supabase.

## The three layers

| Layer | What it protects | How often | Where the copy lives |
|---|---|---|---|
| **1. Backup button** (System → Backup) | Your business records, readable and portable | Weekly, and before big changes | A file on your device. Put a second copy somewhere else. |
| **2. Daily encrypted backup** (GitHub, `.github/workflows/daily-backup.yml`) | Everything in the database **including who can sign in** | Every day, kept 30 days | Private GitHub repository (encrypted) |
| **3. This guide + a practice restore** | Knowing what to do on a bad day | Once a month, try it | — |

### What is **not** in any backup
- **Uploaded files** in Supabase Storage (today: the 4 prescription files). Only their names are in the database.
- **Secret keys**: Paystack keys, the email (SMTP) password and anything else you saved as a secret in Supabase. Keep your own copy in a password manager. Layer 1 also leaves out the push-alert signing key and sign-in attempt counters; layer 2 has the push-alert key because it copies the whole `public` schema.
- **Edge functions** are not data; they are re-deployed from this repository.

## Layer 1 — the Backup button (administrator)

1. Sign in as the main administrator → **System → Backup**.
2. Type a password for the file (recommended; at least 8 characters) and download.
3. Move the file to a second place (another computer, a flash drive, a private cloud folder).

The screen warns you when the last backup is 7 days old or more, and each download is recorded in the activity log.
Files ending `.akaabackup` are password-protected (AES-256-GCM, key derived with PBKDF2 over 250,000 rounds). **If you lose the
password, nobody can open the file.**

### Restoring from a Backup-button file
You need a Postgres database that already has the app's tables (a new Supabase project with `supabase/migrations` applied),
Node 20+ and `psql`.

```bash
# 1. turn the file into SQL (the password is only needed for .akaabackup files)
BACKUP_PASSWORD='your file password' node scripts/backup-restore.mjs akaa-pharmacy-backup-2026-12-10-0930.akaabackup --out restore.sql

# 2. load it (stops on the first error; everything happens in one transaction)
psql "$TARGET_DB_URL" -v ON_ERROR_STOP=1 -f restore.sql
```
Each table prints how many rows it expected and how many it inserted; the two numbers should match.
It only adds rows and keeps their original ids. It does **not** restore sign-in accounts, because those live outside the backed-up
tables; use layer 2 for a full rebuild.

## Layer 2 — the daily encrypted backup (one-time setup, about 15 minutes)

### Step A — make the GitHub repository private
Backup files are stored as GitHub "artifacts". On a **public** repository anyone could download them. The workflow therefore
refuses to run on a public repository. The files are encrypted, but your customers' data should not be public even in
encrypted form.

GitHub → this repository → **Settings → General → Danger Zone → Change visibility → Make private**.
(Check that your Vercel project still builds after this. Vercel's GitHub connection normally keeps working.)

### Step B — create a read-only database user
In Supabase → **SQL Editor**, run this once. **Pick your own long random password**; do not paste it into any chat.

```sql
create role backup_reader with login password 'PUT-A-LONG-RANDOM-PASSWORD-HERE';
grant pg_read_all_data to backup_reader;
```
This user can read but cannot change anything. (We checked in a rolled-back test that your project allows this grant.)

### Step C — get its connection address
Supabase → **Connect** → choose **Session pooler** (GitHub's servers cannot use the direct address, which is IPv6 only on the Free
plan). Copy the connection string. It looks like

```
postgresql://postgres.<project-ref>:[YOUR-PASSWORD]@aws-…pooler.supabase.com:5432/postgres
```
Change the user part from `postgres` to `backup_reader` (keeping the `.<project-ref>` part) and put the password from Step B in
place of `[YOUR-PASSWORD]`. Use port **5432** (session mode), not 6543.

### Step D — add two secrets in GitHub
Repository → **Settings → Secrets and variables → Actions → New repository secret**:

| Name | Value |
|---|---|
| `SUPABASE_BACKUP_DB_URL` | the connection string from Step C |
| `BACKUP_PASSPHRASE` | a random password of **at least 20 characters**. Save it in a password manager **and** write it down somewhere safe. Without it the backups cannot be opened. |

### Step E — run it once and check
Repository → **Actions → Daily encrypted backup → Run workflow**. When it turns green, open the run and download the
artifact. It should contain one `akaa-backup-YYYY-MM-DD.tar.gpg` file. Then switch the schedule on: in `.github/workflows/daily-backup.yml` remove the `#` in front of the two `schedule` lines. It then runs by itself every day at about 02:17 UTC.
GitHub emails you if a run fails, so a broken backup does not go unnoticed. Until the setup is finished, runs fail with a
message that says what is missing (the daily schedule is switched off for now, so this only happens if you run it by hand).

Artifacts are kept for 30 days. Download one occasionally to a second place as well.

### Opening a daily backup
```bash
# you need gpg and the PostgreSQL 17 client tools (pg_restore)
gpg --decrypt akaa-backup-2026-12-10.tar.gpg | tar -xf -      # asks for BACKUP_PASSPHRASE; gives public.dump and auth.dump
```

### Rebuilding after a disaster (new Supabase project)
1. Create a new Supabase project. In **Database → Extensions** enable `pg_net` (used for push alerts).
2. Restore the app data, then the sign-in accounts:
   ```bash
   pg_restore --no-owner --no-privileges --clean --if-exists -d "$NEW_DB_URL" public.dump
   pg_restore --no-owner --no-privileges --data-only        -d "$NEW_DB_URL" auth.dump
   ```
   Use the new project's *admin* (`postgres`) connection for this, not `backup_reader`.
3. Deploy the edge functions again from this repository (`supabase functions deploy`) and add back the secrets (Paystack, email).
4. Put the new project's URL and public key into Vercel (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`) and redeploy.
5. Sign in as the administrator and check sales, stock and staff.

## What has and has not been tested
- **Tested:** the Backup-button database functions on your live data (58 lists, 1,778 records, counts matched, non-admins and
  secret tables refused); file encryption and the restore tool against a scratch Postgres 16 (special characters, generated
  columns, identity counters, no duplicate notifications); the daily script end to end against a scratch Postgres 16 — dump,
  integrity check, encryption, wrong-passphrase rejection, and a `pg_restore` that reproduced the same data.
- **Not tested:** the GitHub workflow itself (it needs your secrets), the Session-pooler connection with `backup_reader`, and a
  full rebuild into a second Supabase project. Run Step E and practise the rebuild once; if anything fails, tell us the message.

## Free plan: will anything be erased?
Per Supabase's [pausing guide](https://supabase.com/docs/guides/platform/free-project-pausing), Free projects with low activity
for 7 days can be paused (paid projects are not), and a paused project can be restored from the dashboard for a limited
window (the current guide says one year; an [older note](https://supabase.com/changelog/27497-paused-free-plan-projects-are-restorable-for-90-days)
said 90 days). Confirm the current wording on those pages. Pausing stops the whole system until restored, which is another reason to
keep your own backups.
