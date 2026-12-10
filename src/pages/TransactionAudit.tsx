import { useState } from 'react';
import { Search, RefreshCw, ClipboardList, Download, Printer } from 'lucide-react';
import { supabase, errMsg } from '../lib/supabase';
import { useAsync, useDebounced } from '../lib/hooks';
import { downloadCSV, fmtDateTime, money } from '../lib/format';
import { PrintPortal, usePrintable, type Grid } from './reports/common';
import { describeTimelineEvent, readable, sourceLabel } from '../lib/humanize';
import { Badge, Button, Card, ErrorBox, PageHeader, SearchInput, Spinner } from '../components/ui';

type OrderMatch={id:string;order_no:string;created_at:string;total:number;status:string};
type TimelineEvent={event_at:string;event_source:string;actor_id:string|null;actor_name:string;event_action:string;reference:string|null;details:Record<string,unknown>};

export default function TransactionAudit(){
 const [search,setSearch]=useState(''); const query=useDebounced(search,250);
 const [selected,setSelected]=useState<OrderMatch|null>(null);
 const {printing,print}=usePrintable();
 const matches=useAsync(async()=>{
  if(!query.trim())return [] as OrderMatch[];
  const {data,error}=await supabase.from('orders').select('id,order_no,created_at,total,status')
   .ilike('order_no','%'+query.trim().replace(/[,%]/g,'')+'%').order('created_at',{ascending:false}).limit(12);
  if(error)throw error; return (data??[]) as OrderMatch[];
 },[query],{cacheKey:'transaction.audit.search.'+query});
 const timeline=useAsync(async()=>{
  if(!selected)return [] as TimelineEvent[];
  const {data,error}=await supabase.rpc('admin_transaction_timeline',{p_order:selected.id});
  if(error)throw error;return (data??[]) as TimelineEvent[];
 },[selected?.id],{cacheKey:'transaction.audit.timeline.'+(selected?.id??'')});
 const grid:Grid|null=selected&&timeline.data?.length?{head:['When','Who','Where','What happened','Details'],kinds:['text','text','text','text','text'],
  rows:timeline.data.map(e=>{const d=describeTimelineEvent(e);return [fmtDateTime(e.event_at),e.actor_name||'the system or the customer',sourceLabel(e.event_source),d.title+(d.reference?' ('+d.reference+')':''),d.lines.join(' ')];})}:null;
 return <>
  <PageHeader title="Transaction audit" subtitle="Follow an order from placement through payment, pharmacy review, fulfilment, delivery, commission and customer feedback"/>
  <Card className="mb-4 p-4">
   <label className="mb-2 block text-sm font-semibold">Find an order by receipt / order number</label>
   <SearchInput value={search} onChange={v=>{setSearch(v);setSelected(null);}} placeholder="Enter the AP order / receipt number…" className="w-full"/>
   {matches.loading&&<Spinner label="Searching orders…"/>}
   {matches.error&&<ErrorBox message={errMsg(matches.error)} onRetry={matches.reload}/>}
   {query.trim()&&matches.data&&<div className="mt-3 divide-y divide-line rounded-lg border border-line">
    {matches.data.length?matches.data.map(o=><button key={o.id} onClick={()=>setSelected(o)} className="flex w-full items-center justify-between gap-3 px-3 py-3 text-left hover:bg-surface2">
      <span><b className="text-sm">{o.order_no}</b><span className="ml-2 text-xs text-muted">{fmtDateTime(o.created_at)}</span><span className="block text-xs text-muted">{money(o.total)} · {readable(o.status)}</span></span>
      <Badge tone={selected?.id===o.id?'ok':'neutral'}>{selected?.id===o.id?'Selected':'View flow'}</Badge>
     </button>):<p className="p-3 text-sm text-muted">No matching order found.</p>}
   </div>}
  </Card>
  {selected&&<Card className="p-4">
   <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
    <div><div className="flex items-center gap-2"><ClipboardList size={18}/><h2 className="font-semibold">{selected.order_no}</h2></div><p className="mt-1 text-sm text-muted">{money(selected.total)} · Current status: {readable(selected.status)}</p></div>
    <div className="flex flex-wrap gap-2"><Button variant="secondary" size="sm" onClick={timeline.reload}><RefreshCw size={14}/>Refresh timeline</Button>
     <Button variant="secondary" size="sm" disabled={!grid} onClick={()=>grid&&downloadCSV(`transaction-${selected!.order_no.replace(/\W+/g,'-')}.csv`,[['Transaction audit '+selected!.order_no],[],grid.head,...grid.rows])}><Download size={14}/>Export CSV</Button>
     <Button variant="secondary" size="sm" disabled={!grid} onClick={()=>print('txn')}><Printer size={14}/>Print</Button></div>
   </div>
   {timeline.loading&&!timeline.data?<Spinner label="Loading complete transaction flow…"/>:timeline.error?<ErrorBox message={errMsg(timeline.error)} onRetry={timeline.reload}/>:!timeline.data?.length?<p className="py-5 text-center text-sm text-muted">No audit events were found for this order.</p>:
    <ol className="relative ml-2 border-l border-line pl-5">
     {timeline.data.map((e,i)=>{const d=describeTimelineEvent(e);return <li key={i} className="relative pb-5 last:pb-0">
      <span className="absolute -left-[25px] top-1 h-3 w-3 rounded-full border-2 border-brand bg-surface"/>
      <div className="flex flex-wrap items-center justify-between gap-2"><b className="text-sm">{d.title}</b><span className="text-xs text-muted">{fmtDateTime(e.event_at)}</span></div>
      <p className="mt-0.5 text-xs text-muted">By {e.actor_name||'the system or the customer'} · {sourceLabel(e.event_source)}{d.reference?' · '+d.reference:''}</p>
      {d.lines.length>0&&<ul className="mt-2 space-y-0.5 rounded-lg bg-surface2 p-2 text-xs text-muted">{d.lines.map((l,k)=><li key={k}>{l}</li>)}</ul>}
     </li>;})}
    </ol>}
  </Card>}
  {printing==='txn'&&grid&&selected&&<PrintPortal title={'Transaction audit — '+selected.order_no} subtitle={money(selected.total)+' · '+readable(selected.status)} grid={grid}/>}
 </>;
}
