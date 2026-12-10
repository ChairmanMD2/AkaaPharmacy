import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Printer } from 'lucide-react';
import { downloadCSV, fmtDateTime, money, num } from '../../lib/format';
import { Button, Card, Empty, Table, Td } from '../../components/ui';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../lib/db';

export type Kind = 'text' | 'money' | 'num';
export type Cell = string | number | null | undefined;
/** One report as a table: the same data feeds the screen, the CSV export (opens in Excel) and the printout. */
export interface Grid { head: string[]; kinds: Kind[]; rows: Cell[][]; foot?: Cell[] }

const pad = (n: number) => String(n).padStart(2, '0');
export const toLocalInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const toDateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
export const endOfDay = (d: Date) => { const x = new Date(d); x.setHours(23, 59, 59, 0); return x; };
export const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const iso = (local: string) => new Date(local).toISOString();

export type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'lastmonth';
/** Calendar presets for a date range (weeks start on Monday). */
export function presetRange(p: Preset, now = new Date()): [Date, Date] {
  const today = startOfDay(now);
  if (p === 'today') return [today, endOfDay(today)];
  if (p === 'yesterday') { const y = addDays(today, -1); return [y, endOfDay(y)]; }
  if (p === 'week') { const mon = addDays(today, -((today.getDay() + 6) % 7)); return [mon, endOfDay(now)]; }
  if (p === 'month') return [new Date(today.getFullYear(), today.getMonth(), 1), endOfDay(now)];
  const first = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  return [first, endOfDay(new Date(today.getFullYear(), today.getMonth(), 0))];
}
export const PRESETS: { id: Preset; label: string }[] = [{ id: 'today', label: 'Today' }, { id: 'yesterday', label: 'Yesterday' }, { id: 'week', label: 'This week' }, { id: 'month', label: 'This month' }, { id: 'lastmonth', label: 'Last month' }];

const show = (v: Cell, k: Kind) => (v == null || v === '' ? '' : k === 'money' ? money(v as number) : k === 'num' ? num(v as number) : String(v));


/** The printed page for a table: business name, title, date and the rows. Only shown when printing (the page's own screen view is hidden by the print rules). */
export function PrintPortal({ title, subtitle, grid }: { title: string; subtitle?: string; grid: Grid }) {
  const settings = useLiveQuery(async () => (await db.meta.get('settings'))?.value ?? {}, [], {} as Record<string, any>);
  return createPortal(<div className="printable print-only bg-white p-6 text-black">
          <h1 className="text-lg font-bold">{settings.business_name ?? 'AkaaPharmacy'}</h1>
          <h2 className="text-base font-semibold">{title}</h2>
          {subtitle && <p className="text-xs">{subtitle}</p>}
          <p className="mb-2 text-xs">Printed {fmtDateTime(new Date().toISOString())}</p>
          <table className="w-full border-collapse text-xs">
            <thead><tr className="border-b border-black text-left">{grid.head.map((h, j) => <th key={j} className={`py-1 ${grid.kinds[j] !== 'text' ? 'text-right' : ''}`}>{h}</th>)}</tr></thead>
            <tbody>{grid.rows.map((r, i) => <tr key={i} className="border-b border-gray-300">{r.map((c, j) => <td key={j} className={`py-0.5 ${grid.kinds[j] !== 'text' ? 'text-right' : ''}`}>{show(c, grid.kinds[j])}</td>)}</tr>)}</tbody>
            {grid.foot && <tfoot><tr className="font-bold">{grid.foot.map((c, j) => <td key={j} className={`pt-1 ${grid.kinds[j] !== 'text' ? 'text-right' : ''}`}>{show(c, grid.kinds[j])}</td>)}</tr></tfoot>}
          </table>
        </div>, document.body);
}

/** Print one of several printable blocks on a page: `printing` says which one to render, `print(key)` renders it and opens the print dialog. */
export function usePrintable() {
  const [printing, setPrinting] = useState<string | null>(null);
  useEffect(() => { const done = () => setPrinting(null); window.addEventListener('afterprint', done); return () => window.removeEventListener('afterprint', done); }, []);
  const print = (key: string) => { setPrinting(key); window.setTimeout(() => window.print(), 80); };
  return { printing, print };
}

export function ReportView({ title, subtitle, filename, grid, loading, error, extra, hidePrint }: { hidePrint?: boolean; title: string; subtitle?: string; filename: string; grid: Grid | null; loading?: boolean; error?: string | null; extra?: React.ReactNode }) {
  const settings = useLiveQuery(async () => (await db.meta.get('settings'))?.value ?? {}, [], {} as Record<string, any>);
  const csv = () => grid && downloadCSV(`${filename}.csv`, [[title], subtitle ? [subtitle] : [], [], grid.head, ...grid.rows, ...(grid.foot ? [grid.foot] : [])]);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div><h2 className="font-semibold">{title}</h2>{subtitle && <p className="text-xs text-muted">{subtitle}</p>}</div>
        <div className="flex gap-2">
          <Button size="sm" disabled={!grid?.rows.length} onClick={csv}><Download size={14} />Export CSV</Button>
          <Button size="sm" disabled={!grid?.rows.length} onClick={() => window.print()}><Printer size={14} />Print / PDF</Button>
        </div>
      </div>
      {extra}
      {error ? <p className="p-4 text-sm text-bad">{error}</p> : loading && !grid ? <p className="p-4 text-sm text-muted">Loading…</p> : !grid || !grid.rows.length ? <Empty title="Nothing to show for these choices" /> : (
        <div className="overflow-x-auto">
          <Table head={grid.head}>
            {grid.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <Td key={j} className={grid.kinds[j] !== 'text' ? 'tnum text-right' : j === 0 ? 'font-medium' : ''}>{show(c, grid.kinds[j])}</Td>)}</tr>)}
            {grid.foot && <tr className="bg-surface2 font-semibold">{grid.foot.map((c, j) => <Td key={j} className={grid.kinds[j] !== 'text' ? 'tnum text-right' : ''}>{show(c, grid.kinds[j])}</Td>)}</tr>}
          </Table>
        </div>
      )}
      {grid && grid.rows.length > 0 && !hidePrint && <PrintPortal title={title} subtitle={subtitle} grid={grid} />}
    </Card>
  );
}
