import type { Role } from './types';

export type Feature =
  | 'dashboard' | 'pos' | 'inventory' | 'inventory_write' | 'wholesale' | 'receiving' | 'sales' | 'orders' | 'history'
  | 'credit_accounts' | 'deliveries' | 'tracking' | 'wishlist' | 'shifts' | 'expenses' | 'expenses_review'
  | 'reports' | 'users' | 'settings' | 'void' | 'verify_payment' | 'courier_app' | 'system' | 'pos_price_override' | 'services_manage'
  | 'stock_custody' | 'stock_custody_manage' | 'store_issuing_voucher';

const MAP: Record<Feature, Role[]> = {
  dashboard: ['admin', 'pharmacist', 'cashier', 'inventory_officer'],
  pos: ['admin', 'pharmacist', 'cashier'],
  inventory: ['admin', 'pharmacist', 'cashier', 'inventory_officer'],
  inventory_write: ['admin', 'pharmacist', 'inventory_officer'],
  wholesale: ['admin'],
  receiving: ['admin', 'pharmacist', 'inventory_officer'],
  sales: ['admin', 'pharmacist', 'cashier'],
  credit_accounts: ['admin', 'pharmacist'],
  orders: ['admin', 'pharmacist', 'cashier', 'inventory_officer'],
  deliveries: ['admin', 'pharmacist', 'inventory_officer', 'rider', 'courier'],
  tracking: ['admin', 'pharmacist', 'inventory_officer'],
  wishlist: ['admin', 'pharmacist', 'cashier', 'inventory_officer'],
  shifts: ['admin', 'pharmacist', 'cashier'],
  expenses: ['admin', 'pharmacist', 'cashier', 'inventory_officer'],
  expenses_review: ['admin', 'pharmacist'],
  reports: ['admin', 'pharmacist'],
  users: ['admin'],
  settings: ['admin'],
  void: ['admin', 'pharmacist'],
  verify_payment: ['admin', 'pharmacist', 'cashier'],
  courier_app: ['rider', 'courier', 'admin', 'pharmacist'],
  system: ['admin'],
  pos_price_override: ['admin', 'pharmacist'],
  services_manage: ['admin', 'pharmacist'],
  history: ['admin'],
  stock_custody: ['admin', 'pharmacist', 'cashier', 'inventory_officer'],
  stock_custody_manage: ['admin', 'pharmacist', 'inventory_officer'],
  store_issuing_voucher: ['admin', 'pharmacist', 'inventory_officer'],
};

/**
 * When a server permission set is present, it is authoritative for that account.
 * Older cached profiles keep the existing role defaults until they refresh from Supabase.
 */
export const can = (role: Role | undefined, feature: Feature, permissionKeys?: string[]) =>
  !!role && (role === 'admin' || (permissionKeys ? (permissionKeys.includes(feature) || (feature === 'stock_custody' && permissionKeys.includes('stock_custody_manage'))) : MAP[feature].includes(role)));

export const isCourier = (role?: Role) => role === 'rider' || role === 'courier';
