import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { KeyRound, Phone } from 'lucide-react';
import { supabase } from '../lib/supabase';
import type { DeliveryJob, Order } from './types';
import { deliveryStatusText, distanceMetres } from './format';

const LiveDeliveryMap = lazy(() => import('../components/TrackMap'));

/** The 6-digit code the customer gives the rider on arrival. Hidden from the rider's own screen. */
export function DeliveryCode({ orderId, online }: { orderId: string; online: boolean }) {
  const [state, setState] = useState<{ code?: string; locked?: boolean; failed?: boolean } | null>(null);
  useEffect(() => {
    if (!online) return;
    let alive = true;
    void supabase.rpc('customer_my_delivery_code', { p_order: orderId }).then(({ data, error }) => {
      if (!alive) return;
      if (error) setState({ failed: true });
      else if (data && typeof data === 'object') {
        const d = data as { code?: string; locked_until?: string | null };
        setState({ code: d.code, locked: !!d.locked_until && new Date(d.locked_until) > new Date() });
      } else setState(null);
    });
    return () => { alive = false; };
  }, [orderId, online]);

  if (!state) return null;
  if (state.failed || !state.code) {
    return <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900"><KeyRound className="mr-1 inline" size={14} />Your rider will ask for a 6-digit delivery code. If you do not have it, call the pharmacy before the rider arrives.</p>;
  }
  return (
    <div className="mt-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-center">
      <p className="flex items-center justify-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-800"><KeyRound size={14} />Your delivery code</p>
      <p className="mt-1 font-mono text-3xl font-black tracking-[.35em] text-emerald-900" aria-label={`Delivery code ${state.code.split('').join(' ')}`}>{state.code}</p>
      <p className="mt-1 text-[11px] leading-4 text-emerald-900">Give this code to the rider only when your medicines are in your hands. Never share it by phone or message.</p>
      {state.locked && <p className="mt-2 text-[11px] font-semibold text-red-700">Too many wrong attempts. Entry is paused for a few minutes.</p>}
    </div>
  );
}

export function Tracking({ order, job, online }: { order: Order; job: DeliveryJob; online: boolean }) {
  const [pos, setPos] = useState<{ lat: number; lng: number; at: number } | null>(null);
  const [watching, setWatching] = useState(false);
  const [error, setError] = useState('');
  const watch = useRef<number | null>(null);
  const [tick, setTick] = useState(0);

  const stop = () => { if (watch.current !== null && navigator.geolocation) navigator.geolocation.clearWatch(watch.current); watch.current = null; setWatching(false); };
  const start = () => {
    if (!navigator.geolocation) { setError('Location is not available on this device.'); return; }
    setError('');
    watch.current = navigator.geolocation.watchPosition(
      (p) => { setPos({ lat: p.coords.latitude, lng: p.coords.longitude, at: Date.now() }); setError(''); },
      (e) => { setError(e.code === 1 ? 'Allow location access to see how close the rider is.' : 'Could not read your location. Turn on GPS and try again.'); stop(); },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 });
    setWatching(true);
  };
  useEffect(() => () => { if (watch.current !== null && navigator.geolocation) navigator.geolocation.clearWatch(watch.current); }, []);
  useEffect(() => { const id = window.setInterval(() => setTick((t) => t + 1), 30000); return () => window.clearInterval(id); }, []);
  void tick;

  const active = ['assigned', 'picked_up', 'in_transit'].includes(job.status);
  const loc = job.last_location;
  const locAge = loc?.recorded_at ? Math.max(0, Math.floor((Date.now() - new Date(loc.recorded_at).getTime()) / 60000)) : null;
  const myAge = pos ? Math.floor((Date.now() - pos.at) / 1000) : null;
  const distance = pos && loc?.lat != null && loc?.lng != null ? distanceMetres(pos, { lat: Number(loc.lat), lng: Number(loc.lng) }) : null;
  const fresh = myAge !== null && myAge <= 60 && locAge !== null && locAge <= 2;
  const moving = ['picked_up', 'in_transit'].includes(job.status);

  return (
    <section className="border-t border-slate-100 p-4 sm:px-5">
      <div className="flex items-center justify-between gap-2">
        <div><p className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">Delivery</p><p className="mt-0.5 text-sm font-bold text-slate-800">{deliveryStatusText[job.status] || job.status}</p>{job.courier_name && <p className="text-xs text-slate-500">Rider: {job.courier_name}</p>}</div>
        {loc?.recorded_at && moving && <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${locAge !== null && locAge <= 2 ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'}`}>{locAge === 0 ? 'Updated just now' : `Updated ${locAge} min ago`}</span>}
      </div>
      {moving && loc?.lat != null && loc?.lng != null ? (
        <div className="mt-3 overflow-hidden rounded-2xl border border-slate-100">
          <div className="h-[230px]"><Suspense fallback={<div className="grid h-full place-items-center bg-slate-50 text-xs text-slate-500">Loading map…</div>}>
            <LiveDeliveryMap pins={[{ id: order.id, lat: Number(loc.lat), lng: Number(loc.lng), label: job.courier_name || 'Your rider', tone: 'rider', active: true }, ...(pos ? [{ id: order.id + '-you', lat: pos.lat, lng: pos.lng, label: 'You', tone: 'dest' as const }] : [])]} trails={[]} fitKey={order.id + '-' + loc.recorded_at + '-' + (pos?.at || 0)} />
          </Suspense></div>
          <p className="bg-slate-50 px-3 py-2 text-[10px] text-slate-500">{locAge !== null && locAge > 2 ? `The rider's phone last reported ${locAge} min ago. It may be out of signal or the rider may have switched to another app. The position updates again as soon as it reconnects.` : "Shows the rider's last reported position, which may be a little behind."}</p>
        </div>
      ) : <p className="mt-2 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-500">{job.status === 'assigned' ? 'A rider has been assigned. The map appears once they pick up your order.' : job.status === 'delivered' ? 'Your order was delivered.' : job.status === 'failed' ? 'The rider could not complete the delivery. Please call the pharmacy.' : 'Rider location is not available yet.'}</p>}
      {active && <>
        <DeliveryCode orderId={order.id} online={online} />
        <div className="mt-3 rounded-xl border border-slate-100 bg-slate-50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-extrabold text-slate-800">How close is the rider?</p>
              {distance !== null && fresh
                ? <p className={`mt-1 text-sm font-bold ${distance <= 500 ? 'text-emerald-800' : 'text-slate-700'}`}>{distance <= 500 ? 'Your rider is nearby' : `About ${(distance / 1000).toFixed(1)} km away (straight line)`}</p>
                : <p className="mt-1 text-xs text-slate-500">{locAge !== null && locAge > 2 ? 'The rider position is more than 2 minutes old.' : 'Turn on distance to see how far the rider is.'}</p>}
              <p className="mt-1 text-[10px] text-slate-400">Your location stays on this phone.</p>
            </div>
            <button onClick={() => (watching ? stop() : start())} className="rounded-lg border border-emerald-200 bg-white px-3 py-2 text-xs font-bold text-emerald-800">{watching ? 'Turn off' : 'Turn on distance'}</button>
          </div>
          {error && <p className="mt-2 text-xs text-amber-800">{error}</p>}
          {job.courier_phone ? <a href={'tel:' + String(job.courier_phone).replace(/[^\d+]/g, '')} className="mt-3 inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-extrabold text-white"><Phone size={14} />Call {job.courier_name || 'rider'}</a> : <p className="mt-3 text-xs text-amber-800">No rider phone number is on file. Call the pharmacy for help.</p>}
        </div>
      </>}
    </section>
  );
}
