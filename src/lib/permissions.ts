import type { Role } from './types';

export type Feature =
  | 'dashboard' | 'pos' | 'inventory' | 'inventory_write' | 'wholesale' | 'receiving' | 'sales' | 'orders' | 'history'
  | 'credit_accounts' | 'deliveries' | 'tracking' | 'wishlist' | 'shifts' | 'expenses' | 'expenses_review'
  | 'reports' | 'users' | 'settings' | 'void' | 'verify_payment' | 'courier_app' | 'system' | 'pos_price_override' | 'services_manage'
  | 'stock_custody' | 'stock_custody_manage' | 'store_issuing_voucher' | 'shifts_manage' | 'sales_backdate' | 'customers_manage' | 'financial_ledger'
  | 'orders_create' | 'orders_review' | 'stock_movement_full' | 'chat' | 'chat_support' | 'site_content';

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
  orders_create: ['admin', 'pharmacist', 'cashier'],
  orders_review: ['admin', 'pharmacist', 'cashier'],
  stock_movement_full: ['admin', 'pharmacist', 'inventory_officer'],
  deliveries: ['admin', 'pharmacist', 'inventory_officer', 'rider', 'courier'],
  tracking: ['admin', 'pharmacist', 'inventory_officer'],
  wishlist: ['admin', 'pharmacist', 'cashier', 'inventory_officer'],
  shifts: ['admin', 'pharmacist', 'cashier'],
  shifts_manage: ['admin', 'pharmacist'],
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
  sales_backdate: ['admin'],
  customers_manage: ['admin'],
  financial_ledger: ['admin'],
  chat: ['admin', 'pharmacist', 'cashier', 'inventory_officer', 'courier', 'rider'],
  chat_support: ['admin', 'pharmacist', 'cashier'],
  site_content: ['admin'],
  history: ['admin'],
  stock_custody: ['admin', 'pharmacist', 'cashier', 'inventory_officer'],
  stock_custody_manage: ['admin', 'pharmacist', 'inventory_officer'],
  store_issuing_voucher: ['admin', 'pharmacist', 'inventory_officer'],
};

const REPORT_DUTIES = [
  'reports', 'sales_reports_all', 'sales_reports_own', 'sales_reports_shift',
  'inventory_reports', 'stock_movement_report', 'low_stock', 'expired_view',
  'users_performance', 'profit_report', 'shifts', 'shifts_manage', 'stock_movement_full',
];

const INVENTORY_DUTIES = [
  'inventory', 'inventory_write', 'receiving', 'inventory_reports', 'low_stock',
  'expired_view', 'expired_remove', 'stock_movement_basic', 'stock_movement_full',
  'stock_movement_report', 'items_edit_restricted', 'stock_custody', 'stock_custody_manage', 'store_issuing_voucher',
];

/**
 * When a server permission set is present, it is authoritative for that account.
 * The inventory and reports menu items are parent workspaces: a delegated staff
 * member may see the workspace when they have any relevant child duty, while
 * the individual tabs and actions are filtered by their own permission keys.
 */
export const can = (role: Role | undefined, feature: Feature, permissionKeys?: string[]) => {
  if (!role) return false;
  if (role === 'admin') return true;
  if (!permissionKeys) return MAP[feature].includes(role);
  if (permissionKeys.includes(feature)) return true;
  if (feature === 'stock_custody' && permissionKeys.includes('stock_custody_manage')) return true;
  if (feature === 'reports') return REPORT_DUTIES.some((key) => permissionKeys.includes(key));
  if (feature === 'inventory') return INVENTORY_DUTIES.some((key) => permissionKeys.includes(key));
  if (feature === 'sales' && permissionKeys.some((key) => ['sales_reports_all', 'sales_reports_own', 'sales_reports_shift'].includes(key))) return true;
  return false;
};

export const isCourier = (role?: Role) => role === 'rider' || role === 'courier';
