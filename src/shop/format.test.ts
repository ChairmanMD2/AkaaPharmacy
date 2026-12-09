import { describe, expect, it } from 'vitest';
import { clampQty, distanceMetres, fmt, isClosed } from './format';

describe('shop format helpers', () => {
  it('formats naira', () => { expect(fmt(1500)).toContain('1,500'); expect(fmt(NaN)).toContain('0'); });
  it('clamps quantities to 0..50', () => {
    expect(clampQty(-4)).toBe(0); expect(clampQty(7.8)).toBe(7); expect(clampQty(900)).toBe(50); expect(clampQty(NaN)).toBe(0);
  });
  it('knows closed orders', () => { expect(isClosed('cancelled')).toBe(true); expect(isClosed('packed')).toBe(false); });
  it('computes straight-line distance', () => {
    expect(distanceMetres({ lat: 4.95, lng: 8.32 }, { lat: 4.95, lng: 8.32 })).toBe(0);
    const d = distanceMetres({ lat: 0, lng: 0 }, { lat: 0, lng: 1 });
    expect(d).toBeGreaterThan(110000); expect(d).toBeLessThan(112500);
  });
});
