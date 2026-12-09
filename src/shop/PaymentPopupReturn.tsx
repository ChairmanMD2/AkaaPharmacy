import { useEffect } from 'react';
import { CheckCircle2 } from 'lucide-react';

/** Shown inside the small payment window after Paystack redirects back. The main app is already watching the payment. */
export default function PaymentPopupReturn() {
  useEffect(() => { const t = window.setTimeout(() => { try { window.close(); } catch { /* ignore */ } }, 1800); return () => window.clearTimeout(t); }, []);
  return (
    <div className="grid min-h-screen place-items-center bg-[#f4f8f7] p-6 text-center">
      <div className="max-w-xs">
        <CheckCircle2 className="mx-auto mb-3 text-emerald-700" size={40} />
        <h1 className="text-lg font-bold text-slate-900">Thank you</h1>
        <p className="mt-1 text-sm text-slate-600">We are confirming your payment. You can close this window and go back to AKAA PHARMACY.</p>
        <button onClick={() => window.close()} className="mt-4 rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-bold text-white">Close</button>
      </div>
    </div>
  );
}
