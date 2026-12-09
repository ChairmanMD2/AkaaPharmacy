import { supabase, errMsg } from '../lib/supabase';

export type PayResult = { status: 'success' | 'failed' | 'pending' | 'redirected'; message?: string };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Open the payment window straight from a tap (browsers only allow it then). Returns null if the browser refused. */
export function openPayWindow(): Window | null {
  try { return window.open('', 'akaa_paystack', 'width=520,height=760'); } catch { return null; }
}

/**
 * Pays one order with Paystack without sending the customer away from the app:
 * the Paystack page opens in a small window, while this app keeps asking the server (never the browser) whether it was paid.
 * If the browser blocks the window, the customer is sent to Paystack and returned to /shop afterwards instead.
 */
export async function payOrderInApp(opts: { orderId: string; amount: number; email?: string; popup: Window | null; signal?: { cancelled: boolean } }): Promise<PayResult> {
  const { data, error } = await supabase.functions.invoke('paystack-init', {
    body: { action: 'init', purpose: 'order', order_id: opts.orderId, amount: opts.amount, email: opts.email, callback_url: window.location.origin + '/shop/payment-return' },
  });
  if (error) {
    let msg = errMsg(error);
    try { const j = await (error as any).context?.json?.(); if (j?.error) msg = j.error; } catch { /* keep generic */ }
    try { opts.popup?.close(); } catch { /* ignore */ }
    return { status: 'failed', message: msg };
  }
  if (!data?.authorization_url || !data?.reference) {
    try { opts.popup?.close(); } catch { /* ignore */ }
    return { status: 'failed', message: data?.error || 'Could not start the payment.' };
  }
  if (!opts.popup || opts.popup.closed) {
    window.location.assign(data.authorization_url);
    return { status: 'redirected' };
  }
  opts.popup.location.href = data.authorization_url;

  let closedAt = 0;
  for (let i = 0; i < 200 && !opts.signal?.cancelled; i++) {            // about 10 minutes
    await sleep(3000);
    try {
      const { data: v } = await supabase.functions.invoke('paystack-verify', { body: { reference: data.reference } });
      if (v?.status === 'success') { try { opts.popup.close(); } catch { /* ignore */ } return { status: 'success' }; }
      if (v?.status === 'failed') { try { opts.popup.close(); } catch { /* ignore */ } return { status: 'failed', message: v.message || 'The payment was not completed.' }; }
    } catch { /* a connection blip: keep watching */ }
    if (opts.popup.closed) { closedAt = closedAt || i; if (i - closedAt >= 4) break; }   // window closed: check a few more times, then stop
  }
  return { status: 'pending', message: 'We have not seen the payment yet. If you were charged, it will appear in My orders shortly.' };
}
