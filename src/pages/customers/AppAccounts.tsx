import { useCallback, useEffect, useState } from 'react';
import { Ban, CheckCircle2, Copy, KeyRound, MessageCircle, Plus, RefreshCw } from 'lucide-react';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, Spinner, Table, Td, Tabs } from '../../components/ui';
import { useToast } from '../../components/toast';
import { useOnline } from '../../lib/hooks';
import { callAdmin, errMsg, supabase } from '../../lib/supabase';
import { fmtDateTime } from '../../lib/format';

type Account = { id: string; full_name: string; email: string | null; phone: string | null; is_active: boolean; created_at: string };
type Request = { id: string; full_name: string; phone: string | null; email: string; message: string | null; status: 'pending' | 'accepted' | 'declined'; created_at: string; decision_note: string | null };
type Created = { email: string; password: string; name: string; phone: string | null };

const waLink = (phone: string | null, text: string) => {
  const digits = (phone ?? '').replace(/\D/g, '').replace(/^0/, '234');
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
};

/** Customer app accounts: accept requests, create accounts, switch an account off or on, reset a password. Accounts are never created by visitors. */
export default function AppAccounts({ isAdmin, initialTab }: { isAdmin: boolean; initialTab?: 'accounts' | 'requests' }) {
  const toast = useToast();
  const online = useOnline();
  const [tab, setTab] = useState<'accounts' | 'requests'>(initialTab ?? (isAdmin ? 'accounts' : 'requests'));
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [requests, setRequests] = useState<Request[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState<null | { name: string; email: string; phone: string; requestId?: string }>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!online) { setError('Connect to the internet to manage app accounts.'); setLoading(false); return; }
    setLoading(true); setError('');
    const [a, r] = await Promise.all([
      isAdmin ? supabase.from('profiles').select('id,full_name,email,phone,is_active,created_at').eq('role', 'customer').order('created_at', { ascending: false }).limit(500) : Promise.resolve({ data: [], error: null } as any),
      supabase.from('customer_account_requests').select('id,full_name,phone,email,message,status,created_at,decision_note').order('created_at', { ascending: false }).limit(200),
    ]);
    if (a.error) setError(errMsg(a.error));
    setAccounts((a.data ?? []) as Account[]);
    setRequests(r.error ? [] : ((r.data ?? []) as Request[]));
    setLoading(false);
  }, [online, isAdmin]);
  useEffect(() => { void load(); }, [load]);

  const toggle = async (a: Account) => {
    const suspend = a.is_active;
    if (suspend && !window.confirm(`Switch off ${a.full_name}'s app account? They are signed out now and cannot order until you switch it back on.`)) return;
    setBusy(true);
    const r = await callAdmin({ action: 'set_suspended', user_id: a.id, suspended: suspend });
    setBusy(false);
    if (r.error) return toast(r.error, 'error');
    toast(suspend ? 'Account switched off.' : 'Account switched on.'); void load();
  };
  const reset = async (a: Account) => {
    if (!window.confirm(`Make a new temporary password for ${a.full_name}? Their old password stops working.`)) return;
    setBusy(true);
    const r = await callAdmin<{ email: string; temp_password: string }>({ action: 'set_password', user_id: a.id });
    setBusy(false);
    if (r.error || !r.data) return toast(r.error || 'Could not reset the password.', 'error');
    setCreated({ email: r.data.email, password: r.data.temp_password, name: a.full_name, phone: a.phone });
  };
  const createAccount = async () => {
    if (!creating) return;
    if (creating.name.trim().length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(creating.email.trim())) return toast('Enter the name and a valid email address.', 'error');
    setBusy(true);
    const r = await callAdmin<{ id: string; email: string; temp_password: string }>({ action: 'create_user', email: creating.email.trim(), full_name: creating.name.trim(), role: 'customer', phone: creating.phone.trim() || null });
    if (r.error || !r.data) { setBusy(false); return toast(r.error || 'Could not create the account.', 'error'); }
    if (creating.requestId) await supabase.rpc('decide_customer_account_request', { p_id: creating.requestId, p_accept: true, p_note: null });
    setBusy(false);
    setCreated({ email: r.data.email, password: r.data.temp_password, name: creating.name.trim(), phone: creating.phone.trim() || null });
    setCreating(null); void load();
  };
  const decline = async (q: Request) => {
    const note = window.prompt('Reason (the customer is not told automatically):', '') ?? null;
    if (note === null) return;
    const { error: e } = await supabase.rpc('decide_customer_account_request', { p_id: q.id, p_accept: false, p_note: note });
    if (e) return toast(errMsg(e), 'error');
    toast('Request declined.'); void load();
  };

  const pending = requests.filter((q) => q.status === 'pending');
  const shop = window.location.origin + '/shop';
  const welcome = (c: Created) => `Hello ${c.name.split(' ')[0]}, your AKAA PHARMACY app account is ready.\nOpen ${shop}\nEmail: ${c.email}\nTemporary password: ${c.password}\nYou will be asked to choose your own password when you sign in.`;

  if (loading) return <Spinner />;
  return (
    <>
      {error && <ErrorBox message={error} onRetry={load} />}
      <Tabs value={tab} onChange={setTab} tabs={[...(isAdmin ? [{ id: 'accounts' as const, label: 'App accounts', count: accounts.length }] : []), { id: 'requests' as const, label: 'Requests', count: pending.length }]} />
      {tab === 'accounts' && isAdmin && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
            <p className="text-sm text-muted">People who can sign in to the customer app. Switching an account off signs them out at once.</p>
            <div className="flex gap-2"><Button size="sm" onClick={() => void load()}><RefreshCw size={14} />Refresh</Button><Button size="sm" variant="primary" onClick={() => setCreating({ name: '', email: '', phone: '' })}><Plus size={14} />New app account</Button></div>
          </div>
          {accounts.length === 0 ? <Empty title="No app accounts yet" hint="Create one, or accept a request." /> : (
            <Table head={['Name', 'Email', 'Phone', 'Status', 'Since', '']}>
              {accounts.map((a) => (
                <tr key={a.id}>
                  <Td className="font-medium">{a.full_name}</Td><Td className="text-muted">{a.email}</Td><Td className="text-muted">{a.phone || '—'}</Td>
                  <Td><Badge tone={a.is_active ? 'ok' : 'bad'}>{a.is_active ? 'Active' : 'Switched off'}</Badge></Td>
                  <Td className="text-muted">{fmtDateTime(a.created_at)}</Td>
                  <Td><div className="flex justify-end gap-1">
                    <Button size="sm" disabled={busy} onClick={() => void reset(a)} title="New temporary password"><KeyRound size={14} /></Button>
                    <Button size="sm" variant={a.is_active ? 'danger' : 'primary'} disabled={busy} onClick={() => void toggle(a)}>{a.is_active ? <><Ban size={14} />Switch off</> : <><CheckCircle2 size={14} />Switch on</>}</Button>
                  </div></Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      )}
      {tab === 'requests' && (
        <Card>
          {requests.length === 0 ? <Empty title="No requests" hint="People can ask for an app account from the sign-in page of the customer app." /> : (
            <Table head={['Name', 'Contact', 'Message', 'Status', 'When', '']}>
              {requests.map((q) => (
                <tr key={q.id}>
                  <Td className="font-medium">{q.full_name}</Td><Td className="text-muted">{q.email}<br />{q.phone}</Td><Td className="max-w-[16rem] truncate text-muted" title={q.message ?? ''}>{q.message || '—'}</Td>
                  <Td><Badge tone={q.status === 'pending' ? 'warn' : q.status === 'accepted' ? 'ok' : 'neutral'}>{q.status === 'pending' ? 'Waiting' : q.status === 'accepted' ? 'Accepted' : 'Declined'}</Badge></Td>
                  <Td className="text-muted">{fmtDateTime(q.created_at)}</Td>
                  <Td><div className="flex justify-end gap-1">{q.status === 'pending' && <>
                    <Button size="sm" variant="primary" disabled={!isAdmin} title={isAdmin ? '' : 'Only the administrator creates accounts'} onClick={() => setCreating({ name: q.full_name, email: q.email, phone: q.phone ?? '', requestId: q.id })}>Accept</Button>
                    <Button size="sm" onClick={() => void decline(q)}>Decline</Button></>}</div></Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      )}

      {creating && (
        <Modal title="New customer app account" onClose={() => setCreating(null)} footer={<><Button onClick={() => setCreating(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void createAccount()}>Create account</Button></>}>
          <div className="grid gap-3">
            <Field label="Full name *"><Input value={creating.name} onChange={(e) => setCreating({ ...creating, name: e.target.value })} autoFocus /></Field>
            <Field label="Email *"><Input type="email" value={creating.email} onChange={(e) => setCreating({ ...creating, email: e.target.value })} /></Field>
            <Field label="Phone"><Input value={creating.phone} onChange={(e) => setCreating({ ...creating, phone: e.target.value })} /></Field>
            <p className="text-xs text-muted">A temporary password is made for them. They choose their own at first sign-in.</p>
          </div>
        </Modal>
      )}
      {created && (
        <Modal title="Account ready" onClose={() => setCreated(null)} footer={<Button variant="primary" onClick={() => setCreated(null)}>Done</Button>}>
          <p className="text-sm">Give {created.name} these details. This password is shown only now.</p>
          <dl className="mt-3 grid gap-2 rounded-lg border border-line bg-surface2 p-3 text-sm">
            <div className="flex justify-between gap-2"><dt className="text-muted">Email</dt><dd className="break-all font-mono">{created.email}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-muted">Temporary password</dt><dd className="font-mono font-bold">{created.password}</dd></div>
          </dl>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={async () => { try { await navigator.clipboard.writeText(welcome(created)); toast('Message copied.'); } catch { toast('Copy is not available here.', 'error'); } }}><Copy size={14} />Copy message</Button>
            {created.phone && <a href={waLink(created.phone, welcome(created))} target="_blank" rel="noreferrer"><Button variant="primary"><MessageCircle size={14} />Send on WhatsApp</Button></a>}
            <a href={`mailto:${created.email}?subject=${encodeURIComponent('Your AKAA PHARMACY app account')}&body=${encodeURIComponent(welcome(created))}`}><Button>Send by email</Button></a>
          </div>
        </Modal>
      )}
    </>
  );
}
