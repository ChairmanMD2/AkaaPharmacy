import { describe, expect, it } from 'vitest';
import { describeChange, describeTimelineEvent, summariseAudit } from './humanize';

describe('plain-language history', () => {
  it('describes an order update without ids, codes or JSON', () => {
    const e = describeTimelineEvent({
      event_source: 'audit_log', event_action: 'UPDATE', reference: 'c73b54a2-e3af-4f67-8a5a-e53a70b28b5d',
      details: { table_name: 'orders', old_data: null, new_data: { id: 'c73b54a2-e3af-4f67-8a5a-e53a70b28b5d', total: 3850, status: 'placed', pickup_code: '482913', delivery_fee: 500, customer_id: null, client_order_id: 'x', created_at: '2026-12-10T19:09:19Z', delivery_address: '28 Calabar Road', requires_prescription: false } },
    });
    const text = [e.title, ...e.lines].join(' ');
    expect(e.title).toBe('Order changed');
    expect(text).toContain('Status: placed.');
    expect(text).toContain('Delivery address: 28 Calabar Road.');
    expect(text).not.toMatch(/482913|c73b54a2|client_order|created_at|[{}"]/);
    expect(e.reference).toBeNull();
  });
  it('only lists what changed', () => {
    expect(describeChange({ status: 'placed', total: 100 }, { status: 'payment_confirmed', total: 100 })).toEqual(['Status changed from placed to payment confirmed.']);
  });
  it('turns order status events into a sentence', () => {
    const e = describeTimelineEvent({ event_source: 'order_events', event_action: 'Order status: placed → payment_confirmed', reference: 'AP/10/12/26/00015', details: { from_status: 'placed', to_status: 'payment_confirmed', note: null } });
    expect(e.title).toBe('Order moved from placed to payment confirmed');
    expect(e.reference).toBe('AP/10/12/26/00015');
  });
  it('summarises audit rows briefly', () => {
    expect(summariseAudit('drugs', 'UPDATE', { selling_price: 100 }, { selling_price: 120 })).toBe('Selling price changed from ₦100 to ₦120.');
  });
});
