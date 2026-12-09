import { useState } from 'react';
import { Check, KeyRound, Pencil, Share2, X } from 'lucide-react';
import type { Order } from './types';
import { fmt } from './format';
import { Stepper } from './ui';

/** The code a person must show to collect an order. The customer can share it with a relative or friend. */
export function PickupCode({ order, onCopy }: { order: Order; onCopy: (v: string, label: string) => void }) {
  if (!order.pickup_code) return null;
  const share = async () => {
    const text = `AKAA PHARMACY pickup\nOrder ${order.order_no}\nPickup code: ${order.pickup_code}\nShow this code at the pharmacy to collect the order.`;
    try { if (navigator.share) { await navigator.share({ text }); return; } } catch { /* cancelled */ }
    onCopy(text, 'Pickup details');
  };
  return (
    <div className="mt-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-center">
      <p className="flex items-center justify-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-800"><KeyRound size={14} />Pickup code</p>
      <p className="mt-1 font-mono text-3xl font-black tracking-[.35em] text-emerald-900" aria-label={`Pickup code ${order.pickup_code.split('').join(' ')}`}>{order.pickup_code}</p>
      <p className="mt-1 text-[11px] leading-4 text-emerald-900">Whoever collects must show this code with order <b>{order.order_no}</b>. Sending someone else? Share the code with them. Nobody can collect the order without it.</p>
      <button onClick={() => void share()} className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-bold text-emerald-800"><Share2 size={13} />Share with the person collecting</button>
    </div>
  );
}

/** Change quantities or remove items while the pharmacy has not started reviewing the order. */
export function EditItems({ order, busy, onSave }: { order: Order; busy: boolean; onSave: (items: { drug_id: string; quantity: number }[]) => Promise<boolean> }) {
  const lines = (order.order_items || []).filter((i) => i.drug_id);
  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState<Record<string, number>>({});
  if (!order.can_edit || !lines.length) return null;
  const start = () => { setQty(Object.fromEntries(lines.map((l) => [l.drug_id!, l.quantity]))); setOpen(true); };
  const keep = lines.filter((l) => (qty[l.drug_id!] ?? 0) > 0).length;
  const changed = lines.some((l) => (qty[l.drug_id!] ?? 0) !== l.quantity);
  const save = async () => { if (await onSave(lines.map((l) => ({ drug_id: l.drug_id!, quantity: qty[l.drug_id!] ?? 0 })))) setOpen(false); };
  if (!open) return <button onClick={start} className="flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700"><Pencil size={13} />Change items</button>;
  return (
    <div className="mt-3 w-full rounded-2xl border border-slate-200 bg-slate-50 p-3">
      <p className="text-xs font-bold text-slate-700">Change your order</p>
      <p className="mt-0.5 text-[11px] text-slate-500">You can change this until the pharmacy starts reviewing it. Set a quantity to 0 to remove an item.</p>
      <ul className="mt-2 divide-y divide-slate-200">
        {lines.map((l) => (
          <li key={l.drug_id} className="flex items-center justify-between gap-2 py-2">
            <div className="min-w-0"><p className="truncate text-xs font-semibold text-slate-800">{l.drugs?.name || 'Medicine'}</p><p className="text-[11px] text-slate-500">{fmt(l.unit_price ?? 0)} each</p></div>
            <Stepper qty={qty[l.drug_id!] ?? 0} onChange={(n) => setQty((c) => ({ ...c, [l.drug_id!]: n }))} label={l.drugs?.name || 'item'} />
          </li>
        ))}
      </ul>
      {keep === 0 && <p className="mt-1 text-[11px] font-semibold text-red-700">An order needs at least one item. To remove everything, cancel the order instead.</p>}
      <div className="mt-2 flex gap-2">
        <button disabled={busy || !changed || keep === 0} onClick={() => void save()} className="flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"><Check size={13} />Save changes</button>
        <button onClick={() => setOpen(false)} className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700"><X size={13} />Keep as it was</button>
      </div>
    </div>
  );
}
