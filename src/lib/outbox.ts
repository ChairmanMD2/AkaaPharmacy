import { db, type OpType, type OutboxOp } from './db';
import { errMsg, isNetworkError, supabase } from './supabase';
import { isOnline, markOffline } from './connectivity';
import { isPausedError } from './maintenance';
import { uid } from './format';

/**
 * Anything the user saves that is not a sale (expenses, wish-list entries, suppliers, stock receipts) goes through
 * here. Online: it is sent immediately. Offline (or if the network drops mid-send): it is stored on the device and
 * uploaded automatically, in order, when the connection returns. Every operation carries a client-generated id,
 * so a retry can never create duplicates.
 */

type Handler = (payload: any) => Promise<void>;
const UNIQUE_VIOLATION = '23505';

const asOk = (error: any) => { if (error && error.code !== UNIQUE_VIOLATION) throw error; };   // duplicate = already saved

export const handlers: Record<OpType, Handler> = {
  'expense.add': async (p) => { const { error } = await supabase.from('expenses').insert(p.rows); asOk(error); },
  'wish.add': async (p) => { const { error } = await supabase.from('wishlist_items').insert(p.row); asOk(error); },
  'wish.update': async (p) => { const { error } = await supabase.from('wishlist_items').update(p.patch).eq('id', p.id); if (error) throw error; },
  'wish.fulfil': async (p) => {
    const { error } = await supabase.from('wishlist_items').update({ status: 'fulfilled' }).in('id', p.ids).in('status', ['open', 'sourcing']);
    if (error) throw error;
  },
  'supplier.add': async (p) => { const { error } = await supabase.from('suppliers').insert(p.row); asOk(error); },
  'receipt.create': async (p) => { const { error } = await supabase.rpc('receive_stock_invoice', { p_receipt: p.receipt }); if (error) throw error; },
  'order.payment': async (p) => {
    const { error } = await supabase.rpc('add_order_payment', { p_order: p.order_id, p_method: p.method, p_amount: p.amount, p_reference: p.reference ?? null, p_client_id: p.client_id });
    if (error) throw error;
  },
  'service.add': async (p) => { const { error } = await supabase.from('service_catalog').insert(p.row); asOk(error); },
  'track.points': async (p) => { const { error } = await supabase.rpc('record_track', { p_job: p.job_id, p_points: p.points }); if (error) throw error; },
  'shift.open': async (p) => { const { error } = await supabase.rpc('open_shift', { p_float: p.float, p_id: p.id, p_opened_at: p.opened_at }); if (error) throw error; },
  'shift.close': async (p) => { const { error } = await supabase.rpc('close_shift', { p_shift: p.id, p_counted: p.counted, p_note: p.note ?? null, p_closed_at: p.closed_at }); if (error) throw error; },
  'customer.profile': async (p) => {
    const {data:{user},error:userError}=await supabase.auth.getUser();
    if(userError||user?.id!==p.user_id)throw new Error('This queued profile change belongs to a different signed-in account. Sign in as its original owner to sync it.');
    const { error } = await supabase.rpc('customer_update_profile', { p_full_name: p.full_name, p_phone: p.phone ?? null });
    if (error) throw error;
  },
  'customer.address.save': async (p) => {
    const { error } = await supabase.from('customer_addresses').upsert(p.row, { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw error;
  },
  'customer.address.delete': async (p) => {
    const { error } = await supabase.from('customer_addresses').delete().eq('id', p.id).eq('user_id', p.user_id);
    if (error) throw error;
  },
  'customer.wishlist': async (p) => {
    if (p.action === 'save') {
      const { error } = await supabase.from('customer_saved_items').upsert(
        { user_id: p.user_id, drug_id: p.drug_id },
        { onConflict: 'user_id,drug_id', ignoreDuplicates: true },
      );
      if (error) throw error;
    } else {
      const { error } = await supabase.from('customer_saved_items').delete().eq('user_id', p.user_id).eq('drug_id', p.drug_id);
      if (error) throw error;
    }
  },
  'customer.payment.submit': async (p) => {
    const {data:{user},error:userError}=await supabase.auth.getUser();
    if(userError||user?.id!==p.user_id)throw new Error('This queued payment reference belongs to a different customer account. Sign in as its original owner to sync it.');
    const {data:orders,error:ordersError}=await supabase.rpc('customer_my_orders');
    if(ordersError)throw ordersError;
    const current=(Array.isArray(orders)?orders:[]).find((o:any)=>o.id===p.order_id);
    if(!current)throw new Error('The order linked to this queued payment reference could not be found.');
    if(current.customer_payment_submitted_at){
      if(current.customer_payment_method===p.method&&current.customer_payment_reference===p.reference)return;
      throw new Error('A different payment reference is already awaiting pharmacy review for this order.');
    }
    const {error}=await supabase.rpc('customer_submit_payment',{p_order:p.order_id,p_method:p.method,p_reference:p.reference});
    if(error)throw error;
  },
  'credit.repayment': async (p) => {
    const {data:{user},error:userError}=await supabase.auth.getUser();
    if(userError||user?.id!==p.recorded_by)throw new Error('This queued repayment belongs to a different staff account. Sign in as its recorder to sync it.');
    const { error } = await supabase.rpc('record_credit_repayment', {
      p_account: p.account_id, p_amount: p.amount, p_method: p.method,
      p_reference: p.reference ?? null, p_note: p.note ?? null, p_client_id: p.client_id,
    });
    if (error) throw error;
  },
  'inventory.import': async (p) => {
    const {data:{user},error:userError}=await supabase.auth.getUser();
    if(userError||user?.id!==p.user_id)throw new Error('This queued inventory import belongs to a different staff account. Sign in as its original owner to sync it.');
    const { data: importId, error: beginError } = await supabase.rpc('begin_inventory_import_v2', {
      p_branch: p.branch_id, p_source_file: p.source_file, p_source_format: p.source_format,
      p_file_size_bytes: p.file_size_bytes, p_total_rows: p.total_rows, p_valid_rows: p.rows.length,
      p_client_id: p.client_id,
    });
    if (beginError) throw beginError;
    const totals = { created: 0, updated: 0, batches: 0, errors: [...(p.validation_errors || [])] as {row:number;message:string}[] };
    for (let i = 0; i < p.rows.length; i += 200) {
      const { data, error } = await supabase.rpc('import_inventory', {
        p_branch: p.branch_id, p_rows: p.rows.slice(i, i + 200),
      });
      if (error) throw error;
      totals.created += Number(data?.created) || 0;
      totals.updated += Number(data?.updated) || 0;
      totals.batches += Number(data?.batches) || 0;
      totals.errors.push(...((data?.errors || []) as {row:number;message:string}[]));
    }
    const failedRows = new Set(totals.errors.map((e) => Number(e.row))).size;
    const { error: finishError } = await supabase.rpc('finish_inventory_import', {
      p_import_id: importId, p_created: totals.created, p_updated: totals.updated,
      p_batches: totals.batches, p_failed_rows: failedRows,
      p_errors: totals.errors.slice(0, 100),
    });
    if (finishError) throw finishError;
    await db.meta.put({key:'inventory.import.result.'+p.client_id,value:{...totals,finished_at:new Date().toISOString()}});
  },
};

export async function enqueue(type: OpType, payload: any, label: string): Promise<OutboxOp> {
  const op: OutboxOp = { id: uid(), type, payload, label, status: 'pending', attempts: 0, created_at: new Date().toISOString() };
  await db.outbox.add(op);
  return op;
}

export const pendingCount = () => db.outbox.where('status').equals('pending').count();

/**
 * Save something. Returns `{ queued: true }` when it was stored for later upload,
 * `{ error }` when the server rejected it (the user should fix it), or `{ queued: false }` when it is saved.
 */
export async function runOrQueue(type: OpType, payload: any, label: string): Promise<{ queued: boolean; error?: string }> {
  // keep order: if older items are still waiting, this one waits behind them
  const waiting = await db.outbox.count();
  if (isOnline() && waiting === 0) {
    try { await handlers[type](payload); return { queued: false }; }
    catch (e) {
      if (!isNetworkError(e)) return { queued: false, error: errMsg(e) };
      markOffline();
    }
  }
  await enqueue(type, payload, label);
  return { queued: true };
}

/** Upload everything waiting, oldest first. Stops at the first network failure; marks server rejections as errors. */
export async function pushOutbox(): Promise<{ sent: number; failed: number; offline: boolean }> {
  const ops = (await db.outbox.orderBy('created_at').toArray()).filter((o) => o.status === 'pending');
  let sent = 0, failed = 0;
  for (const op of ops) {
    try {
      await handlers[op.type](op.payload);
      await db.outbox.delete(op.id);
      sent++;
    } catch (e) {
      if (isPausedError(e)) return { sent, failed, offline: true };      // paused by the administrator: keep waiting
      if (isNetworkError(e)) { markOffline(); return { sent, failed, offline: true }; }
      await db.outbox.update(op.id, { status: 'error', error: errMsg(e), attempts: op.attempts + 1 });
      failed++;
    }
  }
  return { sent, failed, offline: false };
}

export const retryOp = (id: string) => db.outbox.update(id, { status: 'pending', error: undefined });
export const discardOp = (id: string) => db.outbox.delete(id);
