import { db, getMeta, setMeta } from './db';
import { fetchAll, isNetworkError, errMsg, supabase } from './supabase';
import { isPausedError, refreshPause } from './maintenance';
import type { Batch, Drug, PendingSale, StaffCustodySnapshot } from './types';
import { allocateFEFOWithCustody, availableToStaffForDrug } from './custody';
import { setCurrency, todayISO, uid } from './format';
import { singleFlight } from './singleFlight';
import { isOnline, markOffline, onReconnect } from './connectivity';
import { pushOutbox } from './outbox';
import { applyReceiptToBatches } from './receiptLocal';

const DRUG_COLS =
  'id,name,generic_name,category,nafdac_number,barcode,unit_type,selling_price,requires_prescription,reorder_level,is_active';
const BATCH_COLS = 'id,drug_id,branch_id,batch_number,expiry_date,quantity_remaining,quantity_reserved';

export interface SyncResult { pushed: number; failed: number; offline: boolean; message?: string }

type Listener = () => void;
const listeners = new Set<Listener>();
let state: { syncing: boolean; lastSync: string | null; lastError: string | null } = { syncing: false, lastSync: null, lastError: null };
export const getSyncState = () => state;
export const subscribeSync = (l: Listener) => { listeners.add(l); return () => { listeners.delete(l); }; };
const setState = (p: Partial<typeof state>) => { state = { ...state, ...p }; listeners.forEach((l) => l()); };

/** Download the catalogue + this branch's batches, then re-apply local deductions of sales not yet confirmed by the server. */
export async function pullCatalog(branchId: string | null) {
  const drugs = await fetchAll<Drug>((f, t) => supabase.from('drugs').select(DRUG_COLS).order('name').range(f, t));
  let batches: Batch[] = [];
  let custody: StaffCustodySnapshot[] = [];
  if (branchId) {
    batches = await fetchAll<Batch>((f, t) => supabase.from('drug_batches').select(BATCH_COLS).eq('branch_id', branchId).range(f, t));
    const { data: custodyRows, error: custodyError } = await supabase.rpc('staff_stock_snapshot');
    if (custodyError) throw custodyError;
    custody = (custodyRows ?? []) as StaffCustodySnapshot[];
  }
  const unsynced = await db.pending_sales.where('status').anyOf('pending', 'syncing', 'error').toArray();
  const dec = new Map<string, number>();
  const custodyDec = new Map<string, number>();
  unsynced.forEach((s) => s.alloc.forEach((a) => {
    dec.set(a.batch_id, (dec.get(a.batch_id) ?? 0) + a.qty);
    if ((a.custody_qty ?? 0) > 0) custodyDec.set(a.batch_id, (custodyDec.get(a.batch_id) ?? 0) + (a.custody_qty ?? 0));
  }));
  batches = batches.map((b) => (dec.has(b.id) ? { ...b, quantity_remaining: Math.max(0, b.quantity_remaining - dec.get(b.id)!) } : b));
  custody = custody.map((row) => {
    const used = custodyDec.get(row.batch_id) ?? 0;
    return used ? { ...row, total_held: Math.max(0, row.total_held - used), my_held: Math.max(0, row.my_held - used) } : row;
  });
  // stock receipts entered on this device that have not reached the server yet are still counted
  const waitingReceipts = (await db.outbox.toArray()).filter((o) => o.type === 'receipt.create');
  for (const o of waitingReceipts) batches = applyReceiptToBatches(batches, o.payload.receipt);
  const branches = await fetchAll<any>((f, t) => supabase.from('branches').select('id,code,name').range(f, t));
  const snapshotAt = new Date().toISOString();
  await db.transaction('rw', db.drugs, db.batches, db.branches, db.custody, db.meta, async () => {
    await db.drugs.clear();
    await db.drugs.bulkPut(drugs);
    await db.batches.clear();
    await db.batches.bulkPut(batches);
    await db.branches.clear();
    await db.branches.bulkPut(branches);
    await db.custody.clear();
    if (custody.length) await db.custody.bulkPut(custody);
    await db.meta.put({ key: 'custody_snapshot_at', value: branchId ? snapshotAt : null });
    await db.meta.put({ key: 'catalog_at', value: snapshotAt });
  });
}

export async function pullSettings() {
  const { data } = await supabase.from('app_settings').select('key,value');
  if (!data) return;
  const s: Record<string, any> = {};
  data.forEach((r: any) => (s[r.key] = r.value));
  await setMeta('settings', s);
  if (s.currency_symbol) setCurrency(s.currency_symbol);
}

export async function pushSales(): Promise<{ pushed: number; failed: number; offline: boolean }> {
  const queue = await db.pending_sales.where('status').anyOf('pending', 'syncing').sortBy('created_at');
  let pushed = 0, failed = 0;
  for (const s of queue) {
    await db.pending_sales.update(s.id, { status: 'syncing' });
    const payload = s.credit_sale ? {
      id: s.id, local_ref: s.local_ref, branch_id: s.branch_id, sold_at: s.sold_at,
      backdate_requested: !!s.backdate_requested,
      cashier_name: s.cashier_name, cashier_id: s.cashier_id, receipt_ref: s.receipt_ref ?? null,
      customer_id: s.customer_id, customer_name: s.customer_name ?? null, notes: s.notes ?? null,
      due_date: s.due_date, discount: s.discount,
      services: (s.services ?? []).map((v) => ({ service_id: v.service_id ?? null, description: v.description, quantity: v.quantity, unit_price: v.unit_price, discount: v.discount ?? 0 })),
      items: s.items.map((i) => ({ drug_id: i.drug_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price, discount: i.discount ?? 0 })),
      payments: s.payments.map((p) => ({ method: p.method, amount: p.amount, reference: p.reference ?? null })),
    } : {
      id: s.id,
      local_ref: s.local_ref,
      branch_id: s.branch_id,
      sold_at: s.sold_at,
      backdate_requested: !!s.backdate_requested,
      discount: s.discount,
      receipt_ref: s.receipt_ref ?? null,
      services: (s.services ?? []).map((v) => ({ service_id: v.service_id ?? null, description: v.description, quantity: v.quantity, unit_price: v.unit_price, discount: v.discount ?? 0 })),
      notes: [s.notes, s.customer_name ? `Customer: ${s.customer_name}` : ''].filter(Boolean).join(' | ') || null,
      items: s.items.map((i) => ({ drug_id: i.drug_id, quantity: i.quantity, unit_price: i.unit_price, discount: i.discount ?? 0 })),
      payments: s.payments.map((p) => ({ method: p.method, amount: p.amount, reference: p.reference ?? null })),
    };
    const { data, error } = await supabase.rpc(s.credit_sale ? 'process_credit_sale' : 'process_offline_sale', { p_sale: payload });
    if (error) {
      if (isPausedError(error)) {            // the administrator paused the system: keep the sale safe on this device and try again later
        await db.pending_sales.update(s.id, { status: 'pending' });
        void refreshPause();
        return { pushed, failed, offline: true };
      }
      if (isNetworkError(error)) {
        markOffline();
        await db.pending_sales.update(s.id, { status: 'pending' });
        return { pushed, failed, offline: true };
      }
      await db.pending_sales.update(s.id, { status: 'error', error: errMsg(error), attempts: s.attempts + 1 });
      failed++;
      continue;
    }
    await db.pending_sales.update(s.id, { status: 'synced', receipt_no: data?.receipt_no, needs_review: !!data?.needs_review, error: undefined });
    pushed++;
  }
  // keep a week of synced history locally for reprints
  const cutoff = new Date(Date.now() - 7 * 86400000).toISOString();
  await db.pending_sales.where('status').equals('synced').filter((s) => s.created_at < cutoff).delete();
  return { pushed, failed, offline: false };
}

let retryTimer: ReturnType<typeof setTimeout> | null = null;

let currentBranch: string | null = null;
export const setSyncBranch = (b: string | null) => { currentBranch = b; };
// the moment the connection comes back, upload everything that was waiting
onReconnect(() => { void syncAll(currentBranch); });

async function syncOnce(branchId: string | null): Promise<SyncResult> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return { pushed: 0, failed: 0, offline: true };
  setState({ syncing: true });
  let result: SyncResult;
  try {
    const r = await pushSales();
    if (!r.offline) {
      const o = await pushOutbox();
      r.pushed += o.sent; r.failed += o.failed;
      if (o.offline) { r.offline = true; }
    }
    if (!r.offline) {
      await pullCatalog(branchId);
      await pullSettings();
      setState({ lastSync: new Date().toISOString(), lastError: null });
    }
    result = r;
  } catch (e) {
    const offline = isNetworkError(e);
    if (offline) markOffline();
    setState({ lastError: offline ? null : errMsg(e) });
    result = { pushed: 0, failed: 0, offline, message: errMsg(e) };
  } finally {
    setState({ syncing: false });
  }
  // The browser says we're online but the request failed (connection still settling): try again shortly.
  if (result.offline && !retryTimer) {
    retryTimer = setTimeout(() => { retryTimer = null; if (isOnline()) void syncAll(branchId); }, 10000);
  }
  return result;
}

/** One sync cycle: push queued sales, then refresh stock/prices. Concurrent calls share one run. */
export const syncAll = singleFlight(syncOnce);

export async function retrySale(id: string) {
  await db.pending_sales.update(id, { status: 'pending', error: undefined });
}

// ───── local selling helpers ─────
export function availableFromBatches(batches: Batch[], drugId: string): number {
  const t = todayISO();
  return batches
    .filter((b) => b.drug_id === drugId && b.expiry_date >= t)
    .reduce((s, b) => s + Math.max(0, b.quantity_remaining - b.quantity_reserved), 0);
}

/** Earliest-expiry-first allocation against local batches. */
export function allocateFEFO(batches: Batch[], drugId: string, qty: number): { batch_id: string; qty: number }[] {
  const t = todayISO();
  const list = batches
    .filter((b) => b.drug_id === drugId && b.expiry_date >= t && b.quantity_remaining - b.quantity_reserved > 0)
    .sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
  const out: { batch_id: string; qty: number }[] = [];
  let need = qty;
  for (const b of list) {
    if (need <= 0) break;
    const take = Math.min(need, b.quantity_remaining - b.quantity_reserved);
    out.push({ batch_id: b.id, qty: take });
    need -= take;
  }
  return out;
}

async function nextLocalRef(): Promise<string> {
  let dev = await getMeta<string>('device_code');
  if (!dev) { dev = uid().slice(0, 3).toUpperCase(); await setMeta('device_code', dev); }
  return db.transaction('rw', db.meta, async () => {
    const n = ((await getMeta<number>('local_counter')) ?? 0) + 1;
    await setMeta('local_counter', n);
    const d = new Date();
    const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return `${dev}-${ymd}-${String(n).padStart(4, '0')}`;
  });
}

export interface NewSaleInput {
  branch_id: string;
  cashier_name: string;
  cashier_id?: string;
  receipt_ref?: string;
  customer_name?: string;
  notes?: string;
  items: PendingSale['items'];
  services?: PendingSale['services'];
  /** Invoice-level discount in naira (per-line discounts travel inside items / services). */
  discount: number;
  payments: PendingSale['payments'];
  /** Backdating is online-only and requires the dedicated server-checked duty. */
  sold_at?: string;
  backdate_requested?: boolean;
}

/** Writes the sale and deducts local stock atomically. Works fully offline. */
export async function saveSaleLocal(input: NewSaleInput): Promise<PendingSale> {
  const local_ref = await nextLocalRef();
  if (!input.cashier_id) throw new Error('The signed-in staff identity is required to use staff stock custody.');
  return db.transaction('rw', db.batches, db.custody, db.pending_sales, db.meta, async () => {
    const snapshot = await db.meta.get('custody_snapshot_at');
    if (!snapshot?.value) {
      throw new Error('Stock custody has not been synchronised on this device yet. Connect and sync before making an offline sale.');
    }
    const batches = await db.batches.toArray();
    const custody = await db.custody.toArray();
    const alloc: PendingSale['alloc'] = [];

    for (const item of input.items) {
      const lines = allocateFEFOWithCustody(batches, custody, item.drug_id, item.quantity);
      const obtained = lines.reduce((sum, line) => sum + line.qty, 0);
      if (obtained < item.quantity) {
        const available = availableToStaffForDrug(batches, custody, item.drug_id);
        throw new Error(`Not enough sellable stock for ${item.name} (have ${available}).`);
      }
      for (const line of lines) {
        const batch = batches.find((entry) => entry.id === line.batch_id);
        if (!batch) throw new Error('A selected stock batch is no longer available on this device.');
        batch.quantity_remaining -= line.qty;
        alloc.push({ batch_id: line.batch_id, qty: line.qty, custody_qty: line.custody_qty });
      }
    }

    await db.batches.bulkPut(batches);
    await db.custody.bulkPut(custody);

    const services = input.services ?? [];
    const createdAt = new Date().toISOString();
    const gross = input.items.reduce((s, i) => s + i.quantity * i.unit_price, 0) + services.reduce((s, v) => s + v.quantity * v.unit_price, 0);
    const lineDisc = input.items.reduce((s, i) => s + (i.discount ?? 0), 0) + services.reduce((s, v) => s + (v.discount ?? 0), 0);
    const discount = Math.min(Math.max(input.discount, 0), Math.max(0, gross - lineDisc));
    const sale: PendingSale = {
      id: uid(),
      local_ref,
      branch_id: input.branch_id,
      sold_at: input.sold_at ?? createdAt,
      created_at: createdAt,
      backdate_requested: !!input.backdate_requested,
      cashier_name: input.cashier_name,
      cashier_id: input.cashier_id,
      receipt_ref: input.receipt_ref,
      customer_name: input.customer_name,
      notes: input.notes,
      items: input.items,
      services,
      line_discount: lineDisc,
      discount,
      subtotal: gross,
      total: gross - lineDisc - discount,
      payments: input.payments,
      alloc,
      status: 'pending',
      attempts: 0,
    };
    await db.pending_sales.add(sale);
    return sale;
  });
}
