export type Role = 'admin' | 'pharmacist' | 'cashier' | 'inventory_officer' | 'courier' | 'rider' | 'customer';

export interface Profile {
  id: string;
  full_name: string;
  email?: string | null;
  phone: string | null;
  role: Role;
  job_role_id?: string | null;
  branch_id: string | null;
  is_active: boolean;
  /** Effective staff duties loaded from the server; undefined falls back to legacy role defaults. */
  permission_keys?: string[];
  permissions_managed?: boolean;
}

export interface Drug {
  id: string;
  name: string;
  generic_name: string | null;
  category: string | null;
  nafdac_number: string | null;
  barcode: string | null;
  unit_type: string;
  selling_price: number;
  /** Returned only by the administrator-only wholesale RPC, never the normal catalogue. */
  wholesale_price?: number | null;
  requires_prescription: boolean;
  reorder_level: number;
  is_active: boolean;
}

export interface StaffCustodySnapshot {
  batch_id: string;
  drug_id: string;
  branch_id: string;
  total_held: number;
  my_held: number;
}

export interface Batch {
  id: string;
  drug_id: string;
  branch_id: string;
  batch_number: string;
  expiry_date: string; // YYYY-MM-DD
  quantity_remaining: number;
  quantity_reserved: number;
}

export type PayMethod = 'cash' | 'card' | 'transfer' | 'pos_terminal' | 'paystack' | 'other';

export interface PendingSale {
  id: string;
  local_ref: string;
  branch_id: string;
  sold_at: string;
  created_at: string;
  cashier_name: string;
  cashier_id?: string;
  /** The number on the receipt / invoice book the attendant typed at the till. */
  receipt_ref?: string;
  customer_name?: string;
  notes?: string;
  items: { drug_id: string; name: string; quantity: number; unit_price: number; discount?: number }[];
  /** Service charges on the invoice (consultation, injection, delivery…). */
  services?: { service_id?: string; description: string; quantity: number; unit_price: number; discount?: number }[];
  /** Sum of the per-line discounts (naira). `discount` below is the invoice-level discount. */
  line_discount?: number;
  discount: number;
  subtotal: number;
  total: number;
  payments: { method: PayMethod; amount: number; reference?: string }[];
  alloc: { batch_id: string; qty: number; custody_qty?: number }[];
  status: 'pending' | 'syncing' | 'synced' | 'error';
  error?: string;
  attempts: number;
  receipt_no?: string;
  needs_review?: boolean;
  /** Set only when a staff member deliberately selected a historical transaction date/time. */
  backdate_requested?: boolean;
  /** Credit sales are queued locally with the pre-authorised account and validated again by the server on sync. */
  credit_sale?: boolean;
  credit_account_id?: string;
  customer_id?: string;
  due_date?: string;
}

export type Row = Record<string, any>;

export const PAY_LABEL: Record<PayMethod, string> = {
  cash: 'Cash',
  card: 'Card',
  transfer: 'Bank transfer',
  pos_terminal: 'POS terminal',
  paystack: 'Paystack',
  other: 'Other',
};

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Administrator',
  pharmacist: 'Pharmacist',
  cashier: 'Cashier',
  inventory_officer: 'Inventory officer',
  courier: 'Courier',
  rider: 'Rider',
  customer: 'Customer',
};
