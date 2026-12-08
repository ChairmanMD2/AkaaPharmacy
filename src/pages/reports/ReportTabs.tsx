import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../lib/db';
import { errMsg, supabase } from '../../lib/supabase';
import { useAsync } from '../../lib/hooks';
import { useAuth } from '../../lib/auth';
import { can } from '../../lib/permissions';
import { availableFromBatches } from '../../lib/sync';
import { daysUntil, fmtDate, fmtDateTime, todayISO } from '../../lib/format';
import { PAY_LABEL, type PayMethod } from '../../lib/types';
import { Button, Card, Field, Input, Select } from '../../components/ui';
import { useToast } from '../../components/toast';
import { PRESETS, ReportView, addDays, endOfDay, iso, presetRange, startOfDay, toDateInput, toLocalInput, type Grid, type Preset } from './common';

/** A "from … to" picker with date AND time, plus quick presets. */
function RangeBar({ from, to, setFrom, setTo, children }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void; children?: React.ReactNode }) {
  const apply = (p: Preset) => { const [a, b] = presetRange(p); setFrom(toLocalInput(a)); setTo(toLocalInput(b)); };
  return (
    <Card className="mb-4 flex flex-wrap items-end gap-3 p-4">
      <Field label="From (date and time)"><Input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
      <Field label="To (date and time)"><Input type="datetime-local" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
      {children}
      <div className="flex flex-wrap gap-1.5">{PRESETS.map((p) => <Button key={p.id} size="sm" onClick={() => apply(p.id)}>{p.label}</Button>)}</div>
    </Card>
  );
}
const defaultRange = (p: Preset = 'month') => { const [a, b] = presetRange(p); return [toLocalInput(a), toLocalInput(b)] as const; };
const period = (from: string, to: string) => `${fmtDateTime(iso(from))} to ${fmtDateTime(iso(to))}`;
const valid = (from: string, to: string) => !!from && !!to && new Date(from) <= new Date(to);

// ───────────────────────── sales performance: daily / weekly / monthly ─────────────────────────
export function SalesPerformance() {
  const [[f0, t0]] = useState(() => defaultRange('month'));
  const [from, setFrom] = useState(f0); const [to, setTo] = useState(t0);
  const [bucket, setBucket] = useState<'day' | 'week' | 'month'>('day');
  const r = useAsync(async () => {
    if (!valid(from, to)) return null;
    const { data, error } = await supabase.rpc('report_sales_by_period', { p_from: iso(from), p_to: iso(to), p_bucket: bucket, p_branch: null });
    if (error) throw error;
    return data as any[];
  }, [from, to, bucket], { cacheKey: `rep.sales.${from}.${to}.${bucket}` });
  const label = (d: string) => bucket === 'month' ? new Date(d + 'T00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : bucket === 'week' ? `Week of ${fmtDate(d)}` : fmtDate(d);
  const grid: Grid | null = useMemo(() => {
    if (!r.data) return null;
    const rows = r.data.map((x) => [label(x.bucket_start), Number(x.sales_count), Number(x.gross), Number(x.discounts), Number(x.total), Number(x.cash), Number(x.non_cash), Number(x.services), Number(x.voided_count)]);
    const sum = (i: number) => rows.reduce((s, x) => s + Number(x[i]), 0);
    return { head: [bucket === 'day' ? 'Date' : bucket === 'week' ? 'Week' : 'Month', 'Sales', 'Gross', 'Discounts', 'Net sales', 'Cash', 'Other payments', 'Service charges', 'Voided'], kinds: ['text', 'num', 'money', 'money', 'money', 'money', 'money', 'money', 'num'],
      rows, foot: ['Total', sum(1), sum(2), sum(3), sum(4), sum(5), sum(6), sum(7), sum(8)] };
  }, [r.data, bucket]);
  return (
    <>
      <RangeBar from={from} to={to} setFrom={setFrom} setTo={setTo}>
        <Field label="Group by"><Select value={bucket} onChange={(e) => setBucket(e.target.value as any)}><option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option></Select></Field>
      </RangeBar>
      <ReportView title="Sales performance" subtitle={period(from, to)} filename={`sales-performance-${bucket}`} grid={grid} loading={r.loading} error={r.error} />
    </>
  );
}

// ───────────────────────── staff performance ─────────────────────────
export function StaffPerformance() {
  const [[f0, t0]] = useState(() => defaultRange('today'));
  const [from, setFrom] = useState(f0); const [to, setTo] = useState(t0);
  const [staff, setStaff] = useState('');
  const people = useAsync(async () => {
    const { data, error } = await supabase.from('profiles').select('id,full_name,role').in('role', ['admin', 'pharmacist', 'cashier']).order('full_name');
    if (error) throw error;
    return data as any[];
  }, [], { cacheKey: 'rep.staff.list' });
  const r = useAsync(async () => {
    if (!valid(from, to)) return null;
    const { data, error } = await supabase.rpc('report_window_summary', { p_from: iso(from), p_to: iso(to), p_branch: null, p_cashier: staff || null });
    if (error) throw error;
    return data as any;
  }, [from, to, staff], { cacheKey: `rep.staffperf.${from}.${to}.${staff}` });
  const grid: Grid | null = useMemo(() => {
    if (!r.data) return null;
    const rows = (r.data.by_staff as any[]).map((s) => [s.name, Number(s.sales_count), Number(s.gross), Number(s.discounts), Number(s.total), Number(s.services), Number(s.sales_count) ? Number(s.total) / Number(s.sales_count) : 0, fmtDateTime(s.first_sale), fmtDateTime(s.last_sale), Number(s.needs_review)]);
    const sum = (i: number) => rows.reduce((t, x) => t + Number(x[i]), 0);
    return { head: ['Staff', 'Sales', 'Gross', 'Discounts given', 'Net sales', 'Service charges', 'Average sale', 'First sale', 'Last sale', 'Flagged'], kinds: ['text', 'num', 'money', 'money', 'money', 'money', 'money', 'text', 'text', 'num'],
      rows, foot: ['Total', sum(1), sum(2), sum(3), sum(4), sum(5), sum(1) ? sum(4) / sum(1) : 0, '', '', sum(9)] };
  }, [r.data]);
  return (
    <>
      <RangeBar from={from} to={to} setFrom={setFrom} setTo={setTo}>
        <Field label="Staff member"><Select value={staff} onChange={(e) => setStaff(e.target.value)}><option value="">Everyone</option>{(people.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.full_name || p.id.slice(0, 6)}</option>)}</Select></Field>
      </RangeBar>
      <ReportView title="Staff sales performance" subtitle={period(from, to)} filename="staff-performance" grid={grid} loading={r.loading} error={r.error} />
      {r.data && <MethodsAndTop data={r.data} />}
    </>
  );
}

function MethodsAndTop({ data }: { data: any }) {
  const methods = Object.entries(data.by_method as Record<string, number>);
  const g1: Grid = { head: ['Payment method', 'Received'], kinds: ['text', 'money'], rows: methods.map(([m, v]) => [PAY_LABEL[m as PayMethod] ?? m, Number(v)]) };
  const g2: Grid = { head: ['Best-selling product', 'Quantity', 'Value'], kinds: ['text', 'num', 'money'], rows: (data.top_items as any[]).map((t) => [t.name, Number(t.qty), Number(t.revenue)]) };
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      <ReportView title="By payment method" filename="payment-methods" grid={g1} />
      <ReportView title="Best-selling products" filename="top-products" grid={g2} />
    </div>
  );
}

// ───────────────────────── work shifts ─────────────────────────
interface WorkShift { id: string; name: string; start_time: string; end_time: string; is_active: boolean }
const hhmm = (t: string) => t.slice(0, 5);

export function WorkShiftReport() {
  const { profile } = useAuth();
  const toast = useToast();
  const canManageShifts = can(profile?.role, 'shifts_manage', profile?.permission_keys);
  const shifts = useAsync(async () => {
    const { data, error } = await supabase.from('work_shifts').select('*').eq('is_active', true).order('start_time');
    if (error) throw error;
    return data as WorkShift[];
  }, [], { cacheKey: 'rep.workshifts' });
  const [mode, setMode] = useState<'shift' | 'custom'>('shift');
  const [shiftId, setShiftId] = useState('');
  const [d0, setD0] = useState(toDateInput(new Date())); const [d1, setD1] = useState(toDateInput(new Date()));
  const [[f0, t0]] = useState(() => defaultRange('today'));
  const [from, setFrom] = useState(f0); const [to, setTo] = useState(t0);
  const [form, setForm] = useState({ name: '', start: '08:00', end: '16:00' });
  const shift = (shifts.data ?? []).find((s) => s.id === (shiftId || shifts.data?.[0]?.id));

  // the window of a shift on a given date (a shift ending earlier than it starts runs past midnight)
  const windowOf = (s: WorkShift, day: string): [string, string] => {
    const start = new Date(`${day}T${hhmm(s.start_time)}`);
    const end = new Date(`${day}T${hhmm(s.end_time)}`);
    if (end <= start) end.setDate(end.getDate() + 1);
    return [start.toISOString(), end.toISOString()];
  };
  const days = useMemo(() => {
    const out: string[] = [];
    if (!valid(d0, d1)) return out;
    for (let d = startOfDay(new Date(d0)); d <= new Date(d1) && out.length < 62; d = addDays(d, 1)) out.push(toDateInput(d));
    return out;
  }, [d0, d1]);

  const r = useAsync(async () => {
    if (mode === 'custom') {
      if (!valid(from, to)) return null;
      const { data, error } = await supabase.rpc('report_window_summary', { p_from: iso(from), p_to: iso(to), p_branch: null, p_cashier: null });
      if (error) throw error;
      return [{ day: 'Selected period', win: period(from, to), s: data }] as any[];
    }
    if (!shift || !days.length) return null;
    const out: any[] = [];
    for (const day of days) {
      const [a, b] = windowOf(shift, day);
      const { data, error } = await supabase.rpc('report_window_summary', { p_from: a, p_to: b, p_branch: null, p_cashier: null });
      if (error) throw error;
      out.push({ day: fmtDate(day), win: `${fmtDateTime(a)} to ${fmtDateTime(b)}`, s: data });
    }
    return out;
  }, [mode, shift?.id, shift?.start_time, shift?.end_time, d0, d1, from, to], { cacheKey: `rep.shift.${mode}.${shift?.id}.${d0}.${d1}.${from}.${to}` });

  const grid: Grid | null = useMemo(() => {
    if (!r.data) return null;
    const rows = (r.data as any[]).map((x) => [x.day, x.win, Number(x.s.sales_count), Number(x.s.gross), Number(x.s.discounts), Number(x.s.total), Number(x.s.by_method?.cash ?? 0), Number(x.s.total) - Math.min(Number(x.s.by_method?.cash ?? 0), Number(x.s.total)), Number(x.s.voided_count)]);
    const sum = (i: number) => rows.reduce((t, x) => t + Number(x[i]), 0);
    return { head: ['Day', 'Time window', 'Sales', 'Gross', 'Discounts', 'Net sales', 'Cash received', 'Non-cash (approx.)', 'Voided'], kinds: ['text', 'text', 'num', 'money', 'money', 'money', 'money', 'money', 'num'],
      rows, foot: rows.length > 1 ? ['Total', '', sum(2), sum(3), sum(4), sum(5), sum(6), sum(7), sum(8)] : undefined };
  }, [r.data]);
  const staffGrid: Grid | null = useMemo(() => {
    if (!r.data) return null;
    const m = new Map<string, { n: number; total: number; disc: number }>();
    (r.data as any[]).forEach((x) => (x.s.by_staff as any[]).forEach((s) => { const c = m.get(s.name) ?? { n: 0, total: 0, disc: 0 }; c.n += Number(s.sales_count); c.total += Number(s.total); c.disc += Number(s.discounts); m.set(s.name, c); }));
    return { head: ['Staff', 'Sales', 'Discounts given', 'Net sales'], kinds: ['text', 'num', 'money', 'money'], rows: [...m.entries()].sort((a, b) => b[1].total - a[1].total).map(([k, v]) => [k, v.n, v.disc, v.total]) };
  }, [r.data]);

  const addShift = async () => {
    if (!form.name.trim()) return toast('Give the shift a name.', 'error');
    const { error } = await supabase.from('work_shifts').insert({ name: form.name.trim(), start_time: form.start, end_time: form.end });
    if (error) return toast(/duplicate|unique/i.test(error.message) ? 'A shift with that name already exists.' : errMsg(error), 'error');
    setForm({ name: '', start: '08:00', end: '16:00' }); toast('Shift saved.'); shifts.reload();
  };
  const removeShift = async (s: WorkShift) => {
    const { error } = await supabase.from('work_shifts').delete().eq('id', s.id);
    if (error) return toast(errMsg(error), 'error');
    toast('Shift removed.'); shifts.reload();
  };

  return (
    <>
      {canManageShifts && (
        <Card className="mb-4 p-4">
          <h3 className="mb-1 text-sm font-semibold">Working shifts</h3>
          <p className="mb-3 text-xs text-muted">Name the time ranges your pharmacy works in (for example Morning 08:00–16:00, Night 20:00–08:00). Shift reports then total everything sold inside that window. A shift that ends earlier than it starts runs past midnight.</p>
          <div className="mb-3 flex flex-wrap gap-2">
            {(shifts.data ?? []).map((s) => <span key={s.id} className="inline-flex items-center gap-2 rounded-full border border-line bg-surface2 px-3 py-1 text-sm">{s.name} <span className="text-xs text-muted tnum">{hhmm(s.start_time)}–{hhmm(s.end_time)}</span><button aria-label={`Remove ${s.name}`} className="text-muted hover:text-bad" onClick={() => removeShift(s)}><Trash2 size={13} /></button></span>)}
            {!shifts.data?.length && <span className="text-sm text-muted">No shifts defined yet.</span>}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Shift name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Morning" /></Field>
            <Field label="Starts"><Input type="time" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} /></Field>
            <Field label="Ends"><Input type="time" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></Field>
            <Button variant="primary" onClick={addShift}><Plus size={16} />Add shift</Button>
          </div>
        </Card>
      )}
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-4">
        <Field label="Report by"><Select value={mode} onChange={(e) => setMode(e.target.value as any)}><option value="shift">A working shift</option><option value="custom">Custom date and time range</option></Select></Field>
        {mode === 'shift' ? (
          <>
            <Field label="Shift"><Select value={shift?.id ?? ''} onChange={(e) => setShiftId(e.target.value)}>{!shifts.data?.length && <option value="">(no shifts defined)</option>}{(shifts.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name} ({hhmm(s.start_time)}–{hhmm(s.end_time)})</option>)}</Select></Field>
            <Field label="From day"><Input type="date" value={d0} onChange={(e) => { setD0(e.target.value); if (e.target.value > d1) setD1(e.target.value); }} /></Field>
            <Field label="To day" hint="Same day for a single day"><Input type="date" value={d1} min={d0} onChange={(e) => setD1(e.target.value)} /></Field>
          </>
        ) : (
          <>
            <Field label="From"><Input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="To"><Input type="datetime-local" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
          </>
        )}
      </Card>
      {mode === 'shift' && !shift ? <Card className="p-6 text-center text-sm text-muted">{canManageShifts ? 'Add a working shift above to get shift reports.' : 'The administrator has not defined any working shifts yet.'}</Card> : (
        <div className="space-y-4">
          <ReportView title={mode === 'shift' ? `${shift?.name} shift report` : 'Report for the selected period'} subtitle={mode === 'shift' ? `${shift?.name} ${hhmm(shift!.start_time)}–${hhmm(shift!.end_time)}, ${fmtDate(d0)}${d1 !== d0 ? ` to ${fmtDate(d1)}` : ''}` : period(from, to)} filename="shift-report" grid={grid} loading={r.loading} error={r.error} />
          {(profile?.role === 'admin' || profile?.permission_keys?.includes('reports') || profile?.permission_keys?.includes('sales_reports_all') || profile?.permission_keys?.includes('users_performance')) &&
            <ReportView title="Sales by staff in this window" filename="shift-staff" grid={staffGrid} />}
        </div>
      )}
    </>
  );
}

// ───────────────────────── stock performance and history ─────────────────────────
export function StockPerformance() {
  const [[f0, t0]] = useState(() => defaultRange('month'));
  const [from, setFrom] = useState(f0); const [to, setTo] = useState(t0);
  const r = useAsync(async () => {
    if (!valid(from, to)) return null;
    const { data, error } = await supabase.rpc('report_stock_performance', { p_from: iso(from), p_to: iso(to), p_branch: null });
    if (error) throw error;
    return data as any[];
  }, [from, to], { cacheKey: `rep.stockperf.${from}.${to}` });
  const days = Math.max(1, (new Date(to).getTime() - new Date(from).getTime()) / 86400000);
  const grid: Grid | null = useMemo(() => {
    if (!r.data) return null;
    const rows = r.data.map((x) => {
      const sold = Number(x.sold_qty), onHand = Number(x.on_hand);
      return [x.name, x.category ?? '', onHand, Number(x.received_qty), sold, Number(x.sold_value), Number(x.returned_qty), Number(x.adjusted_qty), sold > 0 ? Math.round(onHand / (sold / days)) : '', x.last_sold_at ? fmtDateTime(x.last_sold_at) : 'never'];
    }).sort((a, b) => Number(b[4]) - Number(a[4]));
    return { head: ['Product', 'Category', 'In stock now', 'Received', 'Sold', 'Sales value', 'Returned / restored', 'Adjusted', 'Days of stock left*', 'Last sold'], kinds: ['text', 'text', 'num', 'num', 'num', 'money', 'num', 'num', 'num', 'text'], rows };
  }, [r.data, days]);
  return (
    <>
      <RangeBar from={from} to={to} setFrom={setFrom} setTo={setTo} />
      <ReportView title="Stock performance" subtitle={`${period(from, to)} · *at the selling pace of this period`} filename="stock-performance" grid={grid} loading={r.loading} error={r.error} />
    </>
  );
}

const MOVE_LABEL: Record<string, string> = { opening: 'Opening stock', receipt: 'Received', import: 'Imported', sale: 'Sold', sale_void: 'Sale voided', issue: 'Issued (order)', adjustment: 'Adjustment', expired_writeoff: 'Expired write-off', return: 'Customer return' };
export function StockHistory() {
  const drugs = useLiveQuery(() => db.drugs.orderBy('name').toArray(), [], []);
  const [[f0, t0]] = useState(() => defaultRange('month'));
  const [from, setFrom] = useState(f0); const [to, setTo] = useState(t0);
  const [drug, setDrug] = useState('');
  const r = useAsync(async () => {
    if (!valid(from, to)) return null;
    const { data, error } = await supabase.rpc('report_stock_history', { p_from: iso(from), p_to: iso(to), p_drug: drug || null, p_branch: null });
    if (error) throw error;
    return data as any[];
  }, [from, to, drug], { cacheKey: `rep.stockhist.${from}.${to}.${drug}` });
  const grid: Grid | null = useMemo(() => r.data ? ({
    head: ['When', 'Product', 'Batch', 'What happened', 'Quantity', 'By', 'Note'], kinds: ['text', 'text', 'text', 'text', 'num', 'text', 'text'],
    rows: r.data.map((x) => [fmtDateTime(x.moved_at), x.product, x.batch_number ?? '', MOVE_LABEL[x.movement_type] ?? x.movement_type, Number(x.quantity), x.by_user, x.note ?? '']),
  }) : null, [r.data]);
  return (
    <>
      <RangeBar from={from} to={to} setFrom={setFrom} setTo={setTo}>
        <Field label="Product"><Select value={drug} onChange={(e) => setDrug(e.target.value)}><option value="">All products</option>{drugs.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
      </RangeBar>
      <ReportView title="Stock history" subtitle={`${period(from, to)} · every movement of stock: received, sold, returned, adjusted`} filename="stock-history" grid={grid} loading={r.loading} error={r.error} />
    </>
  );
}

// ───────────────────────── inventory, expiry, low stock, out of stock ─────────────────────────
function useCosts() {
  const { profile } = useAuth();
  return useAsync(async () => {
    if (profile?.role !== 'admin') return null;
    const { data, error } = await supabase.rpc('get_drug_costs');
    if (error) throw error;
    return new Map((data as any[]).map((x) => [x.drug_id as string, Number(x.cost_price)]));
  }, [profile?.role], { cacheKey: 'rep.costs' });
}

export function InventoryReport() {
  const drugs = useLiveQuery(() => db.drugs.orderBy('name').toArray(), [], []);
  const batches = useLiveQuery(() => db.batches.toArray(), [], []);
  const costs = useCosts();
  const [cat, setCat] = useState('');
  const cats = [...new Set(drugs.map((d) => d.category).filter(Boolean))] as string[];
  const grid: Grid = useMemo(() => {
    const t = todayISO();
    const showCost = !!costs.data;
    const rows = drugs.filter((d) => d.is_active && (!cat || d.category === cat)).map((d) => {
      const bs = batches.filter((b) => b.drug_id === d.id && b.quantity_remaining > 0);
      const avail = availableFromBatches(batches, d.id);
      const live = bs.filter((b) => b.expiry_date >= t).sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
      const c = costs.data?.get(d.id) ?? 0;
      const expiredQty = bs.filter((b) => b.expiry_date < t).reduce((s, b) => s + b.quantity_remaining, 0);
      return [d.name, d.generic_name ?? '', d.category ?? '', d.barcode ?? '', d.unit_type, d.selling_price, ...(showCost ? [c, c * avail] : []), avail, d.reorder_level, live[0]?.expiry_date ?? '', expiredQty, avail < 1 ? 'Out of stock' : avail <= d.reorder_level ? 'Low' : 'OK'];
    });
    const head = ['Product', 'Generic name', 'Category', 'Barcode', 'Unit', 'Selling price', ...(showCost ? ['Cost price', 'Stock value (cost)'] : []), 'In stock', 'Reorder level', 'Nearest expiry', 'Expired qty', 'Status'];
    const kinds: Grid['kinds'] = ['text', 'text', 'text', 'text', 'text', 'money', ...(showCost ? (['money', 'money'] as const) : []), 'num', 'num', 'text', 'num', 'text'];
    const foot = showCost ? ['Total', '', '', '', '', '', '', rows.reduce((s, r) => s + Number(r[7]), 0), '', '', '', '', ''] : undefined;
    return { head, kinds, rows, foot };
  }, [drugs, batches, costs.data, cat]);
  return (
    <>
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-4">
        <Field label="Category"><Select value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option>{cats.map((c) => <option key={c} value={c}>{c}</option>)}</Select></Field>
        <p className="text-xs text-muted">Shows the stock held on this device (always up to date after a sync, and works offline). Cost columns are for administrators only.</p>
      </Card>
      <ReportView title="Inventory report" subtitle={`As at ${fmtDateTime(new Date().toISOString())}`} filename="inventory-report" grid={grid} />
    </>
  );
}

export function ExpiryReport() {
  const drugs = useLiveQuery(() => db.drugs.toArray(), [], []);
  const batches = useLiveQuery(() => db.batches.toArray(), [], []);
  const costs = useCosts();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(toDateInput(addDays(new Date(), 90)));
  const grid: Grid = useMemo(() => {
    const names = new Map(drugs.map((d) => [d.id, d]));
    const showCost = !!costs.data;
    const rows = batches.filter((b) => b.quantity_remaining > 0 && b.expiry_date <= to && (!from || b.expiry_date >= from))
      .sort((a, b) => a.expiry_date.localeCompare(b.expiry_date))
      .map((b) => {
        const d = names.get(b.drug_id); const days = daysUntil(b.expiry_date); const c = costs.data?.get(b.drug_id) ?? 0;
        return [d?.name ?? '?', b.batch_number, b.expiry_date, days < 0 ? 'EXPIRED' : `${days} day(s)`, b.quantity_remaining, ...(showCost ? [c * b.quantity_remaining] : [])];
      });
    return { head: ['Product', 'Batch', 'Expiry date', 'Time left', 'Quantity', ...(showCost ? ['Value at cost'] : [])], kinds: ['text', 'text', 'text', 'text', 'num', ...(showCost ? (['money'] as const) : [])], rows,
      foot: rows.length ? ['Total', '', '', '', rows.reduce((s, r) => s + Number(r[4]), 0), ...(showCost ? [rows.reduce((s, r) => s + Number(r[5]), 0)] : [])] : undefined };
  }, [drugs, batches, costs.data, from, to]);
  return (
    <>
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-4">
        <Field label="Expiring from" hint="Leave empty to include batches already expired"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Expiring on or before"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <div className="flex gap-1.5">{[30, 60, 90, 180].map((n) => <Button key={n} size="sm" onClick={() => { setFrom(''); setTo(toDateInput(addDays(new Date(), n))); }}>Next {n} days</Button>)}</div>
      </Card>
      <ReportView title="Expiry list" subtitle={`Batches expiring ${from ? `from ${fmtDate(from)} ` : 'up '}to ${fmtDate(to)}`} filename="expiry-list" grid={grid} />
    </>
  );
}

/** Low-stock and out-of-stock lists, for now (from this device) or as at a chosen past date and time. */
function StockLevelReport({ kind }: { kind: 'low' | 'out' }) {
  const drugs = useLiveQuery(() => db.drugs.toArray(), [], []);
  const batches = useLiveQuery(() => db.batches.toArray(), [], []);
  const [asAt, setAsAt] = useState('');           // empty = now
  const past = !!asAt && new Date(asAt) < new Date(Date.now() - 60000);
  const hist = useAsync(async () => {
    if (!past) return null;
    const { data, error } = await supabase.rpc('report_stock_asat', { p_at: iso(asAt), p_branch: null });
    if (error) throw error;
    return data as any[];
  }, [asAt, past], { cacheKey: `rep.asat.${asAt}` });
  const grid: Grid | null = useMemo(() => {
    const src = past ? (hist.data ?? null) : drugs.filter((d) => d.is_active).map((d) => ({ drug_id: d.id, name: d.name, category: d.category, unit_type: d.unit_type, reorder_level: d.reorder_level, qty_asat: availableFromBatches(batches, d.id) }));
    if (!src) return null;
    const rows = src.filter((x) => (kind === 'out' ? Number(x.qty_asat) < 1 : Number(x.qty_asat) >= 1 && Number(x.qty_asat) <= Number(x.reorder_level)))
      .sort((a, b) => Number(a.qty_asat) - Number(b.qty_asat))
      .map((x) => [x.name, x.category ?? '', x.unit_type, Math.max(0, Number(x.qty_asat)), Number(x.reorder_level), Math.max(0, Number(x.reorder_level) - Math.max(0, Number(x.qty_asat)))]);
    return { head: ['Product', 'Category', 'Unit', kind === 'out' ? 'In stock' : 'In stock', 'Reorder level', 'Suggested to order (to reach reorder level)'], kinds: ['text', 'text', 'text', 'num', 'num', 'num'], rows };
  }, [past, hist.data, drugs, batches, kind]);
  return (
    <>
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-4">
        <Field label="As at (date and time)" hint="Leave empty for right now"><Input type="datetime-local" value={asAt} max={toLocalInput(new Date())} onChange={(e) => setAsAt(e.target.value)} /></Field>
        {asAt && <Button size="sm" onClick={() => setAsAt('')}>Back to now</Button>}
        {past && <p className="text-xs text-muted">A past date is worked out from today's stock and every movement since then (needs a connection).</p>}
      </Card>
      <ReportView title={kind === 'out' ? 'Out-of-stock list' : 'Low-stock list'} subtitle={past ? `Stock as at ${fmtDateTime(iso(asAt))}` : `Stock right now (${fmtDateTime(new Date().toISOString())})`} filename={kind === 'out' ? 'out-of-stock' : 'low-stock'} grid={grid} loading={hist.loading} error={hist.error} />
    </>
  );
}
export const LowStockReport = () => <StockLevelReport kind="low" />;
export const OutOfStockReport = () => <StockLevelReport kind="out" />;
