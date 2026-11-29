import type { Role } from './types';

/** A discount typed by the user: a naira amount or a percentage. */
export type DMode = 'amt' | 'pct';
export interface Disc { mode: DMode; value: string }
export const noDisc = (): Disc => ({ mode: 'amt', value: '' });
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Naira value of a discount on `base` (never below 0, never above the base). */
export function discAmt(base: number, d: Disc | undefined): number {
  if (!d) return 0;
  const v = Number(d.value) || 0;
  return r2(Math.min(Math.max(d.mode === 'pct' ? (base * v) / 100 : v, 0), Math.max(base, 0)));
}

export interface DiscountPolicy { allowed: boolean; max_pct: number }
const DEFAULT_POLICY: Record<string, DiscountPolicy> = { cashier: { allowed: true, max_pct: 10 }, pharmacist: { allowed: true, max_pct: 30 } };

/** What the administrator allows this role to give away. Administrators are unlimited; roles not listed may not discount. */
export function policyFor(role: Role | undefined, settings: Record<string, any> | undefined): DiscountPolicy {
  if (role === 'admin') return { allowed: true, max_pct: 100 };
  let raw = settings?.discount_policy;
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = null; } }
  const p = (raw ?? DEFAULT_POLICY)[role as string];
  return p ? { allowed: p.allowed !== false, max_pct: Number(p.max_pct) || 0 } : { allowed: false, max_pct: 0 };
}

export interface DiscLine { gross: number; d: Disc | undefined }
export interface Totals { gross: number; lineDisc: number; invDisc: number; total: number; pct: number }

/** Gross, discounts and total for an invoice made of commodity and service lines plus an invoice-level discount. */
export function totalsOf(lines: DiscLine[], inv: Disc | undefined): Totals {
  const gross = r2(lines.reduce((s, l) => s + l.gross, 0));
  const lineDisc = r2(lines.reduce((s, l) => s + discAmt(l.gross, l.d), 0));
  const invDisc = discAmt(gross - lineDisc, inv);
  const total = r2(gross - lineDisc - invDisc);
  return { gross, lineDisc, invDisc, total, pct: gross > 0 ? ((lineDisc + invDisc) / gross) * 100 : 0 };
}

/** Why a set of discounts is not allowed for this policy (null when fine). */
export function discountProblem(t: Totals, pol: DiscountPolicy): string | null {
  if (t.lineDisc + t.invDisc <= 0) return null;
  if (!pol.allowed) return 'You are not allowed to give discounts. Ask an administrator.';
  if (t.pct > pol.max_pct + 0.001) return `Discounts on one invoice are limited to ${pol.max_pct}% for your role (this one is ${t.pct.toFixed(1)}%).`;
  return null;
}
