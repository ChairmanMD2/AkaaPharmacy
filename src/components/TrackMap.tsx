import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export interface MapPin { id: string; lat: number; lng: number; label: string; tone?: 'rider' | 'dest' | 'done' | 'start'; active?: boolean }
export interface MapTrail { id: string; points: [number, number][]; active?: boolean }

const COLORS = { rider: '#0f766e', dest: '#dc2626', done: '#16a34a', start: '#475569' } as const;
const icon = (tone: keyof typeof COLORS, active?: boolean) => L.divIcon({
  className: '',
  html: `<span style="display:block;width:${active ? 22 : 16}px;height:${active ? 22 : 16}px;border-radius:50%;background:${COLORS[tone]};border:3px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,.45)"></span>`,
  iconSize: [active ? 22 : 16, active ? 22 : 16], iconAnchor: [active ? 11 : 8, active ? 11 : 8],
});

/** Map of Nigeria (OpenStreetMap tiles, no account or key needed) showing riders, their trails and drop-off points. */
export interface MapMe { lat: number; lng: number; acc?: number }
export interface MapFocus { lat: number; lng: number; zoom?: number; n: number }

export default function TrackMap({ pins, trails, fitKey, onPin, me, focus, fitAllN }: { pins: MapPin[]; trails: MapTrail[]; fitKey?: string; onPin?: (id: string) => void; me?: MapMe | null; focus?: MapFocus | null; fitAllN?: number }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef<string | undefined>(undefined);
  const meLayer = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: true, attributionControl: true }).setView([9.08, 8.68], 6);   // centre of Nigeria
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    meLayer.current = L.layerGroup().addTo(m);
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    trails.forEach((t) => { if (t.points.length > 1) L.polyline(t.points, { color: t.active ? '#0f766e' : '#94a3b8', weight: t.active ? 5 : 3, opacity: t.active ? 0.9 : 0.6 }).addTo(g); });
    pins.forEach((p) => {
      const mk = L.marker([p.lat, p.lng], { icon: icon(p.tone ?? 'rider', p.active), title: p.label }).addTo(g);
      mk.bindTooltip(p.label, { direction: 'top', offset: [0, -8] });
      if (onPin) mk.on('click', () => onPin(p.id));
    });
    // re-centre when the selection changes (not on every live update, so the user can pan freely)
    if (fitted.current !== fitKey) {
      fitted.current = fitKey;
      const all: [number, number][] = [...pins.map((p) => [p.lat, p.lng] as [number, number]), ...trails.flatMap((t) => t.points)];
      if (all.length === 1) m.setView(all[0], 15);
      else if (all.length > 1) m.fitBounds(L.latLngBounds(all), { padding: [40, 40], maxZoom: 16 });
    }
  }, [pins, trails, fitKey, onPin]);

  // the viewer's own position: a blue dot with the accuracy circle
  useEffect(() => {
    const g = meLayer.current; if (!g) return;
    g.clearLayers();
    if (!me) return;
    if (me.acc && me.acc < 3000) L.circle([me.lat, me.lng], { radius: me.acc, color: '#2563eb', weight: 1, fillColor: '#3b82f6', fillOpacity: 0.12 }).addTo(g);
    L.marker([me.lat, me.lng], { title: 'You are here', interactive: false, icon: L.divIcon({ className: '', html: '<span style="display:block;width:16px;height:16px;border-radius:50%;background:#2563eb;border:3px solid #fff;box-shadow:0 0 0 3px rgba(37,99,235,.35)"></span>', iconSize: [16, 16], iconAnchor: [8, 8] }) }).addTo(g);
  }, [me]);
  // go to a point on request (my location, follow a rider)
  useEffect(() => { if (focus && map.current) map.current.setView([focus.lat, focus.lng], Math.max(map.current.getZoom(), focus.zoom ?? 15), { animate: true }); }, [focus?.n]);
  // "show everything"
  useEffect(() => {
    const m = map.current; if (!m || !fitAllN) return;
    const all: [number, number][] = [...pins.map((p) => [p.lat, p.lng] as [number, number]), ...trails.flatMap((t) => t.points), ...(me ? [[me.lat, me.lng] as [number, number]] : [])];
    if (all.length === 1) m.setView(all[0], 15); else if (all.length > 1) m.fitBounds(L.latLngBounds(all), { padding: [40, 40], maxZoom: 16 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitAllN]);

  return <div ref={el} className="h-full min-h-[320px] w-full rounded-xl" role="region" aria-label="Delivery map" />;
}
