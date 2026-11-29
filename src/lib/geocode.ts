/**
 * Finds a delivery address on the map (Nigeria only). The address is sent to OpenStreetMap's public search service,
 * only when staff press "Show destination", and the answer is remembered on this device.
 */
const KEY = 'akaa_geo_v1';
const read = (): Record<string, { lat: number; lng: number } | null> => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };

export async function locateAddress(address: string): Promise<{ lat: number; lng: number } | null> {
  const clean = address.replace(/\s*\n\s*/g, ', ').replace(/\bNo\.?\s*\d+[\w/-]*,?\s*/gi, '').replace(/\s+/g, ' ').trim();
  if (clean.length < 4) return null;
  const cache = read();
  if (clean in cache) return cache[clean];
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ng&q=${encodeURIComponent(clean)}`, { headers: { Accept: 'application/json' } });
    if (!r.ok) return null;
    const j = await r.json();
    const hit = j?.[0] ? { lat: Number(j[0].lat), lng: Number(j[0].lon) } : null;
    try { cache[clean] = hit; localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* storage full: fine */ }
    return hit;
  } catch { return null; }
}
