import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, ClipboardList, PackageCheck, Printer, RotateCcw, Send, ShieldCheck, X } from 'lucide-react';
import { db } from '../lib/db';
import { useAuth } from '../lib/auth';
import { statusLabel } from '../lib/humanize';
import { ROLE_LABEL } from '../lib/types';
import { can } from '../lib/permissions';
import { supabase, errMsg } from '../lib/supabase';
import { useOnline } from '../lib/hooks';
import { useToast } from '../components/toast';
import { Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Select, Spinner, Table, Td, Textarea } from '../components/ui';
import { fmtDate, fmtDateTime, num, todayISO, uid } from '../lib/format';
import { availableToCentral } from '../lib/custody';
import { syncAll } from '../lib/sync';

interface Person { id: string; full_name: string; role: string; branch_id: string }
interface BatchBalance { batch_id: string; drug_id: string; branch_id: string; batch_number: string; expiry_date: string; quantity_held: number; pending_return: number; returnable_quantity: number; sellable_quantity: number }
interface ManagerBalance { staff_id: string; full_name: string; role: string; batch_id: string; drug_id: string; branch_id: string; batch_number: string; expiry_date: string; quantity_held: number; pending_return: number; returnable_quantity: number; sellable_quantity: number }
interface Issue { id: string; branch_id: string; staff_id: string; issued_by: string; status: string; note: string | null; resolution_note: string | null; created_at: string; accepted_at: string | null }
interface IssueItem { id: string; issue_id: string; batch_id: string; drug_id: string; quantity: number }
interface StockReturn { id: string; branch_id: string; staff_id: string; requested_by: string; status: string; note: string | null; resolution_note: string | null; created_at: string }
interface ReturnItem { id: string; return_id: string; batch_id: string; drug_id: string; quantity: number }
interface IssueLine { id: string; batch_id: string; quantity: string }

const statusTone = (status: string): 'ok' | 'warn' | 'bad' | 'info' =>
  status === 'accepted' ? 'ok' : status === 'rejected' || status === 'cancelled' ? 'bad' : 'warn';

export default function StaffStock() {
  const { profile } = useAuth();
  const toast = useToast();
  const online = useOnline();
  const manager = can(profile?.role, 'stock_custody_manage', profile?.permission_keys);
  const canPrint = can(profile?.role, 'store_issuing_voucher', profile?.permission_keys);
  const drugs = useLiveQuery(() => db.drugs.toArray(), [], []);
  const batches = useLiveQuery(() => db.batches.toArray(), [], []);
  const custody = useLiveQuery(() => db.custody.toArray(), [], []);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [people, setPeople] = useState<Person[]>([]);
  const [myBalances, setMyBalances] = useState<BatchBalance[]>([]);
  const [balances, setBalances] = useState<ManagerBalance[]>([]);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [issueItems, setIssueItems] = useState<IssueItem[]>([]);
  const [returns, setReturns] = useState<StockReturn[]>([]);
  const [returnItems, setReturnItems] = useState<ReturnItem[]>([]);
  const [selectedStaff, setSelectedStaff] = useState('');
  const [issueLines, setIssueLines] = useState<IssueLine[]>([{ id: uid(), batch_id: '', quantity: '1' }]);
  const [issueNote, setIssueNote] = useState('');
  const [returnQuantities, setReturnQuantities] = useState<Record<string, string>>({});
  const [returnNote, setReturnNote] = useState('');
  const [voucher, setVoucher] = useState<Issue | null>(null);
  const [resolution, setResolution] = useState<{ type: 'issue-reject' | 'issue-cancel' | 'return-reject'; id: string } | null>(null);
  const [resolutionNote, setResolutionNote] = useState('');
  const [recall, setRecall] = useState<{ staff_id: string; batch_id: string; max: number } | null>(null);
  const [recallQty, setRecallQty] = useState('1');
  const [recallNote, setRecallNote] = useState('');
  const [writeoff, setWriteoff] = useState<{ staff_id: string; batch_id: string; max: number; staff_name: string; batch_name: string } | null>(null);
  const [writeoffQty, setWriteoffQty] = useState('1');
  const [writeoffReason, setWriteoffReason] = useState('');

  const load = useCallback(async () => {
    if (!profile) return;
    if (!online) {
      setLoading(false);
      setLoadError('Connect to the internet to refresh custody documents and submit or reconcile stock movements. Your last synced stock balances remain visible.');
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const [issueResult, returnResult, mineResult, peopleResult, balanceResult] = await Promise.all([
        supabase.from('staff_stock_issues').select('*').order('created_at', { ascending: false }).limit(100),
        supabase.from('staff_stock_returns').select('*').order('created_at', { ascending: false }).limit(100),
        supabase.rpc('staff_stock_my_balances'),
        manager ? supabase.rpc('staff_stock_people') : Promise.resolve({ data: [], error: null } as any),
        manager ? supabase.rpc('staff_stock_balances') : Promise.resolve({ data: [], error: null } as any),
      ]);
      const firstError = issueResult.error ?? returnResult.error ?? mineResult.error ?? peopleResult.error ?? balanceResult.error;
      if (firstError) throw firstError;
      const nextIssues = (issueResult.data ?? []) as Issue[];
      const nextReturns = (returnResult.data ?? []) as StockReturn[];
      const issueIds = nextIssues.map((row) => row.id);
      const returnIds = nextReturns.map((row) => row.id);
      const [issueChildren, returnChildren] = await Promise.all([
        issueIds.length ? supabase.from('staff_stock_issue_items').select('*').in('issue_id', issueIds) : Promise.resolve({ data: [], error: null } as any),
        returnIds.length ? supabase.from('staff_stock_return_items').select('*').in('return_id', returnIds) : Promise.resolve({ data: [], error: null } as any),
      ]);
      if (issueChildren.error) throw issueChildren.error;
      if (returnChildren.error) throw returnChildren.error;
      setIssues(nextIssues);
      setReturns(nextReturns);
      setIssueItems((issueChildren.data ?? []) as IssueItem[]);
      setReturnItems((returnChildren.data ?? []) as ReturnItem[]);
      setMyBalances((mineResult.data ?? []) as BatchBalance[]);
      setPeople((peopleResult.data ?? []) as Person[]);
      setBalances((balanceResult.data ?? []) as ManagerBalance[]);
      if (!selectedStaff && peopleResult.data?.length) {
        const sameBranch = (peopleResult.data as Person[]).find((person) => person.branch_id === profile.branch_id);
        setSelectedStaff(sameBranch?.id ?? (peopleResult.data as Person[])[0].id);
      }
    } catch (error) {
      setLoadError(errMsg(error));
    } finally {
      setLoading(false);
    }
  }, [profile?.id, profile?.branch_id, online, manager, selectedStaff]);

  useEffect(() => { void load(); }, [load]);

  const batchById = useMemo(() => new Map((batches ?? []).map((batch) => [batch.id, batch])), [batches]);
  const drugById = useMemo(() => new Map((drugs ?? []).map((drug) => [drug.id, drug])), [drugs]);
  const staffById = useMemo(() => new Map(people.map((person) => [person.id, person])), [people]);
  const centralOptions = useMemo(() => (batches ?? [])
    .filter((batch) => batch.branch_id === profile?.branch_id && batch.expiry_date >= todayISO() && availableToCentral(batch, custody ?? []) > 0)
    .sort((a, b) => a.expiry_date.localeCompare(b.expiry_date))
    .map((batch) => ({
      ...batch,
      available: availableToCentral(batch, custody ?? []),
      name: drugById.get(batch.drug_id)?.name ?? 'Unknown product',
    })), [batches, custody, profile?.branch_id, drugById]);

  const submitIssue = async () => {
    if (!online) return toast('Connect to the internet to issue stock.', 'info');
    if (!selectedStaff) return toast('Choose the staff member who will receive this stock.', 'error');
    const items = issueLines.filter((line) => line.batch_id && Number(line.quantity) > 0)
      .map((line) => ({ batch_id: line.batch_id, quantity: Math.floor(Number(line.quantity)) }));
    if (!items.length) return toast('Add at least one batch and quantity.', 'error');
    for (const item of items) {
      const available = centralOptions.find((batch) => batch.id === item.batch_id)?.available ?? 0;
      if (item.quantity > available) return toast(`Only ${available} unit(s) are available centrally for that batch.`, 'error');
    }
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc('issue_staff_stock', {
        p_staff: selectedStaff, p_items: items, p_note: issueNote.trim() || null,
      });
      if (error) throw error;
      setVoucher({
        id: String(data), branch_id: profile?.branch_id ?? '', staff_id: selectedStaff,
        issued_by: profile?.id ?? '', status: 'pending_acceptance', note: issueNote.trim() || null,
        resolution_note: null, created_at: new Date().toISOString(), accepted_at: null,
      });
      setIssueLines([{ id: uid(), batch_id: '', quantity: '1' }]);
      setIssueNote('');
      toast('Issue voucher created. The stock is reserved from central availability until the named staff member accepts it.', 'ok');
      await syncAll(profile?.branch_id ?? null);
      await load();
    } catch (error) {
      toast(errMsg(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  const acceptIssue = async (id: string) => {
    setBusy(true);
    try {
      const { error } = await supabase.rpc('accept_staff_stock_issue', { p_issue: id });
      if (error) throw error;
      toast('Stock accepted into your staff-held balance.', 'ok');
      await syncAll(profile?.branch_id ?? null);
      await load();
    } catch (error) { toast(errMsg(error), 'error'); }
    finally { setBusy(false); }
  };

  const requestReturn = async () => {
    if (!online) return toast('Connect to the internet to request a stock return.', 'info');
    const items = myBalances.filter((row) => Number(returnQuantities[row.batch_id]) > 0)
      .map((row) => ({ batch_id: row.batch_id, quantity: Math.floor(Number(returnQuantities[row.batch_id])) }));
    if (!items.length) return toast('Enter a return quantity for at least one batch.', 'error');
    for (const item of items) {
      const current = myBalances.find((row) => row.batch_id === item.batch_id)?.returnable_quantity ?? 0;
      if (item.quantity > current) return toast(`You can request at most ${current} unit(s) from that batch.`, 'error');
    }
    setBusy(true);
    try {
      const { error } = await supabase.rpc('request_staff_stock_return', { p_items: items, p_note: returnNote.trim() || null });
      if (error) throw error;
      setReturnQuantities({});
      setReturnNote('');
      toast('Return request submitted. Those units are no longer available for sale while the store checks them.', 'ok');
      await syncAll(profile?.branch_id ?? null);
      await load();
    } catch (error) { toast(errMsg(error), 'error'); }
    finally { setBusy(false); }
  };

  const submitRecall = async () => {
    if (!recall) return;
    if (!recallNote.trim()) return toast('Record the reason for this stock recall.', 'error');
    const quantity = Math.floor(Number(recallQty));
    if (!Number.isFinite(quantity) || quantity < 1 || quantity > recall.max) {
      return toast(`Enter a whole quantity between 1 and ${recall.max}.`, 'error');
    }
    setBusy(true);
    try {
      const { error } = await supabase.rpc('manager_recall_staff_stock', {
        p_staff: recall.staff_id,
        p_items: [{ batch_id: recall.batch_id, quantity }],
        p_note: recallNote.trim(),
      });
      if (error) throw error;
      toast('Stock recalled to central-store availability and recorded in the custody ledger.', 'ok');
      setRecall(null); setRecallQty('1'); setRecallNote('');
      await syncAll(profile?.branch_id ?? null); await load();
    } catch (error) { toast(errMsg(error), 'error'); }
    finally { setBusy(false); }
  };

  const submitWriteoff = async () => {
    if (!writeoff) return;
    if (!writeoffReason.trim()) return toast('Record the reason for this write-off.', 'error');
    const quantity = Math.floor(Number(writeoffQty));
    if (!Number.isFinite(quantity) || quantity < 1 || quantity > writeoff.max) {
      return toast(`Enter a whole quantity between 1 and ${writeoff.max}.`, 'error');
    }
    setBusy(true);
    try {
      const { error } = await supabase.rpc('writeoff_staff_stock_custody', {
        p_staff: writeoff.staff_id,
        p_batch: writeoff.batch_id,
        p_quantity: quantity,
        p_reason: writeoffReason.trim(),
      });
      if (error) throw error;
      toast('Custody balance and physical batch quantity have both been reduced. The write-off is recorded in the stock and audit ledgers.', 'ok');
      setWriteoff(null); setWriteoffQty('1'); setWriteoffReason('');
      await syncAll(profile?.branch_id ?? null); await load();
    } catch (error) { toast(errMsg(error), 'error'); }
    finally { setBusy(false); }
  };

  const rejectIssue = async () => {
    if (!resolution || resolution.type !== 'issue-reject') return;
    if (!resolutionNote.trim()) return toast('Give a reason for rejecting this issue.', 'error');
    setBusy(true);
    try {
      const { error } = await supabase.rpc('reject_staff_stock_issue', { p_issue: resolution.id, p_reason: resolutionNote.trim() });
      if (error) throw error;
      toast('Issue rejected and central stock released.', 'ok');
      setResolution(null); setResolutionNote('');
      await syncAll(profile?.branch_id ?? null); await load();
    } catch (error) { toast(errMsg(error), 'error'); }
    finally { setBusy(false); }
  };

  const managerResolve = async (accept: boolean) => {
    if (!resolution || resolution.type !== 'return-reject' && resolution.type !== 'issue-cancel') return;
    if (!accept && !resolutionNote.trim()) return toast('Give a reason for this action.', 'error');
    setBusy(true);
    try {
      if (resolution.type === 'return-reject') {
        const { error } = await supabase.rpc('resolve_staff_stock_return', {
          p_return: resolution.id, p_accept: accept, p_note: resolutionNote.trim() || null,
        });
        if (error) throw error;
        toast(accept ? 'Returned quantities released back to central availability.' : 'Return request rejected; stock remains with the staff member.', 'ok');
      } else {
        const { error } = await supabase.rpc('cancel_staff_stock_issue', { p_issue: resolution.id, p_reason: resolutionNote.trim() });
        if (error) throw error;
        toast('Pending issue cancelled and central stock released.', 'ok');
      }
      setResolution(null); setResolutionNote('');
      await syncAll(profile?.branch_id ?? null); await load();
    } catch (error) { toast(errMsg(error), 'error'); }
    finally { setBusy(false); }
  };

  const issueItemText = (item: IssueItem) => {
    const drug = drugById.get(item.drug_id);
    const batch = batchById.get(item.batch_id);
    return `${drug?.name ?? 'Product'} · ${batch?.batch_number ?? item.batch_id.slice(0, 8)} · ${num(item.quantity)}`;
  };
  const returnItemText = (item: ReturnItem) => {
    const drug = drugById.get(item.drug_id);
    const batch = batchById.get(item.batch_id);
    return `${drug?.name ?? 'Product'} · ${batch?.batch_number ?? item.batch_id.slice(0, 8)} · ${num(item.quantity)}`;
  };

  if (!profile) return <Spinner />;

  return (
    <>
      <PageHeader
        title="Staff stock custody"
        subtitle="Batch-tracked stock issued to named staff, accepted by the recipient and reconciled on return"
        actions={<Button onClick={() => void load()} disabled={!online || loading}><RotateCcw size={15} />Refresh</Button>}
      />

      {!online && <Card className="mb-3 border border-warn p-3 text-sm text-warn">Offline: you can review the last synced personal balance, but issuing, accepting and returning stock require a live connection.</Card>}
      {loadError && <Card className="mb-3 border border-bad p-3 text-sm text-bad">{loadError}</Card>}

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card className="p-3"><p className="text-xs text-muted">Batches held by you</p><p className="mt-1 text-2xl font-semibold tnum">{num(myBalances.length)}</p></Card>
        <Card className="p-3"><p className="text-xs text-muted">Units available for your POS</p><p className="mt-1 text-2xl font-semibold tnum">{num(myBalances.reduce((sum, row) => sum + row.sellable_quantity, 0))}</p></Card>
        <Card className="p-3"><p className="text-xs text-muted">Awaiting your acceptance</p><p className="mt-1 text-2xl font-semibold tnum">{num(issues.filter((row) => row.staff_id === profile.id && row.status === 'pending_acceptance').length)}</p></Card>
      </div>

      {manager && (
        <Card className="mb-4 p-4">
          <div className="mb-3 flex items-center gap-2"><PackageCheck size={18} /><h2 className="font-semibold">Issue stock to a staff member</h2></div>
          {!profile.branch_id && <p className="rounded-lg bg-warnsoft p-3 text-sm text-warn">Assign your administrator account to a branch before issuing stock. The issuing screen must use a single branch's batch stock.</p>}
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Recipient *">
              <Select value={selectedStaff} onChange={(event) => setSelectedStaff(event.target.value)} disabled={!profile.branch_id}>
                <option value="">Choose staff member</option>
                {people.filter((person) => person.branch_id === profile.branch_id).map((person) => (
                  <option key={person.id} value={person.id}>{person.full_name} · {ROLE_LABEL[person.role as keyof typeof ROLE_LABEL] ?? person.role.replaceAll('_', ' ')}</option>
                ))}
              </Select>
            </Field>
            <Field label="Issue note"><Input value={issueNote} onChange={(event) => setIssueNote(event.target.value)} placeholder="Shift, department or reason (optional)" /></Field>
          </div>
          <div className="mt-3 space-y-2">
            {issueLines.map((line) => (
              <div key={line.id} className="grid gap-2 sm:grid-cols-[1fr_120px_auto]">
                <Select value={line.batch_id} onChange={(event) => setIssueLines((rows) => rows.map((row) => row.id === line.id ? { ...row, batch_id: event.target.value } : row))}>
                  <option value="">Choose central-store batch</option>
                  {centralOptions.map((batch) => (
                    <option key={batch.id} value={batch.id}>{batch.name} · {batch.batch_number} · exp {fmtDate(batch.expiry_date)} · {num(batch.available)} free</option>
                  ))}
                </Select>
                <Input inputMode="numeric" value={line.quantity} onChange={(event) => setIssueLines((rows) => rows.map((row) => row.id === line.id ? { ...row, quantity: event.target.value.replace(/\D/g, '') } : row))} placeholder="Quantity" />
                <Button onClick={() => setIssueLines((rows) => rows.length > 1 ? rows.filter((row) => row.id !== line.id) : rows.map((row) => row.id === line.id ? { ...row, batch_id: '', quantity: '1' } : row))}>Remove</Button>
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setIssueLines((rows) => [...rows, { id: uid(), batch_id: '', quantity: '1' }])}>Add batch</Button>
              <Button variant="primary" loading={busy} disabled={!online || !profile.branch_id || !selectedStaff || !centralOptions.length} onClick={() => void submitIssue()}><Send size={15} />Create issuing voucher</Button>
            </div>
            {!centralOptions.length && <p className="text-xs text-muted">No free, unexpired central-store batches are currently available for issue.</p>}
          </div>
        </Card>
      )}

      {manager && (
        <Card className="mb-4 p-4">
          <div className="mb-3 flex items-center gap-2"><ShieldCheck size={18} /><h2 className="font-semibold">Staff-held stock balances</h2></div>
          {!balances.length ? <Empty title="No stock has been issued yet" hint="Accepted issue vouchers will appear here by staff member and batch." /> : (
            <Table head={['Staff member','Product / batch','Expiry','Held','Return pending','Sellable','']}>
              {balances.map((row) => (
                <tr key={row.staff_id + row.batch_id}>
                  <Td><b>{row.full_name}</b><div className="text-xs text-muted">{ROLE_LABEL[row.role as keyof typeof ROLE_LABEL] ?? row.role.replaceAll('_', ' ')}</div></Td>
                  <Td>{drugById.get(row.drug_id)?.name ?? 'Product'}<div className="text-xs text-muted">{row.batch_number}</div></Td>
                  <Td>{fmtDate(row.expiry_date)}</Td><Td className="tnum">{num(row.quantity_held)}</Td>
                  <Td className="tnum">{num(row.pending_return)}</Td><Td className="tnum font-semibold">{num(row.sellable_quantity)}</Td>
                  <Td><div className="flex flex-wrap gap-1">{row.returnable_quantity > 0 && <>
                    <Button size="sm" onClick={() => { setRecall({ staff_id: row.staff_id, batch_id: row.batch_id, max: row.returnable_quantity }); setRecallQty('1'); setRecallNote(''); }}>Recall</Button>
                    <Button size="sm" variant="danger" onClick={() => { setWriteoff({ staff_id: row.staff_id, batch_id: row.batch_id, max: row.returnable_quantity, staff_name: row.full_name, batch_name: row.batch_number }); setWriteoffQty('1'); setWriteoffReason(''); }}>Write-off</Button>
                  </>}</div></Td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      )}

      <Card className="mb-4 p-4">
        <div className="mb-3 flex items-center gap-2"><ClipboardList size={18} /><h2 className="font-semibold">Your accepted stock</h2></div>
        {loading ? <Spinner /> : !myBalances.length ? <Empty title="You do not currently hold issued stock" hint="A stock issue becomes yours only after you accept its voucher." /> : (
          <Table head={['Product / batch','Expiry','Held','Return pending','Available to sell','']}>
            {myBalances.map((row) => (
              <tr key={row.batch_id}>
                <Td>{drugById.get(row.drug_id)?.name ?? 'Product'}<div className="text-xs text-muted">{row.batch_number}</div></Td>
                <Td>{fmtDate(row.expiry_date)}</Td><Td className="tnum">{num(row.quantity_held)}</Td>
                <Td className="tnum">{num(row.pending_return)}</Td><Td className="tnum font-semibold">{num(row.sellable_quantity)}</Td>
                <Td><Button size="sm" disabled={!online} title="Tell the administrator you need more of this item" onClick={async () => { const { error } = await supabase.rpc('staff_request_restock', { p_drug: row.drug_id, p_note: row.sellable_quantity <= 0 ? 'Finished' : null }); toast(error ? errMsg(error) : 'The administrator has been told you need more.', error ? 'error' : 'ok'); }}>Ask for more</Button></Td>
              </tr>
            ))}
          </Table>
        )}
        {!!myBalances.length && (
          <div className="mt-4 border-t border-line pt-3">
            <h3 className="mb-2 text-sm font-semibold">Request a return to central store</h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {myBalances.filter((row) => row.returnable_quantity > 0).map((row) => (
                <Field key={row.batch_id} label={`${drugById.get(row.drug_id)?.name ?? 'Product'} · ${row.batch_number} (up to ${row.returnable_quantity})`}>
                  <Input inputMode="numeric" placeholder="Quantity to return" value={returnQuantities[row.batch_id] ?? ''} onChange={(event) => setReturnQuantities((old) => ({ ...old, [row.batch_id]: event.target.value.replace(/\D/g, '') }))} />
                </Field>
              ))}
            </div>
            <Field label="Return note"><Input value={returnNote} onChange={(event) => setReturnNote(event.target.value)} placeholder="Condition, reason or handover note" /></Field>
            <Button className="mt-3" variant="primary" loading={busy} disabled={!online || !myBalances.some((row) => Number(returnQuantities[row.batch_id]) > 0)} onClick={() => void requestReturn()}><RotateCcw size={15} />Submit return request</Button>
          </div>
        )}
      </Card>

      <Card className="mb-4 p-4">
        <div className="mb-3 flex items-center gap-2"><ClipboardList size={18} /><h2 className="font-semibold">Stock issue vouchers</h2></div>
        {!issues.length ? <Empty title="No stock issue vouchers" hint="New issues and their acceptance status will appear here." /> : (
          <div className="space-y-3">
            {issues.map((issue) => {
              const lines = issueItems.filter((item) => item.issue_id === issue.id);
              const recipient = staffById.get(issue.staff_id);
              const mine = issue.staff_id === profile.id;
              return (
                <div key={issue.id} className="rounded-xl border border-line p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div><p className="font-medium">Stock voucher · {fmtDateTime(issue.created_at)}</p><p className="text-xs text-muted">{recipient?.full_name ?? (mine ? profile.full_name : 'Staff member')} · {fmtDateTime(issue.created_at)}</p></div>
                    <Badge tone={statusTone(issue.status)}>{statusLabel(issue.status)}</Badge>
                  </div>
                  <ul className="mt-2 space-y-1 text-sm">{lines.map((item) => <li key={item.id}>{issueItemText(item)}</li>)}</ul>
                  {issue.note && <p className="mt-2 text-xs text-muted">Note: {issue.note}</p>}
                  {issue.resolution_note && <p className="mt-1 text-xs text-muted">Resolution: {issue.resolution_note}</p>}
                  {issue.status === 'pending_acceptance' && mine && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="primary" disabled={busy || !online} onClick={() => void acceptIssue(issue.id)}><Check size={14} />Accept stock</Button>
                      <Button size="sm" disabled={busy || !online} onClick={() => { setResolution({ type: 'issue-reject', id: issue.id }); setResolutionNote(''); }}><X size={14} />Reject</Button>
                    </div>
                  )}
                  {issue.status === 'pending_acceptance' && manager && !mine && (
                    <Button className="mt-3" size="sm" disabled={busy || !online} onClick={() => { setResolution({ type: 'issue-cancel', id: issue.id }); setResolutionNote(''); }}>Cancel pending issue</Button>
                  )}
                  {canPrint && <Button size="sm" className="mt-2" onClick={() => { setVoucher(issue); setTimeout(() => window.print(), 150); }}><Printer size={14} />Print voucher</Button>}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card className="mb-4 p-4">
        <div className="mb-3 flex items-center gap-2"><RotateCcw size={18} /><h2 className="font-semibold">Stock return requests</h2></div>
        {!returns.length ? <Empty title="No return requests" hint="Your submitted returns and management decisions will appear here." /> : (
          <div className="space-y-3">
            {returns.map((row) => {
              const lines = returnItems.filter((item) => item.return_id === row.id);
              const mine = row.staff_id === profile.id;
              const recipient = staffById.get(row.staff_id);
              return (
                <div key={row.id} className="rounded-xl border border-line p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div><p className="font-medium">Stock return · {fmtDateTime(row.created_at)}</p><p className="text-xs text-muted">{recipient?.full_name ?? (mine ? profile.full_name : 'Staff member')} · {fmtDateTime(row.created_at)}</p></div>
                    <Badge tone={statusTone(row.status)}>{statusLabel(row.status)}</Badge>
                  </div>
                  <ul className="mt-2 space-y-1 text-sm">{lines.map((item) => <li key={item.id}>{returnItemText(item)}</li>)}</ul>
                  {row.note && <p className="mt-2 text-xs text-muted">Note: {row.note}</p>}
                  {row.resolution_note && <p className="mt-1 text-xs text-muted">Resolution: {row.resolution_note}</p>}
                  {row.status === 'pending' && manager && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="primary" disabled={busy || !online} onClick={() => { setResolution({ type: 'return-reject', id: row.id }); setResolutionNote(''); }}><Check size={14} />Review return</Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {voucher && (
        <div className="printable print-only bg-white p-8 text-black">
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-green-700 text-lg font-bold text-white">Rx</div>
            <div><h1 className="text-xl font-bold">AKAA PHARMACY</h1><p className="text-xs">STORE ISSUING VOUCHER</p></div>
          </div>
          <p className="mt-5 text-sm">Voucher: {voucher.id.toUpperCase()}</p>
          <p className="text-sm">Recipient: {staffById.get(voucher.staff_id)?.full_name ?? voucher.staff_id}</p>
          <p className="text-sm">Issued: {fmtDateTime(voucher.created_at)}</p>
          <p className="text-sm">Status: {voucher.status.replaceAll('_', ' ').toUpperCase()}</p>
          <table className="mt-5 w-full border-collapse text-sm">
            <thead><tr className="border-b border-black text-left"><th className="py-2">Product</th><th>Batch</th><th>Expiry</th><th className="text-right">Quantity</th></tr></thead>
            <tbody>{issueItems.filter((item) => item.issue_id === voucher.id).map((item) => {
              const batch = batchById.get(item.batch_id);
              return <tr key={item.id} className="border-b border-gray-300"><td className="py-2">{drugById.get(item.drug_id)?.name ?? 'Product'}</td><td>{batch?.batch_number ?? item.batch_id}</td><td>{batch ? fmtDate(batch.expiry_date) : '—'}</td><td className="text-right">{num(item.quantity)}</td></tr>;
            })}</tbody>
          </table>
          {voucher.note && <p className="mt-4 text-sm">Note: {voucher.note}</p>}
          <div className="mt-12 grid grid-cols-2 gap-10 text-sm"><p className="border-t border-black pt-2">Issued by / signature</p><p className="border-t border-black pt-2">Received by / signature</p></div>
        </div>
      )}

      {writeoff && (
        <Modal title="Write off staff-held stock" onClose={() => setWriteoff(null)}
          footer={<><Button onClick={() => setWriteoff(null)}>Close</Button><Button variant="danger" loading={busy} disabled={!online} onClick={() => void submitWriteoff()}>Confirm write-off</Button></>}>
          <p className="mb-3 text-sm text-muted">This is for missing, damaged or expired stock that will not be returned. It reduces the named employee's custody balance and the physical batch quantity. The reason is permanently recorded.</p>
          <p className="mb-2 text-sm"><b>{writeoff.staff_name}</b> · {drugById.get(balances.find((row) => row.staff_id === writeoff.staff_id && row.batch_id === writeoff.batch_id)?.drug_id ?? '')?.name ?? 'Product'} · {writeoff.batch_name}</p>
          <Field label="Quantity to write off">
            <Input inputMode="numeric" value={writeoffQty} onChange={(event) => setWriteoffQty(event.target.value.replace(/\D/g, ''))} />
          </Field>
          <p className="mt-1 text-xs text-muted">Maximum quantity after pending returns: {writeoff.max}</p>
          <Field label="Reason *">
            <Textarea value={writeoffReason} onChange={(event) => setWriteoffReason(event.target.value)} placeholder="e.g. Missing during handover, damaged in custody, expiry write-off..." />
          </Field>
        </Modal>
      )}
      {recall && (
        <Modal title="Recall stock from staff member" onClose={() => setRecall(null)}
          footer={<><Button onClick={() => setRecall(null)}>Close</Button><Button variant="primary" loading={busy} disabled={!online} onClick={() => void submitRecall()}>Confirm recall</Button></>}>
          <p className="mb-3 text-sm text-muted">This records a manager-initiated return from the staff member's custody balance into central-store availability. The reason is retained in the audit trail.</p>
          <Field label="Quantity to recall">
            <Input inputMode="numeric" value={recallQty} onChange={(event) => setRecallQty(event.target.value.replace(/\D/g, ''))} />
          </Field>
          <p className="mt-1 text-xs text-muted">Maximum returnable quantity: {recall.max}</p>
          <Field label="Reason *">
            <Textarea value={recallNote} onChange={(event) => setRecallNote(event.target.value)} placeholder="e.g. Staff exit, transfer, stock reconciliation..." />
          </Field>
        </Modal>
      )}
      {resolution && (
        <Modal title={resolution.type === 'issue-reject' ? 'Reject stock issue' : resolution.type === 'issue-cancel' ? 'Cancel pending issue' : 'Review stock return'}
          onClose={() => { setResolution(null); setResolutionNote(''); }}
          footer={<><Button onClick={() => setResolution(null)}>Close</Button>{resolution.type === 'issue-reject'
            ? <Button variant="primary" loading={busy} onClick={() => void rejectIssue()}>Reject issue</Button>
            : resolution.type === 'issue-cancel'
              ? <Button variant="primary" loading={busy} onClick={() => void managerResolve(false)}>Cancel issue</Button>
              : <><Button loading={busy} onClick={() => void managerResolve(false)}>Reject return</Button><Button variant="primary" loading={busy} onClick={() => void managerResolve(true)}>Accept return</Button></>}</>}>
          <p className="mb-3 text-sm text-muted">
            {resolution.type === 'issue-reject' ? 'Rejecting releases the reserved quantities back to central store.' :
              resolution.type === 'issue-cancel' ? 'Only an issue still awaiting acceptance can be cancelled.' :
                'Accepting transfers the returned units from the staff-held balance back to central-store availability.'}
          </p>
          <Field label="Reason / reconciliation note">
            <Textarea value={resolutionNote} onChange={(event) => setResolutionNote(event.target.value)} placeholder="Enter the reason or note..." />
          </Field>
        </Modal>
      )}
    </>
  );
}
