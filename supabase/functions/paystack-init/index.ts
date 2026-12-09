// Starts a Paystack payment. Staff can collect POS/order payments; customers can pay only their own approved online order.
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

type Settle = { status: 'success' | 'pending' | 'failed'; message?: string };

/**
 * Asks Paystack directly whether this payment really succeeded, and records the answer.
 * This is the ONLY place a payment becomes "success". The amount must match exactly what we asked for.
 */
async function settle(admin: any, ref: string, secret: string): Promise<Settle> {
  const { data: row } = await admin.from('paystack_transactions').select('*').eq('reference', ref).maybeSingle();
  if (!row) return { status: 'failed', message: 'Unknown payment reference.' };
  if (row.status === 'success') return { status: 'success' };
  if (row.status === 'failed') return { status: 'failed', message: row.gateway_response ?? 'The payment failed.' };

  let r: Response;
  try {
    r = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(ref)}`, { headers: { Authorization: `Bearer ${secret}` } });
  } catch { return { status: 'pending', message: 'Could not reach Paystack.' }; }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.status) return { status: 'pending', message: j?.message ?? 'Paystack did not confirm yet.' };

  const d = j.data ?? {};
  const now = new Date().toISOString();
  if (d.status === 'success') {
    const expected = Math.round(Number(row.amount) * 100);                    // Paystack amounts are in kobo
    if (Number(d.amount) !== expected || (d.currency && d.currency !== row.currency)) {
      await admin.from('paystack_transactions').update({ status: 'failed', gateway_response: 'Amount or currency did not match', verified_at: now }).eq('reference', ref);
      return { status: 'failed', message: 'The amount Paystack received does not match the sale. Contact your administrator.' };
    }
    await admin.from('paystack_transactions').update({
      status: 'success', channel: d.channel ?? null, gateway_response: d.gateway_response ?? null, paid_at: d.paid_at ?? now, verified_at: now,
    }).eq('reference', ref).eq('status', 'initiated');
    return { status: 'success' };
  }
  if (d.status === 'failed' || d.status === 'reversed') {
    await admin.from('paystack_transactions').update({ status: 'failed', gateway_response: d.gateway_response ?? d.status, verified_at: now }).eq('reference', ref).eq('status', 'initiated');
    return { status: 'failed', message: d.gateway_response ?? 'The payment failed.' };
  }
  return { status: 'pending' };            // not paid (yet): abandoned / ongoing / pending
}

const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newReference(): string {
  const b = crypto.getRandomValues(new Uint8Array(10));
  const d = new Date();
  const ymd = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return `AKP${ymd}${[...b].map((x) => ALNUM[x % ALNUM.length]).join('')}`;
}

async function reconcileCustomerOrderAttempt(admin: any, orderId: string, secret: string): Promise<'none' | 'pending' | 'paid' | 'error'> {
  const { data: prior, error: readError } = await admin.from('paystack_transactions')
    .select('reference,status,amount,currency')
    .eq('order_id', orderId).eq('purpose', 'order')
    .in('status', ['initiated', 'success'])
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (readError) return 'error';
  if (!prior) return 'none';

  if (prior.status === 'success') {
    const { data, error } = await admin.rpc('finalize_customer_paystack_order', { p_reference: prior.reference });
    return !error && data?.ok === true ? 'paid' : 'error';
  }

  let response: Response;
  try {
    response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(prior.reference)}`, {
      headers: { Authorization: `Bearer ${secret}` },
    });
  } catch {
    return 'pending';
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.status) {
    const message = String(payload?.message ?? 'Paystack could not find the previous reference.');
    if (response.status === 404 && /not found|does not exist/i.test(message)) {
      const { error } = await admin.from('paystack_transactions').update({
        status: 'failed', gateway_response: message, verified_at: new Date().toISOString(),
      }).eq('reference', prior.reference).eq('status', 'initiated');
      return error ? 'error' : 'none';
    }
    return 'pending';
  }

  const payment = payload.data ?? {};
  const now = new Date().toISOString();
  if (payment.status === 'success') {
    const expected = Math.round(Number(prior.amount) * 100);
    if (Number(payment.amount) !== expected || payment.currency !== prior.currency) {
      await admin.from('paystack_transactions').update({
        status: 'failed', gateway_response: 'Amount or currency did not match during retry reconciliation', verified_at: now,
      }).eq('reference', prior.reference).eq('status', 'initiated');
      return 'error';
    }
    const { error: updateError } = await admin.from('paystack_transactions').update({
      status: 'success', channel: payment.channel ?? null,
      gateway_response: payment.gateway_response ?? null,
      paid_at: payment.paid_at ?? now, verified_at: now,
    }).eq('reference', prior.reference).eq('status', 'initiated');
    if (updateError) return 'error';
    const { data, error } = await admin.rpc('finalize_customer_paystack_order', { p_reference: prior.reference });
    return !error && data?.ok === true ? 'paid' : 'error';
  }

  if (['failed', 'reversed', 'abandoned'].includes(String(payment.status))) {
    const { error } = await admin.from('paystack_transactions').update({
      status: 'failed', gateway_response: payment.gateway_response ?? payment.status, verified_at: now,
    }).eq('reference', prior.reference).eq('status', 'initiated');
    return error ? 'error' : 'none';
  }

  return 'pending';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'POST only' });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const caller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
    const { data: who } = await caller.auth.getUser();
    if (!who?.user) return json(401, { error: 'Please sign in again.' });
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: me } = await admin.from('profiles').select('id,role,is_active,branch_id').eq('id', who.user.id).maybeSingle();
    if (!me?.is_active || !['admin', 'pharmacist', 'cashier', 'customer'].includes(me.role)) return json(403, { error: 'Not allowed.' });

    const secret = Deno.env.get('PAYSTACK_SECRET_KEY');
    const body = await req.json().catch(() => ({}));
    if (body.action === 'status') return json(200, { configured: Boolean(secret) });
    if (!secret) return json(503, { error: 'Paystack is not set up yet. An administrator must add the Paystack secret key on the server.' });

    const purpose = body.purpose === 'order' ? 'order' : 'pos';
    if (me.role === 'customer' && purpose !== 'order') return json(403, { error: 'Customer accounts can only pay for their own online orders.' });

    let order_id: string | null = null;
    let paymentBranchId: string | null = me.branch_id ?? null;
    let expectedAmount: number | null = null;

    if (purpose === 'order') {
      const { data: o } = await admin.from('orders')
        .select('id,branch_id,created_by,channel,status,review_status,total,customer_payment_status,customer_payment_submitted_at')
        .eq('id', String(body.order_id ?? '')).maybeSingle();
      if (!o) return json(400, { error: 'Order not found.' });

      if (me.role === 'customer') {
        if (o.created_by !== me.id || o.channel !== 'online') return json(403, { error: 'You can only pay for your own online order.' });
        if (o.status !== 'allocated' || o.review_status !== 'approved') return json(409, { error: 'The pharmacy must approve and reserve your order before payment.' });
        if (o.customer_payment_status === 'paid') return json(409, { error: 'This order is already paid.' });
        if (o.customer_payment_submitted_at) return json(409, { error: 'A payment submission is already awaiting pharmacy review.' });
        expectedAmount = Number(o.total);
        paymentBranchId = o.branch_id;
      } else if (me.role !== 'admin' && o.branch_id !== me.branch_id) {
        return json(403, { error: 'Not allowed.' });
      }
      order_id = o.id;
      if (me.role === 'customer') {
        const previous = await reconcileCustomerOrderAttempt(admin, order_id, secret);
        if (previous === 'paid') return json(409, { error: 'This order already has a confirmed Paystack payment. Refresh your orders.' });
        if (previous === 'pending') return json(409, { error: 'A previous payment is still processing. Do not start another payment; refresh this page shortly.' });
        if (previous === 'error') return json(503, { error: 'The previous payment needs reconciliation by the pharmacy. No new payment was started.' });
      }
    }

    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount < 100) return json(400, { error: 'The amount must be at least 100.' });
    if (amount > 20000000) return json(400, { error: 'That amount is too large for a single payment.' });
    if (expectedAmount !== null && Math.abs(amount - expectedAmount) > 0.009) {
      return json(400, { error: 'The payment amount must exactly match the approved order total.' });
    }
    const email = (typeof body.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim())) ? body.email.trim() : (who.user.email ?? 'customer@example.com');

    // only allow returning to our own site
    let callback_url: string | undefined;
    try { const cb = new URL(String(body.callback_url ?? '')); if (cb.origin === req.headers.get('origin')) callback_url = cb.toString(); } catch { /* none */ }

    const reference = newReference();
    const transaction = {
      reference, branch_id: paymentBranchId, purpose, amount, currency: 'NGN',
      customer_email: email, status: 'initiated', initiated_by: me.id, order_id,
    };

    // Create order attempts before calling the gateway. A partial unique index allows
    // only one open order checkout, including when two requests arrive at the same time.
    let orderAttemptRecorded = false;
    if (purpose === 'order') {
      const { error } = await admin.from('paystack_transactions').insert(transaction);
      if (error) {
        if (error.code === '23505') return json(409, { error: 'A payment attempt is already open for this order. Complete or reconcile that attempt before trying again.' });
        return json(500, { error: 'Could not safely reserve a payment attempt: ' + error.message });
      }
      orderAttemptRecorded = true;
    }

    let res: Response;
    try {
      res = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, amount: Math.round(amount * 100), currency: 'NGN', reference, callback_url, metadata: { purpose, order_id, branch_id: paymentBranchId, initiated_by: me.id, customer_order: me.role === 'customer' } }),
      });
    } catch {
      // The gateway may have accepted the request even when this connection timed out.
      // Keep the order attempt open; the next request verifies this reference before retrying.
      return json(502, { error: purpose === 'order' ? 'Checkout could not be confirmed. Do not start another payment; the pharmacy will reconcile this attempt.' : 'Could not reach Paystack.' });
    }
    const j = await res.json().catch(() => null);
    if (!res.ok || !j?.status || !j?.data?.authorization_url) {
      if (orderAttemptRecorded) {
        await admin.from('paystack_transactions').update({
          status: 'failed', gateway_response: j?.message ?? 'Paystack did not initialize the checkout', verified_at: new Date().toISOString(),
        }).eq('reference', reference).eq('status', 'initiated');
      }
      return json(502, { error: j?.message ?? 'Paystack could not start the payment.' });
    }

    if (!orderAttemptRecorded) {
      const { error } = await admin.from('paystack_transactions').insert(transaction);
      if (error) return json(500, { error: 'Could not record the payment: ' + error.message });
    }
    return json(200, { reference, authorization_url: j.data.authorization_url });
  } catch (e) {
    return json(500, { error: 'Unexpected error: ' + (e instanceof Error ? e.message : String(e)) });
  }
});
