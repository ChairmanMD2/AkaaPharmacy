import { useEffect, useRef, useState } from 'react';
import { runOrQueue } from './outbox';

/** Straight-line distance between two GPS points, in metres. */
export function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface Fix { lat: number; lng: number; acc?: number; spd?: number; hdg?: number; t: string }

/** Keep a point only if the rider moved (15 m) or 20 s passed: a useful trail without flooding the database or the battery. */
export function shouldKeep(prev: Fix | null, next: Fix): boolean {
  if (!prev) return true;
  const dt = (new Date(next.t).getTime() - new Date(prev.t).getTime()) / 1000;
  return dt >= 20 || metres(prev, next) >= 15;
}

export type TrackState = 'idle' | 'starting' | 'tracking' | 'denied' | 'unsupported';

/**
 * Shares the rider's position for the given jobs while they are on the road. Points are sent in small batches every
 * 20 s; with no signal they are saved on the phone and uploaded in order afterwards (the server ignores repeats).
 * A web page can only read the GPS while the app is open on screen, so the screen is kept awake while tracking.
 */
export function useRiderTracking(jobIds: string[], enabled: boolean) {
  const [state, setState] = useState<TrackState>('idle');
  const [last, setLast] = useState<Fix | null>(null);
  const buf = useRef<Fix[]>([]);
  const lastKept = useRef<Fix | null>(null);
  const ids = useRef(jobIds);
  ids.current = jobIds;
  const key = jobIds.join(',');

  useEffect(() => {
    if (!enabled || !jobIds.length) { setState('idle'); return; }
    if (!('geolocation' in navigator)) { setState('unsupported'); return; }
    setState('starting');
    let wake: any = null;
    const keepAwake = async () => { try { wake = await (navigator as any).wakeLock?.request('screen'); } catch { /* not supported or refused */ } };
    void keepAwake();
    const flush = async () => {
      if (!buf.current.length) return;
      const points = buf.current.splice(0, buf.current.length);
      for (const job_id of ids.current) await runOrQueue('track.points', { job_id, points }, `Location trail (${points.length} points)`);
    };
    const take = (p: GeolocationPosition) => {
      const fix: Fix = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy ?? undefined, spd: p.coords.speed ?? undefined, hdg: p.coords.heading ?? undefined, t: new Date(p.timestamp).toISOString() };
      setState('tracking'); setLast(fix);
      if (shouldKeep(lastKept.current, fix)) { lastKept.current = fix; buf.current.push(fix); }
    };
    // Browsers stop giving a web page the GPS while it is hidden (minimised or screen off). So: send what we have the
    // moment the app is hidden, and the moment it is shown again take a fresh fix and send it straight away.
    const onVis = () => {
      if (document.visibilityState === 'hidden') { void flush(); return; }
      void keepAwake();
      navigator.geolocation.getCurrentPosition((p) => { take(p); void flush(); }, () => undefined, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
    };
    document.addEventListener('visibilitychange', onVis);
    const watch = navigator.geolocation.watchPosition(
      take,
      (e) => setState(e.code === 1 ? 'denied' : 'starting'),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 },
    );
    const timer = setInterval(() => { void flush(); }, 20000);
    return () => { navigator.geolocation.clearWatch(watch); clearInterval(timer); document.removeEventListener('visibilitychange', onVis); void flush(); try { wake?.release?.(); } catch { /* ignore */ } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);

  return { state, last };
}
