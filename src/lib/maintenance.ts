import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import { isOnline, onReconnect } from './connectivity';

/** True when the server refused something only because the administrator has paused the system. */
export const isPausedError = (err: unknown) => /SYSTEM_PAUSED/.test(String((err as any)?.message ?? err ?? ''));

export interface PauseState { on: boolean; message: string; since?: string | null }
let current: PauseState = { on: false, message: '' };
const listeners = new Set<() => void>();
const set = (s: PauseState) => { if (s.on !== current.on || s.message !== current.message) { current = s; listeners.forEach((l) => l()); } };

export async function refreshPause() {
  if (!isOnline()) return;
  try {
    const { data } = await supabase.rpc('maintenance_status');
    if (data) set({ on: !!(data as any).on, message: String((data as any).message ?? ''), since: (data as any).since ?? null });
  } catch { /* offline: keep the last known state */ }
}

/** Is the system paused for maintenance right now? Rechecked every 30 s, after reconnecting, and whenever the server refuses for that reason. */
export function usePaused(): PauseState {
  const [s, setS] = useState(current);
  useEffect(() => {
    const l = () => setS(current);
    listeners.add(l);
    void refreshPause();
    const t = setInterval(() => { void refreshPause(); }, 30000);
    const off = onReconnect(() => { void refreshPause(); });
    return () => { listeners.delete(l); clearInterval(t); off(); };
  }, []);
  return s;
}
