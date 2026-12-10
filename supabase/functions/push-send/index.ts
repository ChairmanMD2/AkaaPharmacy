// Delivers one notification to every device the person switched alerts on for. Called by the database (a trigger) with a
// shared secret, never by an app.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const toBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const toB64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const same = (a: string, b: string) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };

async function ensureKeys(admin: any) {
  const read = async () => (await admin.from('push_config').select('public_key,private_jwk,hook_secret').eq('id', true).maybeSingle()).data;
  let cfg = await read();
  if (cfg?.public_key && cfg?.private_jwk) return cfg;
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey) as JsonWebKey;
  const raw = new Uint8Array(65); raw[0] = 4; raw.set(toBytes(jwk.x!), 1); raw.set(toBytes(jwk.y!), 33);
  await admin.from('push_config').update({ public_key: toB64u(raw), private_jwk: jwk }).eq('id', true).is('public_key', null);
  cfg = await read();
  return cfg;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'POST only' });
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
    const cfg = await ensureKeys(admin);
    const sent = req.headers.get('x-push-secret') ?? '';
    if (!cfg?.hook_secret || !same(sent, cfg.hook_secret)) return json(401, { error: 'Not allowed.' });
    if (!cfg.public_key || !cfg.private_jwk?.d) return json(500, { error: 'Keys missing.' });

    const n = await req.json().catch(() => ({}));
    const userId = String(n.user_id ?? '');
    if (!userId) return json(400, { error: 'user_id is required.' });
    const { data: subs } = await admin.from('push_subscriptions').select('id,endpoint,p256dh,auth').eq('user_id', userId);
    if (!subs?.length) return json(200, { sent: 0 });

    // riders keep their chat inside the courier app
    let link = String(n.link ?? '/') || '/';
    if (link.startsWith('/chat')) {
      const { data: p } = await admin.from('profiles').select('role').eq('id', userId).maybeSingle();
      if (p?.role === 'courier' || p?.role === 'rider') link = '/courier#chat';
    }
    const payload = JSON.stringify({ title: String(n.title ?? 'AKAA PHARMACY').slice(0, 120), body: String(n.body ?? '').slice(0, 300), link, tag: String(n.id ?? ''), severity: String(n.severity ?? 'info') });
    webpush.setVapidDetails('mailto:musaakaa@gmail.com', cfg.public_key, cfg.private_jwk.d);

    let ok = 0, gone: string[] = [];
    await Promise.all(subs.map(async (s: any) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400, urgency: n.severity === 'urgent' ? 'high' : 'normal' });
        ok++;
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) gone.push(s.id);   // the device removed its subscription
      }
    }));
    if (gone.length) await admin.from('push_subscriptions').delete().in('id', gone);
    return json(200, { sent: ok, removed: gone.length });
  } catch (_e) {
    return json(500, { error: 'Something went wrong.' });
  }
});
