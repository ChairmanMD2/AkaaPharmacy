import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowLeft, CreditCard, FileText, Landmark, MapPin, ShoppingCart, Store, Truck, Upload } from 'lucide-react';
import type { CustomerAddress, ShopConfig } from './types';
import type { useCart } from './useCart';
import { fmt, REPORT_MAX_BYTES, REPORT_TYPES } from './format';
import { Card, Empty, Header, inputCls, Stepper } from './ui';

export type CheckoutSubmit = {
  fulfilment: 'delivery' | 'pickup'; phone: string; address: string; notes: string; report: File | null; prescriber: string;
  saveAddress: { label: string } | null;
  /** 'paystack' = pay online right away (no waiting for approval); 'review' = wait for the pharmacy, then pay. */
  payNow: 'paystack' | 'review';
};
type Props = {
  cart: ReturnType<typeof useCart>; config: ShopConfig; online: boolean; busy: boolean; addresses: CustomerAddress[];
  defaultPhone: string; paystackEnabled: boolean; onBack: () => void; onSubmit: (v: CheckoutSubmit) => void; notify: (m: string) => void;
};

export function Checkout({ cart, config, online, busy, addresses, defaultPhone, paystackEnabled, onBack, onSubmit, notify }: Props) {
  const [fulfilment, setFulfilment] = useState<'delivery' | 'pickup'>('delivery');
  const [phone, setPhone] = useState(defaultPhone);
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [label, setLabel] = useState('Home');
  const [saveIt, setSaveIt] = useState(true);
  const [report, setReport] = useState<File | null>(null);
  const [prescriber, setPrescriber] = useState('');
  const [payNow, setPayNow] = useState<'paystack' | 'review'>('review');

  // Start from the default saved address the first time addresses arrive.
  useEffect(() => {
    const primary = addresses.find((a) => a.is_default) || addresses[0];
    if (primary) { setAddress((v) => v || primary.address); setPhone((v) => v || primary.phone); setNotes((v) => v || primary.delivery_notes || ''); setLabel(primary.label || 'Home'); }
  }, [addresses]);
  useEffect(() => { setPhone((v) => v || defaultPhone); }, [defaultPhone]);

  const { lines, unavailable, subtotal, count, requiresRx } = cart;
  const fee = fulfilment === 'delivery' ? config.delivery_fee : 0;
  const total = subtotal + (fee ?? 0);
  const needsAddress = fulfilment === 'delivery';
  const instantOk = paystackEnabled && online && !requiresRx;
  const mode: 'paystack' | 'review' = instantOk ? payNow : 'review';
  const ready = count > 0 && !unavailable.length && phone.trim().length >= 7 && (!needsAddress || address.trim().length >= 8) && (!requiresRx || !!report);

  const pickReport = (f: File | null) => {
    if (f && (f.size > REPORT_MAX_BYTES || !REPORT_TYPES.includes(f.type))) { notify('Choose a PDF, JPG, PNG or WebP file under 5 MB.'); return; }
    setReport(f);
  };
  const submit = () => {
    if (!ready) return;
    onSubmit({ fulfilment, phone: phone.trim(), address: needsAddress ? address.trim() : '', notes: notes.trim(), report, prescriber: prescriber.trim(), saveAddress: needsAddress && saveIt && online ? { label } : null, payNow: mode });
  };

  return (
    <section className="mx-auto max-w-3xl">
      <div className="mb-4 flex items-center gap-3">
        <button onClick={onBack} aria-label="Back to shopping" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-slate-200 bg-white"><ArrowLeft size={18} /></button>
        <div className="min-w-0"><Header eyebrow="Checkout" title="Your cart" /></div>
      </div>
      {!lines.length ? (
        <Empty icon={<ShoppingCart size={30} />} title="Your cart is empty" text="Add medicines from the shop to get started." action={<button onClick={onBack} className="rounded-xl bg-emerald-700 px-5 py-3 text-sm font-bold text-white">Browse medicines</button>} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(280px,.75fr)]">
          <div className="space-y-4">
            <Card>
              <div className="mb-1 flex items-center justify-between"><h2 className="font-extrabold text-slate-900">Items</h2><button onClick={cart.clear} className="text-xs font-semibold text-red-700">Empty cart</button></div>
              {lines.map((l) => (
                <div key={l.product.id} className="flex items-center justify-between gap-3 border-t border-slate-100 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-slate-900">{l.product.name}</p>
                    <p className="mt-0.5 text-xs text-slate-500">{fmt(l.product.selling_price)} each · <b className="text-slate-700">{fmt(l.product.selling_price * l.qty)}</b></p>
                    {l.product.requires_prescription && <p className="mt-0.5 text-[11px] font-semibold text-amber-800">Prescription needed</p>}
                    {!l.product.in_stock && <p className="mt-0.5 flex items-center gap-1 text-[11px] font-semibold text-red-700"><AlertTriangle size={12} />Out of stock — remove to continue</p>}
                  </div>
                  <Stepper qty={l.qty} onChange={(n) => cart.setQty(l.product.id, n)} label={l.product.name} />
                </div>
              ))}
            </Card>

            <Card>
              <h2 className="font-extrabold text-slate-900">How would you like to get it?</h2>
              <div className="mt-3 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Delivery or pickup">
                <Choice active={fulfilment === 'delivery'} onClick={() => setFulfilment('delivery')} icon={<Truck size={18} />} title="Delivery" sub={config.delivery_fee == null ? 'Fee confirmed by pharmacy' : config.delivery_fee > 0 ? fmt(config.delivery_fee) : 'Free'} />
                <Choice active={fulfilment === 'pickup'} onClick={() => setFulfilment('pickup')} icon={<Store size={18} />} title="Pick up" sub="Collect at the pharmacy · no fee" disabled={!config.pickup_enabled} />
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-semibold text-slate-600 sm:col-span-2">Phone number
                  <input value={phone} onChange={(e) => setPhone(e.target.value)} type="tel" autoComplete="tel" className={inputCls} /></label>
                {needsAddress ? <>
                  {addresses.length > 0 && <label className="text-xs font-semibold text-slate-600 sm:col-span-2">Saved addresses
                    <select defaultValue="" onChange={(e) => { const a = addresses.find((x) => x.id === e.target.value); if (a) { setAddress(a.address); setPhone(a.phone); setLabel(a.label); setNotes(a.delivery_notes || ''); } }} className={inputCls}>
                      <option value="">Enter a new address</option>{addresses.map((a) => <option key={a.id} value={a.id}>{a.label} · {a.address}</option>)}
                    </select></label>}
                  <label className="text-xs font-semibold text-slate-600 sm:col-span-2"><span className="flex items-center gap-1"><MapPin size={13} />Delivery address</span>
                    <textarea value={address} onChange={(e) => setAddress(e.target.value)} rows={2} placeholder="House number, street, area and city" autoComplete="street-address" className={inputCls} /></label>
                  <label className="text-xs font-semibold text-slate-600 sm:col-span-2">Landmark or instructions (optional)
                    <input value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} /></label>
                  <label className="flex items-center gap-2 text-xs text-slate-600 sm:col-span-2"><input type="checkbox" checked={saveIt} onChange={(e) => setSaveIt(e.target.checked)} disabled={!online} className="accent-emerald-700" />Save this address for next time
                    <select value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Address label" className="ml-auto rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs"><option>Home</option><option>Work</option><option>Other</option></select></label>
                </> : <p className="rounded-xl bg-emerald-50 p-3 text-xs leading-5 text-emerald-900 sm:col-span-2">You will collect your order from AKAA PHARMACY once it is ready. Bring your order number and a valid ID.</p>}
              </div>
            </Card>

            <Card>
              <h2 className="font-extrabold text-slate-900">How would you like to pay?</h2>
              <div className="mt-3 grid gap-2" role="radiogroup" aria-label="Payment">
                <Choice active={mode === 'paystack'} onClick={() => setPayNow('paystack')} icon={<CreditCard size={18} />} title="Pay now online" sub={instantOk ? 'Card, bank or USSD. Your items are reserved at once, no waiting for approval.' : requiresRx ? 'Not available: a pharmacist must approve prescription medicines first.' : !paystackEnabled ? 'Online payment is not switched on yet.' : 'Needs an internet connection.'} disabled={!instantOk} />
                <Choice active={mode === 'review'} onClick={() => setPayNow('review')} icon={<Landmark size={18} />} title="Bank transfer after confirmation" sub="The pharmacy confirms your items first, then you transfer and send the reference." />
              </div>
            </Card>

            {requiresRx && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
                <p className="flex items-center gap-2 text-sm font-bold text-amber-900"><FileText size={17} />Upload your prescription</p>
                <p className="mt-1 text-xs leading-5 text-amber-800">Required for the prescription medicines in your cart. Use a clear photo or PDF. It is stored privately and only the pharmacist can open it.</p>
                <label className="mt-3 flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-amber-400 bg-white p-3 text-sm font-semibold text-amber-900">
                  <Upload size={17} />{report ? report.name : 'Choose a file (PDF, JPG, PNG, WebP · max 5 MB)'}
                  <input type="file" accept={REPORT_TYPES.join(',')} className="sr-only" onChange={(e) => pickReport(e.target.files?.[0] || null)} />
                </label>
                <label className="mt-3 block text-xs font-semibold text-amber-900">Doctor or clinic (optional)<input value={prescriber} onChange={(e) => setPrescriber(e.target.value)} className="mt-1 w-full rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm" /></label>
              </div>
            )}
          </div>

          <aside className="h-fit space-y-3 lg:sticky lg:top-24">
            <Card>
              <h2 className="font-extrabold text-slate-900">Summary</h2>
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between"><dt className="text-slate-500">Medicines ({count})</dt><dd className="font-bold">{fmt(subtotal)}</dd></div>
                <div className="flex justify-between"><dt className="text-slate-500">{fulfilment === 'delivery' ? 'Delivery' : 'Pick up'}</dt><dd className="font-bold">{fee == null ? 'Confirmed by pharmacy' : fee > 0 ? fmt(fee) : 'Free'}</dd></div>
                <div className="flex justify-between border-t border-slate-100 pt-2 text-base font-black"><dt>Total</dt><dd className="text-emerald-800">{fmt(total)}{fee == null && '+'}</dd></div>
              </dl>
              <p className="mt-3 text-xs leading-5 text-slate-500">{mode === 'paystack' ? <>You will pay on the next step. Your items are reserved for 30 minutes while you pay.</> : <>You pay <b>after</b> the pharmacy confirms your items are available{requiresRx ? ' and approves your prescription' : ''}. Nothing is charged now.</>}</p>
              <button onClick={submit} disabled={busy || !ready} className="mt-4 w-full rounded-xl bg-emerald-700 py-3.5 font-extrabold text-white disabled:opacity-50">{busy ? 'Working…' : mode === 'paystack' ? `Pay ${fmt(total)} now` : online ? 'Send order to pharmacy' : 'Save order — sends when online'}</button>
              {!ready && count > 0 && <p className="mt-2 text-center text-[11px] text-amber-800">{unavailable.length ? 'Remove out-of-stock items to continue.' : requiresRx && !report ? 'Upload your prescription to continue.' : needsAddress && address.trim().length < 8 ? 'Enter your full delivery address.' : 'Enter a valid phone number.'}</p>}
            </Card>
            <button onClick={onBack} className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-3 text-sm font-bold text-slate-700"><ArrowLeft size={15} />Continue shopping</button>
          </aside>
        </div>
      )}
    </section>
  );
}

function Choice({ active, onClick, icon, title, sub, disabled }: { active: boolean; onClick: () => void; icon: React.ReactNode; title: string; sub: string; disabled?: boolean }) {
  return (
    <button type="button" role="radio" aria-checked={active} disabled={disabled} onClick={onClick}
      className={`flex flex-col items-start gap-1 rounded-2xl border-2 p-3 text-left transition disabled:opacity-40 ${active ? 'border-emerald-600 bg-emerald-50' : 'border-slate-200 bg-white'}`}>
      <span className={active ? 'text-emerald-700' : 'text-slate-500'}>{icon}</span>
      <span className="text-sm font-extrabold text-slate-900">{title}</span>
      <span className="text-[11px] text-slate-500">{sub}</span>
    </button>
  );
}
