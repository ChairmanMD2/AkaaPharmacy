// Admin-only account management. Runs server-side with the service-role key (never exposed to the browser).
// Every request is authenticated with the caller's JWT, and the caller must be an ACTIVE ADMIN.
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const ROLES = ['admin', 'pharmacist', 'cashier', 'inventory_officer', 'courier', 'rider', 'customer'];   // 'customer' = a shop app account
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; // no look-alike characters

function tempPassword(len = 12): string {
  let out = '';
  while (out.length < len) {
    const bytes = crypto.getRandomValues(new Uint8Array(len * 2));
    for (const b of bytes) {
      if (b < 224 && out.length < len) out += ALPHABET[b % ALPHABET.length]; // 224 = 4 * 56: no modulo bias
    }
  }
  return out;
}


const MAX_FAILS = 5, WINDOW_MS = 15 * 60_000;
/** Re-checks the administrator's own password for dangerous actions (counts failures, locks after 5 in 15 minutes). */
async function checkAdminPassword(admin: any, url: string, anonKey: string, email: string, password: string): Promise<string | null> {
  if (!password) return 'Enter your password to confirm this action.';
  const e = email.toLowerCase();
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const { data: fails } = await admin.from('auth_attempts').select('at').eq('kind', 'login').eq('email', e).eq('ok', false).gte('at', since);
  if ((fails?.length ?? 0) >= MAX_FAILS) return 'Too many wrong passwords. Please wait 15 minutes and try again.';
  const probe = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await probe.auth.signInWithPassword({ email: e, password });
  if (error) { await admin.from('auth_attempts').insert({ kind: 'login', email: e, ip: 'admin-confirm', ok: false }); return 'That password is not correct.'; }
  await admin.from('auth_attempts').delete().eq('kind', 'login').eq('email', e).eq('ok', false);
  return null;
}
async function activeAdminCount(admin: any): Promise<number> {
  const { count } = await admin.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'admin').eq('is_active', true);
  return count ?? 0;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'POST only' });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
    const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const authHeader = req.headers.get('Authorization') ?? '';
    const caller = createClient(url, anon, { global: { headers: { Authorization: authHeader } } });
    const { data: who, error: whoErr } = await caller.auth.getUser();
    if (whoErr || !who?.user) return json(401, { error: 'Please sign in again.' });

    const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: me } = await admin.from('profiles').select('id,role,is_active').eq('id', who.user.id).maybeSingle();
    if (!me || !me.is_active || me.role !== 'admin') return json(403, { error: 'Only an administrator can do this.' });

    const body = await req.json().catch(() => ({}));

    if (body.action === 'create_user') {
      const email = String(body.email ?? '').trim().toLowerCase();
      const full_name = String(body.full_name ?? '').trim();
      const role = String(body.role ?? '');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: 'Enter a valid email address.' });
      if (!full_name) return json(400, { error: 'Full name is required.' });
      if (!ROLES.includes(role)) return json(400, { error: 'Choose a valid role.' });
      if (role === 'admin') return json(403, { error: 'The General administrator account is reserved for the designated pharmacy owner. Choose a delegated staff title instead.' });
      const branch_id = body.branch_id ? String(body.branch_id) : null;
      const password = tempPassword();

      const { data: created, error: cErr } = await admin.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { full_name, must_change_password: true },
      });
      if (cErr || !created?.user) {
        const msg = /already|registered|exists/i.test(cErr?.message ?? '') ? 'A user with this email already exists.' : 'Could not create the user.';
        return json(400, { error: msg });
      }
      const { error: pErr } = await admin.from('profiles').update({
        full_name, role, branch_id, phone: body.phone ? String(body.phone).trim() : null, is_active: true,
      }).eq('id', created.user.id);
      if (pErr) {
        await admin.auth.admin.deleteUser(created.user.id); // roll back so no half-created account is left
        return json(500, { error: 'Could not set up the account. Please try again.' });
      }
      await admin.from('audit_log').insert({ actor: me.id, action: 'create_user', table_name: 'profiles', record_id: created.user.id, new_data: { email, role } }).then(() => null, () => null);
      return json(200, { id: created.user.id, email, temp_password: password });
    }

    if (body.action === 'set_password') {
      const user_id = String(body.user_id ?? '');
      if (!user_id) return json(400, { error: 'user_id is required.' });
      const { data: target, error: gErr } = await admin.auth.admin.getUserById(user_id);
      if (gErr || !target?.user) return json(404, { error: 'User not found.' });
      const password = tempPassword();
      const { error: uErr } = await admin.auth.admin.updateUserById(user_id, {
        password,
        user_metadata: { ...(target.user.user_metadata ?? {}), must_change_password: true },
      });
      if (uErr) return json(400, { error: 'Could not reset the password.' });
      if (user_id !== me.id) await admin.rpc('revoke_user_sessions', { p_user: user_id });   // anyone already signed in with the old password is signed out
      await admin.from('audit_log').insert({ actor: me.id, action: 'reset_password', table_name: 'auth', record_id: user_id, new_data: { email: target.user.email } }).then(() => null, () => null);
      return json(200, { id: user_id, email: target.user.email, temp_password: password });
    }

    if (body.action === 'set_suspended') {
      const user_id = String(body.user_id ?? '');
      const suspend = body.suspended === true;
      if (!user_id) return json(400, { error: 'user_id is required.' });
      if (user_id === me.id) return json(400, { error: 'You cannot suspend your own account.' });
      const { data: t } = await admin.from('profiles').select('id,role,is_active,email').eq('id', user_id).maybeSingle();
      if (!t) return json(404, { error: 'User not found.' });
      if (suspend && t.role === 'admin' && t.is_active && (await activeAdminCount(admin)) <= 1) return json(400, { error: 'This is the last active administrator, so it cannot be suspended.' });
      const { error: pErr } = await admin.from('profiles').update({ is_active: !suspend }).eq('id', user_id);
      if (pErr) return json(500, { error: 'Could not update the account.' });
      await admin.auth.admin.updateUserById(user_id, { ban_duration: suspend ? '876000h' : 'none' });
      if (suspend) await admin.rpc('revoke_user_sessions', { p_user: user_id });       // signed out everywhere, right now
      await admin.from('audit_log').insert({ actor: me.id, action: suspend ? 'suspend_user' : 'reactivate_user', table_name: 'profiles', record_id: user_id, new_data: { email: t.email } }).then(() => null, () => null);
      return json(200, { ok: true, suspended: suspend });
    }

    if (body.action === 'sign_out_user') {
      const user_id = String(body.user_id ?? '');
      if (!user_id) return json(400, { error: 'user_id is required.' });
      const { data: n } = await admin.rpc('revoke_user_sessions', { p_user: user_id });
      return json(200, { ok: true, sessions_ended: n ?? 0 });
    }

    if (body.action === 'delete_user') {
      const user_id = String(body.user_id ?? '');
      if (!user_id) return json(400, { error: 'user_id is required.' });
      if (user_id === me.id) return json(400, { error: 'You cannot delete your own account.' });
      const bad = await checkAdminPassword(admin, url, anon, who.user.email ?? '', String(body.password ?? ''));
      if (bad) return json(403, { error: bad });
      const { data: t } = await admin.from('profiles').select('id,role,is_active,email,full_name').eq('id', user_id).maybeSingle();
      if (!t) return json(404, { error: 'User not found.' });
      if (t.role === 'admin' && t.is_active && (await activeAdminCount(admin)) <= 1) return json(400, { error: 'This is the last active administrator, so it cannot be deleted.' });
      await admin.rpc('revoke_user_sessions', { p_user: user_id });
      const { error: dErr } = await admin.auth.admin.deleteUser(user_id);
      if (dErr) {
        // the person has sales, stock entries or deliveries on record: those must be kept, so the account is closed instead
        await admin.from('profiles').update({ is_active: false }).eq('id', user_id);
        await admin.auth.admin.updateUserById(user_id, { ban_duration: '876000h' });
        await admin.from('audit_log').insert({ actor: me.id, action: 'archive_user', table_name: 'profiles', record_id: user_id, new_data: { email: t.email, name: t.full_name } }).then(() => null, () => null);
        return json(200, { ok: true, archived: true });
      }
      await admin.from('audit_log').insert({ actor: me.id, action: 'delete_user', table_name: 'profiles', record_id: user_id, old_data: { email: t.email, name: t.full_name, role: t.role } }).then(() => null, () => null);
      return json(200, { ok: true, deleted: true });
    }

    if (body.action === 'set_maintenance') {
      const bad = await checkAdminPassword(admin, url, anon, who.user.email ?? '', String(body.password ?? ''));
      if (bad) return json(403, { error: bad });
      const on = body.on === true;
      const message = String(body.message ?? '').trim().slice(0, 300);
      const value = { on, message, since: on ? new Date().toISOString() : null, by: who.user.email ?? null };
      const { error: sErr } = await admin.from('app_settings').upsert({ key: 'maintenance', value }, { onConflict: 'key' });
      if (sErr) return json(500, { error: 'Could not change the system state.' });
      await admin.from('audit_log').insert({ actor: me.id, action: on ? 'pause_system' : 'resume_system', table_name: 'app_settings', record_id: 'maintenance', new_data: value }).then(() => null, () => null);
      return json(200, { ok: true, on });
    }

    if (body.action === 'sign_out_all') {
      const bad = await checkAdminPassword(admin, url, anon, who.user.email ?? '', String(body.password ?? ''));
      if (bad) return json(403, { error: bad });
      const { data: n } = await admin.rpc('revoke_all_sessions_except', { p_keep: me.id });
      await admin.from('audit_log').insert({ actor: me.id, action: 'sign_out_everyone', table_name: 'auth', record_id: me.id, new_data: { sessions_ended: n ?? 0 } }).then(() => null, () => null);
      return json(200, { ok: true, sessions_ended: n ?? 0 });
    }

    return json(400, { error: 'Unknown action.' });
  } catch (_e) {
    return json(500, { error: 'Something went wrong. Please try again.' });
  }
});
