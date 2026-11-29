import { Suspense, lazy, useMemo, useState } from 'react';
import { Clock, MapPin, Navigation } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAsync } from '../lib/hooks';
import { fmtDateTime } from '../lib/format';
import { Badge, Card, Empty, ErrorBox, PageHeader, Spinner } from '../components/ui';
import type { MapPin as Pin, MapTrail } from '../components/TrackMap';

const TrackMap = lazy(() => import('../components/TrackMap'));
const ACTIVE = ['assigned', 'picked_up', 'in_transit'];
const COLS = 'id,order_id,status,assigned_to,courier_name,recipient_name,recipient_phone,address,assigned_at,delivered_at,delivered_lat,delivered_lng';

const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

/** Live view for the office: where every rider is, the route taken so far, and where each delivery was handed over. */
export default function Tracking() {
  const [sel, setSel] = useState<string | null>(null);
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

  const pins: Pin[] = useMemo(() => shown.flatMap((j: any) => {
    const out: Pin[] = [];
    const last = j.points[j.points.length - 1];
    if (ACTIVE.includes(j.status) && last) out.push({ id: j.id, lat: last.lat, lng: last.lng, label: `${j.rider} → ${j.recipient_name} (${ago(last.at)})`, tone: 'rider', active: j.id === sel });
    if (j.points[0] && chosen) out.push({ id: j.id + '-s', lat: j.points[0].lat, lng: j.points[0].lng, label: 'Trip start', tone: 'start' });
    if (j.delivered_lat != null) out.push({ id: j.id + '-d', lat: j.delivered_lat, lng: j.delivered_lng, label: `Delivered to ${j.recipient_name}`, tone: 'done' });
    return out;
  }), [shown, sel, chosen]);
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
          <Card className="h-[60vh] min-h-[360px] overflow-hidden p-1.5 lg:sticky lg:top-0 lg:h-[78vh]">
            <Suspense fallback={<Spinner label="Loading map…" />}><TrackMap pins={pins} trails={trails} fitKey={sel ?? 'all'} onPin={(id) => setSel(id.replace(/-[sd]$/, ''))} /></Suspense>
          </Card>
        </div>
      )}
      <p className="mt-3 text-xs text-muted">Map data © OpenStreetMap contributors. A rider's location is only shared while the courier app is open on their phone with the screen on and location allowed; with no signal it is saved on the phone and appears here once they are back online.</p>
    </>
  );
}
