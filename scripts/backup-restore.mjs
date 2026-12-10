#!/usr/bin/env node
/**
 * Turns an AKAA Pharmacy backup file (from System → Backup) into a SQL file you can run with psql.
 *
 *   node scripts/backup-restore.mjs backup.json            -> restore.sql
 *   BACKUP_PASSWORD='…' node scripts/backup-restore.mjs backup.akaabackup --out restore.sql
 *   psql "$TARGET_DB_URL" -v ON_ERROR_STOP=1 -f restore.sql
 *
 * The target database must already have the app's tables (apply supabase/migrations first). Rows are inserted as they
 * were saved (including ids), generated columns are left for the database to compute, and id counters are moved on.
 * The script only adds rows. Restoring into a database that already holds the same ids stops with an error.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { webcrypto as crypto } from 'node:crypto';

const MAGIC = Buffer.from('AKAAENC1');
const ITERATIONS = 250_000;

export async function decryptFile(buf, password) {
  const salt = buf.subarray(MAGIC.length, MAGIC.length + 16);
  const iv = buf.subarray(MAGIC.length + 16, MAGIC.length + 28);
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  try {
    return Buffer.from(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, buf.subarray(MAGIC.length + 28)));
  } catch {
    throw new Error('Wrong password, or the file is damaged.');
  }
}

const RESTORE_FN = `create function pg_temp.akaa_restore(t text, data jsonb) returns bigint language plpgsql as $f$
declare cols text; n bigint; r record;
begin
  if jsonb_array_length(data) = 0 then return 0; end if;
  select string_agg(quote_ident(column_name), ',' order by ordinal_position) into cols
    from information_schema.columns where table_schema = 'public' and table_name = t and is_generated = 'NEVER';
  if cols is null then raise exception 'Table % does not exist in the target database', t; end if;
  execute format('insert into public.%I (%s) overriding system value select %s from jsonb_populate_recordset(null::public.%I, $1)', t, cols, cols, t) using data;
  get diagnostics n = row_count;
  for r in select a.attname from pg_attribute a where a.attrelid = format('public.%I', t)::regclass and a.attidentity <> '' and not a.attisdropped loop
    execute format('select setval(pg_get_serial_sequence(%L, %L), greatest(coalesce((select max(%I) from public.%I), 1), 1))', 'public.' || quote_ident(t), r.attname, r.attname, t);
  end loop;
  return n;
end $f$;`;

export function buildSql(backup) {
  if (backup?.format !== 'akaa-pharmacy-backup') throw new Error('This is not an AKAA Pharmacy backup file.');
  const out = [
    `-- Restore of an AKAA Pharmacy backup taken ${backup.created_at}`,
    'begin;',
    'set local session_replication_role = replica; -- load in any order; do not re-run triggers (no duplicate notifications)',
    RESTORE_FN,
  ];
  for (const [name, rows] of Object.entries(backup.tables ?? {})) {
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Unexpected table name: ${name}`);
    const json = JSON.stringify(rows);
    let tag = 'akaa';
    while (json.includes(`$${tag}$`)) tag += 'x';
    out.push(`-- ${name}: ${rows.length} row(s) in the backup`);
    out.push(`select '${name}' as restored_table, ${rows.length} as expected, pg_temp.akaa_restore('${name}', $${tag}$${json}$${tag}$::jsonb) as inserted;`);
  }
  out.push('commit;');
  return out.join('\n') + '\n';
}

async function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outFile = outIdx >= 0 ? args[outIdx + 1] : 'restore.sql';
  const file = args.find((a, i) => !a.startsWith('--') && i !== outIdx + 1);
  if (!file) {
    console.error('Usage: node scripts/backup-restore.mjs <backup file> [--out restore.sql]');
    process.exit(2);
  }
  let buf = readFileSync(file);
  if (buf.subarray(0, MAGIC.length).equals(MAGIC)) {
    const pw = process.env.BACKUP_PASSWORD;
    if (!pw) {
      console.error(`This file is password-protected. Run again with BACKUP_PASSWORD set, for example:\n  BACKUP_PASSWORD='your password' node scripts/backup-restore.mjs ${file}`);
      process.exit(2);
    }
    buf = await decryptFile(buf, pw);
  }
  const sql = buildSql(JSON.parse(buf.toString('utf8')));
  writeFileSync(outFile, sql, { mode: 0o600 });
  console.log(`Wrote ${outFile}. Run it with:\n  psql "$TARGET_DB_URL" -v ON_ERROR_STOP=1 -f ${outFile}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
