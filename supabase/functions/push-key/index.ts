// Gives a signed-in app the public key it needs to switch on push alerts. The signing keys are created here the first time
// and kept only in the server-side push_config table (never sent to any app).
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const toBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const toB64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function ensureKeys(admin: any): Promise<{ public_key: string; private_jwk: any; hook_secret: string }> {
  const read = async () => (await admin.from('push_config').select('public_key,private_jwk,hook_secret').eq('id', true).maybeSingle()).data;
  let cfg = await read();
  if (cfg?.public_key && cfg?.private_jwk) return cfg;
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey) as JsonWebKey;
  const raw = new Uint8Array(65); raw[0] = 4; raw.set(toBytes(jwk.x!), 1); raw.set(toBytes(jwk.y!), 33);
  await admin.from('push_config').update({ public_key: toB64u(raw), private_jwk: jwk }).eq('id', true).is('public_key', null);   // only the first writer wins
  cfg = await read();
  return cfg;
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
    const cfg = await ensureKeys(admin);
    if (!cfg?.public_key) return json(500, { error: 'Alerts are not ready yet. Please try again.' });
    return json(200, { public_key: cfg.public_key });
  } catch (_e) {
    return json(500, { error: 'Something went wrong. Please try again.' });
  }
});
