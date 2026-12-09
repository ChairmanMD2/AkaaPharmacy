import type { ReactNode } from 'react';
import { Minus, Plus } from 'lucide-react';
import { clampQty, MAX_QTY } from './format';

export const inputCls = 'mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm outline-none transition focus:border-emerald-600 focus:ring-4 focus:ring-emerald-50';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-slate-100 bg-white p-4 shadow-sm ${className}`}>{children}</section>;
}

export function Empty({ icon, title, text, action }: { icon: ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-slate-100 bg-white p-10 text-center">
      <div className="mx-auto mb-2 grid place-items-center text-emerald-700">{icon}</div>
      <p className="font-bold text-slate-800">{title}</p>
      {text && <p className="mt-1 text-sm text-slate-500">{text}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Stepper({ qty, onChange, label }: { qty: number; onChange: (n: number) => void; label: string }) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label={`Quantity of ${label}`}>
      <button type="button" aria-label={`Decrease ${label}`} onClick={() => onChange(qty - 1)} className="grid h-9 w-9 place-items-center rounded-xl bg-slate-100 active:scale-95"><Minus size={14} /></button>
      <input
        aria-label={`${label} quantity`} inputMode="numeric" value={qty}
        onChange={(e) => onChange(clampQty(Number(e.target.value.replace(/\D/g, ''))))}
        className="h-9 w-10 rounded-lg border border-transparent bg-transparent text-center text-sm font-bold outline-none focus:border-emerald-500"
      />
      <button type="button" aria-label={`Increase ${label}`} disabled={qty >= MAX_QTY} onClick={() => onChange(qty + 1)} className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-50 text-emerald-800 active:scale-95 disabled:opacity-40"><Plus size={14} /></button>
    </div>
  );
}

export function Header({ eyebrow, title, text, right }: { eyebrow?: string; title: string; text?: string; right?: ReactNode }) {
  return (
    <div className="mb-5 flex items-start justify-between gap-3">
      <div>
        {eyebrow && <p className="text-[10px] font-extrabold uppercase tracking-[.18em] text-emerald-700">{eyebrow}</p>}
        <h1 className="text-2xl font-black text-slate-900">{title}</h1>
        {text && <p className="mt-1 text-sm text-slate-500">{text}</p>}
      </div>
      {right}
    </div>
  );
}
