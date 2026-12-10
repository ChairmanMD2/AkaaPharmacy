import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from './supabase';
import { refreshPush } from './push';

export type AppNotification = {
  id: string; kind: string; severity: 'info' | 'success' | 'warning' | 'urgent';
  title: string; body: string | null; link: string | null; order_id: string | null; created_at: string; read_at: string | null;
};

const SEEN_KEY = (uid: string) => 'akaa_notif_seen_' + uid;
const MUTE_KEY = 'akaa_notif_muted';

export const soundMuted = () => { try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; } };
export const setSoundMuted = (m: boolean) => { try { localStorage.setItem(MUTE_KEY, m ? '1' : '0'); } catch { /* ignore */ } };

let audio: AudioContext | null = null;
/** A short two-tone chime. Urgent items get a triple chime. Browsers only allow sound after the person has touched the page once. */
export function playChime(severity: AppNotification['severity'] = 'info') {
  if (soundMuted()) return;
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    audio = audio ?? new Ctx();
    if (audio.state === 'suspended') void audio.resume();
    const ctx = audio;
    const notes = severity === 'urgent' ? [880, 1175, 880] : severity === 'warning' ? [660, 520] : [784, 1047];
    notes.forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      const t = ctx.currentTime + i * 0.16;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
      o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + 0.16);
    });
  } catch { /* sound is a courtesy, never an error */ }
}

/**
 * Live notifications for the signed-in person. Each one is announced exactly once (toast + chime + system notification
 * when the page is in the background), and stays in the list until read. Works for staff, riders and customers.
 */
export function useNotifications(userId: string | undefined, onAnnounce: (n: AppNotification) => void) {
  const [items, setItems] = useState<AppNotification[]>([]);
  const [available, setAvailable] = useState(true);
  const announced = useRef<Set<string>>(new Set());
  const announce = useRef(onAnnounce);
  announce.current = onAnnounce;

  const remember = (uid: string) => { try { localStorage.setItem(SEEN_KEY(uid), JSON.stringify([...announced.current].slice(-200))); } catch { /* ignore */ } };

  const fire = useCallback((n: AppNotification, uid: string) => {
    if (announced.current.has(n.id)) return;
    announced.current.add(n.id); remember(uid);
    announce.current(n);
    playChime(n.severity);
    try {
      if (document.visibilityState === 'hidden' && 'Notification' in window && Notification.permission === 'granted') {
        new Notification(n.title, { body: n.body ?? undefined, tag: n.id });
      }
    } catch { /* ignore */ }
  }, []);

  const load = useCallback(async (uid: string, first: boolean) => {
    const { data, error } = await supabase.from('app_notifications').select('id,kind,severity,title,body,link,order_id,created_at,read_at').order('created_at', { ascending: false }).limit(60);
    if (error) { setAvailable(false); return; }   // the notifications table is not on this server yet: stay quiet
    setAvailable(true);
    const rows = (data ?? []) as AppNotification[];
    setItems(rows);
    if (first) {
      // Anything unread that arrived while the app was closed is announced once, oldest first; older ones are only listed.
      const fresh = rows.filter((r) => !r.read_at && !announced.current.has(r.id) && Date.now() - new Date(r.created_at).getTime() < 15 * 60_000).reverse();
      fresh.slice(-3).forEach((r) => fire(r, uid));
      rows.forEach((r) => announced.current.add(r.id));
      remember(uid);
    }
  }, [fire]);

  useEffect(() => {
    if (!userId) { setItems([]); return; }
    try { announced.current = new Set(JSON.parse(localStorage.getItem(SEEN_KEY(userId)) || '[]')); } catch { announced.current = new Set(); }
    void load(userId, true);
    void refreshPush();   // keep this device's alerts tied to whoever is signed in
    const ch = supabase.channel('notifications-' + userId)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'app_notifications', filter: 'user_id=eq.' + userId }, (payload) => {
        const n = payload.new as AppNotification;
        setItems((cur) => [n, ...cur.filter((x) => x.id !== n.id)].slice(0, 60));
        fire(n, userId);
      })
      .subscribe();
    const onVisible = () => { if (document.visibilityState === 'visible') void load(userId, false); };
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(onVisible, 45000);
    return () => { void supabase.removeChannel(ch); document.removeEventListener('visibilitychange', onVisible); window.clearInterval(timer); };
  }, [userId, load, fire]);

  const markRead = useCallback(async (ids?: string[]) => {
    setItems((cur) => cur.map((n) => (!ids || ids.includes(n.id) ? { ...n, read_at: n.read_at ?? new Date().toISOString() } : n)));
    await supabase.rpc('notifications_mark_read', { p_ids: ids ?? null });
  }, []);

  return { items, unread: items.filter((n) => !n.read_at).length, markRead, available };
}

export async function askBrowserPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!('Notification' in window)) return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  try { return await Notification.requestPermission(); } catch { return 'denied'; }
}
