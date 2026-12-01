import Dexie, { type Table } from 'dexie';
import type { Batch, Drug, PendingSale } from './types';

export type OpType = 'expense.add' | 'wish.add' | 'wish.update' | 'wish.fulfil' | 'supplier.add' | 'receipt.create' | 'order.payment' | 'shift.open' | 'shift.close' | 'service.add' | 'track.points';
export interface OutboxOp {
  id: string;
  type: OpType;
  payload: any;
  label: string;
  status: 'pending' | 'error';
  error?: string;
  attempts: number;
  created_at: string;
}
export interface BranchRow { id: string; code: string; name: string }
export interface CacheRow { key: string; data: any; at: string }
export interface CustomerDraft { id:string; user_id:string; created_at:string; status:'queued'|'submitted'|'error'; payload:any; report?:Blob; reportType?:string; reportName?:string; prescriber?:string; reportNote?:string; order_id?:string; error?:string }

/** Local (offline) database. Everything the app shows or saves works against this first; sync runs in the background. */
class AppDB extends Dexie {
  drugs!: Table<Drug, string>;
  batches!: Table<Batch, string>;
  branches!: Table<BranchRow, string>;
  pending_sales!: Table<PendingSale, string>;
  outbox!: Table<OutboxOp, string>;
  cache!: Table<CacheRow, string>;
  meta!: Table<{ key: string; value: any }, string>;
  customer_orders!: Table<CustomerDraft, string>;

  constructor() {
    super('akaa_pharmacy');
    this.version(1).stores({
      drugs: 'id, name, barcode',
      batches: 'id, drug_id, expiry_dat¶»§q«^