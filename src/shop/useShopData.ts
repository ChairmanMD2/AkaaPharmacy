import { useCallback, useEffect, useRef, useState } from 'react';
import { db, type CustomerDraft } from '../lib/db';
import { pushOutbox, runOrQueue } from '../lib/outbox';
import { markOffline } from '../lib/connectivity';
import { supabase, errMsg, isNetworkError } from '../lib/supabase';
import type { CustomerAddress, CustomerRefund, Order, PaymentInfo, Product, ShopConfig } from './types';

type Profile = { id: string; role: string; full_name?: string | null; phone?: string | null; email?: string | null } | null | undefined;

const now = () => new Date().toISOString();
const savedKey = (id: string) => 'akaa_shop_saved_' + id;

async function cached<T>(key: string): Promise<{ data: T; at: string } | null> {
  const row = await db.cache.get(key);
  return row ? { data: row.data as T, at: row.at } : null;
}

/**
 * Everything the customer storefront reads or writes against the server, with an offline copy of each list.
 * Reads fall back to the last saved copy; writes that can wait go through the outbox / order drafts.
 */
export function useShopData(profile: Profile, online: boolean, notify: (m: string) => void, refreshProfile: () => Promise<unknown>) {
  const uid = profile?.id;
  const isStaff = !!profile && profile.role !== 'customer';
  const [catalog, setCatalog] = useState<Product[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [config, setConfig] = useState<ShopConfig>({ delivery_fee: null, pickup_enabled: true });
  const [paymentInfo, setPaymentInfo] = useState<PaymentInfo | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const [ordersCachedAt, setOrdersCachedAt] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<CustomerDraft[]>([]);
  const [addresses, setAddresses] = useState<CustomerAddress[]>([]);
  const [savedIds, setSavedIds] = useState<string[]>([]);
  const [refunds, setRefunds] = useState<CustomerRefund[]>([]);
  const [refundsLoading, setRefundsLoading] = useState(false);
  const [refundsError, setRefundsError] = useState('');
  const [refundsCachedAt, setRefundsCachedAt] = useState<string | null>(null);
  const [queuedPaymentIds, setQueuedPaymentIds] = useState<string[]>([]);
  const [syncing, setSyncing] = useState(false);
  const syncLock = useRef(false);
  const flushLock = useRef(false);

  const loadCatalog = useCallback(async () => {
    if (!uid) return;
    const c = await cached<any[]>('customer.catalog');
    if (c?.data) {
      setCatalog(c.data.map((p) => { const { available, ...rest } = p; return { ...rest, in_stock: typeof p.in_stock === 'boolean' ? p.in_stock : Number(available) > 0 }; }));
      setCatalogLoading(false);
    }
    if (!online) { setCatalogLoading(false); return; }
    const { data, error } = await supabase.rpc('customer_public_catalog');
    if (!error && data) { setCatalog(data as Product[]); await db.cache.put({ key: 'customer.catalog', data, at: now() }); }
    else if (isNetworkError(error)) markOffline();
    setCatalogLoading(false);
  }, [uid, online]);

  const loadConfig = useCallback(async () => {
    if (!uid) return;
    const key = 'customer.config.' + uid;
    const c = await cached<ShopConfig>(key);
    if (c) setConfig(c.data);
    if (!online) return;
    const { data, error } = await supabase.rpc('customer_shop_config');
    if (!error && data) { setConfig(data as ShopConfig); await db.cache.put({ key, data, at: now() }); }
    // Older servers do not have this function yet: the fee stays "confirmed by the pharmacy".
  }, [uid, online]);

  const loadPaymentInfo = useCallback(async () => {
    if (!uid) return;
    const key = 'customer.payment.info.' + uid;
    const c = await cached<PaymentInfo>(key);
    if (c) setPaymentInfo(c.data);
    if (!online) return;
    const { data, error } = await supabase.rpc('customer_payment_info');
    if (!error && data) { setPaymentInfo(data as PaymentInfo); await db.cache.put({ key, data, at: now() }); }
    else if (isNetworkError(error)) markOffline();
  }, [uid, online]);

  const refreshOrders = useCallback(async () => {
    if (!uid) return;
    const key = 'customer.orders.' + uid;
    if (!online) {
      const c = await cached<Order[]>(key);
      if (c) { setOrders(c.data || []); setOrdersCachedAt(c.at); }
      setOrdersLoaded(true);
      return;
    }
    const { data, error } = await supabase.rpc('customer_my_orders');
    if (!error) {
      const rows = (Array.isArray(data) ? data : []) as unknown as Order[];
      setOrders(rows); setOrdersCachedAt(null);
      await db.cache.put({ key, data: rows, at: now() });
    } else if (isNetworkError(error)) markOffline();
    setOrdersLoaded(true);
  }, [uid, online]);

  const refreshDrafts = useCallback(async () => {
    if (uid) setDrafts(await db.customer_orders.where('user_id').equals(uid).toArray());
  }, [uid]);

  const refreshAddresses = useCallback(async () => {
    if (!uid) return;
    const key = 'customer.addresses.' + uid;
    const c = await cached<CustomerAddress[]>(key);
    if (c) setAddresses(c.data || []);
    if (!online) return;
    const { data, error } = await supabase.from('customer_addresses')
      .select('id,label,recipient_name,phone,address,city,delivery_notes,is_default').eq('user_id', uid)
      .order('is_default', { ascending: false }).order('updated_at', { ascending: false });
    if (error) { if (isNetworkError(error)) markOffline(); return; }
    let rows = (data || []) as CustomerAddress[];
    const queued = await db.outbox.toArray();
    queued.filter((op) => op.payload?.user_id === uid).sort((a, b) => a.created_at.localeCompare(b.created_at)).forEach((op) => {
      if (op.type === 'customer.address.save' && op.payload?.row) rows = [...rows.filter((a) => a.id !== op.payload.row.id), op.payload.row as CustomerAddress];
      if (op.type === 'customer.address.delete') rows = rows.filter((a) => a.id !== op.payload.id);
    });
    setAddresses(rows); await db.cache.put({ key, data: rows, at: now() });
  }, [uid, online]);

  const refreshSaved = useCallback(async () => {
    if (!uid) return;
    const local = () => { try { return JSON.parse(localStorage.getItem(savedKey(uid)) || '[]') as string[]; } catch { return []; } };
    if (!online) { setSavedIds(local()); return; }
    const { data, error } = await supabase.from('customer_saved_items').select('drug_id').eq('user_id', uid);
    if (error) { if (isNetworkError(error)) markOffline(); setSavedIds(local()); return; }
    let ids = (data || []).map((x: any) => x.drug_id as string);
    const queued = await db.outbox.toArray();
    queued.filter((op) => op.type === 'customer.wishlist' && op.payload?.user_id === uid).sort((a, b) => a.created_at.localeCompare(b.created_at)).forEach((op) => {
      ids = op.payload.action === 'save' ? [...new Set([...ids, op.payload.drug_id])] : ids.filter((id) => id !== op.payload.drug_id);
    });
    setSavedIds(ids);
    try { localStorage.setItem(savedKey(uid), JSON.stringify(ids)); } catch { /* ignore */ }
  }, [uid, online]);

  const refreshRefunds = useCallback(async () => {
    if (!uid) return;
    const key = 'customer.refunds.' + uid;
    if (!online) {
      const c = await cached<CustomerRefund[]>(key);
      if (c) { setRefunds(c.data || []); setRefundsCachedAt(c.at); setRefundsError('Showing the last saved refund history. It may be out of date until you reconnect.'); }
      else setRefundsError('Refund history has not been saved on this device yet. Connect once to load it.');
      return;
    }
    setRefundsLoading(true); setRefundsError('');
    const { data, error } = await supabase.rpc('customer_my_refunds');
    if (error) { setRefundsError(errMsg(error)); if (isNetworkError(error)) markOffline(); }
    else { const rows = (Array.isArray(data) ? data : []) as CustomerRefund[]; setRefunds(rows); setRefundsCachedAt(null); await db.cache.put({ key, data: rows, at: now() }); }
    setRefundsLoading(false);
  }, [uid, online]);

  const toggleSaved = useCallback(async (id: string) => {
    if (!uid) return;
    const exists = savedIds.includes(id);
    const next = exists ? savedIds.filter((x) => x !== id) : [...savedIds, id];
    const store = (v: string[]) => { try { localStorage.setItem(savedKey(uid), JSON.stringify(v)); } catch { /* ignore */ } };
    setSavedIds(next); store(next);
    const r = await runOrQueue('customer.wishlist', { user_id: uid, drug_id: id, action: exists ? 'remove' : 'save' }, exists ? 'Remove saved medicine' : 'Save medicine');
    if (r.error) { setSavedIds(savedIds); store(savedIds); notify(r.error); }
    else if (r.queued) notify('Saved on this device. It will sync when you are back online.');
  }, [uid, savedIds, notify]);

  const saveAddress = useCallback(async (row: Omit<CustomerAddress, 'id' | 'user_id' | 'is_default'>) => {
    if (!uid) return false;
    const dup = addresses.some((a) => a.address.trim().toLowerCase() === row.address.trim().toLowerCase() && a.phone.trim() === row.phone.trim());
    if (dup) return true;
    const full: CustomerAddress = { ...row, id: crypto.randomUUID(), user_id: uid, is_default: addresses.length === 0 };
    const r = await runOrQueue('customer.address.save', { row: full, user_id: uid }, 'Save delivery address');
    if (r.error) { notify(r.error); return false; }
    const next = [...addresses, full]; setAddresses(next);
    await db.cache.put({ key: 'customer.addresses.' + uid, data: next, at: now() });
    return true;
  }, [uid, addresses, notify]);

  const deleteAddress = useCallback(async (id: string) => {
    if (!uid) return;
    const r = await runOrQueue('customer.address.delete', { id, user_id: uid }, 'Remove delivery address');
    if (r.error) return notify(r.error);
    const next = addresses.filter((a) => a.id !== id); setAddresses(next);
    await db.cache.put({ key: 'customer.addresses.' + uid, data: next, at: now() });
    notify(r.queued ? 'Removal saved on this device and will sync later.' : 'Address removed.');
  }, [uid, addresses, notify]);

  /** Send every order that was saved on this device. Safe to call repeatedly: ids are idempotent on the server. */
  const syncDrafts = useCallback(async () => {
    if (!uid || !online || syncLock.current) return;
    syncLock.current = true; setSyncing(true);
    try {
      const waiting = (await db.customer_orders.where('user_id').equals(uid).toArray()).filter((x) => x.status === 'queued' || x.status === 'syncing');
      for (const draft of waiting) {
        try {
          await db.customer_orders.update(draft.id, { status: 'syncing', error: undefined });
          const order: Record<string, unknown> = {
            client_order_id: draft.id, fulfilment: draft.payload.fulfilment || 'delivery', payment_mode: 'prepaid',
            customer_phone: draft.payload.customer_phone, delivery_address: draft.payload.delivery_address,
            delivery_notes: draft.payload.delivery_notes, items: draft.payload.items,
          };
          if (isStaff) order.customer_name = profile?.full_name;
          const { data: orderId, error } = await supabase.rpc(isStaff ? 'create_customer_test_order' : 'create_order', { p_order: order });
          if (error) throw error;
          if (draft.report) {
            const ext = draft.reportType === 'application/pdf' ? 'pdf' : draft.reportType === 'image/png' ? 'png' : draft.reportType === 'image/webp' ? 'webp' : 'jpg';
            const path = `${uid}/${orderId}/${draft.id}.${ext}`;
            const up = await supabase.storage.from('prescriptions').upload(path, draft.report, { contentType: draft.reportType || 'application/octet-stream', upsert: true });
            if (up.error) throw up.error;
            const { error: rxError } = await supabase.rpc('add_prescription', { p_order: orderId, p_file_path: path, p_prescriber: draft.prescriber || null, p_note: draft.reportNote || null, p_client_id: draft.id });
            if (rxError) throw rxError;
          }
          await db.customer_orders.update(draft.id, { status: 'submitted', order_id: orderId as string, error: undefined });
          notify('Your order has reached AKAA PHARMACY.');
        } catch (e: any) {
          if (isNetworkError(e)) { await db.customer_orders.update(draft.id, { status: 'queued', error: undefined }); markOffline(); notify('Connection lost. Your order is safe on this device and will be sent automatically.'); break; }
          await db.customer_orders.update(draft.id, { status: 'error', error: errMsg(e) });
        }
      }
    } finally {
      syncLock.current = false; setSyncing(false);
      await refreshDrafts(); await refreshOrders();
    }
  }, [uid, online, isStaff, profile?.full_name, notify, refreshDrafts, refreshOrders]);

  const flush = useCallback(async () => {
    if (!uid || !online || flushLock.current) return;
    flushLock.current = true;
    try {
      await pushOutbox();
      await syncDrafts();
      await Promise.all([refreshSaved(), refreshAddresses(), refreshRefunds(), refreshOrders(), refreshDrafts()]);
      const queued = await db.outbox.toArray();
      if (!queued.some((op) => op.type === 'customer.profile' && op.payload?.user_id === uid)) {
        const k = 'customer-profile-' + uid;
        if (await db.meta.get(k)) { await db.meta.delete(k); await refreshProfile(); }
      }
    } finally { flushLock.current = false; }
  }, [uid, online, syncDrafts, refreshSaved, refreshAddresses, refreshRefunds, refreshOrders, refreshDrafts, refreshProfile]);

  // First load per customer.
  useEffect(() => {
    if (!uid) return;
    void loadCatalog(); void loadConfig(); void loadPaymentInfo(); void refreshOrders(); void refreshDrafts();
    void refreshAddresses(); void refreshRefunds(); void refreshSaved();
  }, [uid, loadCatalog, loadConfig, loadPaymentInfo, refreshOrders, refreshDrafts, refreshAddresses, refreshRefunds, refreshSaved]);

  // Back online: push anything saved offline.
  useEffect(() => { if (online) void flush(); }, [online, uid, flush]);

  // Which orders have a bank-transfer reference waiting to sync.
  useEffect(() => {
    if (!uid) return;
    const read = async () => setQueuedPaymentIds((await db.outbox.toArray()).filter((op) => op.type === 'customer.payment.submit' && op.payload?.user_id === uid).map((op) => op.payload.order_id));
    void read();
    const id = window.setInterval(() => void read(), 2500);
    return () => window.clearInterval(id);
  }, [uid]);

  // Live updates: the server only sends rows this customer is allowed to see.
  useEffect(() => {
    if (!uid) return;
    const ch = supabase.channel('customer-orders-' + uid)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => { void refreshOrders(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'delivery_jobs' }, () => { void refreshOrders(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'order_events' }, () => { void refreshOrders(); })
      .subscribe();
    return () => { void supabase.removeChannel(ch); };
  }, [uid, refreshOrders]);

  // While a rider is on the way, poll for the latest position as well.
  const riderMoving = orders.some((o) => o.delivery_jobs?.some((j) => ['picked_up', 'in_transit'].includes(j.status)));
  useEffect(() => {
    if (!riderMoving || !online) return;
    const id = window.setInterval(() => { if (document.visibilityState === 'visible') void refreshOrders(); }, 10000);
    return () => window.clearInterval(id);
  }, [riderMoving, online, refreshOrders]);

  return {
    catalog, catalogLoading, config, paymentInfo, orders, ordersLoaded, ordersCachedAt, drafts, addresses, savedIds, refunds,
    refundsLoading, refundsError, refundsCachedAt, queuedPaymentIds, setQueuedPaymentIds, syncing,
    loadCatalog, refreshOrders, refreshDrafts, refreshRefunds, refreshAddresses, syncDrafts, toggleSaved, saveAddress, deleteAddress,
  };
}
