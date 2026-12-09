import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Cart, Product } from './types';
import { clampQty } from './format';

const key = (userId: string) => 'akaa_shop_cart_' + userId;

function read(userId: string | undefined): Cart {
  if (!userId) return {};
  try {
    const raw = JSON.parse(localStorage.getItem(key(userId)) || '{}');
    const out: Cart = {};
    for (const [id, q] of Object.entries(raw)) { const n = clampQty(Number(q)); if (n > 0) out[id] = n; }
    return out;
  } catch { return {}; }
}

/** Cart kept on this device per signed-in customer, so it survives reloads and offline use. */
export function useCart(userId: string | undefined, catalog: Product[]) {
  const [cart, setCart] = useState<Cart>(() => read(userId));
  const [loadedFor, setLoadedFor] = useState(userId);
  if (loadedFor !== userId) { setLoadedFor(userId); setCart(read(userId)); }

  useEffect(() => {
    if (!userId) return;
    try { localStorage.setItem(key(userId), JSON.stringify(cart)); } catch { /* storage full or blocked */ }
  }, [cart, userId]);

  const setQty = useCallback((id: string, qty: number) => setCart((c) => {
    const n = clampQty(qty), next = { ...c };
    if (n > 0) next[id] = n; else delete next[id];
    return next;
  }), []);
  const add = useCallback((id: string, by = 1) => setCart((c) => ({ ...c, [id]: clampQty((c[id] || 0) + by) })), []);
  const clear = useCallback(() => setCart({}), []);

  const lines = useMemo(() => Object.entries(cart)
    .map(([id, qty]) => ({ product: catalog.find((p) => p.id === id), qty }))
    .filter((l): l is { product: Product; qty: number } => !!l.product && l.qty > 0), [cart, catalog]);
  const unavailable = lines.filter((l) => !l.product.in_stock);
  const subtotal = lines.reduce((s, l) => s + l.product.selling_price * l.qty, 0);
  const count = lines.reduce((s, l) => s + l.qty, 0);
  const requiresRx = lines.some((l) => l.product.requires_prescription);
  return { cart, lines, unavailable, subtotal, count, requiresRx, setQty, add, clear };
}
