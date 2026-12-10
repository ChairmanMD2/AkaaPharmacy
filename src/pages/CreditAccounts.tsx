import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, CreditCard, Download, FileText, Pencil, Printer, RefreshCw, Search, ShieldCheck, Users, Wallet, X } from 'lucide-react';
import { supabase, errMsg, isNetworkError } from '../lib/supabase';
import { db } from '../lib/db';
import { useOnline } from '../lib/hooks';
import { runOrQueue, pushOutbox } from '../lib/outbox';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '../lib/auth';
import { can } from '../lib/permissions';
import { useToast } from '../components/toast';
import { fmtDateTime, money } from '../lib/format';
import { Button, Input, Modal, Textarea } from '../components/ui';
import { downloadCSV } from '../lib/format';
import { methodLabel, statusLabel } from '../lib/humanize';
import { PrintPortal, usePrintable, type Grid } from './reports/common';

type CustomerHit = {
  customer_id:string; full_name:string; phone:string|null; email:string|null; address:string|null;
  account_id:string|null; credit_limit:number|null; balance:number|null; is_active:boolean|null;
};
type Balance = {
  account_id:string; customer_id:string; branch_id:string; credit_limit:number; is_active:boolean;
  full_name:string; phone:string|null; email:string|null; balance:number; available_credit:number;
};
type LedgerRow = {
  id:string; account_id:string; branch_id:string; sale_id:string|null; repayment_id:string|null;
  payment_id:string|null; entry_type:string; debit:number; credit:number; due_date:string|null;
  reference:string|null; description:string; reverses_entry_id:string|null; actor_id:string|null; created_at:string;
};
type Repayment = {
  id:string; account_id:string; branch_id:string; amount:number; method:string; reference:string|null;
  status:string; note:string|null; recorded_by:string; verified_by:string|null; verified_at:string|null;
  ledger_posted_at:string|null; created_at:string;
};
type Branch = {id:string;name:string;code:string};

const fmt=(v:number|string|null|undefined)=>money(Number(v)||0);
const dateInput=()=>new Date(Date.now()+30*86400000).toISOString().slice(0,10);
const csvCell=(v:unknown)=>'"'+String(v??'').replace(/"/g,'""')+'"';

export default function CreditAccounts(){
  const {profile}=useAuth();
  const toast=useToast();
  const online=useOnline();
  const localBranches=useLiveQuery(()=>db.branches.toArray(),[] ,[]);
  const [branches,setBranches]=useState<Branch[]>([]);
  const [branchId,setBranchId]=useState(profile?.branch_id||'');
  const [branchLoading,setBranchLoading]=useState(false);
  const [query,setQuery]=useState('');
  const [matches,setMatches]=useState<CustomerHit[]>([]);
  const [searching,setSearching]=useState(false);
  const [selected,setSelected]=useState<CustomerHit|null>(null);
  const [balance,setBalance]=useState<Balance|null>(null);
  const [ledger,setLedger]=useState<LedgerRow[]>([]);
  const [repayments,setRepayments]=useState<Repayment[]>([]);
  const [pending,setPending]=useState<Repayment[]>([]);
  const [overdue,setOverdue]=useState<any[]>([]);
  const [report,setReport]=useState<any>(null);
  const [busy,setBusy]=useState(false);
  const [loadingAccount,setLoadingAccount]=useState(false);
  const [loadingDashboard,setLoadingDashboard]=useState(false);
  const [creditLimit,setCreditLimit]=useState('50000');
  const [accounts,setAccounts]=useState<Balance[]>([]);
  const [accountsLoading,setAccountsLoading]=useState(false);
  const [accountsTick,setAccountsTick]=useState(0);
  const [accFilter,setAccFilter]=useState('');
  const [editingLimit,setEditingLimit]=useState(false);
  const [limitValue,setLimitValue]=useState('');
  const [limitActive,setLimitActive]=useState(true);
  const [limitNote,setLimitNote]=useState('');
  const {printing,print}=usePrintable();
  const [newName,setNewName]=useState('');
  const [newPhone,setNewPhone]=useState('');
  const [newEmail,setNewEmail]=useState('');
  const [newAddress,setNewAddress]=useState('');
  const [repayAmount,setRepayAmount]=useState('');
  const [repayMethod,setRepayMethod]=useState('cash');
  const [repayRef,setRepayRef]=useState('');
  const [repayNote,setRepayNote]=useState('');
  const [adjustKind,setAdjustKind]=useState('debit');
  const [adjustAmount,setAdjustAmount]=useState('');
  const [adjustReason,setAdjustReason]=useState('');
  const [dueDate,setDueDate]=useState(dateInput());
  const isAdmin=profile?.role==='admin';
  const canManage=can(profile?.role,'credit_accounts',profile?.permission_keys);

  useEffect(()=>{
    if(!isAdmin)return;
    let live=true;
    if(!online){
      setBranches((localBranches||[]) as Branch[]);
      return;
    }
    setBranchLoading(true);
    supabase.from('branches').select('id,name,code').eq('is_active',true).order('name').then(({data,error})=>{
      if(!live)return;
      if(error){if(isNetworkError(error))setBranches((localBranches||[]) as Branch[]);else toast(errMsg(error),'error');}
      else{const rows=(data||[]) as Branch[];setBranches(rows);void db.transaction('rw',db.branches,async()=>{await db.branches.clear();await db.branches.bulkPut(rows);});}
      setBranchLoading(false);
    });
    return()=>{live=false;};
  },[isAdmin,online,localBranches,toast]);

  useEffect(()=>{if(!isAdmin&&profile?.branch_id)setBranchId(profile.branch_id);},[isAdmin,profile?.branch_id]);

  const loadDashboard=useCallback(async()=>{
    if(!branchId||!profile?.id)return;
    setLoadingDashboard(true);
    const cacheKey='credit.dashboard.'+profile.id+'.'+branchId;
    if(!online){
      const cached=await db.cache.get(cacheKey);
      if(cached){setReport(cached.data.report);setPending(cached.data.pending||[]);setOverdue(cached.data.overdue||[]);}
      setLoadingDashboard(false);return;
    }
    const [stats,wait,late]=await Promise.all([
      supabase.rpc('credit_account_report',{p_branch:branchId}),
      supabase.from('customer_credit_repayments').select('*').eq('branch_id',branchId).eq('status','pending_verification').order('created_at',{ascending:true}),
      supabase.from('customer_credit_overdue_sales').select('*').eq('branch_id',branchId).order('due_date',{ascending:true}),
    ]);
    if(stats.error){if(isNetworkError(stats.error)){const cached=await db.cache.get(cacheKey);if(cached){setReport(cached.data.report);setPending(cached.data.pending||[]);setOverdue(cached.data.overdue||[]);}}else toast(errMsg(stats.error),'error');}
    else{
      const snapshot={report:Array.isArray(stats.data)?stats.data[0]||null:stats.data,pending:(wait.data||[]) as Repayment[],overdue:late.data||[]};
      setReport(snapshot.report);if(!wait.error)setPending(snapshot.pending);if(!late.error)setOverdue(snapshot.overdue);
      await db.cache.put({key:cacheKey,data:snapshot,at:new Date().toISOString()});
    }
    setLoadingDashboard(false);
  },[branchId,profile?.id,online,toast]);

  const runSearch=useCallback(async()=>{
    if(!branchId||!query.trim()){setMatches([]);return;}
    setSearching(true);
    const cacheKey='credit.customers.'+branchId;
    if(!online){
      const cached=await db.cache.get(cacheKey);
      const list=(cached?.data||[]) as CustomerHit[];
      const q=query.trim().toLowerCase();
      setMatches(list.filter(hit=>[hit.full_name,hit.phone||'',hit.customer_id,hit.account_id||''].join(' ').toLowerCase().includes(q)).slice(0,30));
      setSearching(false);return;
    }
    const {data,error}=await supabase.rpc('search_credit_customers',{p_query:query.trim(),p_branch:branchId});
    if(error){if(isNetworkError(error)){const cached=await db.cache.get(cacheKey);const list=(cached?.data||[]) as CustomerHit[];const q=query.trim().toLowerCase();setMatches(list.filter(hit=>[hit.full_name,hit.phone||'',hit.customer_id,hit.account_id||''].join(' ').toLowerCase().includes(q)).slice(0,30));}else toast(errMsg(error),'error');}
    else{
      const hits=(data||[]) as CustomerHit[];
      const old=((await db.cache.get(cacheKey))?.data||[]) as CustomerHit[];
      const merged=new Map(old.map(hit=>[hit.customer_id,hit]));
      hits.forEach(hit=>merged.set(hit.customer_id,hit));
      await db.cache.put({key:cacheKey,data:Array.from(merged.values()).slice(-500),at:new Date().toISOString()});
      setMatches(hits);
    }
    setSearching(false);
  },[branchId,query,online,toast]);

  useEffect(()=>{
    const id=window.setTimeout(()=>{void runSearch();},260);
    return()=>window.clearTimeout(id);
  },[runSearch]);

  const loadAccount=useCallback(async(row:CustomerHit)=>{
    setSelected(row);
    setBalance(null);setLedger([]);setRepayments([]);
    if(!row.account_id||!profile?.id)return;
    setLoadingAccount(true);
    const cacheKey='credit.account.'+profile.id+'.'+row.account_id;
    if(!online){
      const cached=await db.cache.get(cacheKey);
      if(cached){setBalance(cached.data.balance);setLedger(cached.data.ledger||[]);setRepayments(cached.data.repayments||[]);}
      setLoadingAccount(false);return;
    }
    const [b,l,r]=await Promise.all([
      supabase.from('customer_credit_balances').select('*').eq('account_id',row.account_id).maybeSingle(),
      supabase.from('customer_credit_ledger').select('*').eq('account_id',row.account_id).order('created_at',{ascending:true}).order('id',{ascending:true}),
      supabase.from('customer_credit_repayments').select('*').eq('account_id',row.account_id).order('created_at',{ascending:false}),
    ]);
    if(b.error||l.error||r.error){
      const error=b.error||l.error||r.error;
      if(error&&isNetworkError(error)){const cached=await db.cache.get(cacheKey);if(cached){setBalance(cached.data.balance);setLedger(cached.data.ledger||[]);setRepayments(cached.data.repayments||[]);}}
      else if(error)toast(errMsg(error),'error');
    }else{
      const snapshot={balance:b.data as Balance|null,ledger:(l.data||[]) as LedgerRow[],repayments:(r.data||[]) as Repayment[]};
      setBalance(snapshot.balance);setLedger(snapshot.ledger);setRepayments(snapshot.repayments);
      await db.cache.put({key:cacheKey,data:snapshot,at:new Date().toISOString()});
    }
    setLoadingAccount(false);
  },[profile?.id,online,toast]);

  useEffect(()=>{void loadDashboard();},[loadDashboard]);

  // everyone enrolled for credit at this branch, so the list is there without searching or opening the till
  useEffect(()=>{
    if(!branchId)return;
    let live=true;
    const key='credit.accounts.'+branchId;
    (async()=>{
      if(!online){const c=await db.cache.get(key);if(live&&c)setAccounts(c.data as Balance[]);return;}
      setAccountsLoading(true);
      const {data,error}=await supabase.from('customer_credit_balances').select('*').eq('branch_id',branchId).order('full_name');
      if(!live)return;
      if(error){if(isNetworkError(error)){const c=await db.cache.get(key);if(c)setAccounts(c.data as Balance[]);}else toast(errMsg(error),'error');}
      else{const rows=(data||[]) as Balance[];setAccounts(rows);await db.cache.put({key,data:rows,at:new Date().toISOString()});}
      setAccountsLoading(false);
    })();
    return()=>{live=false;};
  },[branchId,online,accountsTick,selected?.account_id,toast]);

  const openLimitEditor=()=>{
    if(!selected?.account_id)return;
    setLimitValue(String(balance?.credit_limit??selected.credit_limit??''));
    setLimitActive(balance?.is_active??selected.is_active??true);
    setLimitNote('');setEditingLimit(true);
  };
  const saveLimit=async()=>{
    if(!selected?.account_id)return;
    if(!online)return toast('Reconnect to change a credit limit.','error');
    const limit=Number(limitValue);
    if(!Number.isFinite(limit)||limit<=0)return toast('Enter a credit limit above zero.','error');
    setBusy(true);
    const {error}=await supabase.rpc('update_credit_account',{p_account:selected.account_id,p_credit_limit:limit,p_is_active:limitActive,p_note:limitNote.trim()||null});
    setBusy(false);
    if(error)return toast(errMsg(error),'error');
    toast('Credit account updated. Your name is recorded.','ok');
    setEditingLimit(false);setAccountsTick(t=>t+1);
    await loadAccount({...selected,credit_limit:limit,is_active:limitActive});
  };
  useEffect(()=>{
    if(!online)return;
    let active=true;
    (async()=>{
      await pushOutbox();
      if(!active)return;
      await loadDashboard();
      if(selected)await loadAccount(selected);
      if(query.trim())await runSearch();
    })();
    return()=>{active=false;};
  },[online,loadDashboard,loadAccount,runSearch,query]);

  const openAccount=async(customerId:string)=>{
    if(!online)return toast('Reconnect to approve or modify financial records.','error');
    if(!branchId)return toast('Choose a branch first.','error');
    const limit=Number(creditLimit);
    if(!Number.isFinite(limit)||limit<=0)return toast('Enter a credit limit above zero.','error');
    setBusy(true);
    const {data,error}=await supabase.rpc('open_customer_credit_account',{p_customer_id:customerId,p_credit_limit:limit,p_branch:branchId});
    if(error)toast(errMsg(error),'error');
    else{
      toast('Customer credit account is open.','ok');
      const {data:found,error:searchError}=await supabase.rpc('search_credit_customers',{p_query:customerId,p_branch:branchId});
      if(searchError)toast(errMsg(searchError),'error');
      const hit=(found||[]).find((x:CustomerHit)=>x.customer_id===customerId);
      if(hit)await loadAccount(hit);else await runSearch();
      await loadDashboard();
    }
    setBusy(false);
  };

  const createCustomer=async()=>{
    if(!online)return toast('Reconnect to approve or modify financial records.','error');
    if(!newName.trim()||newName.trim().length<2)return toast('Enter the customer’s full name.','error');
    if(!newPhone.trim())return toast('Enter a contact phone number.','error');
    if(!branchId)return toast('Choose a branch first.','error');
    setBusy(true);
    try{
      const {data:existing,error:findError}=await supabase.from('customers').select('id,full_name,phone,email,address').eq('phone',newPhone.trim()).limit(1).maybeSingle();
      if(findError)throw findError;
      let customerId=existing?.id;
      if(!customerId){
        const {data,error}=await supabase.from('customers').insert({full_name:newName.trim(),phone:newPhone.trim(),email:newEmail.trim()||null,address:newAddress.trim()||null}).select('id').single();
        if(error)throw error;
        customerId=data.id;
      }
      const {data:accountId,error:accountError}=await supabase.rpc('open_customer_credit_account',{p_customer_id:customerId,p_credit_limit:Number(creditLimit),p_branch:branchId});
      if(accountError)throw accountError;
      const row:CustomerHit={customer_id:customerId,full_name:existing?.full_name||newName.trim(),phone:existing?.phone||newPhone.trim(),email:existing?.email||newEmail.trim()||null,address:existing?.address||newAddress.trim()||null,account_id:accountId,credit_limit:Number(creditLimit),balance:0,is_active:true};
      setSelected(row);setQuery(row.full_name);setMatches([row]);
      setNewName('');setNewPhone('');setNewEmail('');setNewAddress('');
      await loadAccount(row);await loadDashboard();
      toast(existing?'Existing customer account opened.':'Customer and credit account created.','ok');
    }catch(e){toast(errMsg(e),'error');}
    finally{setBusy(false);}
  };

  const recordRepayment=async()=>{
    if(!selected?.account_id||!profile?.id)return toast('Select an active credit account.','error');
    const amount=Number(repayAmount);
    if(!Number.isFinite(amount)||amount<=0)return toast('Enter a repayment amount above zero.','error');
    if(balance&&amount>Number(balance.balance))return toast('Repayment exceeds the currently displayed outstanding balance.','error');
    if(repayMethod!=='cash'&&!repayRef.trim())return toast('Enter the payment reference.','error');
    setBusy(true);
    const clientId=crypto.randomUUID();
    const saved=await runOrQueue('credit.repayment',{
      account_id:selected.account_id,amount,method:repayMethod,reference:repayRef.trim()||null,
      note:repayNote.trim()||null,client_id:clientId,recorded_by:profile.id,
    },'Customer credit repayment '+fmt(amount));
    if(saved.error)toast(saved.error,'error');
    else{
      setRepayAmount('');setRepayRef('');setRepayNote('');
      if(saved.queued){
        const local:Repayment={id:clientId,account_id:selected.account_id,branch_id:branchId,amount,method:repayMethod,reference:repayRef.trim()||null,status:'queued_offline',note:repayNote.trim()||'Awaiting server validation after reconnect',recorded_by:profile.id,verified_by:null,verified_at:null,ledger_posted_at:null,created_at:new Date().toISOString()};
        setRepayments(rows=>[local,...rows]);
        toast('Repayment saved offline. The ledger will change only after the server validates it on reconnect.','ok');
      }else{
        toast(repayMethod==='cash'?'Cash repayment posted to the account.':'Repayment recorded for verification.','ok');
        await loadAccount(selected);await loadDashboard();
      }
    }
    setBusy(false);
  };

  const verifyRepayment=async(id:string,accept:boolean)=>{
    if(!online)return toast('Reconnect to approve or modify financial records.','error');
    const note=window.prompt(accept?'Verification note (optional):':'Reason for rejecting this repayment:')||'';
    if(!accept&&!note.trim())return;
    setBusy(true);
    const {error}=await supabase.rpc('verify_credit_repayment',{p_repayment:id,p_accept:accept,p_note:note.trim()||null});
    if(error)toast(errMsg(error),'error');else{toast(accept?'Repayment verified and posted.':'Repayment rejected.','ok');if(selected?.account_id)await loadAccount(selected);await loadDashboard();}
    setBusy(false);
  };

  const adjust=async()=>{
    if(!online)return toast('Reconnect to approve or modify financial records.','error');
    if(!selected?.account_id)return toast('Select an active credit account.','error');
    const amount=Number(adjustAmount);
    if(!Number.isFinite(amount)||amount<=0||!adjustReason.trim())return toast('Enter an amount and a clear adjustment reason.','error');
    setBusy(true);
    const {error}=await supabase.rpc('record_customer_credit_adjustment',{
      p_account:selected.account_id,p_debit:adjustKind==='debit'?amount:0,p_credit:adjustKind==='credit'?amount:0,
      p_reason:adjustReason.trim(),p_due_date:adjustKind==='debit'?dueDate:null,
    });
    if(error)toast(errMsg(error),'error');else{setAdjustAmount('');setAdjustReason('');toast('Adjustment added to the immutable ledger.','ok');await loadAccount(selected);await loadDashboard();}
    setBusy(false);
  };

  const reverseEntry=async(row:LedgerRow)=>{
    if(!online)return toast('Reconnect to approve or modify financial records.','error');
    const reason=window.prompt('Reason for reversing this ledger entry:')||'';
    if(!reason.trim())return;
    setBusy(true);
    const {error}=await supabase.rpc('reverse_customer_credit_entry',{p_entry:row.id,p_reason:reason.trim()});
    if(error)toast(errMsg(error),'error');else{toast('A reversal entry has been recorded. The original entry remains unchanged.','ok');await loadAccount(selected!);await loadDashboard();}
    setBusy(false);
  };

  const reverseSale=async(row:LedgerRow)=>{
    if(!online)return toast('Reconnect to approve or modify financial records.','error');
    const reason=window.prompt('Reason for voiding this credit sale (stock will be returned to inventory):')||'';
    if(!reason.trim()||!row.sale_id)return;
    setBusy(true);
    const {error}=await supabase.rpc('reverse_customer_credit_sale',{p_sale:row.sale_id,p_reason:reason.trim()});
    if(error)toast(errMsg(error),'error');else{toast('Credit sale voided and the ledger reversal recorded. Any verified payments remain as a customer credit.','ok');await loadAccount(selected!);await loadDashboard();}
    setBusy(false);
  };

  const statement=useMemo(()=>{
    let running=0;
    return ledger.map(row=>{running+=Number(row.debit)-Number(row.credit);return{...row,running};});
  },[ledger]);

  const statementGrid:Grid=useMemo(()=>({head:['Date','Entry','Reference / notes','Debit','Credit','Balance'],kinds:['text','text','text','money','money','money'],
    rows:statement.map(r=>[fmtDateTime(r.created_at),statusLabel(r.entry_type),[r.description,r.reference,r.due_date?'due '+r.due_date:''].filter(Boolean).join(' · '),Number(r.debit)||null,Number(r.credit)||null,r.running])}),[statement]);
  const accountsGrid:Grid=useMemo(()=>({head:['Customer','Phone','Credit limit','Owes','Available','Status'],kinds:['text','text','money','money','money','text'],
    rows:accounts.map(a=>[a.full_name,a.phone||'',a.credit_limit,a.balance,a.available_credit,a.is_active?'Active':'Switched off'])}),[accounts]);
  const exportAccounts=()=>{if(!accounts.length)return toast('There are no accounts to export.','info');downloadCSV('customers-on-credit.csv',[accountsGrid.head,...accountsGrid.rows]);};
  const exportStatement=()=>{
    if(!selected||!statement.length)return toast('There is no account statement to export.','info');
    const lines=[['Date','Entry','Description','Reference','Due date','Debit','Credit','Balance'],
      ...statement.map(r=>[r.created_at,r.entry_type,r.description,r.reference||'',r.due_date||'',r.debit,r.credit,r.running])];
    const content=lines.map(row=>row.map(csvCell).join(',')).join('\r\n');
    const url=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download='customer-credit-statement.csv';a.click();URL.revokeObjectURL(url);
  };

  if(!canManage)return <div className="mx-auto max-w-xl rounded-2xl border border-line bg-surface p-6"><ShieldCheck className="mb-3 text-muted" size={28}/><h1 className="text-lg font-semibold">Restricted financial workspace</h1><p className="mt-2 text-sm text-muted">You have not been given the customer credit duty. Ask the administrator to switch it on for you in Staff & duties.</p></div>;

  return <div className="mx-auto w-full min-w-0 max-w-7xl space-y-5 pb-10">
    {!online&&<div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">Offline mode: cached account balances, statements, repayments and branch reports are read-only snapshots. New repayments can be recorded locally and will be validated by the server when the connection returns. Verification, adjustments, account creation and reversals require a live connection.</div>}
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div><p className="text-xs font-semibold uppercase tracking-widest text-brand">Accounts receivable</p><h1 className="mt-1 text-2xl font-bold">Customer credit accounts</h1><p className="mt-1 max-w-2xl text-sm text-muted">Branch-specific credit limits, repayments and a permanent transaction ledger.</p></div>
      <button onClick={()=>void loadDashboard()} disabled={loadingDashboard||!branchId} className="inline-flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm font-medium hover:bg-surface2 disabled:opacity-50"><RefreshCw size={15}/>{loadingDashboard?'Refreshing…':'Refresh figures'}</button>
    </header>
    <section className="rounded-xl border border-line bg-surface p-4">
      <label className="block max-w-sm text-sm font-medium">{isAdmin?'Branch':'Your branch'}
        {isAdmin?<select value={branchId} disabled={branchLoading} onChange={e=>{setBranchId(e.target.value);setSelected(null);setBalance(null);setLedger([]);}} className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2.5"><option value="">Choose branch</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}</select>:<p className="mt-1.5 rounded-lg bg-surface2 px-3 py-2.5">{profile?.branch_id?'Assigned branch':'No branch assigned'}</p>}
      </label>
    </section>
    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {[
        ['Credit sales',fmt(report?.credit_sales_total),'Gross authorised credit sales'],
        ['Outstanding debt',fmt(report?.outstanding_total),'Positive customer balances'],
        ['Overdue accounts',String(report?.overdue_accounts??'—'),'Accounts with overdue invoices'],
        ['Verified repayments',fmt(report?.repayments_total),'Cash and verified non-cash repayments'],
      ].map(([label,value,sub])=><div key={label} className="rounded-xl border border-line bg-surface p-4"><p className="text-xs font-medium text-muted">{label}</p><p className="mt-2 text-2xl font-bold tnum">{value}</p><p className="mt-1 text-[11px] text-muted">{sub}</p></div>)}
    </section>
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(280px,.85fr)_minmax(0,1.5fr)] [&>*]:min-w-0">
      <section className="space-y-4">
        <div className="rounded-xl border border-line bg-surface p-4">
          <div className="flex items-center justify-between gap-2"><h2 className="flex items-center gap-2 font-semibold"><Users size={16}/>Customers on credit <span className="rounded-full bg-surface2 px-2 py-0.5 text-xs text-muted">{accounts.length}</span></h2>{accountsLoading&&<span className="text-xs text-muted">Loading…</span>}<div className="flex gap-1.5"><button onClick={exportAccounts} className="inline-flex items-center gap-1 rounded-lg border border-line px-2 py-1.5 text-xs font-semibold"><Download size={13}/>CSV</button><button onClick={()=>print('accounts')} disabled={!accounts.length} className="inline-flex items-center gap-1 rounded-lg border border-line px-2 py-1.5 text-xs font-semibold disabled:opacity-50"><Printer size={13}/>Print</button></div></div>
          <p className="mt-1 text-xs text-muted">Everyone enrolled for credit at this branch. Tap a name to see their account or change their limit.</p>
          {accounts.length>5&&<input value={accFilter} onChange={e=>setAccFilter(e.target.value)} placeholder="Filter this list" className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm"/>}
          <ul className="mt-2 max-h-72 space-y-1 overflow-auto">
            {accounts.filter(a=>!accFilter.trim()||(a.full_name+' '+(a.phone||'')).toLowerCase().includes(accFilter.trim().toLowerCase())).map(a=>
              <li key={a.account_id}><button onClick={()=>void loadAccount({customer_id:a.customer_id,full_name:a.full_name,phone:a.phone,email:a.email,address:null,account_id:a.account_id,credit_limit:a.credit_limit,balance:a.balance,is_active:a.is_active})} className={'w-full rounded-lg border p-3 text-left '+(selected?.account_id===a.account_id?'border-brand bg-brand/5':'border-line hover:bg-surface2')}>
                <span className="flex items-center justify-between gap-2"><b className="truncate text-sm">{a.full_name}</b><span className={'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold '+(a.is_active?'bg-oksoft text-ok':'bg-surface2 text-muted')}>{a.is_active?'Active':'Switched off'}</span></span>
                <span className="mt-1 flex justify-between gap-2 text-xs text-muted"><span>{a.phone||'No phone'}</span><span>Limit {fmt(a.credit_limit)} · Owes {fmt(a.balance)}</span></span>
              </button></li>)}
            {!accountsLoading&&!accounts.length&&<li className="rounded-lg bg-surface2 p-3 text-xs text-muted">No customers are enrolled for credit at this branch yet. Create one below.</li>}
          </ul>
        </div>
        <div className="rounded-xl border border-line bg-surface p-4">
          <h2 className="font-semibold">Find a customer</h2><p className="mt-1 text-xs text-muted">Search by name, telephone or customer/account ID.</p>
          <div className="relative mt-3"><Search size={16} className="absolute left-3 top-3 text-muted"/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Name, phone or account ID" className="w-full rounded-lg border border-line bg-surface pl-9 pr-3 py-2.5 text-sm"/></div>
          {searching&&<p className="mt-2 text-xs text-muted">Searching customers…</p>}
          {matches.length>0&&<div className="mt-2 max-h-64 space-y-1 overflow-auto">{matches.map(m=><button key={m.customer_id} onClick={()=>void loadAccount(m)} className={'w-full rounded-lg border p-3 text-left '+(selected?.customer_id===m.customer_id?'border-brand bg-brand/5':'border-line hover:bg-surface2')}><span className="flex items-center justify-between gap-2"><b className="truncate text-sm">{m.full_name}</b><span className="shrink-0 text-[10px] text-muted">{m.account_id?'Account':'No account'}</span></span><span className="mt-1 block text-xs text-muted">{m.phone||'No phone'} · {m.account_id?fmt(m.balance):'Not opened'}</span></button>)}</div>}
          {query.trim()&&!searching&&!matches.length&&<p className="mt-3 rounded-lg bg-surface2 p-3 text-xs text-muted">No matching customer found. You can create one below.</p>}
        </div>
        <details className="rounded-xl border border-line bg-surface p-4" open={!selected}>
          <summary className="cursor-pointer font-semibold">Create customer and open account</summary>
          <div className="mt-3 space-y-2">
            <input value={newName} onChange={e=>setNewName(e.target.value)} placeholder="Customer full name *" className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm"/>
            <input value={newPhone} onChange={e=>setNewPhone(e.target.value)} placeholder="Phone number *" className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm"/>
            <input value={newEmail} onChange={e=>setNewEmail(e.target.value)} placeholder="Email (optional)" className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm"/>
            <input value={newAddress} onChange={e=>setNewAddress(e.target.value)} placeholder="Address (optional)" className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm"/>
            <label className="block text-xs text-muted">Approved credit limit<input inputMode="decimal" value={creditLimit} onChange={e=>setCreditLimit(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm"/></label>
            <button onClick={()=>void createCustomer()} disabled={busy||!branchId} className="w-full rounded-lg bg-brand px-3 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{busy?'Saving…':'Create customer & credit account'}</button>
          </div>
        </details>
        {selected&&!selected.account_id&&<div className="rounded-xl border border-amber-200 bg-amber-50 p-4"><p className="text-sm font-semibold text-amber-900">No credit account is open for this customer.</p><label className="mt-2 block text-xs text-amber-900">Approved credit limit<input inputMode="decimal" value={creditLimit} onChange={e=>setCreditLimit(e.target.value)} className="mt-1 w-full rounded-lg border border-amber-300 bg-white px-3 py-2"/></label><button onClick={()=>void openAccount(selected.customer_id)} disabled={busy} className="mt-2 w-full rounded-lg bg-amber-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Authorise and open account</button></div>}
      </section>
      <section className="space-y-4">
        {!selected?<div className="flex min-h-72 flex-col items-center justify-center rounded-xl border border-dashed border-line bg-surface p-8 text-center"><CreditCard size={34} className="text-muted"/><h2 className="mt-3 font-semibold">Select a customer account</h2><p className="mt-1 max-w-md text-sm text-muted">Search for a customer or create one. Their branch-specific account, ledger and repayment history will appear here.</p></div>:
        <div className="space-y-4">
          <div className="rounded-xl border border-line bg-surface p-4">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs uppercase tracking-wide text-muted">Customer account</p><h2 className="mt-1 text-xl font-bold">{selected.full_name}</h2><p className="mt-1 text-sm text-muted">{selected.phone||'No phone'}{selected.email?' · '+selected.email:''}</p></div><div className="rounded-lg bg-brand/5 px-4 py-3 text-right"><p className="text-[10px] uppercase tracking-wide text-muted">Outstanding balance</p><p className="mt-1 text-2xl font-bold tnum">{fmt(balance?.balance??selected.balance)}</p><p className="mt-1 text-[11px] text-muted">Credit limit {fmt(balance?.credit_limit??selected.credit_limit)}</p>{selected.account_id&&<button onClick={openLimitEditor} disabled={!online} className="mt-2 inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-semibold hover:bg-surface2 disabled:opacity-50"><Pencil size={12}/>Edit credit limit</button>}</div></div>
            {loadingAccount?<p className="mt-4 text-sm text-muted">Loading account ledger…</p>:balance&&<div className="mt-4 grid grid-cols-2 gap-2"><div className="rounded-lg bg-surface2 p-3"><p className="text-[10px] text-muted">Available credit</p><b className="mt-1 block tnum">{fmt(balance.available_credit)}</b></div><div className="rounded-lg bg-surface2 p-3"><p className="text-[10px] text-muted">Account status</p><b className="mt-1 block">{balance.is_active?'Active':'Inactive'}</b></div></div>}
          </div>
          {balance&&<>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 [&>*]:min-w-0">
              <div className="rounded-xl border border-line bg-surface p-4"><h3 className="flex items-center gap-2 font-semibold"><Wallet size={16}/>Record repayment</h3><p className="mt-1 text-xs text-muted">Cash posts immediately. Bank transfer and POS terminal remain pending until verified.</p><div className="mt-3 grid grid-cols-2 gap-2"><input inputMode="decimal" value={repayAmount} onChange={e=>setRepayAmount(e.target.value)} placeholder="Amount" className="rounded-lg border border-line bg-surface px-3 py-2 text-sm"/><select value={repayMethod} onChange={e=>setRepayMethod(e.target.value)} className="rounded-lg border border-line bg-surface px-2 py-2 text-sm"><option value="cash">Cash</option><option value="transfer">Bank transfer</option><option value="pos_terminal">POS terminal</option></select></div>{repayMethod!=='cash'&&<input value={repayRef} onChange={e=>setRepayRef(e.target.value)} placeholder="Payment reference" className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm"/>}<input value={repayNote} onChange={e=>setRepayNote(e.target.value)} placeholder="Note (optional)" className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm"/><button onClick={()=>void recordRepayment()} disabled={busy||!online} className="mt-3 w-full rounded-lg bg-brand px-3 py-2.5 text-sm font-semibold text-white disabled:opacity-50">Record repayment</button></div>
              <div className="rounded-xl border border-line bg-surface p-4"><h3 className="font-semibold">Account adjustment</h3><p className="mt-1 text-xs text-muted">Use only for a documented correction. The original ledger is never overwritten.</p><div className="mt-3 grid grid-cols-2 gap-2"><select value={adjustKind} onChange={e=>setAdjustKind(e.target.value)} className="rounded-lg border border-line bg-surface px-2 py-2 text-sm"><option value="debit">Increase debt</option><option value="credit">Reduce debt</option></select><input inputMode="decimal" value={adjustAmount} onChange={e=>setAdjustAmount(e.target.value)} placeholder="Amount" className="rounded-lg border border-line bg-surface px-3 py-2 text-sm"/></div>{adjustKind==='debit'&&<label className="mt-2 block text-xs text-muted">Due date<input type="date" value={dueDate} onChange={e=>setDueDate(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm"/></label>}<textarea value={adjustReason} onChange={e=>setAdjustReason(e.target.value)} placeholder="Reason (required)" rows={2} className="mt-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm"/><button onClick={()=>void adjust()} disabled={busy||!online} className="mt-2 w-full rounded-lg border border-line px-3 py-2.5 text-sm font-semibold disabled:opacity-50">Post adjustment</button></div>
            </div>
            <div className="rounded-xl border border-line bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-semibold">Account statement</h3><p className="mt-1 text-xs text-muted">Original charges, verified payments, repayments, adjustments and reversals.</p></div><div className="flex gap-2 print:hidden"><button onClick={exportStatement} className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-2 text-xs font-semibold"><Download size={14}/>CSV</button><button onClick={()=>print('statement')} className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-2 text-xs font-semibold"><Printer size={14}/>Print</button></div></div>
              <div className="mt-3 overflow-x-auto"><table className="rtable w-full min-w-[700px] text-left text-xs"><thead className="bg-surface2 text-muted"><tr><th className="p-2">Date</th><th className="p-2">Entry</th><th className="p-2">Reference / notes</th><th className="p-2 text-right">Debit</th><th className="p-2 text-right">Credit</th><th className="p-2 text-right">Balance</th><th className="p-2 print:hidden">Action</th></tr></thead><tbody>{statement.slice().reverse().map(row=><tr key={row.id} className="border-t border-line"><td data-label="Date" className="p-2 whitespace-nowrap">{fmtDateTime(row.created_at)}</td><td data-label="Entry" className="p-2">{statusLabel(row.entry_type)}</td><td data-label="Details" className="p-2"><b>{row.reference||'—'}</b><p className="mt-0.5 max-w-60 text-muted">{row.description}</p>{row.due_date&&<p className="text-[10px] text-muted">Due {row.due_date}</p>}</td><td data-label="Debit" className="p-2 text-right tnum">{Number(row.debit)?fmt(row.debit):'—'}</td><td data-label="Credit" className="p-2 text-right tnum">{Number(row.credit)?fmt(row.credit):'—'}</td><td data-label="Balance" className="p-2 text-right font-semibold tnum">{fmt(row.running)}</td><td className="p-2 print:hidden">{row.entry_type==='sale_charge'&&row.sale_id?<button onClick={()=>void reverseSale(row)} disabled={busy} className="text-[10px] font-semibold text-bad">Void sale</button>:['repayment','adjustment'].includes(row.entry_type)&&!row.reverses_entry_id?<button onClick={()=>void reverseEntry(row)} disabled={busy} className="text-[10px] font-semibold text-bad">Reverse</button>:row.entry_type==='reversal'?<span className="text-[10px] text-muted">Reversal</span>:null}</td></tr>)}</tbody></table>{!statement.length&&<p className="p-5 text-center text-sm text-muted">No credit transactions have been posted for this account.</p>}</div>
            </div>
            <div className="rounded-xl border border-line bg-surface p-4"><h3 className="font-semibold">Repayment verification history</h3>{repayments.length?<div className="mt-2 divide-y divide-line">{repayments.map(r=><div key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm"><div><b>{fmt(r.amount)}</b><p className="text-xs text-muted">{methodLabel(r.method)}{r.reference?' · Ref '+r.reference:''} · {fmtDateTime(r.created_at)}</p>{r.note&&<p className="text-xs text-muted">{r.note}</p>}</div><span className={'rounded-full px-2 py-1 text-[10px] font-semibold '+(r.status==='verified'?'bg-oksoft text-ok':r.status==='rejected'?'bg-badsoft text-bad':'bg-warnsoft text-warn')}>{statusLabel(r.status)}</span></div>)}</div>:<p className="mt-2 text-sm text-muted">No repayments recorded yet.</p>}</div>
          </>}
        </div>}
      </section>
    </div>
    <section className="grid grid-cols-1 gap-4 xl:grid-cols-2 [&>*]:min-w-0">
      <div className="rounded-xl border border-line bg-surface p-4"><h2 className="font-semibold">Repayments awaiting verification <span className="ml-1 rounded-full bg-warnsoft px-2 py-0.5 text-xs text-warn">{pending.length}</span></h2>{pending.length?<div className="mt-2 divide-y divide-line">{pending.map(r=><div key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><p className="font-semibold">{fmt(r.amount)}</p><p className="text-xs text-muted">{methodLabel(r.method)}{r.reference?' · Ref '+r.reference:''} · {fmtDateTime(r.created_at)}</p></div><div className="flex gap-2"><button onClick={()=>void verifyRepayment(r.id,true)} disabled={!online||busy} className="inline-flex items-center gap-1 rounded-lg bg-ok px-3 py-2 text-xs font-semibold text-white"><Check size={13}/>Verify</button><button onClick={()=>void verifyRepayment(r.id,false)} disabled={!online||busy} className="inline-flex items-center gap-1 rounded-lg border border-line px-3 py-2 text-xs font-semibold"><X size={13}/>Reject</button></div></div>)}</div>:<p className="mt-2 text-sm text-muted">No bank transfer or POS repayments are waiting for verification.</p>}</div>
      <div className="rounded-xl border border-line bg-surface p-4"><h2 className="font-semibold">Overdue credit invoices <span className="ml-1 rounded-full bg-badsoft px-2 py-0.5 text-xs text-bad">{overdue.length}</span></h2>{overdue.length?<div className="mt-2 max-h-72 overflow-auto divide-y divide-line">{overdue.map((o:any)=><div key={o.sale_id} className="flex justify-between gap-3 py-2 text-sm"><div><b>{o.receipt_no||o.sale_id}</b><p className="text-xs text-muted">Due {o.due_date}</p></div><b className="tnum">{fmt(o.outstanding)}</b></div>)}</div>:<p className="mt-2 text-sm text-muted">No overdue credit invoices for this branch.</p>}</div>
    </section>
    {printing==='statement'&&selected&&<PrintPortal title={'Credit account statement — '+selected.full_name} subtitle={'Credit limit '+fmt(balance?.credit_limit??selected.credit_limit)+' · Outstanding '+fmt(balance?.balance??selected.balance)+(selected.phone?' · '+selected.phone:'')} grid={statementGrid}/>}
    {printing==='accounts'&&<PrintPortal title="Customers on credit" subtitle={'Everyone enrolled for credit at this branch · '+accounts.length+' account(s)'} grid={accountsGrid}/>}
    {editingLimit&&selected&&<Modal title="Edit credit limit" onClose={()=>setEditingLimit(false)} footer={<><Button onClick={()=>setEditingLimit(false)}>Cancel</Button><Button variant="primary" loading={busy} onClick={()=>void saveLimit()}>Save</Button></>}>
      <p className="mb-3 text-sm text-muted"><b className="text-fg">{selected.full_name}</b> currently owes {fmt(balance?.balance??selected.balance)}. The limit cannot be lower than that.</p>
      <label className="block text-sm font-medium">Credit limit (₦)<Input inputMode="decimal" value={limitValue} onChange={e=>setLimitValue(e.target.value.replace(/[^\d.]/g,''))} autoFocus/></label>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={limitActive} onChange={e=>setLimitActive(e.target.checked)}/>Credit is switched on for this customer</label>
      <label className="mt-3 block text-sm font-medium">Reason (optional)<Textarea value={limitNote} onChange={e=>setLimitNote(e.target.value)} placeholder="For example: approved by the manager"/></label>
    </Modal>}
    <p className="flex items-start gap-2 text-xs text-muted"><AlertTriangle size={15} className="mt-0.5 shrink-0"/>Financial entries are written by controlled database functions. Posted ledger rows cannot be edited or deleted; corrections require a separately recorded reversal with a reason.</p>
  </div>;
}
