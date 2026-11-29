import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Button, Field, Input, Modal } from './ui';

/** Asks the administrator to type their own password again before a dangerous action. The server re-checks it. */
export function PasswordConfirm({ title, message, confirmLabel, danger, typeToConfirm, onConfirm, onClose }: {
  title: string; message: string; confirmLabel: string; danger?: boolean;
  /** An exact word or email the administrator must also type (for example the person being deleted). */
  typeToConfirm?: string;
  onConfirm: (password: string) => Promise<string | null>;   // returns an error message, or null when done
  onClose: () => void;
}) {
  const [pw, setPw] = useState('');
  const [typed, setTyped] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ok = !!pw && (!typeToConfirm || typed.trim().toLowerCase() === typeToConfirm.toLowerCase());
  const go = async () => { setBusy(true); setErr(null); const e = await onConfirm(pw); setBusy(false); if (e) setErr(e); else onClose(); };
  return (
    <Modal title={title} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant={danger ? 'danger' : 'primary'} loading={busy} disabled={!ok} onClick={go}><ShieldCheck size={16} />{confirmLabel}</Button></>}>
      <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (ok && !busy) void go(); }}>
        <p className="text-sm text-muted">{message}</p>
        {typeToConfirm && <Field label={`Type ${typeToConfirm} to confirm`}><Input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></Field>}
        <Field label="Your administrator password" hint="Asked again for your safety."><Input type="password" autoComplete="current-password" autoFocus={!typeToConfirm} value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        {err && <p role="alert" className="rounded-lg bg-badsoft p-2.5 text-sm text-bad">{err}</p>}
      </form>
    </Modal>
  );
}
