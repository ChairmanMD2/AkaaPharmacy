/**
 * Turns the database's raw change records into short plain sentences for the history screens.
 * Nothing here ever prints ids, secret codes or JSON.
 */
import { fmtDateTime, money } from './format';

const FIELD: Record<string, string> = {
  status: 'Status', total: 'Total', subtotal: 'Items total', delivery_fee: 'Delivery fee', fulfilment: 'Delivery or pickup',
  payment_mode: 'Payment type', channel: 'Where it was placed', customer_name: 'Customer', customer_phone: 'Customer phone',
  delivery_address: 'Delivery address', delivery_notes: 'Delivery notes', review_status: 'Pharmacist review', review_note: 'Review note',
  cancel_reason: 'Reason for cancelling', customer_payment_status: 'Payment', customer_payment_method: 'How the customer paid',
  customer_payment_reference: 'Payment reference', requires_prescription: 'Needs a prescription', refund_due: 'Refund due',
  reserved_until: 'Stock held until', quantity: 'Quantity', quantity_remaining: 'Quantity left', selling_price: 'Selling price',
  cost_price: 'Cost price', name: 'Name', full_name: 'Name', phone: 'Phone', role: 'Role', is_active: 'Account active',
  amount: 'Amount', method: 'Method', note: 'Note', reason: 'Reason', recipient: 'Received by', failure_reason: 'Reason it failed',
  collected_amount: 'Cash collected', courier_name: 'Rider', provider: 'Delivery by', rating: 'Rating', comment: 'Comment',
  commission: 'Commission', rate: 'Rate', payee: 'Paid to', gateway_response: 'Bank response', purpose: 'Purpose',
  value: 'Setting', expiry_date: 'Expiry date', batch_number: 'Batch number',
};
/** Fields that are bookkeeping or secret: never shown. */
const HIDE = /(^|_)(id|ids)$|^(created_at|updated_at|created_by|reviewed_by|reviewed_at|client_order_id|branch_id|customer_id|order_id|pickup_code.*|delivery_code.*|code|pin|signature|password|token|otp|delivered_lat|delivered_lng|lat|lng|customer_paid_at|customer_payment_submitted_at|order_no|payee_role|role_id)$/;
const MONEY = new Set(['total', 'subtotal', 'delivery_fee', 'amount', 'collected_amount', 'commission', 'selling_price', 'cost_price', 'base']);
const SOURCE: Record<string, string> = {
  orders: 'Order', order_events: 'Order progress', payments: 'Payment', paystack_transactions: 'Online payment', delivery_jobs: 'Delivery',
  courier_commissions: 'Rider commission', delivery_reviews: 'Customer rating', audit_log: 'Staff action',
};
const TABLE: Record<string, string> = {
  orders: 'Order', order_items: 'Order item', payments: 'Payment', drugs: 'Product', drug_batches: 'Stock batch', delivery_jobs: 'Delivery',
  profiles: 'Account', sales: 'Sale', app_settings: 'Setting', staff_permission_assignments: 'Staff duties', paystack_transactions: 'Online payment',
  stock_receipts: 'Stock receipt', expenses: 'Expense', shifts: 'Shift', customers: 'Customer', order_events: 'Order progress',
};
const VERB: Record<string, string> = { INSERT: 'created', UPDATE: 'changed', DELETE: 'removed' };

export const sourceLabel = (s: string) => SOURCE[s] ?? 'Record';

const looksLikeId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
export const readable = (s: string) => s.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
const label = (k: string) => FIELD[k] ?? readable(k).replace(/^./, (c) => c.toUpperCase());

export function showValue(k: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return 'none';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'number' && MONEY.has(k)) return money(v);
  if (typeof v === 'string') {
    if (MONEY.has(k) && v !== '' && !isNaN(Number(v))) return money(Number(v));
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return fmtDateTime(v);
    if (looksLikeId(v)) return 'recorded';
    return readable(v);
  }
  if (typeof v === 'object') return 'updated';
  return String(v);
}

const visible = (k: string, v: unknown) => !HIDE.test(k) && !(typeof v === 'object' && v !== null) && !(typeof v === 'string' && looksLikeId(v));

/** Sentences for one set of fields (a new record). */
export function describeFields(data: Record<string, unknown> | null | undefined): string[] {
  if (!data) return [];
  return Object.entries(data)
    .filter(([k, v]) => visible(k, v) && v !== null && v !== '' && v !== undefined)
    .map(([k, v]) => `${label(k)}: ${showValue(k, v)}.`);
}

/** Sentences for a change from old to new: only what actually changed. */
export function describeChange(oldData: Record<string, unknown> | null | undefined, newData: Record<string, unknown> | null | undefined): string[] {
  if (!newData) return describeFields(oldData).map((s) => s.replace(/\.$/, ' (before it was removed).'));
  if (!oldData) return describeFields(newData);
  const out: string[] = [];
  for (const k of Object.keys(newData)) {
    const a = oldData[k], b = newData[k];
    if (!visible(k, b) && !visible(k, a)) continue;
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if (!visible(k, b)) continue;
    out.push(`${label(k)} changed from ${showValue(k, a)} to ${showValue(k, b)}.`);
  }
  return out;
}

export interface TimelineLike { event_source: string; event_action: string; details: Record<string, unknown> | null; reference?: string | null }

/** Plain title and sentences for one line of the order timeline. */
export function describeTimelineEvent(e: TimelineLike): { title: string; lines: string[]; reference: string | null } {
  const d = (e.details ?? {}) as Record<string, any>;
  let title = readable(e.event_action).replace(/\s*→\s*/g, ' to ');
  let lines: string[];
  if (e.event_source === 'audit_log') {
    const table = String(d.table_name ?? '');
    const what = TABLE[table] ?? 'Record';
    const verb = VERB[e.event_action] ?? null;
    if (verb) title = `${what} ${verb}`;
    lines = describeChange(d.old_data, d.new_data);
    if (!lines.length) lines = [verb === 'changed' ? 'Saved with no visible change.' : 'Recorded.'];
  } else if (e.event_source === 'order_events') {
    title = `Order moved from ${showValue('status', d.from_status)} to ${showValue('status', d.to_status)}`;
    lines = d.note ? [`Note: ${showValue('note', d.note)}.`] : [];
  } else {
    lines = describeFields(d);
  }
  const ref = e.reference && !looksLikeId(e.reference) ? e.reference : null;
  return { title, lines, reference: ref };
}

/** One short line for the general audit list. */
export function summariseAudit(table: string, action: string, oldData: any, newData: any): string {
  const lines = action === 'INSERT' ? describeFields(newData) : describeChange(oldData, newData);
  const text = lines.slice(0, 4).join(' ');
  return text.length > 300 ? text.slice(0, 297) + '…' : text || '—';
}
