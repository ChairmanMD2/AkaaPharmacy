import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  allocateFEFOWithCustody,
  availableToCentral,
  availableToCentralForDrug,
  availableToStaff,
  availableToStaffForDrug,
  type StaffCustodySnapshot,
} from './custody';
import type { Batch } from './types';

const TODAY = '2026-12-08';
beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(TODAY + 'T10:00:00+01:00')); });
afterAll(() => vi.useRealTimers());

const batch = (id: string, expiry: string, remaining: number, reserved = 0, drug = 'd1'): Batch => ({
  id, drug_id: drug, branch_id: 'branch-1', batch_number: id,
  expiry_date: expiry, quantity_remaining: remaining, quantity_reserved: reserved,
});
const held = (batch_id: string, total_held: number, my_held: number): StaffCustodySnapshot => ({
  batch_id, drug_id: 'd1', branch_id: 'branch-1', total_held, my_held,
});

describe('staff stock custody arithmetic', () => {
  it('lets a staff member sell their own accepted stock plus unassigned central stock', () => {
    const b = batch('b1', '2027-01-01', 20, 2);
    const snapshots = [held('b1', 8, 5)];
    expect(availableToStaff(b, snapshots)).toBe(15);
    expect(availableToCentral(b, snapshots)).toBe(10);
  });

  it('does not make pending issue stock sellable by the intended recipient', () => {
    const b = batch('b1', '2027-01-01', 20, 2);
    // The aggregate includes four pending units; only four already accepted units
    // are included in my_held, so those pending units are not sellable.
    const snapshots = [held('b1', 12, 4)];
    expect(availableToStaff(b, snapshots)).toBe(10);
    expect(availableToCentral(b, snapshots)).toBe(6);
  });

  it('excludes expired stock and keeps reserved and staff-held stock out of central availability', () => {
    const rows = [
      batch('expired', '2026-12-07', 50),
      batch('live', '2026-12-08', 20, 3),
      batch('later', '2027-01-01', 15),
    ];
    const snapshots = [held('live', 5, 2), held('later', 10, 4)];
    expect(availableToStaffForDrug(rows, snapshots, 'd1')).toBe(23);
    expect(availableToCentralForDrug(rows, snapshots, 'd1')).toBe(17);
  });

  it('consumes the seller own stock first and updates the working custody snapshot', () => {
    const rows = [batch('early', '2026-12-09', 20), batch('late', '2027-01-01', 20)];
    const snapshots = [held('early', 10, 5)];
    const allocation = allocateFEFOWithCustody(rows, snapshots, 'd1', 7);
    expect(allocation).toEqual([
      { batch_id: 'early', qty: 7, custody_qty: 5 },
    ]);
    expect(snapshots).toEqual([held('early', 5, 0)]);
  });

  it('keeps custody consumption from being reused across multiple cart lines', () => {
    const rows = [batch('early', '2026-12-09', 20)];
    const snapshots = [held('early', 6, 4)];
    const first = allocateFEFOWithCustody(rows, snapshots, 'd1', 3);
    rows[0].quantity_remaining -= first.reduce((sum, line) => sum + line.qty, 0);
    const second = allocateFEFOWithCustody(rows, snapshots, 'd1', 3);
    expect(first).toEqual([{ batch_id: 'early', qty: 3, custody_qty: 3 }]);
    expect(second).toEqual([{ batch_id: 'early', qty: 3, custody_qty: 1 }]);
    expect(snapshots).toEqual([held('early', 2, 0)]);
  });

  it('never allocates expired stock or stock held by other staff', () => {
    const rows = [
      batch('expired', '2026-12-07', 100),
      batch('others', '2026-12-09', 8),
    ];
    const snapshots = [held('others', 8, 0)];
    expect(allocateFEFOWithCustody(rows, snapshots, 'd1', 2)).toEqual([]);
  });

  it('behind the stock gate a person can sell only what was allocated to them', () => {
    const b = batch('b1', '2027-01-01', 20, 2);
    const snapshots = [held('b1', 8, 5)];
    expect(availableToStaff(b, snapshots, true)).toBe(5);
    expect(availableToStaff(b, [], true)).toBe(0);
    expect(availableToStaffForDrug([b, batch('b2', '2027-02-01', 9)], [held('b1', 8, 5), held('b2', 3, 3)], 'd1', true)).toBe(8);
  });
  it('the gate never lets custody exceed what is physically unreserved', () => {
    const b = batch('b1', '2027-01-01', 6, 4);
    expect(availableToStaff(b, [held('b1', 6, 6)], true)).toBe(2);
  });
});
