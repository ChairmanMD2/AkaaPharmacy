import { supabase } from './supabase';

/**
 * Alerts for when the app is closed (Web Push). The phone's own notification service delivers them, so they arrive even when
 * the app is not open. It needs the installed web app or a browser that supports it; on an iPhone the app must be added to the
 * Home Screen first.
 */
export type PushStatus = 'unsupported' | 'blocked' | 'off' | 'on';

export const pushSupported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export function keyToBytes(base64Url: string): Uint8Array {
  const pad = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const raw = atob((base64Url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
const toB64u = (buf: ArrayBuffer | null) => (buf ? btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : '');

async function registration() {
  return Promise.race([navigator.serviceWorker.ready, new Promise<null>((res) => setTimeout(() => res(null), 4000))]);
}

export async function pushStatus(): Promise<PushStatus> {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await registration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

async function send(sub: PushSubscription): Promise<string | null> {
  const { error } = await supabase.rpc('push_subscribe', { p_endpoint: sub.endpoint, p_p256dh: toB64u(sub.getKey('p256dh')), p_auth: toB64u(sub.getKey('auth')), p_ua: navigator.userAgent });
  return error ? 'Alerts could not be saved. Please try again.' : null;
}

export async function enablePush(): Promise<{ ok: boolean; message?: string }> {
  if (!pushSupported()) return { ok: false, message: 'This phone or browser cannot show alerts when the app is closed. On an iPhone, add the app to your Home Screen first.' };
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (perm !== 'granted') return { ok: false, message: 'Alerts are blocked. Allow notifications for this app in your phone or browser settings, then try again.' };
  const reg = await registration();
  if (!reg) return { ok: false, message: 'The app is still getting ready. Please try again in a moment.' };
  const { data, error } = await supabase.functions.invoke('push-key', { body: {} });
  const key = (data as { public_key?: string } | null)?.public_key;
  if (error || !key) return { ok: false, message: 'Alerts are not available right now. Please try again later.' };
  let sub = await reg.pushManager.getSubscription();
  try { if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyToBytes(key) as BufferSource }); }
  catch { return { ok: false, message: 'This device would not switch alerts on. Please try again.' }; }
  const msg = await send(sub);
  return msg ? { ok: false, message: msg } : { ok: true };
}

/** Switch alerts off for this person on this device (the phone's subscription itself is removed too). */
export async function disablePush(): Promise<void> {
  if (!pushSupported()) return;
  const reg = await registration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (!sub) return;
  try { await supabase.rpc('push_unsubscribe', { p_endpoint: sub.endpoint }); } catch { /* ignore */ }
  try { await sub.unsubscribe(); } catch { /* ignore */ }
}

/** Quietly keep this device's alerts tied to the person who is signed in now (called at app start). */
export async function refreshPush(): Promise<void> {
  try {
    if (!pushSupported() || Notification.permission !== 'granted') return;
    const reg = await registration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) await send(sub);
  } catch { /* alerts are a courtesy */ }
}

/** When someone signs out, stop sending the previous person's alerts to this device. */
export async function detachPush(): Promise<void> {
  try {
    if (!pushSupported()) return;
    const reg = await registration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) await supabase.rpc('push_unsubscribe', { p_endpoint: sub.endpoint });
  } catch { /* ignore */ }
}
