import { useEffect, useMemo, useState } from 'react';
import { Activity, Gauge, PauseCircle, PlayCircle, ShieldAlert, Server, LogOut } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db';
import { errMsg, supabase, callAdmin } from '../lib/supabase';
import { useAsync, useOnline } from '../lib/hooks';
import { getSyncState } from '../lib/sync';
import { refreshPause, usePaused } from '../lib/maintenance';
import { fmtDateTime, num } from '../lib/format';
import { Badge, Button, Card, ErrorBox, Field, PageHeader, Spinner, Stat, Tabs, Textarea } from '../components/ui';
import { PasswordConfirm } from '../components/PasswordConfirm';
import { useToast } from '../components/toast';
import { ReportView, type Grid } from './reports/common';

type Tab = 'health' | 'pause' | 'log';
const mb = (b: number) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : `${(b / 1048576).toFixed(1)} MB`);
const rate = (ms: number) => (ms < 150 ? { t: 'Excellent', tone: 'ok' as const } : ms < 400 ? { t: 'Good', tone: 'ok' as const } : ms < 900 ? { t: 'Slow', tone: 'warn' as const } : { t: 'Very slow', tone: 'bad' as const });
const ago = (iso: string) => { const d = Math.max(0, Date.now() - new Date(iso).getTime()); const days = Math.floor(d / 86400000), h = Math.floor((d % 86400000) / 3600000), m = Math.floor((d % 3600000) / 60000); return days ? `${days} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`; };

/** Administrator-only console: how the server is doing, how fast it answers, pausing the system, and the activity log. */
export default function System() {
  const [tab, setTab] = useState<Tab>('health');
  return (
    <>
      <PageHeader title="System" subtitle="Server health, connection speed, pausing the system and the activity log (administrator only)" />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'health', label: 'Health & speed' }, { id: 'pause', label: 'Pause the system' }, { id: 'log', label: 'Activity log' }]} />
      {tab === 'health' && <Health />}
      {tab === 'pause' && <Pause />}
      {tab === 'log' && <ActivityLog />}
    </>
  );
}

interface Speed { ping: number[]; db: number[]; gate: number | null; gateOk: boolean }

function Health() {
  const online = useOnline();
  const [speed, setSpeed] = useState<Speed | null>(null);
  const [testing, setTesting] = useState(false);
  const waiting = useLiveQuery(async () => (await db.pending_sales.toArray()).filter((s) => s.status !== 'synced').length, [], 0);
  const queued = useLiveQuery(() => db.outbox.count(), [], 0);
  const status = useAsync(async () => {
    const { data, error } = await supabase.rpc('system_status');
    if (error) throw error;
    return data as any;
  }, [], { cacheKey: 'system.status' });

  const test = async () => {
    setTesting(true);
    const url = import.meta.env.VITE_SUPABASE_URL as string, key = import.meta.env.VITE_SUPABASE_ANON_KEY as string;
    const time = async (f: () => PromiseLike<unknown>) => { const t = performance.now(); try { await f(); } catch { /* counted anyway */ } return performance.now() - t; };
    const ping: number[] = [], dbt: number[] = [];
    for (let i = 0; i < 5; i++) ping.push(await time(() => fetch(`${url}/auth/v1/health`, { headers: { apikey: key }, cache: 'no-store' })));
    for (let i = 0; i < 3; i++) dbt.push(await time(() => supabase.rpc('maintenance_status')));
    let gateOk = false;
    const gate = await time(async () => { const r = await fetch(`${url}/functions/v1/auth-gate`, { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'ping' }) }); gateOk = r.status === 400; });
    setSpeed({ ping, db: dbt, gate, gateOk });
    setTesting(false);
  };
  useEffect(() => { if (online) void test(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [online]);

  const stat = (a: number[]) => ({ min: Math.min(...a), avg: a.reduce((s, x) => s + x, 0) / a.length, max: Math.max(...a) });
  const p = speed ? stat(speed.ping) : null, d = speed ? stat(speed.db) : null;
  const conn: any = (navigator as any).connection;
  const sync = getSyncState();
  const s = status.data;
  const row = (label: string, v: React.ReactNode) => <div className="flex items-center justify-between gap-3 border-b border-line py-2 text-sm last:border-0"><span className="text-muted">{label}</span><span className="text-right font-medium tnum">{v}</span></div>;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <div className="mb-2 flex items-center justify-between"><h2 className="flex items-center gap-2 font-semibold"><Gauge size={16} />Connection speed</h2><Button size="sm" loading={testing} disabled={!online} onClick={test}>Test again</Button></div>
          {!online ? <p className="text-sm text-warn">This device is offline, so the server cannot be reached.</p> : !speed ? <Spinner label="Measuring…" /> : (
            <>
              {row('Reaching the server', p && <>{Math.round(p.avg)} ms <Badge tone={rate(p.avg).tone}>{rate(p.avg).t}</Badge></>)}
              {row('  fastest / slowest', p && `${Math.round(p.min)} / ${Math.round(p.max)} ms`)}
              {row('Database answer time', d && <>{Math.round(d.avg)} ms <Badge tone={rate(d.avg).tone}>{rate(d.avg).t}</Badge></>)}
              {row('Sign-in service', speed.gateOk ? <>{Math.round(speed.gate ?? 0)} ms <Badge tone="ok">Working</Badge></> : <Badge tone="bad">Not answering</Badge>)}
              {conn && row('This device’s network', `${conn.effectiveType ?? '?'}${conn.downlink ? ` · about ${conn.downlink} Mbit/s` : ''}${conn.rtt ? ` · ${conn.rtt} ms` : ''}`)}
              <p className="mt-2 text-xs text-muted">Measured from this device to the server, so it also reflects the internet connection at this location.</p>
            </>
          )}
        </Card>
        <Card className="p-4">
          <h2 className="mb-2 flex items-center gap-2 font-semibold"><Server size={16} />Server</h2>
          {status.loading && !s ? <Spinner /> : status.error ? <ErrorBox message={status.error} onRetry={status.reload} /> : s && (
            <>
              {row('Status', <Badge tone="ok">Running</Badge>)}
              {row('Running for', ago(s.started_at))}
              {row('Database', s.version)}
              {row('Data stored', mb(Number(s.db_size_bytes)))}
              {row('Files stored (prescriptions)', mb(Number(s.storage_bytes)))}
              {row('Connections in use', `${s.connections} of ${s.max_connections}`)}
              {row('Configured Server RAM', '4 GB')}
              <p className="mt-2 text-xs text-muted">Configured capacity supplied for this deployment; this is not a live runtime memory measurement.</p>
            </>
          )}
          <p className="mt-2 text-xs text-muted">Starting or stopping the hosting itself is done by your technical support from the hosting provider. A stopped server cannot restart itself from inside the software, so use <b>Pause the system</b> for planned maintenance.</p>
        </Card>
      </div>

      {s && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Staff accounts active" value={num(s.users_active)} hint={`${s.users_suspended} suspended / waiting`} />
          <Stat label="Sales today" value={num(s.sales_today)} hint={`${num(s.sales)} in total`} />
          <Stat label="Open orders" value={num(s.orders_open)} hint={`${s.deliveries_active} deliveries on the road`} />
          <Stat label="Sales needing review" value={num(s.flagged_sales)} tone={s.flagged_sales ? 'warn' : 'ok'} />
          <Stat label="Sign-ins (24 h)" value={num(s.signins_24h)} />
          <Stat label="Wrong passwords (24 h)" value={num(s.failed_logins_24h)} tone={s.failed_logins_24h > 10 ? 'bad' : s.failed_logins_24h ? 'warn' : 'ok'} icon={ShieldAlert} />
          <Stat label="Products" value={num(s.products)} hint={`${num(s.batches)} batches`} />
        </div>
      )}

      <Card className="p-4">
        <h2 className="mb-2 flex items-center gap-2 font-semibold"><Activity size={16} />This device</h2>
        {row('Connection', online ? <Badge tone="ok">Online</Badge> : <Badge tone="warn">Offline</Badge>)}
        {row('Sales waiting to upload', num(waiting))}
        {row('Other entries waiting to upload', num(queued))}
        {row('Last successful sync', sync.lastSync ? fmtDateTime(sync.lastSync) : 'not yet')}
        {row('App version', `${__APP_BUILD__.commit} · built ${fmtDateTime(__APP_BUILD__.at)}`)}
      </Card>
    </div>
  );
}

function Pause() {
  const toast = useToast();
  const paused = usePaused();
  const [message, setMessage] = useState('');
  const [ask, setAsk] = useState<null | 'pause' | 'resume' | 'signout'>(null);

  const toggle = (on: boolean) => async (password: string): Promise<string | null> => {
    const { error } = await callAdmin({ action: 'set_maintenance', on, message, password });
    if (error) return error;
    toast(on ? 'The system is paused. Only administrators can use it now.' : 'The system is running again for everyone.');
    await refreshPause();
    return null;
  };
  const signOutAll = async (password: string): Promise<string | null> => {
    const { data, error } = await callAdmin<{ sessions_ended: number }>({ action: 'sign_out_all', password });
    if (error) return error;
    toast(`Everyone else was signed out (${data?.sessions_ended ?? 0} session${data?.sessions_ended === 1 ? '' : 's'} ended).`);
    return null;
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="p-4">
        <h2 className="mb-1 flex items-center gap-2 font-semibold">{paused.on ? <PauseCircle size={16} className="text-warn" /> : <PlayCircle size={16} className="text-ok" />}System state: {paused.on ? <Badge tone="warn">Paused</Badge> : <Badge tone="ok">Running</Badge>}</h2>
        <p className="mb-3 text-sm text-muted">While the system is paused, **only administrators** can use it. This is enforced in the database, not just on the screens. Staff see a notice; the till keeps working on their own device, and every sale is saved there and uploads by itself when you resume. Nothing is lost.</p>
        {paused.on ? (
          <>
            <p className="mb-3 rounded-lg bg-warnsoft p-3 text-sm text-warn">Paused{paused.since ? ` since ${fmtDateTime(paused.since)}` : ''}. {paused.message && <>Message shown to staff: “{paused.message}”</>}</p>
            <Button variant="primary" onClick={() => setAsk('resume')}><PlayCircle size={16} />Resume the system</Button>
          </>
        ) : (
          <>
            <Field label="Message for staff (optional)"><Textarea value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. Stock count in progress. Back at 4 pm." maxLength={300} /></Field>
            <Button className="mt-3" variant="danger" onClick={() => setAsk('pause')}><PauseCircle size={16} />Pause the system…</Button>
          </>
        )}
      </Card>
      <Card className="p-4">
        <h2 className="mb-1 flex items-center gap-2 font-semibold"><LogOut size={16} />Sign everyone out</h2>
        <p className="mb-3 text-sm text-muted">Ends every other person’s session on every device (for example after a lost phone or a suspected break-in). You stay signed in. They can sign in again with their own password. To remove one person, use <b>Users</b>.</p>
        <Button variant="danger" onClick={() => setAsk('signout')}>Sign everyone else out…</Button>
      </Card>
      {ask === 'pause' && <PasswordConfirm title="Pause the system?" danger confirmLabel="Pause now" message="All staff except administrators lose access until you resume. Their unsent sales stay safe on their devices." onClose={() => setAsk(null)} onConfirm={toggle(true)} />}
      {ask === 'resume' && <PasswordConfirm title="Resume the system?" confirmLabel="Resume" message="Everyone can use the system again and any waiting sales will upload." onClose={() => setAsk(null)} onConfirm={toggle(false)} />}
      {ask === 'signout' && <PasswordConfirm title="Sign everyone out?" danger confirmLabel="Sign them out" message="Every other person is signed out on every device right now." onClose={() => setAsk(null)} onConfirm={signOutAll} />}
    </div>
  );
}

const ACTION: Record<string, string> = {
  INSERT: 'Added', UPDATE: 'Changed', DELETE: 'Removed', suspend_user: 'Suspended an account', reactivate_user: 'Reactivated an account', delete_user: 'Deleted an account', archive_user: 'Closed an account (kept records)',
  pause_system: 'Paused the system', resume_system: 'Resumed the system', sign_out_everyone: 'Signed everyone out',
};
const TABLE: Record<string, string> = { profiles: 'Accounts', sales: 'Sales', drugs: 'Products', drug_batches: 'Stock batches', orders: 'Orders', delivery_jobs: 'Deliveries', payments: 'Payments', expenses: 'Expenses', app_settings: 'Settings', shifts: 'Cash-up shifts', stock_receipts: 'Stock receipts', suppliers: 'Suppliers', wishlist_items: 'Wish list', auth: 'Sign-ins' };

function ActivityLog() {
  const [q, setQ] = useState('');
  const [table, setTable] = useState('');
  const log = useAsync(async () => {
    const { data, error } = await supabase.from('audit_log').select('id,created_at,actor,action,table_name,record_id').order('created_at', { ascending: false }).limit(500);
    if (error) throw error;
    const ids = Array.from(new Set((data ?? []).map((r: any) => r.actor).filter(Boolean)));
    const { data: ps } = ids.length ? await supabase.from('profiles').select('id,full_name,email').in('id', ids) : { data: [] as any[] };
    const names = new Map((ps ?? []).map((p: any) => [p.id, p.full_name || p.email]));
    return (data ?? []).map((r: any) => ({ ...r, who: names.get(r.actor) ?? '—' }));
  }, [], { cacheKey: 'system.log' });
  const tables = useMemo(() => [...new Set((log.data ?? []).map((r: any) => r.table_name))].sort(), [log.data]);
  const grid: Grid | null = useMemo(() => {
    if (!log.data) return null;
    const t = q.trim().toLowerCase();
    const rows = log.data.filter((r: any) => (!table || r.table_name === table) && (!t || `${r.who} ${ACTION[r.action] ?? r.action} ${TABLE[r.table_name] ?? r.table_name}`.toLowerCase().includes(t)))
      .map((r: any) => [fmtDateTime(r.created_at), r.who, ACTION[r.action] ?? r.action, TABLE[r.table_name] ?? r.table_name, String(r.record_id ?? '').slice(0, 8)]);
    return { head: ['When', 'Who', 'What happened', 'Where', 'Record'], kinds: ['text', 'text', 'text', 'text', 'text'], rows };
  }, [log.data, q, table]);
  return (
    <>
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-4">
        <Field label="Search"><input className="h-10 w-64 rounded-lg border border-line bg-surface px-3 text-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or action…" /></Field>
        <Field label="Where"><select className="h-10 rounded-lg border border-line bg-surface px-3 text-sm" value={table} onChange={(e) => setTable(e.target.value)}><option value="">Everything</option>{tables.map((t) => <option key={t} value={t}>{TABLE[t] ?? t}</option>)}</select></Field>
        <p className="text-xs text-muted">The latest 500 actions. Every change to sales, stock, accounts and settings is recorded with who did it and when; the record cannot be edited.</p>
      </Card>
      <ReportView title="Activity log" filename="activity-log" grid={grid} loading={log.loading} error={log.error} />
    </>
  );
}
