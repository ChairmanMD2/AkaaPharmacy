import { detachPush } from './push';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { friendly, isNetworkError, supabase } from './supabase';
import type { Profile } from './types';
import { clearCache, setCacheScope } from './cache';

const CACHE_KEY = 'akaa_profile';

interface AuthCtx {
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  offlineMode: boolean;
  recovery: boolean;
  mustChange: boolean;
  sendReset: (email: string) => Promise<string | null>;
  setPassword: (password: string) => Promise<string | null>;
  signIn: (email: string, password: string) => Promise<string | null>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}
const Ctx = createContext<AuthCtx>(null as unknown as AuthCtx);
export const useAuth = () => useContext(Ctx);

function readCache(): Profile | null {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch { return null; }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [offlineMode, setOfflineMode] = useState(false);
  const [recovery, setRecovery] = useState(false);

  const loadProfile = useCallback(async (s: Session | null) => {
    if (!s) { setProfile(null); return; }
    const { data, error } = await supabase.from('profiles').select('id,full_name,email,phone,role,job_role_id,branch_id,is_active').eq('id', s.user.id).maybeSingle();
    if (data) {
      // Permission rows are loaded from a server-side function; the cached role remains the fallback
      // while older previews or offline sessions do not yet have the RBAC migration.
      const { data: permissionKeys, error: permissionError } = await supabase.rpc('my_staff_permissions');
      const nextProfile: Profile = {
        ...(data as Profile),
        ...(permissionError ? {} : { permission_keys: Array.isArray(permissionKeys) ? permissionKeys : [] }),
      };
      setCacheScope(nextProfile.id);
      setProfile(nextProfile);
      localStorage.setItem(CACHE_KEY, JSON.stringify(nextProfile));
    } else if (error) {
      const c = readCache();
      if (c && c.id === s.user.id) { setCacheScope(c.id); setProfile(c); } // offline: use the last known profile
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      const { data } = await supabase.auth.getSession();
      if (!alive) return;
      if (data.session) {
        setSession(data.session);
        await loadProfile(data.session);
      } else if (!navigator.onLine) {
        // No usable session and no connection: allow the counter to keep selling with the cached profile.
        const c = readCache();
        if (c) { setCacheScope(c.id); setProfile(c); setOfflineMode(true); }
      }
      if (alive) setLoading(false);
    })();
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === 'PASSWORD_RECOVERY') setRecovery(true);
      if (event === 'SIGNED_OUT') { setProfile(null); localStorage.removeItem(CACHE_KEY); setCacheScope(null); void clearCache(); }
      else if (s) setTimeout(() => loadProfile(s), 0);
    });
    return () => { alive = false; sub.subscription.unsubscribe(); };
  }, [loadProfile]);

  // Keep delegated duties live: an administrator's role or permission change takes effect
  // in an already-open staff app without requiring the employee to sign out.
  useEffect(() => {
    if (!session?.user?.id || !profile?.id) return;
    const refresh = () => { void loadProfile(session); };
    const channel = supabase.channel('staff-access-' + profile.id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles', filter: 'id=eq.' + profile.id }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'staff_permission_assignments', filter: 'user_id=eq.' + profile.id }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'staff_permission_profiles', filter: 'user_id=eq.' + profile.id }, refresh);
    if (profile.job_role_id) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table: 'staff_job_role_permissions', filter: 'job_role_id=eq.' + profile.job_role_id }, refresh);
    }
    channel.subscribe();
    // Table events can be missed (offline, sleeping phone, dropped socket), so also refresh when the
    // window regains focus, the connection returns, and every 30 seconds while the app is visible.
    let refreshing = false;
    const safeRefresh = async () => {
      if (refreshing || !navigator.onLine || document.visibilityState === 'hidden') return;
      refreshing = true;
      try { await loadProfile(session); } finally { refreshing = false; }
    };
    const onVisible = () => { void safeRefresh(); };
    const timer = window.setInterval(onVisible, 30000);
    window.addEventListener('focus', onVisible);
    window.addEventListener('online', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('online', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      void supabase.removeChannel(channel);
    };
  }, [session, profile?.id, profile?.job_role_id, loadProfile]);

  // Sign-in goes through a server-side gate that counts wrong passwords (5 per email, 30 per network address, 15-minute lock).
  const signIn = useCallback(async (email: string, password: string) => {
    try {
      const { data, error } = await supabase.functions.invoke('auth-gate', { body: { action: 'login', email: email.trim(), password } });
      if (error) {
        let status = 0, msg = '';
        try { const r = (error as any).context; status = r?.status ?? 0; const j = await r?.json?.(); msg = j?.error ?? ''; } catch { /* no body */ }
        if (status === 400 || status === 401 || status === 429) return friendly(msg || 'Incorrect email or password.');
        if (status === 0 || isNetworkError(error)) return friendly('Failed to fetch').replace('This action needs the internet; try again when you are back online.', 'Sign in once while you are online.');
        // the gate is unavailable (not a rejection): fall back to a normal sign-in so staff are never locked out of their work
        const r = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        return r.error ? friendly(r.error.message) : null;
      }
      const sess = (data as any)?.session;
      if (!sess?.access_token) return 'Incorrect email or password.';
      const { error: e2 } = await supabase.auth.setSession({ access_token: sess.access_token, refresh_token: sess.refresh_token });
      return e2 ? friendly(e2.message) : null;
    } catch (e: any) {
      return friendly(e?.message || 'Failed to fetch').replace('This action needs the internet; try again when you are back online.', 'Sign in once while you are online.');
    }
  }, []);

  const signOut = useCallback(async () => {
    await detachPush();   // stop this person's alerts reaching this device
    await supabase.auth.signOut();
    setOfflineMode(false);
    setProfile(null);
  }, []);

  const sendReset = useCallback(async (email: string) => {
    try {
      const { error } = await supabase.functions.invoke('auth-gate', { body: { action: 'reset', email: email.trim() } });
      if (error) {
        let status = 0, msg = '';
        try { const r = (error as any).context; status = r?.status ?? 0; const j = await r?.json?.(); msg = j?.error ?? ''; } catch { /* no body */ }
        if (status === 429 || status === 400) return friendly(msg);
        if (status === 0 || isNetworkError(error)) return friendly('Failed to fetch');
        const r = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin });
        return r.error ? friendly(r.error.message) : null;
      }
      return null;
    } catch (e: any) { return friendly(e?.message || 'Failed to fetch'); }
  }, []);

  const setPassword = useCallback(async (password: string) => {
    const { error } = await supabase.auth.updateUser({ password, data: { must_change_password: false } });
    if (error) return friendly(error.message);
    setRecovery(false);
    return null;
  }, []);

  const refreshProfile = useCallback(async () => { await loadProfile(session); }, [session, loadProfile]);

  const mustChange = !!(session?.user?.user_metadata as any)?.must_change_password;
  const value = useMemo(
    () => ({ session, profile, loading, offlineMode, recovery, mustChange, sendReset, setPassword, signIn, signOut, refreshProfile }),
    [session, profile, loading, offlineMode, recovery, mustChange, sendReset, setPassword, signIn, signOut, refreshProfile],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
