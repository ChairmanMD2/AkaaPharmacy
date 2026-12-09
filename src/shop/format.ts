export const fmt = (n: number) =>
  new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 2 }).format(Number(n) || 0);

export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' }) : '');

export const statusText: Record<string, string> = {
  placed: 'Order received', payment_confirmed: 'Payment confirmed', pharmacist_approved: 'Prescription approved',
  allocated: 'Items reserved', packed: 'Being prepared', dispatched: 'Out for delivery', delivered: 'Completed',
  failed_delivery: 'Delivery issue', cancelled: 'Cancelled', returned: 'Returned',
};
export const deliveryStatusText: Record<string, string> = {
  assigned: 'Rider assigned', picked_up: 'Picked up', in_transit: 'On the way', delivered: 'Delivered',
  failed: 'Delivery attempt unsuccessful', returned: 'Returned to pharmacy', cancelled: 'Delivery cancelled',
};
export const paymentStatusText: Record<string, string> = {
  pending_verification: 'Awaiting verification', verified: 'Payment confirmed', rejected: 'Needs attention',
};

/** Orders that are finished one way or another. */
export const isClosed = (status: string) => ['delivered', 'cancelled', 'returned'].includes(status);

export function distanceMetres(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (v: number) => (v * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

export const MAX_QTY = 50;
export const clampQty = (n: number) => Math.max(0, Math.min(MAX_QTY, Math.floor(n) || 0));
export const REPORT_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
export const REPORT_MAX_BYTES = 5 * 1024 * 1024;
