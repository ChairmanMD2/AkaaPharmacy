export type Product = {
  id: string; name: string; generic_name: string | null; category: string | null; unit_type: string;
  selling_price: number; requires_prescription: boolean; in_stock: boolean; nafdac_number?: string | null;
};

export type OrderItem = { drug_id?: string; quantity: number; unit_price?: number; line_total: number; drugs?: { name?: string } };
export type DeliveryJob = {
  id?: string; status: string; courier_name?: string | null; courier_phone?: string | null;
  last_location?: { lat: number; lng: number; recorded_at: string } | null;
};
export type Order = {
  id: string; order_no: string; fulfilment?: 'delivery' | 'pickup'; delivery_address?: string | null; delivery_notes?: string | null;
  cancel_reason?: string | null; subtotal: number; delivery_fee: number; total: number; status: string; review_status: string | null;
  customer_payment_status: string; customer_payment_method?: string | null; customer_payment_reference?: string | null;
  customer_payment_submitted_at?: string | null; requires_prescription: boolean; refund_due?: boolean; created_at: string;
  my_rating?: number | null; pickup_code?: string | null; can_edit?: boolean; reserved_until?: string | null; order_items?: OrderItem[]; delivery_jobs?: DeliveryJob[];
  timeline?: { from_status: string | null; to_status: string; label: string; created_at: string }[];
  payment_history?: { method: string; amount: number; status: string; reference: string | null; created_at: string; verified_at: string | null }[];
};

export type CustomerAddress = {
  id: string; user_id?: string; label: string; recipient_name: string; phone: string; address: string;
  city?: string | null; delivery_notes?: string | null; is_default: boolean;
};
export type CustomerRefund = {
  id: string; order_id: string; order_no: string; amount: number; status: string; payout_method?: string | null;
  payout_reference?: string | null; payout_note?: string | null; created_at: string; updated_at: string;
  approved_at?: string | null; paid_at?: string | null;
};
export type PaymentInfo = {
  business_name?: string; bank_name?: string; bank_account_name?: string; bank_account_number?: string;
  demo_enabled?: boolean; paystack_enabled?: boolean;
};
export type ShopConfig = { delivery_fee: number | null; pickup_enabled: boolean };
export type PayMethod = 'bank_transfer' | 'demo' | 'paystack';
export type ShopTab = 'shop' | 'cart' | 'orders' | 'help' | 'account';
export type Cart = Record<string, number>;
