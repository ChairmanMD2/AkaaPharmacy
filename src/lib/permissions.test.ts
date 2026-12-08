import { describe, expect, it } from 'vitest';
import { can } from './permissions';

describe('delegated staff workspaces', () => {
  it('opens reports for staff with a granular sales-report duty', () => {
    expect(can('cashier', 'reports', ['sales_reports_own'])).toBe(true);
    expect(can('cashier', 'reports', ['sales_reports_shift'])).toBe(true);
    expect(can('inventory_officer', 'reports', ['low_stock'])).toBe(true);
    expect(can('inventory_officer', 'reports', ['stock_movement_full'])).toBe(true);
  });

  it('opens inventory for staff with only a relevant inventory duty', () => {
    expect(can('inventory_officer', 'inventory', ['stock_movement_basic'])).toBe(true);
    expect(can('cashier', 'inventory', ['expired_view'])).toBe(true);
  });

  it('opens inventory for restricted item editors without granting full product administration', () => {
    expect(can('cashier', 'inventory', ['items_edit_restricted'])).toBe(true);
    expect(can('cashier', 'inventory_write', ['items_edit_restricted'])).toBe(false);
  });

  it('does not turn an empty custom assignment into role-default access', () => {
    expect(can('cashier', 'reports', [])).toBe(false);
    expect(can('inventory_officer', 'inventory', [])).toBe(false);
  });

  it('opens inventory consumption-rate management only with its explicit duty', () => {
    expect(can('cashier', 'inventory', ['consumption_rates'])).toBe(true);
    expect(can('cashier', 'consumption_rates', ['consumption_rates'])).toBe(true);
    expect(can('cashier', 'consumption_rates', [])).toBe(false);
  });

  it('exposes customer directory only to staff with customer-management duty', () => {
    expect(can('cashier', 'customers_manage', ['customers_manage'])).toBe(true);
    expect(can('cashier', 'customers_manage', ['credit_accounts'])).toBe(false);
    expect(can('inventory_officer', 'customers_manage', [])).toBe(false);
  });

  it('allows backdated sales only when the separate backdate duty is assigned', () => {
    expect(can('cashier', 'sales_backdate', ['sales_backdate'])).toBe(true);
    expect(can('cashier', 'sales_backdate', [])).toBe(false);
    expect(can('inventory_officer', 'sales_backdate', ['inventory_write'])).toBe(false);
  });

  it('allows shift management only when that independent duty is assigned', () => {
    expect(can('cashier', 'shifts_manage', ['shifts_manage'])).toBe(true);
    expect(can('cashier', 'shifts_manage', ['shifts'])).toBe(false);
  });

  it('keeps parent workspaces from exposing unrelated duties', () => {
    expect(can('cashier', 'reports', ['sales_reports_own'])).toBe(true);
    expect(can('cashier', 'wholesale', ['sales_reports_own'])).toBe(false);
    expect(can('inventory_officer', 'inventory', ['low_stock'])).toBe(true);
    expect(can('inventory_officer', 'inventory_write', ['low_stock'])).toBe(false);
  });

  it('preserves full administrator access', () => {
    expect(can('admin', 'reports', [])).toBe(true);
    expect(can('admin', 'wholesale', [])).toBe(true);
    expect(can('admin', 'settings', [])).toBe(true);
  });
});
