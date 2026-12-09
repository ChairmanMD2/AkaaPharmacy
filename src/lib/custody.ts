import type { Batch } from './types';
import { todayISO } from './format';

export interface StaffCustodySnapshot {
  batch_id: string;
  drug_id: string;
  branch_id: string;
  total_held: number;
  my_held: number;
}

export interface CustodyAllocation {
  batch_id: string;
  qty: number;
  custody_qty: number;
}

export function custodyForBatch(
  snapshots: StaffCustodySnapshot[],
  batchId: string,
): StaffCustodySnapshot {
  return snapshots.find((row) => row.batch_id === batchId) ?? {
    batch_id: batchId,
    drug_id: '',
    branch_id: '',
    total_held: 0,
    my_held: 0,
  };
}

/** POS may use the signed-in staff member's accepted stock plus unassigned central stock. */
export function availableToStaff(batch: Batch, snapshots: StaffCustodySnapshot[], gated = false): number {
  const custody = custodyForBatch(snapshots, batch.id);
  // Behind the stock gate a person can sell only what was allocated to them.
  if (gated) return Math.max(0, Math.min(custody.my_held, batch.quantity_remaining - batch.quantity_reserved));
  const heldByOthers = Math.max(0, custody.total_held - custody.my_held);
  return Math.max(0, batch.quantity_remaining - batch.quantity_reserved - heldByOthers);
}

/** Central store/order availability excludes every accepted or pending staff allocation. */
export function availableToCentral(batch: Batch, snapshots: StaffCustodySnapshot[]): number {
  const custody = custodyForBatch(snapshots, batch.id);
  return Math.max(0, batch.quantity_remaining - batch.quantity_reserved - custody.total_held);
}

export function availableToStaffForDrug(
  batches: Batch[],
  snapshots: StaffCustodySnapshot[],
  drugId: string,
  gated = false,
): number {
  const today = todayISO();
  return batches
    .filter((batch) => batch.drug_id === drugId && batch.expiry_date >= today)
    .reduce((sum, batch) => sum + availableToStaff(batch, snapshots, gated), 0);
}

export function availableToCentralForDrug(
  batches: Batch[],
  snapshots: StaffCustodySnapshot[],
  drugId: string,
): number {
  const today = new Date().toISOString().slice(0, 10);
  return batches
    .filter((batch) => batch.drug_id === drugId && batch.expiry_date >= today)
    .reduce((sum, batch) => sum + availableToCentral(batch, snapshots), 0);
}

/** Local FEFO allocation. Staff-held units are consumed before any free central units. */
export function allocateFEFOWithCustody(
  batches: Batch[],
  snapshots: StaffCustodySnapshot[],
  drugId: string,
  quantity: number,
): CustodyAllocation[] {
  const today = new Date().toISOString().slice(0, 10);
  const ordered = batches
    .filter((batch) => batch.drug_id === drugId && batch.expiry_date >= today)
    .sort((a, b) => a.expiry_date.localeCompare(b.expiry_date) || a.id.localeCompare(b.id));
  const allocations: CustodyAllocation[] = [];
  let needed = quantity;

  for (const batch of ordered) {
    if (needed <= 0) break;
    const snapshot = custodyForBatch(snapshots, batch.id);
    const freeForStaff = availableToStaff(batch, snapshots);
    if (freeForStaff <= 0) continue;
    const take = Math.min(needed, freeForStaff);
    const custodyTake = Math.min(take, Math.max(0, snapshot.my_held));
    allocations.push({ batch_id: batch.id, qty: take, custody_qty: custodyTake });
    snapshot.total_held = Math.max(0, snapshot.total_held - custodyTake);
    snapshot.my_held = Math.max(0, snapshot.my_held - custodyTake);
    needed -= take;
  }

  return allocations;
}
