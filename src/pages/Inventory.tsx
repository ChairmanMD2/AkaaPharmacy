import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import Papa from 'papaparse';
import { readSheet } from 'read-excel-file/browser';
import { Activity, Download, FileSpreadsheet, Layers, Pencil, Plus, RefreshCw, ShieldAlert, Truck, Upload } from 'lucide-react';
import { db } from '../lib/db';
import { errMsg, isNetworkError, supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import { can } from '../lib/permissions';
import { pullCatalog } from '../lib/sync';
import { availableToCentral, availableToCentralForDrug } from '../lib/custody';
import { daysUntil, downloadCSV, fmtDate, money, num, todayISO, uid } from '../lib/format';
import type { Batch, Drug } from '../lib/types';
import { beep, findByBarcode, useBarcodeScanner } from '../lib/scanner';
import { CameraButton } from '../components/CameraScanner';
import { Badge, Button, Card, Drawer, Empty, Field, Input, Modal, PageHeader, SearchInput, Select, Spinner, Table, Td, Textarea } from '../components/ui';
import { useToast } from '../components/toast';
import { useOnline } from '../lib/hooks';
import { COLS, SAMPLE, FIELD_LABELS, buildImportRows, emptyMapping, inferMapping, normaliseCell, type ImportMapping } from '../lib/importRows';
import { runOrQueue, pushOutbox } from '../lib/outbox';

type Filter = 'all' | 'low' | 'out' | 'expiring' | 'expired';

export default function Inventory() {
  const { profile } = useAuth();
  const toast = useToast();
  const online = useOnline();
  const write = can(profile?.role, 'inventory_write', profile?.permission_keys);
  const permissionKeys = profile?.permission_keys;
  const canRestrictedEdit = profile?.role === 'admin' || !!permissionKeys?.includes('items_edit_restricted');
  const canEditProduct = write || canRestrictedEdit;
  const canConsumption = can(profile?.role, 'consumption_rates', profile?.permission_keys);
  const canBasicAdjust = profile?.role === 'admin' || (permissionKeys ? permissionKeys.includes('stock_movement_basic') || permissionKeys.includes('stock_movement_full') : ['pharmacist','inventory_officer'].includes(profile?.role ?? ''));
  const canFullAdjust = profile?.role === 'admin' || (permissionKeys ? permissionKeys.includes('stock_movement_full') : ['pharmacist','inventory_officer'].includes(profile?.role ?? ''));
  const canExpiredWriteoff = profile?.role === 'admin' || (permissionKeys ? permissionKeys.includes('expired_remove') : ['pharmacist','inventory_officer'].includes(profile?.role ?? ''));
  const drugs = useLiveQuery(() => db.drugs.toArray(), []);
  const batches = useLiveQuery(() => db.batches.toArray(), []);
  const custody = useLiveQuery(() => db.custody.toArray(), [], []);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [edit, setEdit] = useState<Partial<Drug> | null>(null);
  const navigate = useNavigate();
  const [batchesOf, setBatchesOf] = useState<Drug | null>(null);
  const [importing, setImporting] = useState(false);
  const [consumptionOpen, setConsumptionOpen] = useState(false);

  const rows = useMemo(() => {
    const t = todayISO();
    return (drugs ?? []).map((d) => {
      const bs = (batches ?? []).filter((b) => b.drug_id === d.id && b.quantity_remaining > 0);
      const available = availableToCentralForDrug(batches ?? [], custody ?? [], d.id);
      const live = bs.filter((b) => b.expiry_date >= t).sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
      const nearest = live[0]?.expiry_date;
      const expiredQty = bs.filter((b) => b.expiry_date < t).reduce((s, b) => s + b.quantity_remaining, 0);
      return { d, available, nearest, expiredQty, expiring: nearest ? daysUntil(nearest) <= 90 : false };
    });
  }, [drugs, batches, custody]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return rows.filter((r) => {
      if (s && !(r.d.name.toLowerCase().includes(s) || r.d.generic_name?.toLowerCase().includes(s) || r.d.barcode === q.trim() || r.d.category?.toLowerCase().includes(s))) return false;
      if (filter === 'low') return r.d.is_active && r.available > 0 && r.available <= r.d.reorder_level;
      if (filter === 'out') return r.d.is_active && r.available < 1;
      if (filter === 'expiring') return r.expiring;
      if (filter === 'expired') return r.expiredQty > 0;
      return true;
    });
  }, [rows, q, filter]);

  // Scanner: finds the product on this screen; an unknown barcode can start a new product with the code filled in.
  useBarcodeScanner((code) => {
    const hit = findByBarcode(drugs ?? [], code);
    if (hit) { beep(true); setFilter('all'); setQ(hit.name); return; }
    beep(false);
    if (write && online) { toast(`Barcode ${code} is new. Fill in the product details.`, 'info'); setEdit({ unit_type: 'Pack', reorder_level: 10, is_active: true, barcode: code }); }
    else toast(`No product with barcode ${code}.`, 'error');
  }, !edit && !batchesOf && !importing);

  if (!drugs || !batches) return <Spinner />;
  const needOnline = () => { if (!online) { toast('This action needs an internet connection.', 'info'); return true; } return false; };

  return (
    <>
      <PageHeader title="Inventory" subtitle={`${num(drugs.length)} products`}
        actions={(write || canConsumption) && <>
          {canConsumption && <Button onClick={() => !needOnline() && setConsumptionOpen(true)} disabled={!online}><Activity size={16} />Consumption rates</Button>}
          {write && <>
            <Button onClick={() => !needOnline() && setImporting(true)}><Upload size={16} />Bulk import</Button>
            <Button onClick={() => navigate('/receiving')}><Truck size={16} />Receive stock</Button>
            <Button variant="primary" onClick={() => !needOnline() && setEdit({ unit_type: 'Pack', reorder_level: 10, is_active: true })}><Plus size={16} />Add product</Button>
          </>}
        </>} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <SearchInput value={q} onChange={setQ} placeholder="Search products or scan a barcode…" className="min-w-52 flex-1" />
          <CameraButton onCode={(c) => { const hit = findByBarcode(drugs ?? [], c); if (hit) setQ(hit.name); else toast(`No product with barcode ${c}.`, 'error'); }} label="Camera" />
          <Select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} className="w-44" aria-label="Filter">
            <option value="all">All products</option><option value="low">Low stock</option><option value="out">Out of stock</option>
            <option value="expiring">Expiring ≤ 90 days</option><option value="expired">Expired stock</option>
          </Select>
        </div>
        {!shown.length ? <Empty title="No products found" hint={drugs.length ? 'Try a different search or filter.' : 'Add products one by one, or use Bulk import with your stock spreadsheet.'} /> : (
          <Table head={['Product', 'Category', 'Price', 'In stock', 'Nearest expiry', 'Status', '']}>
            {shown.slice(0, 300).map(({ d, available, nearest, expiredQty, expiring }) => (
              <tr key={d.id} className="hover:bg-surface2">
                <Td><div className="font-medium">{d.name}{d.requires_prescription && <ShieldAlert size={13} className="ml-1 inline text-warn" aria-label="Prescription" />}</div><div className="text-xs text-muted">{d.generic_name || d.unit_type}{d.barcode ? ` · ${d.barcode}` : ''}</div></Td>
                <Td className="text-muted">{d.category || '—'}</Td>
                <Td className="tnum">{money(d.selling_price)}</Td>
                <Td className="tnum font-medium">{num(available)}</Td>
                <Td className="text-muted">{nearest ? fmtDate(nearest) : '—'}</Td>
                <Td><div className="flex flex-wrap gap-1">
                  {!d.is_active && <Badge>Inactive</Badge>}
                  {d.is_active && available < 1 && <Badge tone="bad">Out</Badge>}
                  {d.is_active && available > 0 && available <= d.reorder_level && <Badge tone="warn">Low</Badge>}
                  {expiring && <Badge tone="warn">Expiring</Badge>}
                  {expiredQty > 0 && <Badge tone="bad">{expiredQty} expired</Badge>}
                </div></Td>
                <Td><div className="flex justify-end gap-1">
                  <Button size="sm" onClick={() => setBatchesOf(d)}><Layers size={14} />Batches</Button>
                  {canEditProduct && <Button size="sm" title={write ? 'Edit product' : 'Edit product details (name and stock quantity are protected)'} onClick={() => !needOnline() && setEdit(d)}><Pencil size={14} /></Button>}
                </div></Td>
              </tr>
            ))}
          </Table>
        )}
        {shown.length > 300 && <p className="border-t border-line p-3 text-center text-xs text-muted">Showing the first 300 of {shown.length}. Refine your search.</p>}
      </Card>
      {edit && <DrugModal drug={edit} allowNameEdit={write} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await pullCatalog(profile?.branch_id ?? null); }} />}
      {batchesOf && <BatchesDrawer drug={batchesOf} canBasicAdjust={canBasicAdjust} canFullAdjust={canFullAdjust} canExpiredWriteoff={canExpiredWriteoff} onClose={() => setBatchesOf(null)} onChanged={() => pullCatalog(profile?.branch_id ?? null)} />}
      {importing && <ImportModal branch={profile?.branch_id ?? null} onClose={() => setImporting(false)} onDone={() => pullCatalog(profile?.branch_id ?? null)} />}
      {consumptionOpen && <ConsumptionRatesModal branchId={profile?.branch_id ?? null} onClose={() => setConsumptionOpen(false)} />}
    </>
  );
}


type ConsumptionRateRow = {
  drug_id: string;
  drug_name: string;
  generic_name: string | null;
  unit_type: string;
  stock_available: number;
  units_sold: number;
  average_daily_consumption: number;
  daily_rate_override: number | null;
  effective_daily_rate: number;
  stock_cover_days: number | null;
  rate_note: string | null;
  rate_updated_at: string | null;
};

function ConsumptionRatesModal({ branchId, onClose }: { branchId: string | null; onClose: () => void }) {
  const toast = useToast();
  const online = useOnline();
  const [days, setDays] = useState('30');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<ConsumptionRateRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string,string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const pageSize = 50;

  const load = useCallback(async () => {
    if (!branchId) {
      setError('Your account has no assigned branch.');
      setLoading(false);
      return;
    }
    if (!online) {
      setError('Connect to the internet to calculate and save consumption rates.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    const { data, error: loadError } = await supabase.rpc('get_consumption_rates', {
      p_branch: branchId,
      p_days: Number(days),
    });
    if (loadError) {
      setError(errMsg(loadError));
      setLoading(false);
      return;
    }
    const result = (data ?? []) as ConsumptionRateRow[];
    setRows(result);
    setDrafts(Object.fromEntries(result.map((row) => [
      row.drug_id,
      row.daily_rate_override == null ? '' : String(Number(row.daily_rate_override)),
    ])));
    setPage(0);
    setLoading(false);
  }, [branchId, days, online]);

  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => !q || [row.drug_name, row.generic_name ?? '', row.unit_type]
      .join(' ').toLowerCase().includes(q));
  }, [rows, query]);
  const pageCount = Math.max(1, Math.ceil(shown.length / pageSize));
  const pageRows = shown.slice(page * pageSize, (page + 1) * pageSize);

  const saveRate = async (row: ConsumptionRateRow) => {
    if (!online) return toast('Connect to the internet before saving a consumption rate.', 'error');
    const raw = (drafts[row.drug_id] ?? '').trim();
    const dailyRate = raw === '' ? null : Number(raw);
    if (dailyRate !== null && (!Number.isFinite(dailyRate) || dailyRate < 0 || dailyRate > 100000000)) {
      return toast('Enter a valid non-negative daily rate, or clear the field to return to the automatic average.', 'error');
    }
    setBusy(row.drug_id);
    const { error: saveError } = await supabase.rpc('set_consumption_rate', {
      p_drug: row.drug_id,
      p_daily_rate: dailyRate,
      p_note: dailyRate === null ? null : 'Manual daily consumption rate set in Inventory',
    });
    setBusy(null);
    if (saveError) return toast(errMsg(saveError), 'error');
    toast(dailyRate === null ? 'Manual rate removed; automatic sales average restored.' : 'Daily consumption rate saved and audited.');
    await load();
  };

  const rateText = (value: number | null | undefined) =>
    value == null ? '—' : Number(value).toFixed(2);
  const currentDraft = (row: ConsumptionRateRow) => drafts[row.drug_id] ?? '';
  const isDirty = (row: ConsumptionRateRow) => {
    const original = row.daily_rate_override == null ? '' : String(Number(row.daily_rate_override));
    return currentDraft(row).trim() !== original;
  };

  return (
    <Modal title="Inventory consumption rates" onClose={onClose} wide footer={<Button onClick={onClose}>Close</Button>}>
      <div className="mb-3 rounded-lg border border-line bg-surface2 p-3 text-sm">
        <p className="font-medium">Observed usage and manual forecast</p>
        <p className="mt-1 text-xs text-muted">The automatic rate is calculated from completed POS item sales in the selected period. A manual rate overrides the calculated average for stock-cover planning only; it does not change stock quantities or sales.</p>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchInput value={query} onChange={(value) => { setQuery(value); setPage(0); }} placeholder="Search product…" className="min-w-44 flex-1" />
        <Select value={days} onChange={(e) => setDays(e.target.value)} className="w-40" aria-label="Sales average period">
          <option value="7">Last 7 days</option>
          <option value="30">Last 30 days</option>
          <option value="90">Last 90 days</option>
        </Select>
        <Button size="sm" onClick={load} disabled={!online || loading}><RefreshCw size={14} />Refresh</Button>
      </div>
      {loading ? <Spinner /> : error ? <ErrorBox message={error} onRetry={load} /> : !pageRows.length ? (
        <Empty title="No matching products" hint="Try another product name or generic name." />
      ) : (
        <>
          <div className="max-h-[58vh] overflow-auto rounded-xl border border-line">
            <Table head={['Product', 'Stock', 'Units sold', 'Average / day', 'Manual / day', 'Effective / day', 'Cover', '']}>
              {pageRows.map((row) => (
                <tr key={row.drug_id}>
                  <Td>
                    <div className="font-medium">{row.drug_name}</div>
                    <div className="text-xs text-muted">{row.generic_name || row.unit_type}</div>
                  </Td>
                  <Td className="tnum">{num(Number(row.stock_available) || 0)}</Td>
                  <Td className="tnum">{num(Number(row.units_sold) || 0)}</Td>
                  <Td className="tnum">{rateText(row.average_daily_consumption)}</Td>
                  <Td>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      inputMode="decimal"
                      aria-label={`Manual daily rate for ${row.drug_name}`}
                      placeholder="Auto"
                      className="w-24"
                      value={currentDraft(row)}
                      onChange={(e) => setDrafts((current) => ({ ...current, [row.drug_id]: e.target.value }))}
                    />
                  </Td>
                  <Td className="tnum font-medium">{rateText(row.effective_daily_rate)}</Td>
                  <Td className="tnum">{row.stock_cover_days == null ? '—' : `${rateText(row.stock_cover_days)} d`}</Td>
                  <Td>
                    <Button size="sm" variant="primary" disabled={!isDirty(row) || !!busy || !online} loading={busy === row.drug_id} onClick={() => void saveRate(row)}>Save</Button>
                  </Td>
                </tr>
              ))}
            </Table>
          </div>
          <div className="mt-3 flex items-center justify-between gap-2 text-xs text-muted">
            <span>Showing {page * pageSize + 1}–{Math.min((page + 1) * pageSize, shown.length)} of {shown.length} products</span>
            <div className="flex items-center gap-2">
              <Button size="sm" disabled={page <= 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>Previous</Button>
              <span>Page {page + 1} / {pageCount}</span>
              <Button size="sm" disabled={page + 1 >= pageCount} onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))}>Next</Button>
            </div>
          </div>
        </>
      )}
      <p className="mt-3 text-xs text-muted">Clear a manual value and save to return that product to its automatically calculated average. Every override or reset is written to the audit trail.</p>
    </Modal>
  );
}


// ───────────── add / edit product ─────────────
function DrugModal({ drug, allowNameEdit, onClose, onSaved }: { drug: Partial<Drug>; allowNameEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    name: drug.name ?? '', generic_name: drug.generic_name ?? '', category: drug.category ?? '', nafdac_number: drug.nafdac_number ?? '',
    barcode: drug.barcode ?? '', unit_type: drug.unit_type ?? 'Pack', selling_price: String(drug.selling_price ?? ''),
    reorder_level: String(drug.reorder_level ?? 10), requires_prescription: !!drug.requires_prescription, is_active: drug.is_active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: any) => setF((x) => ({ ...x, [k]: v }));


  const save = async () => {
    if (!drug.id && !allowNameEdit) return toast('This duty only allows editing an existing item; it cannot add products.', 'error');
    if (!f.name.trim()) return toast('Product name is required.', 'error');
    if (!(Number(f.selling_price) >= 0) || f.selling_price === '') return toast('Enter a selling price.', 'error');
    setBusy(true);
    const body: Record<string, any> = {
      name: f.name.trim(), generic_name: f.generic_name.trim() || null, category: f.category.trim() || null, nafdac_number: f.nafdac_number.trim() || null,
      barcode: f.barcode.trim() || null, unit_type: f.unit_type.trim() || 'Pack', selling_price: Number(f.selling_price),
      reorder_level: Math.max(0, parseInt(f.reorder_level, 10) || 0),
      requires_prescription: f.requires_prescription, is_active: f.is_active,
    };
    const { error } = drug.id ? await supabase.from('drugs').update(body).eq('id', drug.id) : await supabase.from('drugs').insert(body);
    setBusy(false);
    if (error) return toast(error.code === '23505' ? 'A product with this name or barcode already exists.' : errMsg(error), 'error');
    toast(drug.id ? 'Product updated.' : 'Product added.');
    onSaved();
  };

  return (
    <Modal title={drug.id ? (allowNameEdit ? 'Edit product' : 'Edit product details') : 'Add product'} onClose={onClose} wide footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save product</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Product name *" hint={allowNameEdit ? undefined : 'Protected by your assigned duty. Ask an administrator to change the item name.'} className="sm:col-span-2"><Input autoFocus disabled={!allowNameEdit} value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Amoxicillin 500mg Capsules" /></Field>
        <Field label="Generic name"><Input value={f.generic_name} onChange={(e) => set('generic_name', e.target.value)} /></Field>
        <Field label="Category"><Input value={f.category} onChange={(e) => set('category', e.target.value)} placeholder="Antibiotics" /></Field>
        <Field label="NAFDAC number"><Input value={f.nafdac_number} onChange={(e) => set('nafdac_number', e.target.value)} /></Field>
        <Field label="Barcode" hint="Click here and scan the pack."><Input data-scan-ignore value={f.barcode} onChange={(e) => set('barcode', e.target.value)} /></Field>
        <Field label="Unit type"><Input value={f.unit_type} onChange={(e) => set('unit_type', e.target.value)} placeholder="Card / Pack / Bottle" /></Field>
        <Field label="Reorder level"><Input inputMode="numeric" value={f.reorder_level} onChange={(e) => set('reorder_level', e.target.value)} /></Field>
        <Field label="Selling price *"><Input inputMode="decimal" value={f.selling_price} onChange={(e) => set('selling_price', e.target.value)} /></Field>
        <div className="flex flex-col justify-end gap-2 pb-1">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.requires_prescription} onChange={(e) => set('requires_prescription', e.target.checked)} />Prescription required</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.is_active} onChange={(e) => set('is_active', e.target.checked)} />Active (sellable)</label>
        </div>
      </div>
    </Modal>
  );
}

// ───────────── batches ─────────────
function BatchesDrawer({ drug, canBasicAdjust, canFullAdjust, canExpiredWriteoff, onClose, onChanged }: { drug: Drug; canBasicAdjust: boolean; canFullAdjust: boolean; canExpiredWriteoff: boolean; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const custody = useLiveQuery(() => db.custody.toArray(), [], []);
  const list = useLiveQuery(() => db.batches.where('drug_id').equals(drug.id).toArray(), [drug.id], [] as Batch[]);
  const [adj, setAdj] = useState<Batch | null>(null);
  const [delta, setDelta] = useState('');
  const [type, setType] = useState('adjustment');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const sorted = [...list].sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
  const submit = async () => {
    const d = parseInt(delta, 10);
    if (!d) return toast('Enter a non-zero change (use a minus sign to reduce).', 'error');
    setBusy(true);
    const { error } = await supabase.rpc('adjust_stock', { p_batch: adj!.id, p_delta: d, p_type: type, p_reason: reason });
    setBusy(false);
    if (error) return toast(errMsg(error), 'error');
    toast('Stock adjusted.'); setAdj(null); setDelta(''); setReason(''); onChanged();
  };
  return (
    <Drawer title={`${drug.name} · batches`} onClose={onClose}>
      {!sorted.length ? <Empty title="No batches on record" hint="Receive stock to add a batch." /> : (
        <ul className="divide-y divide-line">
          {sorted.map((b) => {
            const days = daysUntil(b.expiry_date);
            return (
              <li key={b.id} className="flex items-center justify-between gap-3 py-3">
                <div><p className="font-medium">Batch {b.batch_number}</p><p className="text-xs text-muted">Expires {fmtDate(b.expiry_date)}{b.quantity_reserved ? ` · ${b.quantity_reserved} reserved` : ''}</p></div>
                <div className="flex items-center gap-2">
                  {days < 0 ? <Badge tone="bad">Expired</Badge> : days <= 90 ? <Badge tone="warn">{days} days</Badge> : null}
                  <span className="w-14 text-right font-semibold tnum">{num(availableToCentral(b, custody ?? []))}</span>
                  {((days < 0 && canExpiredWriteoff) || (days >= 0 && canBasicAdjust)) &&
                    <Button size="sm" onClick={() => { setAdj(b); setType(days < 0 && canExpiredWriteoff ? 'expired_writeoff' : 'adjustment'); setDelta(days < 0 && canExpiredWriteoff ? String(-b.quantity_remaining) : ''); }}>Adjust</Button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {adj && (
        <Modal title={`Adjust batch ${adj.batch_number}`} onClose={() => setAdj(null)} footer={<><Button onClick={() => setAdj(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={submit}>Save adjustment</Button></>}>
          <p className="mb-3 text-sm text-muted">Physical on-hand: {adj.quantity_remaining}; available centrally: {availableToCentral(adj, custody ?? [])}. Assigned and reserved quantities are protected by the server. Every adjustment is recorded in the stock ledger with your name.</p>
          <div className="grid gap-3">
            <Field label="Type"><Select value={type} onChange={(e) => setType(e.target.value)}>
              {(canBasicAdjust || canFullAdjust) && <option value="adjustment">Stock-take correction</option>}
              {canExpiredWriteoff && <option value="expired_writeoff">Expired / damaged write-off</option>}
              {canFullAdjust && <option value="return">Return to stock</option>}
            </Select></Field>
            <Field label="Change in quantity" hint="Negative removes stock, positive adds."><Input value={delta} inputMode="numeric" onChange={(e) => setDelta(e.target.value.replace(/[^\d-]/g, ''))} /></Field>
            <Field label="Reason *"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          </div>
        </Modal>
      )}
    </Drawer>
  );
}

// ───────────── bulk import ─────────────

function ImportModal({ branch, onClose, onDone }: { branch: string | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const {profile}=useAuth();
  const online=useOnline();
  const [table,setTable]=useState<string[][]|null>(null);
  const [sourceName,setSourceName]=useState('');
  const [sourceFormat,setSourceFormat]=useState('');
  const [sourceSize,setSourceSize]=useState(0);
  const [headerRow,setHeaderRow]=useState(true);
  const [mapping,setMapping]=useState<ImportMapping>(emptyMapping());
  const [busy,setBusy]=useState(false);
  const [confirmOpen,setConfirmOpen]=useState(false);
  const [progress,setProgress]=useState(0);
  const [history,setHistory]=useState<any[]>([]);
  const [historyLoading,setHistoryLoading]=useState(false);
  const [result,setResult]=useState<{created:number;updated:number;batches:number;errors:{row:number;message:string}[]}|null>(null);
  const [queuedImport,setQueuedImport]=useState<string|null>(null);
  const fileRef=useRef<HTMLInputElement>(null);

  const loadHistory=async()=>{
    if(!branch)return;
    setHistoryLoading(true);
    const cacheKey='inventory.import.history.'+branch;
    const cached=await db.cache.get(cacheKey);
    if(cached)setHistory(cached.data||[]);
    if(!online){setHistoryLoading(false);return;}
    const {data,error}=await supabase.from('inventory_import_history')
      .select('id,source_file,source_format,status,total_rows,valid_rows,failed_rows,created,updated,batches,created_at')
      .eq('branch_id',branch).order('created_at',{ascending:false}).limit(8);
    if(error){if(!isNetworkError(error))toast(errMsg(error),'error');}
    else{setHistory(data||[]);await db.cache.put({key:cacheKey,data:data||[],at:new Date().toISOString()});}
    setHistoryLoading(false);
  };
  useEffect(()=>{void loadHistory();},[branch,online]);

  const headers=useMemo(()=>{
    if(!table?.length)return [];
    return table[0].map((cell,index)=>headerRow?(normaliseCell(cell)||`Column ${index+1}`):`Column ${index+1}`);
  },[table,headerRow]);
  const rows=useMemo(()=>table&&mapping.name!==null?buildImportRows(table,headerRow,mapping):null,[table,headerRow,mapping]);
  const good=rows?.filter(row=>!row.errors.length)??[];
  const bad=rows?.filter(row=>row.errors.length)??[];
  const mappedCount=COLS.filter(field=>mapping[field]!==null).length;
  const mappedUnused=table&&mapping.name!==null?headers.filter((_,i)=>!Object.values(mapping).includes(i)):[];

  const chooseHeader=(enabled:boolean)=>{
    setHeaderRow(enabled);
    setMapping(enabled&&table?inferMapping(table[0]):emptyMapping());
    setResult(null);setConfirmOpen(false);
  };
  const onFile=async(file:File)=>{
    try{
      if(/\.pdf$/i.test(file.name))return toast('PDF inventory reports are not import sources. Please use the structured TXT, TSV, CSV or Excel data file.','error');
      if(!/\.(csv|tsv|txt|xlsx)$/i.test(file.name))return toast('Choose a .txt, .tsv, .csv or .xlsx inventory file. PDF reports are not supported.','error');
      if(file.size>20*1024*1024)return toast('File is too large (maximum 20 MB).','error');
      let parsed:string[][];
      if(/\.xlsx$/i.test(file.name)){
        const sheet=await readSheet(file);
        parsed=(sheet as unknown[][]).map(row=>row.map(normaliseCell));
      }else{
        const text=await file.text();
        const result=Papa.parse<string[]>(text,{skipEmptyLines:true,delimitersToGuess:/\.tsv$/i.test(file.name)?['\t'] : ['\t',',',';','|']});
        if(result.errors.length)throw new Error(result.errors[0].message);
        parsed=result.data as string[][];
      }
      parsed=parsed.filter(row=>row.some(cell=>normaliseCell(cell)!==''));
      if(parsed.length<1)return toast('The file contains no usable rows.','error');
      setTable(parsed);setSourceName(file.name);setSourceFormat(file.name.split('.').pop()?.toLowerCase()||'txt');setSourceSize(file.size);
      const guessed=inferMapping(parsed[0]);
      const detectedHeader=guessed.name!==null&&Object.values(guessed).filter(x=>x!==null).length>=2;
      setHeaderRow(detectedHeader);
      setMapping(detectedHeader?guessed:emptyMapping());
      setResult(null);setConfirmOpen(false);setProgress(0);
    }catch(error){toast(`Could not read the file: ${errMsg(error)}`,'error');}
  };

  const readImportResult=async(clientId:string)=>{
    const row=await db.meta.get('inventory.import.result.'+clientId);
    if(!row?.value)return false;
    const value=row.value as {created:number;updated:number;batches:number;errors:{row:number;message:string}[]};
    setResult(value);setQueuedImport(null);setConfirmOpen(false);
    await loadHistory();await onDone();
    toast('Queued import synced: '+value.created+' new, '+value.updated+' updated, '+value.errors.length+' row(s) requiring attention.',value.errors.length?'error':'ok');
    return true;
  };

  useEffect(()=>{
    if(!queuedImport||!online)return;
    let active=true;
    (async()=>{
      await pushOutbox();
      if(active)await readImportResult(queuedImport);
    })();
    return()=>{active=false;};
  },[queuedImport,online]);

  const run=async()=>{
    if(!branch)return toast('Your account has no branch assigned.','error');
    if(!profile?.id)return toast('Sign in again before importing inventory.','error');
    if(!rows||!good.length)return toast('Map the item-name column and correct the row errors before importing.','error');
    setBusy(true);setProgress(0);
    const clientId=uid();
    const payload={
      client_id:clientId,user_id:profile.id,branch_id:branch,source_file:sourceName,source_format:sourceFormat,
      file_size_bytes:sourceSize,total_rows:rows.length,
      rows:good.map(row=>({...row.data,additional_fields:row.data.additional_fields?JSON.parse(row.data.additional_fields):{},_row:row.n})),
      validation_errors:bad.map(row=>({row:row.n,message:row.errors.join('; ')})),
    };
    try{
      const saved=await runOrQueue('inventory.import',payload,'Import inventory: '+sourceName);
      if(saved.error)throw new Error(saved.error);
      setConfirmOpen(false);
      if(saved.queued){
        setQueuedImport(clientId);
        toast(online?'Inventory import queued behind earlier changes. It will sync in order.':'Inventory import saved on this device. It will upload in batches when your connection returns.','info');
      }else{
        const found=await readImportResult(clientId);
        if(!found)toast('Inventory import completed. Refresh the import history to verify the server result.','ok');
      }
    }catch(error){toast(errMsg(error),'error');}
    finally{setBusy(false);}
  };

  return <Modal title="Inventory import · TXT / CSV / Excel" wide onClose={onClose}
    footer={<><Button onClick={onClose}>{result?'Close':'Cancel'}</Button>{rows&&!result&&!confirmOpen&&<Button variant="primary" disabled={!good.length||busy} onClick={()=>setConfirmOpen(true)}>Review {good.length.toLocaleString()} valid row(s)</Button>}{confirmOpen&&<><Button onClick={()=>setConfirmOpen(false)} disabled={busy}>Back to preview</Button><Button variant="primary" loading={busy} disabled={!good.length} onClick={()=>void run()}>Confirm import · {good.length.toLocaleString()}</Button></>}</>}>
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <Button onClick={()=>fileRef.current?.click()} disabled={busy}><FileSpreadsheet size={16}/>Choose TXT / CSV / Excel</Button>
      <Button onClick={()=>downloadCSV('stock-import-template.csv',[COLS as unknown as string[],SAMPLE])}><Download size={16}/>Download template</Button>
      <input ref={fileRef} type="file" accept=".txt,.tsv,.csv,.xlsx" hidden onChange={e=>{const file=e.target.files?.[0];if(file)void onFile(file);e.target.value='';}}/>
      {sourceName&&<Badge tone="info">{sourceName} · {(sourceSize/1024).toFixed(1)} KB</Badge>}
    </div>
    <p className="mb-3 text-xs leading-5 text-muted">Structured tab-separated TXT, TSV, CSV and XLSX are accepted. PDF reports are deliberately excluded. Files may be previewed offline and queued locally; they are uploaded in 200-row batches after reconnection. Existing product/batch quantities are absolute counts, so retries do not add stock twice.</p>
    {!online&&<div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">Offline mode: map, validate and queue this inventory file now. Products and batches will change on the server only after the queued import has synced.</div>}
    {queuedImport&&<div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Inventory import is safely queued on this device. It will sync automatically when the server is reachable. Keep this browser's local data intact until the queue clears.</div>}
    {table&&<div className="mb-3 rounded-lg border border-line p-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><b className="text-sm">Column mapping</b><p className="mt-1 text-xs text-muted">Match each source column to the correct inventory field. Unmapped columns are shown below and are not silently interpreted.</p></div><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={headerRow} onChange={e=>chooseHeader(e.target.checked)}/>First row contains headers</label></div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{COLS.map(field=>{
        const current=mapping[field];
        return <label key={field} className="block text-xs font-medium text-muted">{FIELD_LABELS[field]}{field==='name'?' *':''}
          <select value={current??''} onChange={e=>{const next=e.target.value===''?null:Number(e.target.value);setMapping(old=>({...old,[field]:next}));setResult(null);setConfirmOpen(false);}} className="mt-1 w-full rounded-lg border border-line bg-surface px-2.5 py-2 text-sm text-ink">
            <option value="">Not mapped</option>{headers.map((label,index)=><option key={index} value={index} disabled={Object.entries(mapping).some(([other,value])=>other!==field&&value===index)}>{label} (column {index+1})</option>)}
          </select>
        </label>;
      })}</div>
      <p className="mt-2 text-[11px] text-muted">{mappedCount} of {COLS.length} destination fields mapped · {mappedUnused.length} source column(s) currently unmapped</p>
      {mappedUnused.length>0&&<p className="mt-1 break-words text-[11px] text-warn">Additional source columns: {mappedUnused.join(', ')}. Their values are preserved in the product's import metadata, but are not used in POS pricing until a dedicated packaging-price workflow is configured.</p>}
      {mapping.name===null&&<p className="mt-2 rounded bg-warnsoft p-2 text-xs text-warn">Map the source item-name column to continue to row preview.</p>}
    </div>}
    {rows&&<><div className="mb-2 flex flex-wrap gap-2"><Badge tone="ok">{good.length.toLocaleString()} ready</Badge>{bad.length>0&&<Badge tone="bad">{bad.length.toLocaleString()} with errors · skipped</Badge>}<Badge tone="info">{rows.length.toLocaleString()} data rows</Badge></div>
      <div className="max-h-72 overflow-auto rounded-lg border border-line"><Table head={['Row','Name','Batch','Expiry','Qty','Price','Received','Check']}>
        {rows.slice(0,250).map(row=><tr key={row.n} className={row.errors.length?'bg-badsoft':''}><Td>{row.n}</Td><Td>{row.data.name}</Td><Td>{row.data.batch_number}</Td><Td>{row.data.expiry_date}</Td><Td>{row.data.quantity}</Td><Td>{row.data.selling_price}</Td><Td>{row.data.date_received}</Td><Td className={row.errors.length?'text-bad':'text-ok'}>{row.errors.length?row.errors.join('; '):'OK'}</Td></tr>)}
      </Table></div>{rows.length>250&&<p className="mt-1 text-xs text-muted">Showing 250 of {rows.length.toLocaleString()} rows in this preview. Validation covers all rows.</p>}
    </>}
    {confirmOpen&&<div className="mt-3 rounded-lg border border-warn bg-warnsoft p-3"><p className="text-sm font-semibold text-warn">Confirm inventory import</p><p className="mt-1 text-xs leading-5 text-warn">This will update {good.length.toLocaleString()} validated rows in branch inventory. {bad.length.toLocaleString()} invalid rows will be skipped. Batch quantities are set to the supplied physical counts.</p>{busy&&<div className="mt-2 h-2 overflow-hidden rounded-full bg-surface"><div className="h-full bg-brand transition-all" style={{width:`${good.length?progress/good.length*100:0}%`}}/></div>}{busy&&<p className="mt-1 text-xs text-muted">Processed {progress.toLocaleString()} of {good.length.toLocaleString()} valid rows…</p>}</div>}
    {result&&<div className="mt-3 rounded-lg bg-surface2 p-3 text-sm"><p><b>{result.created}</b> products created, <b>{result.updated}</b> updated, <b>{result.batches}</b> batches processed.</p>{result.errors.length>0&&<><p className="mt-2 font-semibold text-bad">{result.errors.length} row(s) require attention</p><ul className="mt-1 max-h-36 list-disc overflow-auto pl-5 text-bad">{result.errors.slice(0,100).map((error,index)=><li key={index}>Row {error.row}: {error.message}</li>)}</ul></>}</div>}
    <div className="mt-4 border-t border-line pt-3"><div className="flex items-center justify-between gap-2"><b className="text-sm">Recent import history</b><Button size="sm" onClick={()=>void loadHistory()} disabled={historyLoading}><RefreshCw size={13}/>Refresh</Button></div>{historyLoading?<p className="mt-2 text-xs text-muted">Loading import history…</p>:history.length?<div className="mt-2 max-h-40 overflow-auto"><Table head={['File','Status','Rows','Created / updated','Date']}>{history.map(item=><tr key={item.id} className="border-t border-line"><Td>{item.source_file}</Td><Td><Badge tone={item.status==='completed'?'ok':item.status==='failed'?'bad':'warn'}>{item.status}</Badge></Td><Td>{item.valid_rows}/{item.total_rows} valid · {item.failed_rows} errors</Td><Td>{item.created}/{item.updated}</Td><Td>{fmtDate(item.created_at)}</Td></tr>)}</Table></div>:<p className="mt-2 text-xs text-muted">No inventory imports recorded for this branch yet.</p>}</div>
  </Modal>;
}
