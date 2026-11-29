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
export default function TrackMap({ pins, trails, fitKey, onPin }: { pins: MapPin[]; trails: MapTrail[]; fitKey?: string; onPin?: (id: string) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: true, attributionControl: true }).setView([9.08, 8.68], 6);   // centre of Nigeria
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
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

  return <div ref={el} className="h-full min-h-[320px] w-full rounded-xl" role="region" aria-label="Delivery map" />;
}
