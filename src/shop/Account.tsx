import { methodLabel } from '../lib/humanize';
import { useState } from 'react';
import { CheckCircle2, LogOut, Mail, MapPin, Phone, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { CustomerAddress, CustomerRefund } from './types';
import { fmt, when } from './format';
import { PHARMACY } from './contact';
import { AkaaBrand } from './Brand';
import { Card, Header, inputCls } from './ui';

type Props = {
  name: string; phone: string; email: string; staff: boolean; online: boolean; saving: boolean;
  addresses: CustomerAddress[]; refunds: CustomerRefund[]; refundsLoading: boolean; refundsError: string; refundsCachedAt: string | null;
  onSaveProfile: (name: string, phone: string) => void; onDeleteAddress: (id: string) => void; onRefreshRefunds: () => void;
  onSignOut: () => void; onInstall?: () => void;
};

const refundLabel = (s: string) => (s === 'paid' ? 'Paid' : s === 'processing' ? 'Being paid out' : s === 'approved' ? 'Approved' : s === 'failed' ? 'Needs attention' : s);

export function Account(p: Props) {
  const [name, setName] = useState(p.name);
  const [phone, setPhone] = useState(p.phone);
  return (
    <section className="mx-auto max-w-2xl space-y-4">
      <Header eyebrow="AKAA PHARMACY" title="My account" />
      <form onSubmit={(e) => { e.preventDefault(); p.onSaveProfile(name.trim(), phone.trim()); }}>
        <Card>
          <div className="flex items-center gap-3"><AkaaBrand size={48} compact /><div><p className="font-extrabold text-slate-900">Your details</p><p className="text-xs text-slate-500">Used on your orders and for delivery calls.</p></div></div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-semibold text-slate-600 sm:col-span-2">Name<input required minLength={2} maxLength={100} value={name} onChange={(e) => setName(e.target.value)} className={inputCls} /></label>
            <label className="text-xs font-semibold text-slate-600">Phone<input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} type="tel" autoComplete="tel" className={inputCls} /></label>
            <div className="text-xs text-slate-500"><span className="font-semibold text-slate-600">Email</span><p className="mt-2 break-all text-sm">{p.email || '—'}</p></div>
          </div>
          {p.staff && <span className="mt-3 inline-flex rounded-full bg-blue-50 px-3 py-1 text-xs font-bold text-blue-800">Staff testing account</span>}
          <button type="submit" disabled={p.saving} className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 py-3 font-bold text-white disabled:opacity-50"><Save size={16} />{p.saving ? 'Saving…' : p.online ? 'Save changes' : 'Save (syncs when online)'}</button>
        </Card>
      </form>

      <Card>
        <div className="flex items-center justify-between"><div><h2 className="font-extrabold text-slate-900">Saved addresses</h2><p className="mt-1 text-xs text-slate-500">Add one at checkout and it appears here.</p></div><MapPin className="text-emerald-700" size={20} /></div>
        {p.addresses.length ? <ul className="mt-3 space-y-2">{p.addresses.map((a) => (
          <li key={a.id} className="flex items-start justify-between gap-3 rounded-xl bg-slate-50 p-3">
            <div className="min-w-0"><p className="text-sm font-bold text-slate-900">{a.label || 'Address'}{a.is_default && <span className="ml-1.5 rounded-full bg-emerald-100 px-2 py-0.5 text-[9px] text-emerald-800">DEFAULT</span>}</p><p className="mt-1 text-xs text-slate-600">{a.address}</p><p className="mt-1 text-[11px] text-slate-500">{a.recipient_name} · {a.phone}</p></div>
            <button onClick={() => p.onDeleteAddress(a.id)} aria-label={`Remove ${a.label} address`} className="shrink-0 rounded-lg border border-red-100 bg-white p-2 text-red-700"><Trash2 size={14} /></button>
          </li>))}</ul> : <p className="mt-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-500">No saved addresses yet.</p>}
      </Card>

      <Card>
        <div className="flex items-center justify-between gap-3"><div><h2 className="font-extrabold text-slate-900">Refunds</h2><p className="mt-1 text-xs text-slate-500">Refunds the pharmacy has opened for your orders.</p></div>
          <button onClick={p.onRefreshRefunds} disabled={!p.online || p.refundsLoading} className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-bold text-emerald-800 disabled:opacity-50"><RefreshCw className="mr-1 inline" size={13} />Refresh</button></div>
        {p.refundsLoading ? <div className="mt-3 h-14 animate-pulse rounded-xl bg-slate-100" />
          : p.refundsError && !p.refunds.length ? <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs text-amber-900">{p.refundsError}</p>
          : p.refunds.length ? <>{p.refundsError && <p className="mt-3 text-[11px] text-amber-800">{p.refundsError}{p.refundsCachedAt && ` (saved ${when(p.refundsCachedAt)})`}</p>}
            <ul className="mt-3 space-y-2">{p.refunds.map((r) => (
              <li key={r.id} className="rounded-xl border border-slate-100 p-3">
                <div className="flex items-start justify-between gap-3"><div><p className="text-xs font-bold text-slate-700">Order {r.order_no}</p><p className="mt-0.5 text-lg font-black text-emerald-800">{fmt(r.amount)}</p></div>
                  <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${r.status === 'paid' ? 'bg-emerald-100 text-emerald-800' : r.status === 'failed' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-900'}`}>{refundLabel(r.status)}</span></div>
                <p className="mt-1 text-[11px] text-slate-500">{r.payout_method ? methodLabel(r.payout_method) : 'Payout method to be confirmed'}{r.payout_reference ? ` · ${r.payout_reference}` : ''}</p>
                <p className="mt-1 text-[10px] text-slate-400">Opened {when(r.created_at)}{r.paid_at ? ` · Paid ${when(r.paid_at)}` : ''}</p>
                {r.payout_note && <p className="mt-2 rounded-lg bg-slate-50 p-2 text-xs text-slate-600">{r.payout_note}</p>}
              </li>))}</ul></>
          : <div className="mt-3 rounded-xl bg-slate-50 p-4 text-center"><CheckCircle2 className="mx-auto mb-1 text-emerald-700" size={22} /><p className="text-sm font-bold text-slate-700">No refunds</p></div>}
      </Card>

      <Card>
        <h2 className="font-extrabold text-slate-900">Contact AKAA PHARMACY</h2>
        <p className="mt-1 text-xs text-slate-500">For order questions, payment checks or delivery help.</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {PHARMACY.phones.map((x) => <a key={x.href} href={x.href} className="flex items-center gap-2 rounded-xl bg-emerald-50 p-3 text-sm font-bold text-emerald-900"><Phone size={17} />{x.label}</a>)}
          <a href={`mailto:${PHARMACY.email}`} className="flex items-center gap-2 rounded-xl bg-red-50 p-3 text-sm font-bold text-red-800 sm:col-span-2"><Mail size={17} />{PHARMACY.email}</a>
        </div>
        {PHARMACY.addresses.map((a) => <p key={a} className="mt-2 text-xs leading-5 text-slate-500">{a}</p>)}
      </Card>

      {p.onInstall && <button onClick={p.onInstall} className="w-full rounded-xl border border-emerald-200 bg-white py-3 font-bold text-emerald-800">Install the app on this phone</button>}
      <button onClick={p.onSignOut} className="flex w-full items-center justify-center gap-2 rounded-xl border border-red-200 bg-white py-3 font-bold text-red-700"><LogOut size={17} />Sign out</button>
    </section>
  );
}
