import { describe, expect, it } from 'vitest';
import { discAmt, discountProblem, noDisc, policyFor, totalsOf } from './discount';
import { metres, shouldKeep } from './tracking';

describe('discounts', () => {
  it('converts a percentage or naira amount and never exceeds the base', () => {
    expect(discAmt(1000, { mode: 'pct', value: '10' })).toBe(100);
    expect(discAmt(1000, { mode: 'amt', value: '250' })).toBe(250);
    expect(discAmt(1000, { mode: 'amt', value: '5000' })).toBe(1000);
    expect(discAmt(1000, { mode: 'pct', value: '150' })).toBe(1000);
    expect(discAmt(1000, noDisc())).toBe(0);
    expect(discAmt(333, { mode: 'pct', value: '10' })).toBe(33.3);
  });
  it('matches the server arithmetic: line discounts first, then the invoice discount on what is left', () => {
    // 2 x 250 with 100 off + a 500 service with 50 off + 30 invoice discount  => 1000 - 150 - 30 = 820
    const t = totalsOf([{ gross: 500, d: { mode: 'amt', value: '100' } }, { gross: 500, d: { mode: 'amt', value: '50' } }], { mode: 'amt', value: '30' });
    expect(t).toMatchObject({ gross: 1000, lineDisc: 150, invDisc: 30, total: 820 });
    expect(t.pct).toBeCloseTo(18, 5);
  });
  it('a percentage invoice discount applies after line discounts', () => {
    const t = totalsOf([{ gross: 1000, d: { mode: 'amt', value: '200' } }], { mode: 'pct', value: '10' });
    expect(t.invDisc).toBe(80);
    expect(t.total).toBe(720);
  });
  it('policy: admins unlimited, others limited, unlisted roles may not discount', () => {
    expect(policyFor('admin', {})).toEqual({ allowed: true, max_pct: 100 });
    expect(policyFor('cashier', {})).toEqual({ allowed: true, max_pct: 10 });                      // default until the administrator saves one
    expect(policyFor('cashier', { discount_policy: { cashier: { allowed: false, max_pct: 5 } } }).allowed).toBe(false);
    expect(policyFor('cashier', { discount_policy: JSON.stringify({ cashier: { allowed: true, max_pct: 7 } }) }).max_pct).toBe(7);
    expect(policyFor('inventory_officer', {}).allowed).toBe(false);
  });
  it('blocks discounts above the role limit', () => {
    const t = totalsOf([{ gross: 1000, d: undefined }], { mode: 'pct', value: '12' });
    expect(discountProblem(t, { allowed: true, max_pct: 10 })).toMatch(/limited to 10%/);
    expect(discountProblem(t, { allowed: true, max_pct: 15 })).toBeNull();
    expect(discountProblem(t, { allowed: false, max_pct: 0 })).toMatch(/not allowed/);
    expect(discountProblem(totalsOf([{ gross: 1000, d: undefined }], undefined), { allowed: false, max_pct: 0 })).toBeNull();
  });
});

describe('rider location trail', () => {
  const at = (s: number, lat = 6.5244, lng = 3.3792) => ({ lat, lng, t: new Date(1_700_000_000_000 + s * 1000).toISOString() });
  it('distance: about 111 km per degree of latitude', () => { expect(Math.round(metres({ lat: 6, lng: 3 }, { lat: 7, lng: 3 }) / 1000)).toBe(111); });
  it('keeps the first point, skips tiny moves, keeps real moves and periodic points', () => {
    expect(shouldKeep(null, at(0))).toBe(true);
    expect(shouldKeep(at(0), at(5, 6.52441))).toBe(false);          // 1 m in 5 s
    expect(shouldKeep(at(0), at(5, 6.5260))).toBe(true);            // ~170 m
    expect(shouldKeep(at(0), at(25))).toBe(true);                   // standing still, but 25 s passed
  });
});
