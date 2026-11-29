import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const configured = Boolean(url && key);

export const supabase = createClient(url ?? 'http://localhost', key ?? 'missing', {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'akaa_auth' },
});

/** True when an error looks like "no connection" rather than a server-side rejection. */
export function isNetworkError(err: unknown): boolean {
  const msg = String((err as any)?.message ?? err ?? '');
  return !navigator.onLine || /failed to fetch|networkerror|network request failed|load failed|fetch failed|timeout/i.test(msg);
}

/**
 * Turns anything the server or the network can throw into wording a pharmacy worker should see.
 * Messages that were written for people (for example "Only 3 left in stock") pass through unchanged;
 * technical ones (database, permissions, sessions) become plain sentences and never reach the screen.
 */
export function friendly(raw: string, code?: string): string {
  const m = String(raw ?? '').trim();
  if (!m) return 'Something went wrong. Please try again.';
  if (/failed to fetch|networkerror|network request failed|load failed|fetch failed|timeout|timed out/i.test(m)) return 'No connection right now. This action needs the internet; try again when you are back online.';
  if (/SYSTEM_PAUSED/.test(m)) return 'The system is paused for maintenance. Your work is saved on this device and will upload when it resumes.';
  if (/invalid login credentials/i.test(m)) return 'Incorrect email or password.';
  if (/jwt|token (is )?(expired|invalid)|refresh token|session (has )?(expired|not found)|not authenticated|auth session missing/i.test(m)) return 'Your session has ended. Please sign in again.';
  if (/not authori[sz]ed|permission denied|row-level security|row level security|violates row|insufficient privilege|42501|forbidden/i.test(m) || code === '42501') return 'You do not have permission to do that.';
  if (/paystack is not set up|secret key/i.test(m)) return 'Online card payments are not switched on yet. Please ask your administrator.';
  if (/duplicate key|unique constraint|already exists/i.test(m) || code === '23505') return /already (been )?(received|used)/i.test(m) ? m : 'That already exists, so it was not saved again.';
  if (/foreign key|still referenced|violates foreign/i.test(m) || code === '23503') return 'This is in use elsewhere, so it cannot be changed or removed.';
  if (/null value|not-null|invalid input|violates check|out of range|malformed|invalid uuid|numeric field overflow/i.test(m) || /^(22|23)/.test(code ?? '')) return 'Some details are missing or not valid. Please check them and try again.';
  if (/rate limit|too many requests|over_email|email rate/i.test(m)) return 'Too many requests. Please wait a few minutes and try again.';
  // technical wording that must not be shown (database, API, runtime)
  if (/pgrst|postgres|schema cache|relation |column |function .*(does not exist|public\.)|syntax error|\bsql\b|supabase|edge function|non-2xx|deno|typeerror|referenceerror|undefined is not|cannot read|unexpected token|\bat \w+\.|stack|ECONN|ENOTFOUND|certificate|cors/i.test(m) || /^(PGRST|42|XX|08|53|54|55|57|58|2[0-9]{4}$)/.test(code ?? '') && code !== 'P0001') {
    return 'Something went wrong on our side. Please try again, and tell your administrator if it keeps happening.';
  }
  return m;
}

export function errMsg(err: unknown): string {
  if (isNetworkError(err)) return friendly('Failed to fetch');
  const e = err as any;
  return friendly(e?.message || e?.error_description || String(err), e?.code);
}

/** Calls the admin-only account function (runs server-side with the service key). */
export async function callAdmin<T = any>(body: Record<string, unknown>): Promise<{ data?: T; error?: string }> {
  const { data, error } = await supabase.functions.invoke('admin-users', { body });
  if (error) {
    let msg = error.message;
    try { const j = await (error as any).context?.json?.(); if (j?.error) msg = j.error; } catch { /* keep the generic message */ }
    return { error: friendly(msg) };
  }
  if ((data as any)?.error) return { error: friendly((data as any).error) };
  return { data: data as T };
}

/** Fetch every row of a query, 1000 at a time. */
export async function fetchAll<T = any>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw error;
    if (!data?.length) break;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}
