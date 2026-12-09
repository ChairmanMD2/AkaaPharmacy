import { useLiveQuery } from 'dexie-react-hooks';
import { db } from './db';
import { useAuth } from './auth';

/** Duties that mean "this person handles central stock", so the gate does not hide it from them. */
export const CENTRAL_STOCK_DUTIES = ['receiving', 'inventory_write', 'stock_custody_manage', 'stock_movement_full', 'stock_movement_basic', 'store_issuing_voucher', 'purchase_edit_after_submit', 'expired_remove', 'consumption_rates'];

/**
 * True when this person must work only from the stock allocated to them.
 * The server enforces the same rule; this keeps the screens honest (no numbers they cannot actually sell).
 * The rule is on only when the administrator has switched it on (setting "stock_gate").
 */
export function useStockGate(): boolean {
  const { profile } = useAuth();
  const settings = useLiveQuery(async () => (await db.meta.get('settings'))?.value as Record<string, any> | undefined, [], undefined);
  if (!profile || profile.role === 'admin') return false;
  const on = settings?.stock_gate === true || settings?.stock_gate === 'true';
  if (!on) return false;
  const keys = profile.permission_keys;
  const central = keys ? CENTRAL_STOCK_DUTIES.some((k) => keys.includes(k)) : ['pharmacist', 'inventory_officer'].includes(profile.role);
  return !central;
}
