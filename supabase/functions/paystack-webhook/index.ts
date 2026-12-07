// Paystack webhook (backup confirmation path). Never trust the webhook payload as proof of payment:
// authenticate its signature, then independently verify the transaction against Paystack.
import { createClient } from 'npm:@supabase/supabase-js@2';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });


type Settle = { status: 'success' | 'pending' | 'failed'; message?: string };

async function finalizeCustomerOrder(admin: any, row: any, reference: string): Promise<boolean> {
  if (row.purpose !== 'order' || !row.order_id || !row.initiated_by) return true;
  const { data: owner } = await admin.from('profiles').select('role').eq('id', row.initiated_by).maybeSingle();
  if (owner?.role !== 'customer') return true;
  const { data, error } = await admin.rpc('finalize_customer_paystack_order', { p_reference: reference });
  return !error && data?.ok === true;
}

async function hmacHex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function safeHexEqual(expected: string, received: string): boolean {
  if (!/^[0-9a-f]{128}$/i.test(expected) || !/^[0-9a-f]{128}$/i.test(received)) return false;
  const a = expected.toLowerCase();
  const b = received.toLowerCase();
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

// Current Paystack signing secret format: t=<unix>,v1=<key-id>:<HMAC>.
// The signing secret is separate from the API secret and starts with whsec_.
async function verifyModernSignature(raw: string, header: string, signingSecret: string): Promise<boolean> {
  let timestamp = '';
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const at = part.indexOf('=');
    if (at < 1) continue;
    const key = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (key === 't') timestamp = value;
    if (key === 'v1') {
      const colon = value.indexOf(':');
      if (colon > 0) signatures.push(value.slice(colon + 1));
    }
  }
  if (!/^\d{10,}$/.test(timestamp) || !signatures.length) return false;
  const signedAt = Number(timestamp);
  if (!Number.isSafeInteger(signedAt) || Math.abs(Date.now() / 1000 - signedAt) > 300) return false;
  const expected = await hmacHex(signingSecret, timestamp + '.' + raw);
  return signatures.some((signature) => safeHexEqual(expected, signature));
}

// Legacy X-Paystack-Signature uses the transaction API secret and has no timestamp.
// Keep this fallback during Paystack's signing-secret migration period.
async function verifyLegacySignature(raw: string, header: string, apiSecret: string): Promise<boolean> {
  if (!/^[0-9a-f]{128}$/i.test(header)) return false;
  return safeHexEqual(await hmacHex(apiSecret, raw), header);
}

async function verifyWebhook(req: Request, raw: string, apiSecret: string): Promise<boolean> {
  const modernHeader = req.headers.get('paystack-signature');
  const modernSecret = Deno.env.get('PAYSTACK_WEBHOOK_SECRET');
  if (modernHeader && modernSecret) {
    if (await verifyModernSignature(raw, modernHeader, modernSecret)) return true;
  }

  const legacyHeader = req.headers.get('x-paystack-signature');
  if (legacyHeader && await verifyLegacySignature(raw, legacyHeader, apiSecret)) return true;

  // Unsigned requests, malformed signatures and signatures for a different body are rejected.
  return false;
}

/** Verify directly with Paystack before recording a success; amount and currency must match. */
async function settle(admin: any, ref: string, secret: string): Promise<Settle> {
  const { data: row } = await admin.from('paystack_transactions').select('*').eq('reference', ref).maybeSingle();
  if (!row) return { status: 'failed', message: 'Unknown payment reference.' };
  if (row.status === 'success') return await finalizeCustomerOrder(admin, row, ref)
    ? { status: 'success' }
    : { status: 'pending', message: 'Paystack is confirmed; the pharmacy order is still being finalized.' };
  if (row.status === 'failed') return { status: 'failed', message: row.gateway_response ?? 'The payment failed.' };

  let response: Response;
  try {
    response = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(ref)}`,
      { headers: { Authorization: `Bearer ${secret}` } },
    );
  } catch {
    return { status: 'pending', message: 'Could not reach Paystack.' };
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.status) {
    return { status: 'pending', message: payload?.message ?? 'Paystack did not confirm yet.' };
  }

  const data = payload.data ?? {};
  const now = new Date().toISOString();
  if (data.status === 'success') {
    const expectedAmount = Math.round(Number(row.amount) * 100);
    if (Number(data.amount) !== expectedAmount || (data.currency && data.currency !== row.currency)) {
      await admin.from('paystack_transactions').update({
        status: 'failed',
        gateway_response: 'Amount or currency did not match',
        verified_at: now,
      }).eq('reference', ref).eq('status', 'initiated');
      return { status: 'failed', message: 'The amount Paystack received does not match the payment record.' };
    }
    const { error: updateError } = await admin.from('paystack_transactions').update({
      status: 'success',
      channel: data.channel ?? null,
      gateway_response: data.gateway_response ?? null,
      paid_at: data.paid_at ?? now,
      verified_at: now,
    }).eq('reference', ref).eq('status', 'initiated');
    if (updateError) return { status: 'pending', message: 'Payment verified, but the payment record could not be updated.' };
    const { data: updatedRow } = await admin.from('paystack_transactions').select('*').eq('reference', ref).maybeSingle();
    if (updatedRow && !(await finalizeCustomerOrder(admin, updatedRow, ref))) {
      return { status: 'pending', message: 'Paystack is confirmed; the pharmacy order is still being finalized.' };
    }
    return { status: 'success' };
  }
  if (data.status === 'failed' || data.status === 'reversed') {
    await admin.from('paystack_transactions').update({
      status: 'failed',
      gateway_response: data.gateway_response ?? data.status,
      verified_at: now,
    }).eq('reference', ref).eq('status', 'initiated');
    return { status: 'failed', message: data.gateway_response ?? 'The payment failed.' };
  }
  return { status: 'pending' };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: { 'Access-Control-Allow-Origin': '*' } });
  }
  if (req.method !== 'POST') return json(405, { error: 'POST only' });

  const apiSecret = Deno.env.get('PAYSTACK_SECRET_KEY');
  if (!apiSecret) return json(503, { error: 'Paystack API secret is not configured.' });

  // Read the original body exactly once before parsing or processing it.
  const raw = await req.text();
  if (!(await verifyWebhook(req, raw, apiSecret))) return json(401, { error: 'Invalid or missing Paystack signature.' });

  let reference = '';
  try {
    const event = JSON.parse(raw);
    reference = String(event?.data?.reference ?? '');
  } catch {
    return json(400, { error: 'Invalid JSON payload.' });
  }

  if (reference) {
    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    // Always re-query Paystack; the webhook body itself never marks a payment as paid.
    try {
      await settle(admin, reference, apiSecret);
    } catch {
      // Return an error so Paystack retries a temporary reconciliation failure.
      return json(500, { error: 'Payment reconciliation failed. Please retry.' });
    }
  }

  return json(200, { ok: true });
});
