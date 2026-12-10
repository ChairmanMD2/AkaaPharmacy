import { useEffect, useMemo, useState } from 'react';
import { Download, Printer, RefreshCw, WalletCards } from 'lucide-react';
import { supabase, errMsg } from '../lib/supabase';
import { useAsync, useDebounced } from '../lib/hooks';
import { downloadCSV, fmtDateTime, money } from '../lib/format';
import { fetchAllPages } from '../lib/fetchAll';
import { directionLabel, methodLabel, shown, statusLabel } from '../lib/humanize';
import { PrintPortal, usePrintable, type Grid } from './reports/common';
import { useToast } from '../components/toast';
import { Badge, Button, Card, ErrorBox, Field, Input, PageHeader, SearchInput, Select, Spinner, Stat, Table, Td } from '../components/ui';

type LedgerRow = {
  event_id: string; occurred_at: string; entry_type: string; reference: string; description: string;
  direction: string; amount: number; debit: number; credit: number; status: string;
  branch_id: string | null; branch_name: string | null; actor_id: string | null; actor_name: string;
  counterparty: string | null; related_id: string | null; is_cash_movement: boolean; metadata: Record<string, unknown>;
  total_count: number;
};
const TYPES = [
  ['','All transaction types'],['sale','Sales'],['payment','Payments'],['customer_order','Customer orders'],
  ['customer_credit','Credit sales and repayments'],['expense','Expenses'],['refund','Refunds'],
  ['courier_commission','Courier/rider commission earned'],['courier_commission_payout','Courier/rider payouts'],
];
const STATUS = [['','All statuses'],['verified','Verified'],['recorded','Recorded'],['pending','Pending'],['earned','Earned / payable'],['paid','Paid'],['voided','Voided'],['deleted','Deleted']];
const label = (v: string) => v.replaceAll('_',' ').replace(/\b\w/g, c => c.toUpperCase());
/** Descriptions are written by the database ('Payment received: other'); put the payment method into plain words. */
const plainDesc = (d: string) => (d||'').replace(/^(Payment received): (\w+)$/, (_m, a, m) => `${a} by ${methodLabel(m).toLowerCase()}`);

export default function FinancialLedger() {
  const [from,setFrom]=useState(''); const [to,setTo]=useState('');
  const [type,setType]=useState(''); const [status,setStatus]=useState('');
  const [branch,setBranch]=useState(''); const [staff,setStaff]=useState(''); const [offset,setOffset]=useState(0);
  const toast=useToast(); const {printing,print}=usePrintable();
  const [allRows,setAllRows]=useState<LedgerRow[]|null>(null); const [working,setWorking]=useState(false);
  const [q,setQ]=useState(''); const query=useDebounced(q,250); const staffId=useDebounced(staff,250);
  const branches=useAsync(async()=>{const {data,error}=await supabase.from('branches').select('id,name').order('name');if(error)throw error;return data??[];},[],{cacheKey:'financial.ledger.branches'});
  const staffList=useAsync(async()=>{const {data,error}=await supabase.from('profiles').select('id,full_name,email').neq('role','customer').order('full_name');if(error)throw error;return data??[];},[],{cacheKey:'financial.ledger.staff'});
  useEffect(()=>{setOffset(0);},[from,to,type,status,branch,staffId,query]);
  const ledger=useAsync(async()=>{
    const {data,error}=await supabase.rpc('admin_financial_ledger',{
      p_from:from?new Date(from+'T00:00:00').toISOString():null,
      p_to:to?new Date(to+'T23:59:59.999').toISOString():null,
      p_branch:branch||null,p_type:type||null,p_status:status||null,p_staff:staffId.trim()||null,
      p_query:query.trim()||null,p_limit:500,p_offset:offset,
    });
    if(error) throw error;
    return (data??[]) as LedgerRow[];
  },[from,to,type,status,branch,staffId,query,offset],{cacheKey:'financial.ledger.'+[from,to,type,status,branch,staffId,query,offset].join('|')});
  const rows=ledger.data??[]; const total=Number(rows[0]?.total_count??0);
  const summary=useMemo(()=>rows.reduce((a,r)=>{
    if(r.entry_type==='sale') a.sales+=Number(r.amount||0);
    if(r.entry_type==='payment'&&r.status==='verified') a.received+=Number(r.amount||0);
    if(r.entry_type==='expense'||r.entry_type==='refund') a.expenses+=Number(r.amount||0);
    if(r.entry_type==='customer_credit') { a.creditIssued+=Number(r.debit||0); a.creditRepaid+=Number(r.credit||0); }
    if(r.entry_type==='courier_commission'&&r.status!=='paid') a.payable+=Number(r.amount||0);
    if(r.entry_type==='courier_commission_payout') a.paid+=Number(r.amount||0);
    return a;
  },{sales:0,received:0,expenses:0,creditIssued:0,creditRepaid:0,payable:0,paid:0}),[rows]);
  // every entry that matches the filters, not just the 500 on screen
  const loadAll=async():Promise<LedgerRow[]|null>=>{
    setWorking(true);
    try{
      const {rows:all,capped}=await fetchAllPages<LedgerRow>(async(off,size)=>{
        const {data,error}=await supabase.rpc('admin_financial_ledger',{
          p_from:from?new Date(from+'T00:00:00').toISOString():null,p_to:to?new Date(to+'T23:59:59.999').toISOString():null,
          p_branch:branch||null,p_type:type||null,p_status:status||null,p_staff:staffId.trim()||null,p_query:query.trim()||null,p_limit:size,p_offset:off});
        if(error) throw error; return (data??[]) as LedgerRow[];
      },total);
      if(capped) toast('This is the first 50,000 entries. Narrow the dates to get the rest.','info');
      return all;
    }catch(e:any){toast(errMsg(e),'error');return null;}finally{setWorking(false);}
  };
  const gridOf=(list:LedgerRow[]):Grid=>({head:['Date','Type','Reference','What happened','Money','Amount','Status','Branch','By'],kinds:['text','text','text','text','text','money','text','text','text'],
    rows:list.map(r=>[fmtDateTime(r.occurred_at),label(r.entry_type),shown(r.reference),plainDesc(r.description),directionLabel(r.direction),Number(r.amount),statusLabel(r.status||''),r.branch_name||'',r.actor_name||''])});
  const exportRows=async()=>{const all=await loadAll(); if(!all) return; const g=gridOf(all);
    downloadCSV('akaa-pharmacy-financial-ledger.csv',[g.head,...all.map(r=>[r.occurred_at,label(r.entry_type),shown(r.reference),plainDesc(r.description),directionLabel(r.direction),r.amount,r.debit,r.credit,statusLabel(r.status||''),r.branch_name,r.actor_name,shown(r.counterparty)])]);};
  const printRows=async()=>{const all=await loadAll(); if(!all) return; setAllRows(all); print('ledger');};
  const clear=()=>{setFrom('');setTo('');setType('');setStatus('');setBranch('');setStaff('');setQ('');};
  return <>
    <PageHeader title="Financial ledger" subtitle="One searchable view of sales, payments, credit, expenses, refunds and courier/rider commissions" actions={<div className="flex gap-2"><Button variant="secondary" onClick={ledger.reload}><RefreshCw size={15}/>Refresh</Button><Button onClick={()=>void exportRows()} disabled={!rows.length||working}><Download size={15}/>{working?'Preparing…':'Export CSV'}</Button><Button onClick={()=>void printRows()} disabled={!rows.length||working}><Printer size={15}/>Print</Button></div>}/>
    {printing==='ledger'&&allRows&&<PrintPortal title="Financial ledger" subtitle={`${allRows.length.toLocaleString()} entries${from||to?` · ${from||'start'} to ${to||'today'}`:''}`} grid={gridOf(allRows)}/>}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 mb-4">
      <Stat label="Sales revenue · this page" value={money(summary.sales)}/>
      <Stat label="Verified payments · this page" value={money(summary.received)}/>
      <Stat label="Credit issued · this page" value={money(summary.creditIssued)}/>
      <Stat label="Credit repaid · this page" value={money(summary.creditRepaid)}/>
      <Stat label="Expenses & refunds · this page" value={money(summary.expenses)}/>
      <Stat label="Courier / rider payable · this page" value={money(summary.payable)}/>
      <Stat label="Commission paid · this page" value={money(summary.paid)}/>
      
    </div>
    <Card className="mb-4 p-4">
      <div className="mb-3 flex items-center gap-2 text-sm font-semibold"><WalletCards size={17}/>Ledger filters <Badge>{Number(rows[0]?.total_count??0).toLocaleString()} matching entries</Badge></div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Field label="Search"><SearchInput value={q} onChange={setQ} placeholder="Receipt, order, name, amount, reference…" className="w-full"/></Field>
        <Field label="Transaction type"><Select value={type} onChange={e=>setType(e.target.value)}>{TYPES.map(([v,l])=><option key={v} value={v}>{l}</option>)}</Select></Field>
        <Field label="Status"><Select value={status} onChange={e=>setStatus(e.target.value)}>{STATUS.map(([v,l])=><option key={v} value={v}>{l}</option>)}</Select></Field>
        <Field label="Branch"><Select value={branch} onChange={e=>setBranch(e.target.value)}><option value="">All branches</option>{(branches.data??[]).map((b:any)=><option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <Field label="Staff / responsible person"><Select value={staff} onChange={e=>setStaff(e.target.value)}><option value="">All staff</option>{(staffList.data??[]).map((p:any)=><option key={p.id} value={p.id}>{p.full_name||p.email||p.id}</option>)}</Select></Field>
        <Field label="From"><Input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></Field>
        <Field label="To"><Input type="date" value={to} min={from||undefined} onChange={e=>setTo(e.target.value)}/></Field>
        <div className="flex items-end"><Button variant="secondary" onClick={clear}>Clear filters</Button></div>
      </div>
      <p className="mt-3 text-xs text-muted">Results are newest first, with a maximum of 500 entries per search. Use date ranges to inspect older activity. This ledger is a transaction audit view, not a substitute for bank reconciliation.</p>
    </Card>
    {ledger.loading&&!ledger.data?<Card className="p-6"><Spinner label="Loading financial ledger…"/></Card>:ledger.error?<Card className="p-4"><ErrorBox message={errMsg(ledger.error)} onRetry={ledger.reload}/></Card>:!rows.length?<Card className="p-8 text-center text-sm text-muted">No financial entries match these filters.</Card>:
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 text-xs text-muted">
          <span>Showing {rows.length?offset+1:0}–{offset+rows.length} of {total.toLocaleString()} entries · Export and Print include every matching entry</span>
          <div className="flex gap-2"><Button size="sm" disabled={offset===0||ledger.loading} onClick={()=>setOffset(Math.max(0,offset-500))}>Previous</Button><Button size="sm" disabled={offset+rows.length>=total||ledger.loading} onClick={()=>setOffset(offset+500)}>Next</Button></div>
        </div>
        <Table head={['Date','Type / reference','Description','Staff / counterparty','Debit','Credit','Status']}>
          {rows.map(r=><tr key={r.event_id}>
            <Td className="whitespace-nowrap text-xs">{fmtDateTime(r.occurred_at)}</Td>
            <Td><b className="text-sm">{label(r.entry_type)}</b><div className="text-xs text-muted">{shown(r.reference)||'—'}</div></Td>
            <Td className="min-w-48 text-sm">{plainDesc(r.description)}<div className="text-xs text-muted">{r.branch_name||'—'}{r.metadata?.payment_method? ' · '+methodLabel(String(r.metadata.payment_method)):''}</div></Td>
            <Td className="text-sm">{r.actor_name||'—'}<div className="text-xs text-muted">{shown(r.counterparty)||'—'}</div></Td>
            <Td className="whitespace-nowrap text-sm tnum">{Number(r.debit)>0?money(r.debit):'—'}</Td>
            <Td className="whitespace-nowrap text-sm tnum">{Number(r.credit)>0?money(r.credit):'—'}</Td>
            <Td><Badge tone={['paid','verified','recorded','delivered'].includes(r.status)?'ok':['pending','earned'].includes(r.status)?'warn':'neutral'}>{statusLabel(r.status)}</Badge></Td>
          </tr>)}
        </Table>
      </Card>}
  </>;
}
