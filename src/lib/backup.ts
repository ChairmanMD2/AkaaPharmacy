import { supabase } from './supabase';

/** Administrator backup: reads every business table through the database (page by page) and packs it into one file. */
export const BACKUP_FORMAT = 'akaa-pharmacy-backup';
const MAGIC = new TextEncoder().encode('AKAAENC1'); // marks a password-protected backup file
const ITERATIONS = 250_000;
const PAGE = 500;

export interface BackupProgress { table: string; index: number; total: number; rows: number }
export interface BackupResult { blob: Blob; filename: string; tables: number; rows: number; encrypted: boolean; changed: string[] }

async function deriveKey(password: string, salt: Uint8Array, usage: KeyUsage[]) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt as BufferSource, iterations: ITERATIONS, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, usage);
}

/** File layout: "AKAAENC1" + 16-byte salt + 12-byte IV + AES-256-GCM ciphertext (key from the password with PBKDF2-SHA256). */
export async function encryptBytes(plain: Uint8Array, password: string): Promise<Uint8Array> {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, ['encrypt']);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, plain as BufferSource));
  const out = new Uint8Array(MAGIC.length + 16 + 12 + body.length);
  out.set(MAGIC, 0); out.set(salt, MAGIC.length); out.set(iv, MAGIC.length + 16); out.set(body, MAGIC.length + 28);
  return out;
}

export async function decryptBytes(file: Uint8Array, password: string): Promise<Uint8Array> {
  if (file.length < MAGIC.length + 28 || !MAGIC.every((b, i) => file[i] === b)) throw new Error('This is not a protected backup file.');
  const salt = file.slice(MAGIC.length, MAGIC.length + 16), iv = file.slice(MAGIC.length + 16, MAGIC.length + 28);
  const key = await deriveKey(password, salt, ['decrypt']);
  try { return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, file.slice(MAGIC.length + 28) as BufferSource)); }
  catch { throw new Error('Wrong password, or the file is damaged.'); }
}

const stamp = () => { const d = new Date(), p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; };

export async function buildBackup(onProgress: (p: BackupProgress) => void, password?: string): Promise<BackupResult> {
  const list = await supabase.rpc('admin_backup_tables');
  if (list.error) throw new Error('Could not start the backup. Check your connection and try again.');
  const tables = (list.data ?? []) as { table_name: string; row_count: number }[];
  const parts: string[] = [`{"format":"${BACKUP_FORMAT}","version":1,"created_at":${JSON.stringify(new Date().toISOString())},"tables":{`];
  const changed: string[] = [];
  let rows = 0;
  for (let i = 0; i < tables.length; i++) {
    const t = tables[i];
    const all: unknown[] = [];
    for (let offset = 0; ; offset += PAGE) {
      onProgress({ table: t.table_name, index: i, total: tables.length, rows: rows + all.length });
      const page = await supabase.rpc('admin_backup_page', { p_table: t.table_name, p_offset: offset, p_limit: PAGE });
      if (page.error) throw new Error('The backup stopped part-way. Check your connection and try again.');
      const part = (page.data ?? []) as unknown[];
      all.push(...part);
      if (part.length < PAGE) break;
    }
    // Someone may have sold something while the backup ran; the counts then differ slightly. Say so rather than hide it.
    if (all.length !== Number(t.row_count)) changed.push(t.table_name);
    rows += all.length;
    parts.push(`${i ? ',' : ''}${JSON.stringify(t.table_name)}:${JSON.stringify(all)}`);
  }
  parts.push('}}');
  const plain = new Blob(parts, { type: 'application/json' });
  if (!password) return { blob: plain, filename: `akaa-pharmacy-backup-${stamp()}.json`, tables: tables.length, rows, encrypted: false, changed };
  const sealed = await encryptBytes(new Uint8Array(await plain.arrayBuffer()), password);
  return { blob: new Blob([sealed as BufferSource], { type: 'application/octet-stream' }), filename: `akaa-pharmacy-backup-${stamp()}.akaabackup`, tables: tables.length, rows, encrypted: true, changed };
}

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
