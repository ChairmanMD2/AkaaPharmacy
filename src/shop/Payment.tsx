import { useState } from 'react';
import { CheckCircle2, CreditCard } from 'lucide-react';
import type { Order, PayMethod, PaymentInfo } from './types';
import { fmt, paymentStatusText, when } from './format';
import { inputCls } from './ui';

type Props = {
  order: Order; info: PaymentInfo | null; online: boolean; staff: boolean; busy: boolean; queued: boolean;
  onPay: (method: PayMethod, reference: string) => void; onCopy: (value: string, label: string) => void;
};

export function Payment({ order: o, info, online, staff, busy, queued, onPay, onCopy }: Props) {
  const [method, setMethod] = useState<PayMethod>('bank_transfer');
  const [ref, setRef] = useState('');
  const bankReady = !!(info?.bank_name?.trim() && info?.bank_account_name?.trim() && info?.bank_account_number?.trim());
  const canPay = o.status === 'allocated' && o.review_status === 'approved' && o.customer_payment_status !== 'paid' && !o.customer_payment_submitted_at;
  const needsLive = method !== 'bank_transfer';
  const disabled = busy || queued || (method === 'bank_transfer' && (!bankReady || ref.trim().length < 4)) || (needsLive && !online);

  return (
    <section className="rounded-2xl border border-slate-100 p-3.5">
      <h3 className="mb-2 text-sm font-extrabold text-slate-800">Payment</h3>
      {o.customer_payment_status === 'paid'
        ? <p className="rounded-xl bg-emerald-50 p-3 text-xs font-semibold text-emerald-800"><CheckCircle2 className="mr-1 inline" size={14} />Payment confirmed by the pharmacy.</p>
        : o.customer_payment_submitted_at
          ? <p className="rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">Your {o.customer_payment_method === 'bank_transfer' ? 'bank transfer' : 'payment'} details were sent and the pharmacy is checking them. You do not need to send them again.</p>
          : o.status === 'cancelled' ? null
          : <p className="text-xs leading-5 text-slate-500">{canPay ? 'Your items are reserved. Choose how to pay below.' : 'You pay after the pharmacy confirms your items' + (o.requires_prescription ? ' and approves your prescription.' : '.')}</p>}

      {(o.payment_history || []).length > 0 && (
        <ul className="mt-3 space-y-2 border-t border-slate-100 pt-3">
          {o.payment_history!.map((p, i) => (
            <li key={i} className="flex items-start justify-between gap-3 text-xs">
              <div><p className="font-bold text-slate-700">{p.method === 'transfer' || p.method === 'bank_transfer' ? 'Bank transfer' : p.method === 'paystack' ? 'Card / bank (Paystack)' : p.method === 'cash' ? 'Cash' : p.method === 'card' || p.method === 'pos_terminal' ? 'Card at the pharmacy' : 'Recorded by the pharmacy'}</p><p className="mt-0.5 text-[10px] text-slate-400">{p.reference ? 'Ref ' + p.reference + ' · ' : ''}{when(p.created_at)}</p></div>
              <div className="text-right"><p className="font-bold">{fmt(p.amount)}</p><p className={`mt-0.5 text-[10px] font-bold ${p.status === 'verified' ? 'text-emerald-700' : p.status === 'rejected' ? 'text-red-700' : 'text-amber-700'}`}>{paymentStatusText[p.status] || p.status}</p></div>
            </li>
          ))}
        </ul>
      )}

      {canPay && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <label className="block text-xs font-bold text-slate-700">Pay with
            <select value={method} onChange={(e) => setMethod(e.target.value as PayMethod)} className={inputCls}>
              <option value="bank_transfer" disabled={!bankReady}>Bank transfer{bankReady ? '' : ' (unavailable)'}</option>
              {info?.paystack_enabled && <option value="paystack">Card, bank or USSD (Paystack)</option>}
              {staff && info?.demo_enabled && <option value="demo">Test payment (staff only)</option>}
            </select>
          </label>

          {method === 'bank_transfer' && (bankReady ? (
            <>
              <div className="mt-2 rounded-xl bg-emerald-50 p-3 text-xs leading-5 text-slate-700">
                <p className="font-extrabold text-emerald-900">{info!.bank_name}</p>
                <p>Account name: <b>{info!.bank_account_name}</b></p>
                <p className="flex items-center gap-2">Account number: <b className="font-mono text-sm tracking-wide">{info!.bank_account_number}</b>
                  <button type="button" onClick={() => onCopy(String(info!.bank_account_number), 'Account number')} className="rounded-lg border border-emerald-200 bg-white px-2 py-1 font-bold text-emerald-800">Copy</button></p>
                <p className="mt-1">Amount: <b>{fmt(o.total)}</b> · Narration: <b>{o.order_no}</b></p>
              </div>
              <label className="mt-2 block text-xs font-semibold text-slate-600">Transfer reference from your bank
                <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Reference or session ID" className={inputCls} /></label>
              <p className="mt-1.5 text-[10px] leading-4 text-slate-400">Send this only after your bank confirms the transfer. The pharmacy checks the credit before marking the order paid.</p>
            </>
          ) : <p className="mt-2 rounded-xl bg-amber-50 p-3 text-xs font-semibold leading-5 text-amber-900">Bank transfer is not available right now. Do not send money. Please contact the pharmacy.</p>)}
          {method === 'paystack' && <p className="mt-2 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600">You will be taken to Paystack to pay securely. Your order is marked paid only after the payment is confirmed.</p>}
          {method === 'demo' && <p className="mt-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-900">Staff test only. No money moves.</p>}
          {queued && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">Your transfer reference is saved on this device and will be sent when you are online. The order is not paid yet.</p>}
          <button onClick={() => onPay(method, ref.trim())} disabled={disabled} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-[#078b50] px-4 py-3 text-sm font-extrabold text-white disabled:opacity-40">
            <CreditCard size={16} />{queued ? 'Waiting to send' : method === 'paystack' ? 'Continue to Paystack' : method === 'demo' ? 'Send test request' : online ? 'I have paid — send for checking' : 'Save reference (sends when online)'}
          </button>
        </div>
      )}
    </section>
  );
}
