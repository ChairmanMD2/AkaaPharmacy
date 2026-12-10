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
  value: 'Setting', expiry_date: 'Expiry date', batch_number: 'Batch number', movement_type: 'Type', quantity_delta: 'Quantity',
  refund_amount: 'Refund', refund_method: 'Refunded by', credit_limit: 'Credit limit', granted: 'Allowed', permission_key: 'Duty', is_deleted: 'Removed', managed: 'Individual duties',
  receipt_ref: 'Receipt book number', receipt_no: 'Receipt number', needs_review: 'Needs review', void_reason: 'Reason it was voided', amount_paid: 'Amount paid',
  change_given: 'Change given', discount: 'Discount', line_discount: 'Item discounts', services_total: 'Services', notes: 'Notes', title: 'Title', email: 'Email',
  due_date: 'Due date', opening_float: 'Opening cash', closing_cash: 'Cash counted', expected_cash: 'Cash expected', code_name: 'Name',
};
const VALUE_MAP: Record<string, (v: any) => string | null> = {
  movement_type: (v) => movementLabel(String(v)), method: (v) => methodLabel(String(v)), refund_method: (v) => methodLabel(String(v)), customer_payment_method: (v) => methodLabel(String(v)),
  provider: (v) => providerLabel(String(v)), status: (v) => statusLabel(String(v)), customer_payment_status: (v) => statusLabel(String(v)), review_status: (v) => statusLabel(String(v)),
  role: (v) => String(v).replace(/_/g, ' '), fulfilment: (v) => (v === 'pickup' ? 'Collect at the pharmacy' : v === 'delivery' ? 'Delivery' : null), channel: (v) => (v === 'online' ? 'Online shop' : v === 'pos' ? 'At the till' : null),
  payment_mode: (v) => (v === 'prepaid' ? 'Paid before delivery' : v === 'cod' ? 'Pay on delivery' : null),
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


/** Names of the database tables, as a person would say them. Anything unknown is still turned into plain words. */
const TABLE_MORE: Record<string, string> = {
  profiles: 'Staff and customer accounts', app_settings: 'Settings', staff_permission_assignments: 'Staff duties', staff_permission_profiles: 'Staff duty settings',
  staff_job_roles: 'Job titles', staff_job_role_permissions: 'Job-title duties', staff_stock_movements: 'Staff stock movements', staff_stock_issues: 'Stock given to staff',
  staff_stock_returns: 'Stock returned by staff', paystack_transactions: 'Online card payments', wishlist_items: 'Wish list', courier_commissions: 'Rider commissions',
  courier_commission_payouts: 'Rider payouts', customer_credit_ledger: 'Customer credit entries', customer_credit_accounts: 'Customer credit accounts',
  customer_credit_repayments: 'Credit repayments', sale_returns: 'Sale returns', sale_return_items: 'Returned items', shifts: 'Cash-up shifts', auth: 'Sign-ins',
  branches: 'Branches', delivery_reviews: 'Delivery ratings', expenses: 'Expenses', inventory_import_history: 'Stock imports', stock_receipt_items: 'Received stock lines',
  stock_receipts: 'Stock receipts', suppliers: 'Suppliers', drugs: 'Products', drug_batches: 'Stock batches', stock_movements: 'Stock movements', sale_items: 'Sold items',
  order_items: 'Order items', chat_messages: 'Chat messages', chat_rooms: 'Chats', app_notifications: 'Notifications', customer_account_requests: 'Account requests',
  customers: 'Customers', site_ads: 'Website adverts', site_featured: 'Website featured products', prescriptions: 'Prescriptions', services: 'Services',
};
const ACTION_MORE: Record<string, string> = {
  assign_staff_permissions: 'Assigned staff duties', create_staff_job_role: 'Created a job title', update_staff_job_role: 'Changed a job title', delete_staff_job_role: 'Removed a job title',
  suspend_user: 'Suspended an account', reactivate_user: 'Reactivated an account', delete_user: 'Deleted an account', archive_user: 'Closed an account (records kept)',
  pause_system: 'Paused the system', resume_system: 'Resumed the system', sign_out_everyone: 'Signed everyone out', order_status: 'Order status changed',
  set_wholesale_prices: 'Changed wholesale pricing', backdate_sale: 'Recorded a backdated sale', reset_password: 'Set a new password', override_payment: 'Accepted a payment by override',
  override_prescription: 'Accepted a prescription by override', designate_general_administrator: 'Named the General administrator', review_sale: 'Reviewed a flagged sale',
  credit_limit_change: 'Changed a customer credit limit', INSERT: 'Added', UPDATE: 'Changed', DELETE: 'Removed',
};
/** Plain table name for any table (known ones by name, unknown ones turned into words). */
export function friendlyTable(name: string | null | undefined): string {
  const n = String(name ?? '');
  return TABLE_MORE[n] ?? TABLE[n] ?? (n ? readable(n).replace(/^./, (c) => c.toUpperCase()) : 'Record');
}
export function friendlyAction(name: string | null | undefined): string {
  const n = String(name ?? '');
  return ACTION_MORE[n] ?? (n ? readable(n).replace(/^./, (c) => c.toUpperCase()) : 'Action');
}

const METHOD: Record<string, string> = {
  cash: 'Cash', transfer: 'Bank transfer', bank_transfer: 'Bank transfer', pos_terminal: 'Card at the pharmacy', card: 'Card at the pharmacy',
  paystack: 'Card or bank online (Paystack)', other: 'Recorded by the pharmacy', store_credit: 'Store credit', credit: 'On credit', cheque: 'Cheque',
};
export const methodLabel = (m: string | null | undefined) => (m ? METHOD[m] ?? readable(m).replace(/^./, (c) => c.toUpperCase()) : '');

const STATUS: Record<string, string> = {
  pending_verification: 'Waiting to be checked', verified: 'Confirmed', rejected: 'Rejected', pending_acceptance: 'Waiting to be accepted', accepted: 'Accepted',
  cancelled: 'Cancelled', completed: 'Completed', voided: 'Voided', recorded: 'Recorded', earned: 'Earned', paid: 'Paid', pending: 'Waiting', open: 'Open', sourcing: 'Being sourced',
  fulfilled: 'Done', declined: 'Declined', delivered: 'Delivered', returned: 'Returned', failed: 'Failed', assigned: 'Assigned', picked_up: 'Picked up', in_transit: 'On the way',
  placed: 'Placed', payment_confirmed: 'Payment confirmed', pharmacist_approved: 'Approved by pharmacist', allocated: 'Items reserved', packed: 'Packed', dispatched: 'Sent out',
  sale_charge: 'Credit sale', repayment: 'Repayment', adjustment: 'Adjustment', reversal: 'Reversal', synced: 'Uploaded', error: 'Needs attention', queued: 'Waiting to upload',
};
export const statusLabel = (s: string | null | undefined) => (s ? STATUS[s] ?? readable(s).replace(/^./, (c) => c.toUpperCase()) : '');

const MOVE: Record<string, string> = {
  opening: 'Opening stock', receipt: 'Received', import: 'Imported', sale: 'Sold', sale_void: 'Sale voided', issue: 'Given out', adjustment: 'Adjustment', expired_writeoff: 'Expired, written off',
  return: 'Customer return', reserve: 'Held for an order', release: 'Released from an order',
};
export const movementLabel = (m: string | null | undefined) => (m ? MOVE[m] ?? readable(m).replace(/^./, (c) => c.toUpperCase()) : '');

const PROVIDER: Record<string, string> = { own_rider: 'Our own rider', third_party: 'Courier company' };
export const providerLabel = (p: string | null | undefined) => (p ? PROVIDER[p] ?? readable(p).replace(/^./, (c) => c.toUpperCase()) : '');

const DIRECTION: Record<string, string> = { income: 'Money in', outgoing: 'Money out', payable: 'Owed to someone', memo: 'Record only', credit_debit: 'Credit given', credit_credit: 'Credit repaid', in: 'Money in', out: 'Money out' };
export const directionLabel = (d: string | null | undefined) => (d ? DIRECTION[d] ?? readable(d) : '');

/** True for a database id (uuid). Ids are never shown to people. */
export const isId = (s: unknown) => typeof s === 'string' && looksLikeId(s);
/** The text if it is fit to show, otherwise empty (ids and similar are dropped). */
export const shown = (s: string | null | undefined) => (s && !looksLikeId(s) ? s : '');

export const sourceLabel = (s: string) => SOURCE[s] ?? 'Record';

const looksLikeId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
export const readable = (s: string) => s.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
const label = (k: string) => FIELD[k] ?? readable(k).replace(/^./, (c) => c.toUpperCase());

export function showValue(k: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return 'none';
  if (typeof v === 'string' && VALUE_MAP[k]) { const m = VALUE_MAP[k](v); if (m) return m.charAt(0).toLowerCase() + m.slice(1); }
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
    const what = friendlyTable(table);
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
