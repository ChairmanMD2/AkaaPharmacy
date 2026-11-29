import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Clock, Crosshair, Locate, MapPin, Maximize2, Navigation, Radio } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAsync } from '../lib/hooks';
import { fmtDateTime } from '../lib/format';
import { Badge, Button, Card, Empty, ErrorBox, PageHeader, Spinner } from '../components/ui';
import { useToast } from '../components/toast';
import { locateAddress } from '../lib/geocode';
import { metres } from '../lib/tracking';
import type { MapFocus, MapMe, MapPin as Pin, MapTrail } from '../components/TrackMap';

const TrackMap = lazy(() => import('../components/TrackMap'));
const ACTIVE = ['assigned', 'picked_up', 'in_transit'];
const COLS = 'id,order_id,status,assigned_to,courier_name,recipient_name,recipient_phone,address,assigned_at,delivered_at,delivered_lat,delivered_lng';

const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

/** Live view for the office: where every rider is, the route taken so far, and where each delivery was handed over. */
export default function Tracking() {
  const toast = useToast();
  const [sel, setSel] = useState<string | null>(null);
  const [me, setMe] = useState<MapMe | null>(null);
  const [focus, setFocus] = useState<MapFocus | null>(null);
  const [fitAllN, setFitAllN] = useState(0);
  const [follow, setFollow] = useState(false);
  const [dest, setDest] = useState<Record<string, { lat: number; lng: number } | 'none'>>({});
  const [locating, setLocating] = useState(false);

  // "Where am I?": the office's own position on the map
  const locateMe = () => {
    if (!('geolocation' in navigator)) return toast('This device cannot show its location.', 'error');
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (p) => { setLocating(false); const m = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }; setMe(m); setFocus({ lat: m.lat, lng: m.lng, zoom: 15, n: Date.now() }); },
      (e) => { setLocating(false); toast(e.code === 1 ? 'Location is blocked. Allow it for this site in the browser address bar, then press the button again.' : 'Your location could not be found right now. Try again in a moment.', 'error'); },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  };
  const data = useAsync(async () => {
    const since = new Date(Date.now() - 36 * 3600000).toISOString();
    const { data: jobs, error } = await supabase.from('delivery_jobs').select(COLS).or(`status.in.(${ACTIVE.join(',')}),delivered_at.gte.${since}`).order('assigned_at', { ascending: false }).limit(80);
    if (error) throw error;
    const ids = (jobs ?? []).map((j: any) => j.id);
    const riders = Array.from(new Set((jobs ?? []).map((j: any) => j.assigned_to).filter(Boolean)));
    const [names, tracks] = await Promise.all([
      riders.length ? supabase.from('profiles').select('id,full_name').in('id', riders) : Promise.resolve({ data: [] as any[] }),
      ids.length ? supabase.from('delivery_tracks').select('job_id,lat,lng,recorded_at').in('job_id', ids).order('recorded_at', { ascending: false }).limit(1500) : Promise.resolve({ data: [] as any[] }),
    ]);
    const nm = new Map((names.data ?? []).map((p: any) => [p.id, p.full_name]));
    const trail = new Map<string, { lat: number; lng: number; at: string }[]>();
    (tracks.data ?? []).forEach((t: any) => { const a = trail.get(t.job_id) ?? []; a.push({ lat: t.lat, lng: t.lng, at: t.recorded_at }); trail.set(t.job_id, a); });   // newest first
    return (jobs ?? []).map((j: any) => ({ ...j, rider: nm.get(j.assigned_to) ?? j.courier_name ?? '—', points: (trail.get(j.id) ?? []).slice().reverse() }));
  }, [], { cacheKey: 'tracking.jobs' });

  const jobs = data.data ?? [];
  const active = jobs.filter((j) => ACTIVE.includes(j.status));
  const recent = jobs.filter((j) => !ACTIVE.includes(j.status));
  const chosen = jobs.find((j) => j.id === sel) ?? null;
  const shown = chosen ? [chosen] : active;

  const chosenDest = chosen ? dest[chosen.id] : undefined;
  const pins: Pin[] = useMemo(() => shown.flatMap((j: any) => {
    const out: Pin[] = [];
    const last = j.points[j.points.length - 1];
    if (ACTIVE.includes(j.status) && last) out.push({ id: j.id, lat: last.lat, lng: last.lng, label: `${j.rider} → ${j.recipient_name} (${ago(last.at)})`, tone: 'rider', active: j.id === sel });
    if (j.points[0] && chosen) out.push({ id: j.id + '-s', lat: j.points[0].lat, lng: j.points[0].lng, label: 'Trip start', tone: 'start' });
    if (j.delivered_lat != null) out.push({ id: j.id + '-d', lat: j.delivered_lat, lng: j.delivered_lng, label: `Delivered to ${j.recipient_name}`, tone: 'done' });
    const dd = dest[j.id];
    if (dd && dd !== 'none' && j.id === sel) out.push({ id: j.id + '-x', lat: dd.lat, lng: dd.lng, label: `Destination: ${j.recipient_name}`, tone: 'dest' });
    return out;
  }), [shown, sel, chosen, dest]);

  // follow the selected rider: keep the map on their latest position
  const lastPt = chosen?.points[chosen.points.length - 1];
  useEffect(() => { if (follow && lastPt) setFocus({ lat: lastPt.lat, lng: lastPt.lng, zoom: 15, n: Date.parse(lastPt.at) }); }, [follow, lastPt?.at]);

  const showDest = async (j: any) => {
    const r = await locateAddress(j.address ?? '');
    setDest((d) => ({ ...d, [j.id]: r ?? 'none' }));
    if (r) setFocus({ lat: r.lat, lng: r.lng, zoom: 14, n: Date.now() }); else toast('That address could not be found on the map. It may be too short or unclear.', 'error');
  };
  const trails: MapTrail[] = useMemo(() => shown.map((j: any) => ({ id: j.id, points: j.points.map((p: any) => [p.lat, p.lng] as [number, number]), active: j.id === sel })), [shown, sel]);

  const row = (j: any) => {
    const last = j.points[j.points.length - 1];
    return (
      <li key={j.id}>
        <button onClick={() => setSel(sel === j.id ? null : j.id)} className={`w-full rounded-xl border p-3 text-left transition ${sel === j.id ? 'border-brand bg-brand/5' : 'border-line bg-surface hover:border-brand/50'}`}>
          <div className="flex items-start justify-between gap-2"><p className="font-medium">{j.recipient_name}</p><Badge tone={j.status === 'delivered' ? 'ok' : j.status === 'in_transit' ? 'info' : 'warn'}>{j.status.replace('_', ' ')}</Badge></div>
          <p className="mt-0.5 flex items-center gap-1 text-xs text-muted"><Navigation size={12} />{j.rider}</p>
          <p className="mt-1 flex items-start gap-1 text-xs text-muted"><MapPin size={12} className="mt-0.5 shrink-0" />{j.address}</p>
          <p className="mt-1 flex items-center gap-1 text-xs">{ACTIVE.includes(j.status) ? (last ? <span className="text-ok"><Clock size={12} className="mr-1 inline" />Location {ago(last.at)}</span> : <span className="text-warn">No location received yet</span>) : <span className="text-muted">Delivered {fmtDateTime(j.delivered_at)}</span>}</p>
        </button>
      </li>
    );
  };

  return (
    <>
      <PageHeader title="Live delivery tracking" subtitle="Riders share their location from the courier app while a delivery is in progress" />
      {data.loading && !data.data ? <Spinner /> : data.error ? <ErrorBox message={data.error} onRetry={data.reload} /> : (
        <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
          <div className="space-y-4">
            <Card className="p-3">
              <h2 className="mb-2 text-sm font-semibold">In progress ({active.length})</h2>
              {!active.length ? <Empty title="No deliveries on the road" hint="Dispatch an order to a rider and it appears here." /> : <ul className="space-y-2">{active.map(row)}</ul>}
            </Card>
            {recent.length > 0 && <Card className="p-3"><h2 className="mb-2 text-sm font-semibold">Finished in the last day and a half</h2><ul className="space-y-2">{recent.map(row)}</ul></Card>}
          </div>
          <div className="space-y-3 lg:sticky lg:top-0">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={locateMe} loading={locating}><Locate size={14} />My location</Button>
              <Button size="sm" onClick={() => setFitAllN((n) => n + 1)}><Maximize2 size={14} />Show everything</Button>
              {chosen && ACTIVE.includes(chosen.status) && <Button size="sm" variant={follow ? 'primary' : 'secondary'} onClick={() => setFollow((f) => !f)}><Radio size={14} />{follow ? 'Following rider' : 'Follow rider'}</Button>}
              {chosen && <Button size="sm" onClick={() => showDest(chosen)}><Crosshair size={14} />Show destination</Button>}
              {chosen && <Button size="sm" variant="ghost" onClick={() => { setSel(null); setFollow(false); }}>Back to all riders</Button>}
            </div>
            {chosen && (() => {
              const pts = chosen.points as { lat: number; lng: number; at: string }[];
              const km = pts.reduce((s, p, i) => (i ? s + metres(pts[i - 1], p) : s), 0) / 1000;
              const dd = chosenDest && chosenDest !== 'none' ? chosenDest : null;
              const away = dd && lastPt ? metres(lastPt, dd) / 1000 : null;
              return <Card className="grid gap-x-6 gap-y-1 p-3 text-sm sm:grid-cols-3">
                <p><span className="text-xs text-muted">Rider</span><br /><b>{chosen.rider}</b></p>
                <p><span className="text-xs text-muted">Distance covered</span><br /><b className="tnum">{km.toFixed(1)} km</b> <span className="text-xs text-muted">({pts.length} location points)</span></p>
                <p><span className="text-xs text-muted">Still to go (straight line)</span><br /><b className="tnum">{away != null ? `${away.toFixed(1)} km` : chosenDest === 'none' ? 'address not found' : 'press Show destination'}</b></p>
              </Card>;
            })()}
            <Card className="h-[56vh] min-h-[340px] overflow-hidden p-1.5 lg:h-[70vh]">
              <Suspense fallback={<Spinner label="Loading map…" />}><TrackMap pins={pins} trails={trails} fitKey={sel ?? 'all'} me={me} focus={focus} fitAllN={fitAllN} onPin={(id) => setSel(id.replace(/-[sdx]$/, ''))} /></Suspense>
            </Card>
          </div>
        </div>
      )}
      <p className="mt-3 text-xs text-muted">Map data © OpenStreetMap contributors. A rider's location is only shared while the courier app is open on their phone with the screen on and location allowed; with no signal it is saved on the phone and appears here once they are back online.</p>
    </>
  );
}
