// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { decryptBytes, encryptBytes } from './backup';

describe('backup encryption', () => {
  const data = new TextEncoder().encode(JSON.stringify({ format: 'akaa-pharmacy-backup', tables: { sales: [{ id: 1, total: '2500.00' }] } }));
  it('round-trips with the right password', async () => {
    const sealed = await encryptBytes(data, 'correct horse battery');
    expect(new TextDecoder().decode(sealed.slice(0, 8))).toBe('AKAAENC1');
    expect(Array.from(await decryptBytes(sealed, 'correct horse battery'))).toEqual(Array.from(data));
  });
  it('does not contain the plain text', async () => {
    const sealed = await encryptBytes(data, 'pw-one-two');
    expect(new TextDecoder().decode(sealed)).not.toContain('2500.00');
  });
  it('rejects a wrong password and a non-backup file', async () => {
    const sealed = await encryptBytes(data, 'right-password');
    await expect(decryptBytes(sealed, 'wrong-password')).rejects.toThrow(/Wrong password/);
    await expect(decryptBytes(new Uint8Array(64), 'x')).rejects.toThrow(/not a protected/);
  });
  it('detects tampering', async () => {
    const sealed = await encryptBytes(data, 'right-password');
    sealed[sealed.length - 1] ^= 1;
    await expect(decryptBytes(sealed, 'right-password')).rejects.toThrow();
  });
});

// The command-line restore tool must be able to open what the app writes, and must build safe SQL.
// @ts-ignore plain JavaScript tool without type declarations
import { buildSql, decryptFile } from '../../scripts/backup-restore.mjs';

describe('restore tool', () => {
  it('opens a file protected by the app', async () => {
    const plain = new TextEncoder().encode('{"format":"akaa-pharmacy-backup","tables":{}}');
    const sealed = await encryptBytes(plain, 'shared-secret-1');
    const opened: Uint8Array = await decryptFile(Buffer.from(sealed), 'shared-secret-1');
    expect(new TextDecoder().decode(opened)).toBe('{"format":"akaa-pharmacy-backup","tables":{}}');
    await expect(decryptFile(Buffer.from(sealed), 'nope')).rejects.toThrow(/Wrong password/);
  });
  it('refuses files that are not backups and odd table names', () => {
    expect(() => buildSql({ format: 'something-else' })).toThrow(/not an AKAA/);
    expect(() => buildSql({ format: 'akaa-pharmacy-backup', tables: { 'x; drop table y': [] } })).toThrow(/Unexpected table name/);
  });
  it('picks a quoting tag that the data cannot close early', () => {
    const sql: string = buildSql({ format: 'akaa-pharmacy-backup', created_at: 'now', tables: { notes: [{ t: 'evil $akaa$ ; drop table x; --' }] } });
    expect(sql).toContain('$akaax$[');
    expect(sql).toContain("pg_temp.akaa_restore('notes'");
  });
});
