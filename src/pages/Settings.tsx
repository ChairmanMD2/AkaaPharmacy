import { useEffect, useState } from 'react';
import { useAuth } from '../lib/auth';
import { db, getMeta } from '../lib/db';
import { errMsg, supabase } from '../lib/supabase';
import { useAsync } from '../lib/hooks';
import { pullSettings } from '../lib/sync';
import { Button, Card, ErrorBox, Field, Input, PageHeader, Select, Spinner } from '../components/ui';
import { useToast } from '../components/toast';
import { useLiveQuery } from 'dexie-react-hooks';
import { paystackConfigured } from '../lib/paystack';
import { policyFor } from '../lib/discount';

const KEYS: { key: string; label: string; hint?: string; number?: boolean }[] = [
  { key: 'business_name', label: 'Business name' },
  { key: 'business_address', label: 'Address (printed on receipts)' },
  { key: 'business_phone', label: 'Phone (printed on receipts)' },
  { key: 'currency_symbol', label: 'Currency symbol' },
  { key: 'default_delivery_fee', label: 'Default delivery fee', number: true },
  { key: 'bank_name', label: 'Bank name for customer transfers', hint: 'Shown to customers at checkout when they choose bank transfer.' },
  { key: 'bank_account_name', label: 'Bank account name', hint: 'Enter the exact beneficiary name customers should pay.' },
  { key: 'bank_account_number', label: 'Bank account number', hint: 'Shown at customer checkout. Check it carefully before saving.' },
  { key: 'expiry_warning_days', label: 'Expiry warning (days)', number: true },
  { key: 'receipt_footer', label: 'Receipt footer message' },
];

export default function Settings() {
  const toast = useToast();
  const { profile } = useAuth();
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [commissionMode, setCommissionMode] = useState<'percentage' | 'fixed'>('percentage');
  const [commissionRate, setCommissionRate] = useState('50');
  const [commissionFixed, setCommissionFixed] = useState('');
  const [commissionBusy, setCommissionBusy] = useState(false);
  const [pol, setPol] = useState<Record<string, { allowed: boolean; max_pct: string }>>({ cashier: { allowed: true, max_pct: '10' }, pharmacist: { allowed: true, max_pct: '30' } });
  const pendingCount = useLiveQuery(() => db.pending_sales.where('status').anyOf('pending', 'syncing', 'error').count(), [], 0);
  const s = useAsync(async () => {
    const { data, error } = await supabase.from('app_settings').select('key,value');
    if (error) throw error;
    const v: Record<string, string> = {};
    (data ?? []).forEach((r: any) => (v[r.key] = typeof r.value === 'object' ? JSON.stringify(r.value) : String(r.value ?? '')));
    const raw = (data ?? []).find((r: any) => r.key === 'discount_policy')?.value;
    setPol({ cashier: { allowed: policyFor('cashier', { discount_policy: raw }).allowed, max_pct: String(policyFor('cashier', { discount_policy: raw }).max_pct) }, pharmacist: { allowed: policyFor('pharmacist', { discount_policy: raw }).allowed, max_pct: String(policyFor('pharmacist', { discount_policy: raw }).max_pct) } });
    const commission = (data ?? []).find((r: any) => r.key === 'courier_commission_config')?.value as any;
    const legacyRate = Number(v.courier_commission_rate ?? 0.5);
    setCommissionMode(commission?.mode === 'fixed' ? 'fixed' : 'percentage');
    setCommissionRate(String(Math.round(Number(commission?.rate ?? legacyRate) * 100)));
    setCommissionFixed(commission?.fixed_amount == null ? '' : String(commission.fixed_amount));
    setVals(v);
    return v;
  }, []);
  const device = useAsync(async () => ({ code: await getMeta<string>('device_code'), at: await getMeta<string>('catalog_at') }), []);

  const origin = window.location.origin;
  const links = [
    { label: 'Customer app', url: origin + '/shop', note: 'Customers order, pay and track here. On a phone, open it in Chrome and choose Install.' },
    { label: 'Courier app', url: origin + '/courier', note: 'Riders and couriers sign in here. It installs on their phone as its own app.' },
    { label: 'Staff app', url: origin + '/', note: 'This app. On a computer, use the install icon in the address bar to add it to the desktop.' },
  ];
  const copyLink = async (url: string) => { try { await navigator.clipboard.writeText(url); toast('Link copied.'); } catch { toast('Select the link and copy it by hand.', 'info'); } };
  const [gate, setGate] = useState<{ on: boolean; low: string }>({ on: true, low: '5' });
  const [gateBusy, setGateBusy] = useState(false);
  useEffect(() => { void (async () => {
    const { data } = await supabase.from('app_settings').select('key,value').in('key', ['stock_gate', 'staff_low_stock_threshold']);
    const m = new Map((data ?? []).map((r: any) => [r.key, r.value]));
    setGate({ on: m.has('stock_gate') ? m.get('stock_gate') !== false && m.get('stock_gate') !== 'false' : true, low: String(m.get('staff_low_stock_threshold') ?? 5) });
  })(); }, []);
  const saveGate = async () => {
    setGateBusy(true);
    const { error } = await supabase.from('app_settings').upsert([{ key: 'stock_gate', value: gate.on }, { key: 'staff_low_stock_threshold', value: Math.max(0, parseInt(gate.low, 10) || 0) }], { onConflict: 'key' });
    setGateBusy(false);
    toast(error ? errMsg(error) : 'Stock rules saved.', error ? 'error' : 'ok');
  };

  const [psStatus, setPsStatus] = useState<null | { ok: boolean; text: string }>(null);
  const checkPaystack = async () => {
    setPsStatus(null);
    try {
      const ok = await paystackConfigured();
      setPsStatus(ok ? { ok: true, text: 'Paystack is connected. You can switch it on.' } : { ok: false, text: 'Paystack is not connected yet. Your technical support must finish the connection first.' });
    } catch (e: any) { setPsStatus({ ok: false, text: e?.message || 'Could not check the connection right now.' }); }
  };

  const saveCommission = async () => {
    if (profile?.role !== 'admin') return toast('Only the General administrator can change courier commission.', 'error');
    const rate = Number(commissionRate);
    const fixed = commissionFixed.trim() === '' ? 0 : Number(commissionFixed);
    if (!Number.isFinite(rate) || rate <= 0 || rate > 100) return toast('Enter a percentage greater than 0 and no more than 100.', 'error');
    if (commissionMode === 'fixed' && (!Number.isFinite(fixed) || fixed <= 0)) return toast('Enter the agreed fixed amount per successful delivery.', 'error');
    setCommissionBusy(true);
    const { error } = await supabase.rpc('admin_save_courier_commission_config', {
      p_mode: commissionMode, p_rate: rate / 100, p_fixed_amount: fixed,
    });
    setCommissionBusy(false);
    if (error) return toast(errMsg(error), 'error');
    await s.reload();
    toast('Courier and rider commission rule saved. It applies to deliveries completed after this change; previous commissions remain unchanged.');
  };

  const save = async () => {
    setBusy(true);
    const rows: { key: string; value: any }[] = KEYS.map((k) => ({ key: k.key, value: k.number ? Number(vals[k.key] || 0) : (vals[k.key] ?? '') }));
    rows.push({ key: 'paystack_enabled', value: vals.paystack_enabled === 'true' });
    rows.push({ key: 'require_receipt_ref', value: false });
    rows.push({ key: 'discount_policy', value: Object.fromEntries(Object.entries(pol).map(([r, p]) => [r, { allowed: p.allowed, max_pct: Math.min(100, Math.max(0, Number(p.max_pct) || 0)) }])) });
    const { error } = await supabase.from('app_settings').upsert(rows, { onConflict: 'key' });
    setBusy(false);
    if (error) return toast(errMsg(error), 'error');
    await pullSettings();
    toast('Settings saved.');
  };

  const reset = async () => {
    if (pendingCount > 0 || (await db.outbox.count()) > 0) return toast('This device still has sales or entries waiting to upload. Sync first.', 'error');
    await db.drugs.clear(); await db.batches.clear();
    toast('Stock cleared on this device. It will download again shortly.', 'info');
  };

  return (
    <>
      <PageHeader title="Settings" subtitle="Business details, customer bank transfer instructions and payment defaults" />
      {s.loading && !s.data ? <Spinner /> : s.error ? <ErrorBox message={s.error} onRetry={s.reload} /> : (
        <Card className="p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {KEYS.map((k) => <Field key={k.key} label={k.label} hint={k.hint} className={k.key === 'receipt_footer' || k.key === 'business_address' ? 'sm:col-span-2' : ''}><Input value={vals[k.key] ?? ''} inputMode={k.number ? 'decimal' : undefined} onChange={(e) => setVals({ ...vals, [k.key]: e.target.value })} /></Field>)}
          </div>
          <div className="mt-4 flex justify-end"><Button variant="primary" loading={busy} onClick={save}>Save settings</Button></div>
        </Card>
      )}
      <Card className="mt-4 p-4 text-sm">
        <h2 className="mb-1 font-semibold">Links to share</h2>
        <p className="text-muted">Send these to customers, riders and staff. They always point at this site, so they keep working when you move to your own domain.</p>
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line">
          {links.map((l) => (
            <li key={l.url} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <div className="min-w-0"><p className="font-medium">{l.label}</p><a href={l.url} target="_blank" rel="noreferrer" className="break-all text-xs text-brand underline">{l.url}</a><p className="mt-0.5 text-xs text-muted">{l.note}</p></div>
              <div className="flex gap-2"><Button size="sm" onClick={() => void copyLink(l.url)}>Copy link</Button><a href={l.url} target="_blank" rel="noreferrer"><Button size="sm" variant="primary">Open</Button></a></div>
            </li>
          ))}
        </ul>
      </Card>
      {profile?.role === 'admin' && <Card className="mt-4 p-4 text-sm">
        <h2 className="mb-1 font-semibold">Stock rules</h2>
        <p className="text-muted">With the stock gate on, imported and received stock stays with you (and anyone you trust with stock duties). Other staff see and sell only the stock you allocate to them under Staff stock, and you are alerted when it runs low or finishes.</p>
        <label className="mt-3 flex items-center gap-2"><input type="checkbox" checked={gate.on} onChange={(e) => setGate({ ...gate, on: e.target.checked })} className="accent-emerald-700" /><span className="font-medium">Keep central stock behind the gate</span></label>
        <div className="mt-3 grid gap-3 sm:grid-cols-2"><Field label="Warn me when a staff member has this many left" hint="Per item. They also signal you when it finishes."><Input inputMode="numeric" value={gate.low} onChange={(e) => setGate({ ...gate, low: e.target.value.replace(/\D/g, '') })} /></Field></div>
        <div className="mt-3 flex justify-end"><Button variant="primary" loading={gateBusy} onClick={saveGate}>Save stock rules</Button></div>
      </Card>}
      {profile?.role === 'admin' && <Card className="mt-4 p-4 text-sm">
        <h2 className="mb-1 font-semibold">Courier & rider commission</h2>
        <p className="text-muted">Choose the amount paid for each successfully delivered order. Percentage mode applies to the delivery fee (not the medicine order value). Fixed mode uses the agreed naira amount per successful delivery. Only the General administrator can save this rule.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Commission method">
            <Select value={commissionMode} onChange={(e) => setCommissionMode(e.target.value as 'percentage' | 'fixed')}>
              <option value="percentage">Percentage of delivery fee</option>
              <option value="fixed">Agreed fixed amount per delivery</option>
            </Select>
          </Field>
          {commissionMode === 'percentage'
            ? <Field label="Commission (%)" hint="The current agreed rate is 50%."><Input inputMode="decimal" value={commissionRate} onChange={(e) => setCommissionRate(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
            : <Field label="Agreed fixed amount per successful delivery (₦)" hint="Enter the amount agreed with the courier or rider. No amount is assumed until you save it."><Input inputMode="decimal" value={commissionFixed} onChange={(e) => setCommissionFixed(e.target.value.replace(/[^\d.]/g, ''))} placeholder="e.g. 500" /></Field>}
        </div>
        <div className="mt-3 flex justify-end"><Button variant="primary" loading={commissionBusy} onClick={saveCommission}>Save commission rule</Button></div>
        <p className="mt-2 text-xs text-muted">The rule is saved and audited centrally. Existing earned or paid commission records are not recalculated.</p>
      </Card>}
      <Card className="mt-4 p-4 text-sm">
        <h2 className="mb-1 font-semibold">Automatic transaction receipts</h2>
        <p className="text-muted">Every new sale and customer order receives a server-generated reference in the format <b>AP/DD/MM/YY/NNNNN</b>. The number is incremental across the pharmacy and is recorded with the transaction timestamp. Staff no longer need to type a receipt number. Older paper references remain in historical records.</p>
      </Card>
      <Card className="mt-4 p-4 text-sm">
        <h2 className="mb-1 font-semibold">Discount permissions</h2>
        <p className="text-muted">Choose who may give discounts at the till and the most they may give on one invoice (as a percentage of the invoice before discounts). Administrators are not limited. The till blocks anything above the limit, and the server flags any sale that still goes over it for your review. Remember to press <b>Save settings</b>.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {(['cashier', 'pharmacist'] as const).map((r) => (
            <div key={r} className="rounded-lg border border-line p-3">
              <label className="flex items-center gap-2 font-medium capitalize"><input type="checkbox" checked={pol[r].allowed} onChange={(e) => setPol({ ...pol, [r]: { ...pol[r], allowed: e.target.checked } })} />{r}s may give discounts</label>
              <Field label="Highest discount per invoice (%)" className="mt-2"><Input inputMode="decimal" disabled={!pol[r].allowed} value={pol[r].max_pct} onChange={(e) => setPol({ ...pol, [r]: { ...pol[r], max_pct: e.target.value.replace(/[^\d.]/g, '') } })} /></Field>
            </div>
          ))}
        </div>
      </Card>
      <Card className="mt-4 p-4 text-sm">
        <h2 className="mb-1 font-semibold">Card and online payments (Paystack)</h2>
        <p className="text-muted">Lets staff take card, bank-transfer and USSD payments at the till and on orders. A sale is only recorded as paid after the payment has been confirmed with Paystack.</p>
        <label className="mt-3 flex items-center gap-2"><input type="checkbox" checked={vals.paystack_enabled === 'true'} onChange={(e) => setVals({ ...vals, paystack_enabled: String(e.target.checked) })} />Accept Paystack payments (then press <b>Save settings</b>)</label>
        <div className="mt-3 flex flex-wrap items-center gap-2"><Button onClick={checkPaystack}>Check the connection</Button>{psStatus && <span className={psStatus.ok ? 'text-ok' : 'text-bad'}>{psStatus.text}</span>}</div>
      </Card>
      <Card className="mt-4 p-4 text-sm">
        <h2 className="mb-1 font-semibold">Silent receipt printing (counter PC)</h2>
        <p className="text-muted">By default the browser shows a print dialog for each receipt. To print straight to the default thermal printer with one click:</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs text-muted">
          <li>Install the app (Chrome or Edge address bar → <b>Install app</b>) and pin it to the taskbar.</li>
          <li>Right-click the new desktop shortcut → <b>Properties</b>.</li>
          <li>At the very end of the <b>Target</b> box, add a space and then <code>--kiosk-printing</code>, and click OK.</li>
          <li>Set the 80&nbsp;mm thermal printer as the Windows <b>default printer</b>. Receipts then print immediately when you press <b>Print receipt</b>.</li>
        </ol>
      </Card>
      <Card className="mt-4 p-4 text-sm">
        <h2 className="mb-1 font-semibold">This device</h2>
        <p className="text-muted">Device code: <b className="text-fg">{device.data?.code ?? 'not set yet'}</b> (starts the receipt numbers made without internet) · Stock last downloaded: {device.data?.at ? new Date(device.data.at).toLocaleString() : 'never'}</p>
        <Button className="mt-3" onClick={reset}>Reload stock on this device</Button>
      </Card>
    </>
  );
}
