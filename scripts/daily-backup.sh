#!/usr/bin/env bash
# Takes an encrypted copy of the database. Used by .github/workflows/daily-backup.yml; you can also run it by hand.
#   BACKUP_DB_URL='postgresql://…'  BACKUP_PASSPHRASE='…'  scripts/daily-backup.sh [output-folder]
# Writes <folder>/akaa-backup-<UTC date>.tar.gpg. Needs pg_dump (version 17 for the live Supabase database), pg_restore, tar and gpg.
set -euo pipefail
: "${BACKUP_DB_URL:?BACKUP_DB_URL is not set}"
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is not set}"
[ "${#BACKUP_PASSPHRASE}" -ge 16 ] || { echo "BACKUP_PASSPHRASE must be at least 16 characters." >&2; exit 1; }
OUT_DIR="${1:-backup-out}"
STAMP="$(date -u +%Y-%m-%d)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT_DIR"

# 1. Everything in the app's own schema (structure and data), compressed.
pg_dump "$BACKUP_DB_URL" --no-owner --no-privileges --schema=public --format=custom --file="$WORK/public.dump"

# 2. Sign-in accounts (data only; the structure belongs to Supabase). Bulky, re-creatable session data is left out.
pg_dump "$BACKUP_DB_URL" --no-owner --no-privileges --data-only --schema=auth --format=custom \
  --exclude-table-data='auth.audit_log_entries' --exclude-table-data='auth.refresh_tokens' \
  --exclude-table-data='auth.sessions' --exclude-table-data='auth.flow_state' \
  --exclude-table-data='auth.one_time_tokens' --file="$WORK/auth.dump"

# 3. Check the dumps are readable and really contain the main tables before we trust them.
pg_restore --list "$WORK/public.dump" > "$WORK/public.toc"
for t in sales drugs drug_batches profiles audit_log; do
  grep -q "TABLE DATA public $t " "$WORK/public.toc" || { echo "Backup check failed: no data section for $t" >&2; exit 1; }
done
pg_restore --list "$WORK/auth.dump" | grep -q "TABLE DATA auth users " || { echo "Backup check failed: no sign-in accounts found" >&2; exit 1; }
[ "$(stat -c %s "$WORK/public.dump")" -gt 10000 ] || { echo "Backup check failed: the dump is suspiciously small" >&2; exit 1; }

# 4. Pack and encrypt (AES-256). The passphrase is read from stdin so it never appears in a process list.
tar -C "$WORK" -cf "$WORK/backup.tar" public.dump auth.dump
printf '%s' "$BACKUP_PASSPHRASE" | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 \
  --symmetric --cipher-algo AES256 --s2k-mode 3 --s2k-digest-algo SHA512 --s2k-count 65011712 \
  --output "$OUT_DIR/akaa-backup-$STAMP.tar.gpg" "$WORK/backup.tar"

# 5. Prove we can open what we just wrote.
printf '%s' "$BACKUP_PASSPHRASE" | gpg --batch --pinentry-mode loopback --passphrase-fd 0 --decrypt "$OUT_DIR/akaa-backup-$STAMP.tar.gpg" 2>/dev/null | tar -tf - >/dev/null
echo "Backup written: $OUT_DIR/akaa-backup-$STAMP.tar.gpg ($(stat -c %s "$OUT_DIR/akaa-backup-$STAMP.tar.gpg") bytes)"
