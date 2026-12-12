// Sign-in and password-reset gate with server-side rate limiting (the browser cannot skip or reset these counters).
//  login: 5 wrong passwords per email and 30 per network address within 15 minutes, then a lockout until the oldest one ages out.
//  reset: 3 reset emails per address per hour and 20 per network address per hour.
// Responses never say whether an email has an account.
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra } });

// Where a password-reset link may send people. Add the new web address here when the domain changes.
const ALLOWED_ORIGINS = ['https://akaa-pharmacy.vercel.app', 'https://akaapharmacy.com', 'https://www.akaapharmacy.com', 'https://localhost', 'http://localhost:5173', 'http://localhost:4173'];

const LOGIN_WINDOW_MS = 15 * 60_000, LOGIN_MAX_EMAIL = 5, LOGIN_MAX_IP = 30;
const RESET_WINDOW_MS = 60 * 60_000, RESET_MAX_EMAIL = 3, RESET_MAX_IP = 20;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'POST only' });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
    const anon = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } });
    const body = await req.json().catch(() => ({}));
    const email = String(body.email ?? '').trim().toLowerCase();
    const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || req.headers.get('cf-connecting-ip') || 'unknown';
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email)) return json(400, { error: 'Enter a valid email address.' });

    if (Math.random() < 0.02) await admin.from('auth_attempts').delete().lt('at', new Date(Date.now() - 2 * 86400_000).toISOString());   // housekeeping

    // how many recent hits, and when does the oldest one stop counting
    const hits = async (kind: 'login' | 'reset', by: 'email' | 'ip', value: string, windowMs: number, failuresOnly: boolean) => {
      let q = admin.from('auth_attempts').select('at').eq('kind', kind).eq(by, value).gte('at', new Date(Date.now() - windowMs).toISOString()).order('at', { ascending: true });
      if (failuresOnly) q = q.eq('ok', false);
      const { data } = await q;
      return { n: data?.length ?? 0, oldest: data?.[0]?.at ? new Date(data[0].at).getTime() : Date.now() };
    };
    const wait = (oldest: number, windowMs: number) => Math.max(1, Math.ceil((oldest + windowMs - Date.now()) / 60_000));

    if (body.action === 'login') {
      const password = String(body.password ?? '');
      if (!password || password.length > 200) return json(400, { error: 'Enter your password.' });
      const [e, i] = await Promise.all([hits('login', 'email', email, LOGIN_WINDOW_MS, true), hits('login', 'ip', ip, LOGIN_WINDOW_MS, true)]);
      if (e.n >= LOGIN_MAX_EMAIL || i.n >= LOGIN_MAX_IP) {
        const mins = wait(e.n >= LOGIN_MAX_EMAIL ? e.oldest : i.oldest, LOGIN_WINDOW_MS);
        return json(429, { error: `Too many sign-in attempts. For your safety, try again in ${mins} minute${mins === 1 ? '' : 's'}.`, retry_after_minutes: mins }, { 'Retry-After': String(mins * 60) });
      }
      const { data, error } = await anon.auth.signInWithPassword({ email, password });
      if (error || !data.session) {
        await admin.from('auth_attempts').insert({ kind: 'login', email, ip, ok: false });
        const left = Math.max(0, LOGIN_MAX_EMAIL - (e.n + 1));
        return json(401, { error: left > 0 && left <= 2 ? `Incorrect email or password. ${left} ${left === 1 ? 'try' : 'tries'} left before a temporary lock.` : 'Incorrect email or password.' });
      }
      await admin.from('auth_attempts').delete().eq('kind', 'login').eq('email', email).eq('ok', false);
      await admin.from('auth_attempts').insert({ kind: 'login', email, ip, ok: true });
      return json(200, { session: { access_token: data.session.access_token, refresh_token: data.session.refresh_token } });
    }

    if (body.action === 'reset') {
      const [e, i] = await Promise.all([hits('reset', 'email', email, RESET_WINDOW_MS, false), hits('reset', 'ip', ip, RESET_WINDOW_MS, false)]);
      if (e.n >= RESET_MAX_EMAIL || i.n >= RESET_MAX_IP) {
        const mins = wait(e.n >= RESET_MAX_EMAIL ? e.oldest : i.oldest, RESET_WINDOW_MS);
        return json(429, { error: `Too many reset requests. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, retry_after_minutes: mins }, { 'Retry-After': String(mins * 60) });
      }
      await admin.from('auth_attempts').insert({ kind: 'reset', email, ip, ok: true });
      const origin = req.headers.get('origin') ?? '';
      const redirectTo = ALLOWED_ORIGINS.includes(origin) ? origin : undefined;   // never an address the caller made up
      await anon.auth.resetPasswordForEmail(email, redirectTo ? { redirectTo } : undefined).catch(() => null);
      return json(200, { ok: true });       // same answer whether or not the account exists
    }
    return json(400, { error: 'Unknown request.' });
  } catch {
    return json(500, { error: 'Something went wrong. Please try again.' });
  }
});
