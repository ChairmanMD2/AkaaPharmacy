import { useMemo, useState } from 'react';
import { Download, Printer, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { useAsync, useDebounced } from '../lib/hooks';
import { supabase, errMsg } from '../lib/supabase';
import { fmtDateTime } from '../lib/format';
import { summariseAudit } from '../lib/humanize';
import { Badge, Button, Card, ErrorBox, Field, PageHeader, SearchInput, Select, Spinner } from '../components/ui';
import { PrintPortal, ReportView, usePrintable, type Grid } from './reports/common';
import { fetchAllPages } from '../lib/fetchAll';
import { useToast } from '../components/toast';
import { downloadCSV } from '../lib/format';

const ACTION: Record<string, string> = {
  INSERT: 'Created',
  UPDATE: 'Updated',
  DELETE: 'Deleted',
  assign_staff_permissions: 'Assigned staff duties',
  create_staff_job_role: 'Created staff job title',
  update_staff_job_role: 'Updated staff job title',
  delete_staff_job_role: 'Deleted staff job title',
  suspend_user: 'Suspended account',
  reactivate_user: 'Reactivated account',
  delete_user: 'Deleted account',
  archive_user: 'Closed account (records retained)',
  pause_system: 'Paused system',
  resume_system: 'Resumed system',
  order_status: 'Order status changed',
  set_wholesale_prices: 'Changed wholesale pricing',
  backdate_sale: 'Recorded a backdated sale',
};

const TABLE: Record<string, string> = {
  profiles: 'Staff accounts',
  staff_permission_assignments: 'Staff duties',
  staff_permission_profiles: 'Duty profiles',
  staff_job_roles: 'Staff job titles',
  staff_job_role_permissions: 'Job-title duties',
  paystack_transactions: 'Paystack transactions',
  sales: 'Sales',
  drugs: 'Products',
  drug_batches: 'Stock batches',
  orders: 'Orders',
  order_events: 'Order events',
  delivery_jobs: 'Deliveries',
  stock_receipts: 'Stock receipts',
  stock_receipt_items: 'Received stock lines',
  payments: 'Payments',
  expenses: 'Expenses',
  app_settings: 'Settings',
  shifts: 'Cash-up shifts',
  suppliers: 'Suppliers',
  wishlist_items: 'Wish list',
  auth: 'Sign-ins',
};

function localStart(value: string): string | null {
  return value ? new Date(value + 'T00:00:00').toISOString() : null;
}
function localEnd(value: string): string | null {
  return value ? new Date(value + 'T23:59:59.999').toISOString() : null;
}

export default function Audit() {
  const [q, setQ] = useState('');
  const [table, setTable] = useState('');
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [record, setRecord] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const toast = useToast();
  const { printing, print } = usePrintable();
  const [working, setWorking] = useState(false);
  const [allGrid, setAllGrid] = useState<Grid | null>(null);
  const query = useDebounced(q, 250);
  const actorFilter = useDebounced(actor, 250);
  const recordFilter = useDebounced(record, 250);

  const cacheKey = useMemo(
    () => 'audit.search.' + [query, table, action, actorFilter, recordFilter, from, to].map((v) => encodeURIComponent(v)).join('|'),
    [query, table, action, actorFilter, recordFilter, from, to],
  );

  const log = useAsync(async () => {
    const { data, error } = await supabase.rpc('admin_search_audit', {
      p_query: query.trim() || null,
      p_table: table || null,
      p_action: action || null,
      p_actor: actorFilter.trim() || null,
      p_record: recordFilter.trim() || null,
      p_from: localStart(from),
      p_to: localEnd(to),
      p_limit: 500,
      p_offset: 0,
    });
    if (error) throw error;
    return (data ?? []) as any[];
  }, [query, table, action, actorFilter, recordFilter, from, to], { cacheKey });

  const tables = useMemo(() => [...new Set((log.data ?? []).map((r) => r.table_name as string))].sort(), [log.data]);
  const actions = useMemo(() => [...new Set((log.data ?? []).map((r) => r.action as string))].sort(), [log.data]);
  const total = log.data?.[0]?.total_count ?? 0;

  const rowOf = (r: any) => [
    fmtDateTime(r.created_at),
    r.actor_name || r.actor_email || '—',
    ACTION[r.action] ?? r.action,
    TABLE[r.table_name] ?? r.table_name,
    summariseAudit(r.table_name, r.action, r.old_data, r.new_data),
  ];
  const gridOf = (list: any[]): Grid => ({ head: ['When', 'Who', 'Action', 'Area', 'What happened'], kinds: ['text', 'text', 'text', 'text', 'text'], rows: list.map(rowOf) });
  const grid: Grid | null = useMemo(() => (log.data ? gridOf(log.data) : null), [log.data]);

  // every audit entry that matches the filters (not only the 500 on screen), for export or printing
  const loadAll = async (): Promise<any[] | null> => {
    setWorking(true);
    try {
      const { rows, capped } = await fetchAllPages<any>(async (off, size) => {
        const { data, error } = await supabase.rpc('admin_search_audit', {
          p_query: query.trim() || null, p_table: table || null, p_action: action || null, p_actor: actorFilter.trim() || null,
          p_record: recordFilter.trim() || null, p_from: localStart(from), p_to: localEnd(to), p_limit: size, p_offset: off,
        });
        if (error) throw error;
        return (data ?? []) as any[];
      }, Number(total));
      if (capped) toast('This is the first 50,000 entries. Narrow the dates to get the rest.', 'info');
      return rows;
    } catch (e: any) { toast(errMsg(e), 'error'); return null; } finally { setWorking(false); }
  };
  const exportAll = async () => { const all = await loadAll(); if (!all) return; const g = gridOf(all); downloadCSV('akaa-pharmacy-audit-trail.csv', [['AKAA PHARMACY audit trail'], [], g.head, ...g.rows]); };
  const printAll = async () => { const all = await loadAll(); if (!all) return; setAllGrid(gridOf(all)); print('audit'); };

  const clear = () => {
    setQ('');
    setTable('');
    setAction('');
    setActor('');
    setRecord('');
    setFrom('');
    setTo('');
  };

  return (
    <>
      <PageHeader title="Audit trail" subtitle="Search staff actions, approvals, payments, stock movements, order events and courier activity"
        actions={<div className="flex flex-wrap gap-2"><Button onClick={log.reload} loading={log.loading}><RefreshCw size={15} />Refresh</Button><Button onClick={() => void exportAll()} disabled={working || !log.data?.length}><Download size={15} />{working ? 'Preparing…' : `Export all (${Number(total).toLocaleString()})`}</Button><Button onClick={() => void printAll()} disabled={working || !log.data?.length}><Printer size={15} />Print all</Button></div>} />
      {printing === 'audit' && allGrid && <PrintPortal title="Audit trail" subtitle={`${allGrid.rows.length.toLocaleString()} entries${from || to ? ` · ${from || 'start'} to ${to || 'today'}` : ''}`} grid={allGrid} />}
      <Card className="mb-4 p-3">
        <div className="mb-3 flex items-center gap-2 text-sm"><ShieldCheck size={17} className="text-ok" /><b>Auditable transaction chain</b><Badge>{Number(total).toLocaleString()} matching event(s)</Badge></div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <Field label="Search all fields">
            <SearchInput value={q} onChange={setQ} placeholder="Name, action, product, order, amount…" className="w-full" />
          </Field>
          <Field label="Area / table">
            <Select value={table} onChange={(e) => setTable(e.target.value)}>
              <option value="">All areas</option>
              {tables.map((v) => <option key={v} value={v}>{TABLE[v] ?? v}</option>)}
            </Select>
          </Field>
          <Field label="Action">
            <Select value={action} onChange={(e) => setAction(e.target.value)}>
              <option value="">All actions</option>
              {actions.map((v) => <option key={v} value={v}>{ACTION[v] ?? v}</option>)}
            </Select>
          </Field>
          <Field label="Actor or assigned staff"><input className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm" value={actor} onChange={(e) => setActor(e.target.value)} placeholder="Actor, courier, rider, approver, name or ID" /></Field>
          <Field label="Record / order / transaction ID"><input className="h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm" value={record} onChange={(e) => setRecord(e.target.value)} placeholder="Full ID or part of ID" /></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="From"><input type="date" className="h-10 w-full rounded-lg border border-line bg-surface px-2 text-sm" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="To"><input type="date" className="h-10 w-full rounded-lg border border-line bg-surface px-2 text-sm" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted">The search includes before-and-after values and immutable order-status events. Results are sorted newest first; the current search returns up to 500 rows.</p>
          <Button size="sm" variant="secondary" onClick={clear}><Search size={14} />Clear filters</Button>
        </div>
      </Card>
      {log.loading && !log.data ? <Card className="p-6"><Spinner label="Loading audit trail…" /></Card>
        : log.error ? <Card className="p-4"><ErrorBox message={log.error} onRetry={log.reload} /></Card>
        : grid && <ReportView title="Audit search results" filename="akaa-pharmacy-audit-trail" grid={grid} loading={log.loading} hidePrint={printing === 'audit'} />}
    </>
  );
}
