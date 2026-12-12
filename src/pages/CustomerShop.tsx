import { useCallback, useEffect, useRef, useState } from 'react';
import { Cloud, CloudOff, MessageCircle, PackageCheck, ShieldCheck, ShoppingBag, ShoppingCart, UserRound } from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { ExitPrompt } from '../components/ExitPrompt';
import { installExitGuard, isInstalledApp, leaveApp } from '../lib/backstack';
import { useAuth } from '../lib/auth';
import { useOnline } from '../lib/hooks';
import { db, type CustomerDraft } from '../lib/db';
import { runOrQueue } from '../lib/outbox';
import { supabase, errMsg } from '../lib/supabase';
import { AkaaBrand, ShopManifest } from '../shop/Brand';
import { CustomerLogin } from '../shop/Login';
import { Catalog } from '../shop/Catalog';
import { Checkout, type CheckoutSubmit } from '../shop/Checkout';
import { Orders } from '../shop/OrderList';
import { Account } from '../shop/Account';
import { Help } from '../shop/Help';
import { useCart } from '../shop/useCart';
import { useShopData } from '../shop/useShopData';
import { fmt } from '../shop/format';
import { PHARMACY } from '../shop/contact';
import { NotificationBell } from '../components/NotificationBell';
import { useNotifications } from '../lib/notifications';
import { openPayWindow, payOrderInApp } from '../shop/paystackFlow';
import type { Order, PayMethod, ShopTab } from '../shop/types';
import { IosInstallHint } from '../components/IosInstallHint';

const STAFF_SHOP_ROLES = ['admin', 'pharmacist', 'cashier', 'inventory_officer', 'courier', 'rider'];
const tabFromHash = (): ShopTab => {
  const v = window.location.hash.slice(1);
  return v === 'cart' || v === 'checkout' ? 'cart' : v === 'orders' || v === 'account' || v === 'help' ? v : 'shop';
};

export default function CustomerShop() {
  const { session, profile, loading, signOut, refreshProfile } = useAuth();
  const online = useOnline();
  const [tab, setTab] = useState<ShopTab>(tabFromHash);
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<any>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const [exitAsk, setExitAsk] = useState(false);
  const [hideStaffNote, setHideStaffNote] = useState(false);
  const guard = useRef<ReturnType<typeof installExitGuard> | null>(null);

  const notify = useCallback((m: string) => {
    setToast(m); window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 4200);
  }, []);
  const staff = !!profile?.is_active && STAFF_SHOP_ROLES.includes(profile.role);
  const data = useShopData(profile, online, notify, refreshProfile);
  const cart = useCart(profile?.id, data.catalog);
  const alerts = useNotifications(profile?.id, (n) => { notify(n.title + (n.body ? ' — ' + n.body : '')); void data.refreshOrders(); });

  const go = useCallback((next: ShopTab, replace = false) => {
    const url = window.location.pathname + window.location.search + '#' + next;
    window.history[replace ? 'replaceState' : 'pushState']({ akaShopTab: next }, '', url);
    setTab(next); window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);
  const back = useCallback(() => {
    if (window.history.state?.akaShopTab && window.history.state.akaShopTab !== 'shop') window.history.back(); else go('shop', true);
  }, [go]);
  useEffect(() => { const h = () => setTab(tabFromHash()); window.addEventListener('popstate', h); return () => window.removeEventListener('popstate', h); }, []);
  // Installed app: ask before the last Back press would close it; otherwise Back goes one step at a time.
  useEffect(() => {
    if (!isInstalledApp() && !Capacitor.isNativePlatform()) return;
    const g = installExitGuard({
      atRoot: () => tabFromHash() === 'shop',
      goHome: () => { window.history.replaceState({ akaShopTab: 'shop' }, '', window.location.pathname + window.location.search + '#shop'); setTab('shop'); },
      onExitAttempt: () => setExitAsk(true),
    });
    guard.current = g;
    return () => { g.dispose(); guard.current = null; };
  }, []);
  useEffect(() => {
    const h = (e: Event) => { e.preventDefault(); setInstallPrompt(e); };
    window.addEventListener('beforeinstallprompt', h); return () => window.removeEventListener('beforeinstallprompt', h);
  }, []);

  // Coming back from Paystack: confirm the payment on the server, never trust the redirect.
  const { refreshOrders } = data;
  useEffect(() => {
    const ref = new URLSearchParams(window.location.search).get('reference');
    if (!ref || !session || !online) return;
    let alive = true;
    void (async () => {
      setBusy(true);
      const { data: res, error } = await supabase.functions.invoke('paystack-verify', { body: { reference: ref } });
      if (!alive) return;
      setBusy(false);
      notify(error ? 'We are still confirming your payment. Check My orders in a moment.' : res?.status === 'success' ? 'Payment confirmed.' : res?.message || 'Payment is not confirmed yet.');
      window.history.replaceState({}, '', '/shop#orders'); setTab('orders');
      await refreshOrders();
    })();
    return () => { alive = false; };
  }, [session, online, refreshOrders, notify]);

  /** Pay one order with Paystack inside the app, then refresh so the order moves on by itself. */
  const payWithPaystack = async (orderId: string, amount: number, popup: Window | null) => {
    const r = await payOrderInApp({ orderId, amount, email: profile?.email || undefined, popup });
    if (r.status === 'redirected') return;
    if (r.status === 'success') notify('Payment received. The pharmacy has been told and is preparing your order.');
    else notify(r.message || 'Payment was not completed.');
    await data.refreshOrders();
  };

  const submitOrder = async (v: CheckoutSubmit) => {
    if (!profile?.id || !cart.lines.length) return;
    // The payment window must be opened straight from the tap, before anything is awaited.
    const popup = v.payNow === 'paystack' ? openPayWindow() : null;
    const closePopup = () => { try { popup?.close(); } catch { /* ignore */ } };
    setBusy(true);
    try {
      const id = crypto.randomUUID();
      const total = cart.subtotal + (v.fulfilment === 'delivery' ? (data.config.delivery_fee ?? 0) : 0);
      const draft: CustomerDraft = {
        id, user_id: profile.id, created_at: new Date().toISOString(), status: 'queued',
        payload: { fulfilment: v.fulfilment, customer_phone: v.phone, delivery_address: v.address, delivery_notes: v.notes, items: cart.lines.map((l) => ({ drug_id: l.product.id, quantity: l.qty })) },
        report: v.report || undefined, reportType: v.report?.type, reportName: v.report?.name, prescriber: v.prescriber,
      };
      await db.customer_orders.add(draft);
      if (v.saveAddress) await data.saveAddress({ label: v.saveAddress.label, recipient_name: profile.full_name || 'Customer', phone: v.phone, address: v.address, delivery_notes: v.notes || null });
      cart.clear(); go('orders', true); await data.refreshDrafts();
      if (!online) { closePopup(); notify('Saved. Your order will be sent automatically when you are back online.'); return; }
      await data.syncDrafts();
      if (v.payNow !== 'paystack') { closePopup(); return; }
      const saved = await db.customer_orders.get(id);
      if (!saved?.order_id) { closePopup(); notify(saved?.error || 'Your order could not be sent. Try again from My orders.'); return; }
      const { error } = await supabase.rpc('customer_start_instant_checkout', { p_order: saved.order_id });
      if (error) { closePopup(); notify(errMsg(error) + ' Your order was sent to the pharmacy and will be reviewed as usual.'); await data.refreshOrders(); return; }
      await data.refreshOrders();
      await payWithPaystack(saved.order_id, total, popup);
    } finally { setBusy(false); }
  };

  const payOrder = async (o: Order, method: PayMethod, reference: string) => {
    if (!profile?.id) return;
    if (method === 'paystack' && !online) return notify('Connect to the internet to pay with Paystack.');
    const popup = method === 'paystack' ? openPayWindow() : null;   // must be opened straight from the tap
    setBusy(true);
    try {
      if (method === 'bank_transfer' && !online) {
        const dupe = (await db.outbox.toArray()).some((op) => op.type === 'customer.payment.submit' && op.payload?.user_id === profile.id && op.payload?.order_id === o.id);
        if (dupe) return notify('This transfer reference is already waiting to be sent.');
        const r = await runOrQueue('customer.payment.submit', { user_id: profile.id, order_id: o.id, method: 'bank_transfer', reference }, 'Send transfer reference for order ' + o.order_no);
        if (r.error) throw new Error(r.error);
        data.setQueuedPaymentIds((ids) => [...new Set([...ids, o.id])]);
        return notify('Saved. It will be sent when you are online. The order is not paid yet.');
      }
      if (!online) return notify('Reconnect to send your payment details.');
      if (method === 'paystack') { await payWithPaystack(o.id, Number(o.total), popup); return; }
      const { error } = await supabase.rpc('customer_submit_payment', { p_order: o.id, p_method: method, p_reference: reference || null });
      if (error) throw error;
      notify('Sent. The pharmacy will check your transfer and confirm your payment.');
      await refreshOrders();
    } catch (e: any) { notify(errMsg(e)); } finally { setBusy(false); }
  };

  const cancelOrder = async (o: Order) => {
    if (!window.confirm(`Cancel order ${o.order_no}? This cannot be undone.`)) return;
    setBusy(true);
    try {
      const { error } = await supabase.rpc('customer_cancel_order', { p_order: o.id, p_reason: 'Cancelled by customer' });
      if (error) throw error;
      notify('Order cancelled.'); await refreshOrders();
    } catch (e: any) { notify(errMsg(e)); } finally { setBusy(false); }
  };

  const editItems = async (o: Order, items: { drug_id: string; quantity: number }[]) => {
    if (!online) { notify('Connect to the internet to change your order.'); return false; }
    setBusy(true);
    try {
      const { data: res, error } = await supabase.rpc('customer_update_order_items', { p_order: o.id, p_items: items });
      if (error) throw error;
      notify(`Order updated. New total ${fmt(Number((res as any)?.total ?? o.total))}.`);
      await refreshOrders();
      return true;
    } catch (e: any) { notify(errMsg(e)); return false; } finally { setBusy(false); }
  };

  const reorder = (o: Order) => {
    let added = 0, skipped = 0;
    for (const it of o.order_items || []) {
      const p = it.drug_id ? data.catalog.find((x) => x.id === it.drug_id) : undefined;
      if (p?.in_stock) { cart.add(p.id, it.quantity); added++; } else skipped++;
    }
    notify(added ? `${added} item${added > 1 ? 's' : ''} added to your cart${skipped ? `. ${skipped} not available right now.` : '.'}` : 'None of these medicines are available right now.');
    if (added) go('cart');
  };

  const rate = async (o: Order, rating: number, comment: string) => {
    if (!online) return notify('Connect to the internet to send your rating.');
    if (staff) return notify('Ratings are for customer accounts. You are using a staff account for testing.');
    const { error } = await supabase.rpc('customer_rate_delivery', { p_order: o.id, p_rating: rating, p_comment: comment || null });
    if (error) return notify(errMsg(error));
    notify('Thank you for your feedback.'); await refreshOrders();
  };

  const saveProfile = async (full_name: string, phone: string) => {
    if (!profile?.id) return;
    if (full_name.length < 2 || full_name.length > 100) return notify('Enter a name between 2 and 100 characters.');
    setProfileSaving(true);
    try {
      const r = await runOrQueue('customer.profile', { user_id: profile.id, full_name, phone: phone || null }, 'Update customer profile');
      if (r.error) throw new Error(r.error);
      if (r.queued) { await db.meta.put({ key: 'customer-profile-' + profile.id, value: { full_name, phone: phone || null, updated_at: new Date().toISOString() } }); notify('Saved on this device. It will update when you are online.'); }
      else { await db.meta.delete('customer-profile-' + profile.id); notify('Your details have been updated.'); await refreshProfile(); }
    } catch (e: any) { notify(errMsg(e)); } finally { setProfileSaving(false); }
  };

  const copy = async (value: string, label: string) => {
    try { await navigator.clipboard.writeText(value); notify(`${label} copied.`); } catch { notify('Copy is not available here. Please select the text and copy it.'); }
  };
  const retryDraft = (id: string) => { void db.customer_orders.update(id, { status: 'queued', error: undefined }).then(() => data.syncDrafts()); };
  const discardDraft = (id: string) => { void db.customer_orders.delete(id).then(() => data.refreshDrafts()); };
  const signOutCustomer = async () => { await signOut(); };

  if (loading) return <div className="grid min-h-dvh place-items-center bg-[#f4f8f7] text-emerald-800">Loading your pharmacy…</div>;
  if (!session) return <CustomerLogin />;
  if (!profile) return <div className="grid min-h-dvh place-items-center">Loading your account…</div>;
  if (!profile.is_active || (profile.role !== 'customer' && !staff)) {
    return (
      <div className="grid min-h-dvh place-items-center bg-[#f4f8f7] p-5"><div className="max-w-sm rounded-2xl bg-white p-6 text-center shadow">
        <ShieldCheck className="mx-auto mb-3 text-emerald-700" size={34} /><h1 className="text-xl font-bold">Account unavailable</h1>
        <p className="my-2 text-sm text-slate-500">This account is switched off or cannot use the shop. Please contact the pharmacy.</p>
        <button onClick={signOutCustomer} className="mt-2 rounded-lg bg-emerald-700 px-5 py-2 text-white">Sign out</button>
      </div></div>
    );
  }

  const navItems = [['shop', 'Shop', ShoppingBag], ['orders', 'Orders', PackageCheck], ['cart', 'Cart', ShoppingCart], ['help', 'Help', MessageCircle], ['account', 'Account', UserRound]] as const;
  const activeOrders = data.orders.filter((o) => !['delivered', 'cancelled', 'returned'].includes(o.status)).length;

  return (
    <div className="min-h-dvh bg-[#f6f9f7] pb-28 text-slate-800 sm:pb-10">
      <ShopManifest />
      <IosInstallHint appName="AKAA PHARMACY" />
      <header className="sticky top-0 z-30 border-b border-emerald-100 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-3 py-2.5 sm:px-5">
          <button onClick={() => go('shop')} aria-label="AKAA PHARMACY home"><AkaaBrand compact size={40} /></button>
          <nav aria-label="Main" className="hidden items-center gap-1 rounded-full bg-slate-100 p-1 sm:flex">
            {navItems.map(([k, l]) => <button key={k} onClick={() => go(k)} aria-current={tab === k ? 'page' : undefined} className={`rounded-full px-4 py-2 text-sm font-semibold ${tab === k ? 'bg-white text-emerald-800 shadow-sm' : 'text-slate-600'}`}>{l}{k === 'cart' && cart.count > 0 ? ` (${cart.count})` : ''}</button>)}
          </nav>
          {alerts.available && <NotificationBell tone="shop" items={alerts.items} unread={alerts.unread} onRead={(ids) => void alerts.markRead(ids)} onOpen={() => go('orders')} />}
          <span className={`flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold ${online ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'}`}>{online ? <Cloud size={14} /> : <CloudOff size={14} />}<span className="hidden sm:inline">{online ? 'Online' : 'Offline'}</span></span>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-3 pt-4 sm:px-5 sm:pt-6">
        {staff && !hideStaffNote && <div className="mb-4 flex items-start justify-between gap-3 rounded-2xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950"><span><b>You are signed in with a staff account, so this is a test view of the shop.</b> Orders you place follow the normal pharmacy checks. Customers do not see this note. Ratings need a customer account.</span><button onClick={() => setHideStaffNote(true)} className="shrink-0 rounded-lg px-2 py-1 text-xs font-bold text-blue-900 hover:bg-blue-100">Hide</button></div>}
        {!online && <div className="mb-4 flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><CloudOff size={18} className="mt-0.5 shrink-0" />You are offline. You can still browse, fill your cart and save an order. It is sent when you reconnect. Pharmacy approval, payments and rider tracking need a connection.</div>}

        {tab === 'shop' && <Catalog catalog={data.catalog} loading={data.catalogLoading} online={online} cart={cart.cart} savedIds={data.savedIds}
          onSetQty={cart.setQty} onAdd={(id) => cart.add(id)} onToggleSaved={(id) => void data.toggleSaved(id)} onRefresh={() => void data.loadCatalog()} notify={notify} />}
        {tab === 'cart' && <Checkout cart={cart} config={data.config} online={online} busy={busy} addresses={data.addresses} defaultPhone={profile.phone || ''} paystackEnabled={!!data.paymentInfo?.paystack_enabled} onBack={back} onSubmit={(v) => void submitOrder(v)} notify={notify} />}
        {tab === 'orders' && <Orders orders={data.orders} loaded={data.ordersLoaded} drafts={data.drafts} online={online} busy={busy || data.syncing} staff={staff} cachedAt={data.ordersCachedAt}
          info={data.paymentInfo} queuedPaymentIds={data.queuedPaymentIds} pharmacyAddress={PHARMACY.address}
          onRefresh={() => { void data.refreshOrders(); void data.refreshDrafts(); }} onRetryDraft={retryDraft} onDiscardDraft={discardDraft}
          onPay={(o, m, r) => void payOrder(o, m, r)} onCancel={(o) => void cancelOrder(o)} onReorder={reorder} onRate={(o, r, c) => void rate(o, r, c)} onEditItems={editItems} onCopy={(v, l) => void copy(v, l)} onShop={() => go('shop')} />}
        {tab === 'help' && <Help meId={profile.id} online={online} notify={notify} />}
        {tab === 'account' && <Account key={profile.id + (profile.full_name || '') + (profile.phone || '')} name={profile.full_name || ''} phone={profile.phone || ''} email={profile.email || ''} staff={staff} online={online} saving={profileSaving}
          addresses={data.addresses} refunds={data.refunds} refundsLoading={data.refundsLoading} refundsError={data.refundsError} refundsCachedAt={data.refundsCachedAt}
          onSaveProfile={(n, p) => void saveProfile(n, p)} onDeleteAddress={(id) => void data.deleteAddress(id)} onRefreshRefunds={() => void data.refreshRefunds()}
          onSignOut={() => void signOutCustomer()} onInstall={installPrompt ? async () => { await installPrompt.prompt(); setInstallPrompt(null); } : undefined} />}
      </main>

      {tab === 'shop' && cart.count > 0 && (
        <button onClick={() => go('cart')} className="fixed bottom-[5.25rem] left-4 right-4 z-20 mx-auto flex max-w-xl items-center justify-between rounded-2xl bg-[#087b49] px-4 py-3.5 text-white shadow-xl sm:bottom-5">
          <span className="flex items-center gap-2 text-sm font-extrabold"><ShoppingCart size={18} />View cart · {cart.count}</span><b>{fmt(cart.subtotal)}</b>
        </button>
      )}
      <nav aria-label="Customer navigation" className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 px-2 pb-[max(env(safe-area-inset-bottom),8px)] pt-2 backdrop-blur sm:hidden">
        <div className="mx-auto grid max-w-xl grid-cols-5 gap-1">
          {navItems.map(([k, label, Icon]) => {
            const on = tab === k, badge = k === 'cart' ? cart.count : k === 'orders' ? activeOrders : 0;
            return (
              <button key={k} onClick={() => go(k)} aria-current={on ? 'page' : undefined} className={`flex min-w-0 flex-col items-center gap-1 rounded-xl py-1.5 text-[10px] font-bold ${on ? 'text-emerald-800' : 'text-slate-500'}`}>
                <span className="relative"><Icon size={20} />{badge > 0 && <span className="absolute -right-2.5 -top-2 grid h-4 min-w-4 place-items-center rounded-full bg-[#c52d24] px-1 text-[9px] text-white">{badge}</span>}</span>{label}
              </button>
            );
          })}
        </div>
      </nav>
      {exitAsk && <ExitPrompt title="Leave AKAA PHARMACY?" message={cart.count > 0 ? 'Your cart is saved on this phone and will be here when you come back.' : undefined} onStay={() => { setExitAsk(false); guard.current?.stay(); }} onExit={() => { setExitAsk(false); void leaveApp(); }} />}
      {toast && <div role="status" aria-live="polite" className="fixed bottom-24 left-1/2 z-[70] w-[min(92vw,460px)] -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-3 text-sm text-white shadow-xl sm:bottom-6">{toast}</div>}
    </div>
  );
}
