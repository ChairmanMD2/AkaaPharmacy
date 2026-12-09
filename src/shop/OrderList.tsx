import { useState } from 'react';
import { CheckCircle2, PackageCheck, RefreshCw, RotateCcw, Star, Store } from 'lucide-react';
import type { CustomerDraft } from '../lib/db';
import type { Order, PayMethod, PaymentInfo } from './types';
import { fmt, isClosed, statusText, when } from './format';
import { Card, Empty, Header } from './ui';
import { Payment } from './Payment';
import { EditItems, PickupCode } from './OrderExtras';
import { Tracking } from './Tracking';

type Props = {
  orders: Order[]; loaded: boolean; drafts: CustomerDraft[]; online: boolean; busy: boolean; staff: boolean; cachedAt: string | null;
  info: PaymentInfo | null; queuedPaymentIds: string[]; pharmacyAddress: string;
  onRefresh: () => void; onRetryDraft: (id: string) => void; onDiscardDraft: (id: string) => void;
  onPay: (o: Order, method: PayMethod, ref: string) => void; onCancel: (o: Order) => void; onReorder: (o: Order) => void;
  onRate: (o: Order, rating: number, comment: string) => void; onEditItems: (o: Order, items: { drug_id: string; quantity: number }[]) => Promise<boolean>; onCopy: (v: string, label: string) => void; onShop: () => void;
};

export function Orders(p: Props) {
  const [view, setView] = useState<'active' | 'past'>('active');
  const active = p.orders.filter((o) => !isClosed(o.status));
  const past = p.orders.filter((o) => isClosed(o.status));
  const shown = view === 'active' ? active : past;
  const waiting = p.drafts.filter((d) => d.status !== 'submitted');

  return (
    <>
      <Header eyebrow="Your account" title="My orders" text="Review, payment and delivery, all in one place."
        right={<button onClick={p.onRefresh} disabled={!p.online} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-bold text-emerald-800 disabled:opacity-40"><RefreshCw size={15} />Refresh</button>} />
      {!p.online && p.cachedAt && <p className="mb-3 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">Showing orders saved on {when(p.cachedAt)}. Status and rider position may have changed.</p>}

      {waiting.map((d) => (
        <div key={d.id} className="mb-3 rounded-2xl border border-amber-200 bg-amber-50 p-4">
          <div className="flex items-center justify-between gap-2"><b className="text-sm text-amber-900">{d.status === 'error' ? 'Order needs attention' : 'Order waiting to be sent'}</b><span className="text-xs text-amber-800">{when(d.created_at)}</span></div>
          <p className="mt-1 text-xs text-amber-800">{d.payload.items.length} product(s) · {d.payload.fulfilment === 'pickup' ? 'Pick up' : 'Delivery'} · saved on this device</p>
          {d.error && <p className="mt-2 text-xs text-red-700">{d.error}</p>}
          <div className="mt-2 flex gap-2">
            <button onClick={() => p.onRetryDraft(d.id)} disabled={!p.online || p.busy} className="rounded-lg bg-amber-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40">Send now</button>
            {d.status === 'error' && <button onClick={() => p.onDiscardDraft(d.id)} className="rounded-lg border border-amber-300 px-3 py-2 text-xs font-semibold text-amber-900">Discard</button>}
          </div>
        </div>
      ))}

      <div className="mb-4 inline-flex rounded-full bg-slate-100 p-1" role="tablist">
        {([['active', `In progress (${active.length})`], ['past', `Past orders (${past.length})`]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)} className={`rounded-full px-4 py-2 text-xs font-bold ${view === k ? 'bg-white text-emerald-800 shadow-sm' : 'text-slate-600'}`}>{l}</button>
        ))}
      </div>

      {!p.loaded ? <div className="space-y-3" aria-busy="true"><div className="h-40 animate-pulse rounded-2xl bg-slate-100" /><div className="h-40 animate-pulse rounded-2xl bg-slate-100" /></div>
        : shown.length ? shown.map((o) => <OrderCard key={o.id} o={o} {...p} />)
        : !waiting.length && <Empty icon={<PackageCheck size={30} />} title={view === 'active' ? 'No orders in progress' : 'No past orders yet'}
            text={p.online ? 'Start shopping to place your first order.' : 'Open this page once while online to keep your orders on this phone.'}
            action={<button onClick={p.onShop} className="rounded-xl bg-emerald-700 px-5 py-3 text-sm font-bold text-white">Browse medicines</button>} />}
    </>
  );
}

function OrderCard({ o, ...p }: { o: Order } & Props) {
  const job = o.delivery_jobs?.[0];
  const pickup = o.fulfilment === 'pickup';
  const timeline = o.timeline?.length ? o.timeline : [{ from_status: null, to_status: 'placed', label: 'Order received', created_at: o.created_at }];
  const canCancel = ['placed', 'allocated'].includes(o.status) && !o.customer_payment_submitted_at && o.customer_payment_status !== 'paid';
  const [open, setOpen] = useState(!isClosed(o.status));
  const closed = isClosed(o.status);
  const label = o.status === 'delivered' && pickup ? 'Collected' : o.status === 'dispatched' && pickup ? 'Ready' : statusText[o.status] || o.status;
  const tone = o.status === 'cancelled' || o.status === 'failed_delivery' ? 'bg-red-50 text-red-700' : closed ? 'bg-slate-100 text-slate-700' : 'bg-emerald-50 text-emerald-800';

  return (
    <article className="mb-4 overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-[0_4px_18px_rgba(15,50,30,.045)]">
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full flex-wrap items-start justify-between gap-3 border-b border-slate-100 p-4 text-left sm:px-5">
        <div><p className="text-lg font-black text-slate-900">{o.order_no}</p><p className="mt-0.5 text-xs text-slate-500">{when(o.created_at)} · {pickup ? 'Pick up' : 'Delivery'} · {fmt(o.total)}</p></div>
        <span className={`rounded-full px-3 py-1.5 text-xs font-extrabold ${tone}`}>{label}</span>
      </button>
      {open && <>
        <div className="grid gap-4 p-4 sm:p-5 lg:grid-cols-[1.1fr_.9fr]">
          <div>
            <h3 className="mb-2 text-sm font-extrabold text-slate-800">Items</h3>
            <ul className="space-y-2 border-b border-slate-100 pb-3">{(o.order_items || []).map((it, i) => <li key={i} className="flex justify-between gap-3 text-xs"><span className="min-w-0 text-slate-600">{it.quantity} × {it.drugs?.name || 'Medicine'}</span><span className="shrink-0 font-semibold">{fmt(it.line_total)}</span></li>)}</ul>
            <dl className="mt-3 space-y-1.5 text-xs">
              <div className="flex justify-between"><dt className="text-slate-500">Medicines</dt><dd>{fmt(o.subtotal)}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">{pickup ? 'Pick up' : 'Delivery'}</dt><dd>{o.delivery_fee > 0 ? fmt(o.delivery_fee) : 'Free'}</dd></div>
              <div className="flex justify-between border-t border-slate-100 pt-2 text-sm font-black"><dt>Total</dt><dd className="text-emerald-800">{fmt(o.total)}</dd></div>
            </dl>
            {pickup ? <p className="mt-3 flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600"><Store size={15} className="mt-0.5 shrink-0 text-emerald-700" /><span>Collect from <b>{p.pharmacyAddress}</b>. Bring this order number and a valid ID.</span></p>
              : o.delivery_address && <p className="mt-3 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600"><b>Deliver to:</b> {o.delivery_address}</p>}
            <PickupCode order={o} onCopy={p.onCopy} />
            {o.requires_prescription && <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">Prescription: <b>{o.review_status === 'approved' ? 'Approved' : o.review_status === 'rejected' ? 'Not approved — call the pharmacy' : 'Waiting for the pharmacist'}</b></p>}
            {o.status === 'cancelled' && o.cancel_reason && <p className="mt-3 rounded-xl bg-red-50 p-3 text-xs leading-5 text-red-800">Cancelled: {o.cancel_reason}</p>}
            {o.refund_due && <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900"><b>Refund pending.</b> The pharmacy is arranging your refund. Check “Refunds” in your account for updates.</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              {canCancel && <button onClick={() => p.onCancel(o)} disabled={p.busy} className="rounded-xl border border-red-200 px-3 py-2 text-xs font-bold text-red-700 disabled:opacity-40">Cancel order</button>}
              <EditItems order={o} busy={p.busy} onSave={(items) => p.onEditItems(o, items)} />
              {(o.order_items || []).some((i) => i.drug_id) && <button onClick={() => p.onReorder(o)} className="flex items-center gap-1.5 rounded-xl border border-emerald-200 px-3 py-2 text-xs font-bold text-emerald-800"><RotateCcw size={13} />Order again</button>}
            </div>
            {o.status === 'delivered' && !pickup && o.my_rating == null && <Rate onRate={(r, c) => p.onRate(o, r, c)} />}
            {o.status === 'delivered' && !pickup && o.my_rating != null && <p className="mt-3 text-xs text-slate-500">You rated this delivery {o.my_rating}/5. Thank you.</p>}
          </div>
          <div className="space-y-4">
            <Card className="!bg-slate-50/70">
              <h3 className="mb-3 text-sm font-extrabold text-slate-800">Progress</h3>
              <ol className="space-y-3">{timeline.map((e, i) => (
                <li key={i} className="flex gap-2.5"><span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full ${i === timeline.length - 1 ? 'bg-emerald-700 text-white' : 'bg-emerald-100 text-emerald-800'}`}><CheckCircle2 size={13} /></span>
                  <div className="min-w-0"><p className="text-xs font-bold text-slate-800">{e.label || statusText[e.to_status] || e.to_status}</p><p className="mt-0.5 text-[10px] text-slate-400">{when(e.created_at)}</p></div></li>))}</ol>
            </Card>
            <Payment order={o} info={p.info} online={p.online} staff={p.staff} busy={p.busy} queued={p.queuedPaymentIds.includes(o.id)} onPay={(m, r) => p.onPay(o, m, r)} onCopy={p.onCopy} />
          </div>
        </div>
        {!pickup && job && <Tracking order={o} job={job} online={p.online} />}
      </>}
    </article>
  );
}

function Rate({ onRate }: { onRate: (rating: number, comment: string) => void }) {
  const [r, setR] = useState(0);
  const [c, setC] = useState('');
  return (
    <div className="mt-3 rounded-xl border border-slate-100 bg-slate-50 p-3">
      <p className="text-xs font-bold text-slate-700">How was your delivery?</p>
      <div className="mt-1.5 flex gap-1" role="radiogroup" aria-label="Rating">{[1, 2, 3, 4, 5].map((n) => <button key={n} role="radio" aria-checked={r === n} aria-label={`${n} star${n > 1 ? 's' : ''}`} onClick={() => setR(n)} className={n <= r ? 'text-amber-500' : 'text-slate-300'}><Star size={24} fill={n <= r ? 'currentColor' : 'none'} /></button>)}</div>
      <input value={c} onChange={(e) => setC(e.target.value)} maxLength={300} placeholder="Comment (optional)" className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs" />
      <button disabled={!r} onClick={() => onRate(r, c)} className="mt-2 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-40">Send rating</button>
    </div>
  );
}
