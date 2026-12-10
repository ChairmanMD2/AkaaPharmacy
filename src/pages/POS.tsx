import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { createPortal } from 'react-dom';
import { Clock3, Minus, PauseCircle, Plus, Printer, ShieldAlert, Trash2, X, ScanBarcode, Wrench } from 'lucide-react';
import { db } from '../lib/db';
import { useAuth } from '../lib/auth';
import { can } from '../lib/permissions';
import { saveSaleLocal, syncAll } from '../lib/sync';
import { availableToStaff, availableToStaffForDrug } from '../lib/custody';
import { useStockGate } from '../lib/gate';
import { daysUntil, money, num, todayISO } from '../lib/format';
import type { Drug, PayMethod, PendingSale } from '../lib/types';
import { PAY_LABEL } from '../lib/types';
import { Badge, Button, Card, Empty, Field, Input, Modal, Select, SearchInput, Spinner } from '../components/ui';
import { useToast } from '../components/toast';
import { ReceiptModal } from '../components/Receipt';
import { useDebounced, useOnline } from '../lib/hooks';
import { runOrQueue } from '../lib/outbox';
import { beep, findByBarcode, useBarcodeScanner } from '../lib/scanner';
import { CameraButton } from '../components/CameraScanner';
import { getHeld, nextInvoiceNo, putHeld, takePrefill, type HeldCart } from '../lib/invoice';
import { ServicePicker } from '../components/ServicePicker';
import { discAmt, discountProblem, noDisc, policyFor, totalsOf, type Disc } from '../lib/discount';
import { fmtDate } from '../lib/format';
import { PaystackModal } from '../components/PaystackModal';
import { uid } from '../lib/format';
import { friendly, supabase } from '../lib/supabase';

interface Line { drug: Drug; qty: number; price: number; d: Disc }
interface Svc { key: string; service_id?: string; description: string; price: number; qty: number; d: Disc }

/** A small "discount" box with a ₦ / % switch. */
function DiscInput({ d, onChange, label }: { d: Disc; onChange: (d: Disc) => void; label: string }) {
  return (
    <span className="inline-flex items-center overflow-hidden rounded-md border border-line bg-surface text-xs">
      <input aria-label={label} inputMode="decimal" placeholder="Disc." className="h-7 w-14 bg-transparent px-1.5 text-right tnum outline-none" value={d.value} onChange={(e) => onChange({ ...d, value: e.target.value.replace(/[^\d.]/g, '') })} />
      <button type="button" aria-label="Switch between naira and percent" title="Naira or percent" className="h-7 w-7 border-l border-line bg-surface2 font-semibold hover:bg-line" onClick={() => onChange({ ...d, mode: d.mode === 'pct' ? 'amt' : 'pct' })}>{d.mode === 'pct' ? '%' : '₦'}</button>
    </span>
  );
}
interface Pay { method: PayMethod; amount: string; reference: string }
interface CreditHit { customer_id:string; full_name:string; phone:string|null; account_id:string|null; credit_limit:number|null; balance:number|null; is_active:boolean|null }   // for Paystack, `reference` is set once the server confirmed the payment
const BASE_METHODS: PayMethod[] = ['cash', 'transfer', 'pos_terminal'];

export default function POS() {
  const { profile } = useAuth();
  const toast = useToast();
  const drugs = useLiveQuery(() => db.drugs.toArray(), []);
  const batches = useLiveQuery(() => db.batches.toArray(), []);
  const custody = useLiveQuery(() => db.custody.toArray(), [], []);
  const gated = useStockGate();
  const custodyStamp = useLiveQuery(() => db.meta.get('custody_snapshot_at'), [], null);
  const custodyReady = !!custodyStamp?.value;
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 120);
  const [cart, setCart] = useState<Line[]>([]);
  const [invDisc, setInvDisc] = useState<Disc>(noDisc());
  const [svcs, setSvcs] = useState<Svc[]>([]);
  const [svcOpen, setSvcOpen] = useState(false);
  const [printNo, setPrintNo] = useState<string | null>(null);
  const [receiptRef, setReceiptRef] = useState('');
  const [backdateValue, setBackdateValue] = useState('');
  const [customer, setCustomer] = useState('');
  const [creditMode,setCreditMode]=useState(false);
  const [creditQuery,setCreditQuery]=useState('');
  const creditSearch=useDebounced(creditQuery,250);
  const [creditMatches,setCreditMatches]=useState<CreditHit[]>([]);
  const [creditCustomer,setCreditCustomer]=useState<CreditHit|null>(null);
  const [creditLimit,setCreditLimit]=useState('50000');
  const [creditDueDate,setCreditDueDate]=useState(()=>new Date(Date.now()+30*86400000).toISOString().slice(0,10));
  const [newCreditName,setNewCreditName]=useState('');
  const [newCreditPhone,setNewCreditPhone]=useState('');
  const [pays, setPays] = useState<Pay[]>([{ method: 'cash', amount: '', reference: '' }]);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<PendingSale | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const cartRef = useRef<HTMLDivElement>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const flash = (id: string) => { setFlashId(null); requestAnimationFrame(() => { setFlashId(id); setTimeout(() => setFlashId((cur) => (cur === id ? null : cur)), 850); }); };
  const canEditPrice = can(profile?.role, 'pos_price_override', profile?.permission_keys);
  const canRecordCredit = can(profile?.role, 'credit_accounts', profile?.permission_keys) && !!profile?.branch_id;
  const canManageServices = can(profile?.role, 'services_manage', profile?.permission_keys);
  const canBackdate = can(profile?.role, 'sales_backdate', profile?.permission_keys);
  const online = useOnline();
  const settings = useLiveQuery(async () => (await db.meta.get('settings'))?.value ?? {}, [], {} as Record<string, any>);
  const paystackOn = settings.paystack_enabled === true || settings.paystack_enabled === 'true';
  const METHODS: PayMethod[] = paystackOn && online ? [...BASE_METHODS, 'paystack'] : BASE_METHODS;
  const [payIdx, setPayIdx] = useState<number | null>(null);              // which payment line is being collected via Paystack
  const held = useLiveQuery(() => getHeld(), [], [] as HeldCart[]);
  const [heldOpen, setHeldOpen] = useState(false);
  const [invoiceCtx, setInvoiceCtx] = useState<{ no: string; wishIds: string[] } | null>(null);

  const avail = useMemo(() => {
    const m = new Map<string, number>();
    (drugs ?? []).forEach((d) => m.set(d.id, availableToStaffForDrug(batches ?? [], custody ?? [], d.id, gated)));
    return m;
  }, [drugs, batches, custody, gated]);
  const nearest = useMemo(() => {
    const m = new Map<string, string>();
    const t = todayISO();
    (batches ?? []).forEach((b) => {
      if (b.expiry_date < t || availableToStaff(b, custody ?? [], gated) <= 0) return;
      const cur = m.get(b.drug_id);
      if (!cur || b.expiry_date < cur) m.set(b.drug_id, b.expiry_date);
    });
    return m;
  }, [batches, custody, gated]);

  const results = useMemo(() => {
    const s = dq.trim().toLowerCase();
    const list = (drugs ?? []).filter((d) => d.is_active);
    if (!s) return list.slice(0, 40);
    return list.filter((d) => d.name.toLowerCase().includes(s) || d.generic_name?.toLowerCase().includes(s) || d.barcode === dq.trim() || d.nafdac_number?.toLowerCase() === s).slice(0, 40);
  }, [drugs, dq]);

  const T = totalsOf([...cart.map((l) => ({ gross: l.qty * l.price, d: l.d })), ...svcs.map((v) => ({ gross: v.qty * v.price, d: v.d }))], invDisc);
  const { gross: subtotal, total } = T;
  const pol = policyFor(profile?.role, settings);
  const discProblem = discountProblem(T, pol);
  const canEditSvcPrice = canEditPrice;
  const hasLines = cart.length > 0 || svcs.length > 0;
  // Every sale gets its receipt number automatically. A paper-book reference is only required if the administrator switches that on.
  const needRef = settings.require_receipt_ref === true || settings.require_receipt_ref === 'true';
  // A single untouched cash line means exact cash for normal sales only. Credit mode permits zero or partial payment.
  const autoFill = !creditMode && pays.length === 1 && pays[0].method === 'cash' && pays[0].amount === '';
  const paid = autoFill ? total : pays.reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const change = Math.max(0, paid - total);
  const due = Math.max(0, total - paid);

  const add = (d: Drug) => {
    const have = avail.get(d.id) ?? 0;
    if (have > 0) flash(d.id);
    setCart((c) => {
      const ex = c.find((l) => l.drug.id === d.id);
      if (ex) {
        if (ex.qty + 1 > have) { toast(`Only ${have} in stock for ${d.name}.`, 'error'); return c; }
        return c.map((l) => (l.drug.id === d.id ? { ...l, qty: l.qty + 1 } : l));
      }
      if (have < 1) { toast(`${d.name} is out of stock.`, 'error'); return c; }
      return [...c, { drug: d, qty: 1, price: d.selling_price, d: noDisc() }];
    });
  };
  const setQty = (id: string, qty: number) => {
    const have = avail.get(id) ?? 0;
    if (qty > have) { toast(`Only ${have} in stock.`, 'error'); qty = have; }
    setCart((c) => (qty < 1 ? c.filter((l) => l.drug.id !== id) : c.map((l) => (l.drug.id === id ? { ...l, qty } : l))));
  };

  const onScan = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const code = q.trim();
    if (!code) return;
    const hit = findByBarcode(drugs ?? [], code);
    if (hit) { add(hit); setQ(''); }
    else if (results.length === 1) { add(results[0]); setQ(''); }
  };

  // A scanner works from anywhere on this screen: each scan adds the product to the cart.
  const scanned = (code: string) => {
    const hit = findByBarcode((drugs ?? []).filter((d) => d.is_active), code);
    if (!hit) { beep(false); toast(`No product with barcode ${code}.`, 'error'); return; }
    beep(true); add(hit); setQ('');
  };
  useBarcodeScanner(scanned, !done && !heldOpen && payIdx === null);

  useEffect(()=>{
    if(!creditMode||!canRecordCredit||!profile?.branch_id||!creditSearch.trim()){setCreditMatches([]);return;}
    let active=true;
    const cacheKey='credit.customers.'+profile.branch_id;
    if(!online){
      db.cache.get(cacheKey).then(row=>{
        if(!active)return;
        const all=(row?.data||[]) as CreditHit[];
        const q=creditSearch.trim().toLowerCase();
        setCreditMatches(all.filter(hit=>[hit.full_name,hit.phone||'',hit.customer_id,hit.account_id||''].join(' ').toLowerCase().includes(q)).slice(0,30));
      });
      return()=>{active=false;};
    }
    supabase.rpc('search_credit_customers',{p_query:creditSearch.trim(),p_branch:profile.branch_id}).then(async({data,error})=>{
      if(!active)return;
      if(error){toast(friendly(error.message),'error');return;}
      const hits=(data||[]) as CreditHit[];
      const old=((await db.cache.get(cacheKey))?.data||[]) as CreditHit[];
      const merged=new Map(old.map(hit=>[hit.customer_id,hit]));
      hits.forEach(hit=>merged.set(hit.customer_id,hit));
      await db.cache.put({key:cacheKey,data:Array.from(merged.values()).slice(-500),at:new Date().toISOString()});
      if(active)setCreditMatches(hits);
    });
    return()=>{active=false;};
  },[creditMode,online,canRecordCredit,profile?.branch_id,creditSearch]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'F2') { e.preventDefault(); searchRef.current?.focus(); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  // An invoice made from the Wish List arrives here ready to be paid.
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || !drugs?.length || !batches) return;
    const p = takePrefill();
    prefilled.current = true;
    if (!p) return;
    const lines: Line[] = [];
    const short: string[] = [];
    p.lines.forEach((l) => {
      const d = drugs.find((x) => x.id === l.drug_id);
      if (!d) return;
      const have = avail.get(d.id) ?? 0;
      const qty = Math.min(l.qty, have);
      if (qty < 1) { short.push(d.name); return; }
      if (qty < l.qty) short.push(`${d.name} (only ${have})`);
      lines.push({ drug: d, qty, price: d.selling_price, d: noDisc() });
    });
    setCart(lines);
    if (p.customer) setCustomer(p.customer);
    setInvoiceCtx({ no: p.invoiceNo, wishIds: p.wishIds });
    toast(short.length ? `Invoice ${p.invoiceNo} loaded. Check stock for: ${short.join(', ')}.` : `Invoice ${p.invoiceNo} loaded. Take payment to finish.`, short.length ? 'info' : 'ok');
  }, [drugs, batches]);

  const hold = async () => {
    if (!hasLines) return;
    const h: HeldCart = { id: uid(), at: new Date().toISOString(), customer: customer.trim(), lines: cart.map((l) => ({ drug_id: l.drug.id, qty: l.qty, price: l.price, d: l.d })),
      svcs: svcs.map((v) => ({ service_id: v.service_id, description: v.description, price: v.price, qty: v.qty, d: v.d })), inv: invDisc };
    await putHeld([h, ...(await getHeld())]);
    setCart([]); setSvcs([]); setInvDisc(noDisc()); setCustomer(''); setPays([{ method: 'cash', amount: '', reference: '' }]); setInvoiceCtx(null);
    toast('Sale put on hold. Serve the next customer, then resume it from "Held".', 'info');
  };
  const resume = async (h: HeldCart) => {
    if (hasLines) return toast('Finish or hold the current sale first.', 'error');
    const lines: Line[] = [];
    h.lines.forEach((l) => {
      const d = (drugs ?? []).find((x) => x.id === l.drug_id);
      if (!d) return;
      const qty = Math.min(l.qty, avail.get(d.id) ?? 0);
      if (qty > 0) lines.push({ drug: d, qty, price: l.price, d: l.d ?? noDisc() });
    });
    await putHeld((await getHeld()).filter((x) => x.id !== h.id));
    setCart(lines); setCustomer(h.customer); setHeldOpen(false);
    setSvcs((h.svcs ?? []).map((v) => ({ key: uid(), service_id: v.service_id, description: v.description, price: v.price, qty: v.qty, d: v.d ?? noDisc() })));
    setInvDisc(h.inv ?? noDisc());
    if (lines.length < h.lines.length) toast('Some items are no longer fully in stock and were adjusted.', 'info');
  };
  const dropHeld = async (id: string) => { await putHeld((await getHeld()).filter((x) => x.id !== id)); };

  const validate = (): string | null => {
    if (backdateValue) {
      if (!canBackdate) return 'Your account does not have the backdated-sales duty.';
      if (!online) return 'Backdated transactions require a live connection. Complete this sale online so the date and permission are checked by the server.';
      const selectedAt = new Date(backdateValue).getTime();
      if (!Number.isFinite(selectedAt)) return 'Choose a valid transaction date and time.';
      if (selectedAt > Date.now()) return 'A transaction cannot be dated in the future.';
      if (selectedAt >= Date.now() - 60_000) return 'Choose a genuinely earlier date and time, or clear this field to use the current time.';
    }
    if (!hasLines) return 'Add at least one item or service.';
    if (!custodyReady) return 'Staff stock balances have not synced on this device yet. Connect to the internet and sync before making a sale.';
    if (discProblem) return discProblem;
    if (needRef && !receiptRef.trim()) return 'Enter the receipt number first (the number on the receipt book or invoice).';
    if (!profile?.branch_id) return 'Your account has no branch assigned. Ask an administrator.';
    if (creditMode) {
      if (!canRecordCredit) return 'Your account does not have the credit-account duty required to authorise a customer credit sale.';
      if (!creditCustomer?.account_id || !creditCustomer.is_active) return 'Select a customer with an active credit account, or open an account first.';
      if (!creditDueDate) return 'Choose a due date for this credit sale.';
      if (paid < 0 || !Number.isFinite(paid) || paid > total) return 'The amount paid cannot exceed the credit sale total.';
      if (!online && (!(Number(creditCustomer.credit_limit)>0) || !Number.isFinite(Number(creditCustomer.balance)))) return 'This credit account has no cached limit and balance. Connect once to load its approved account details.';
    } else if (paid < total) return `Payment is short by ${money(total - paid)}.`;
    for (const p of pays) {
      if (!(Number(p.amount) > 0)) continue;
      if ((p.method === 'transfer' || p.method === 'pos_terminal') && p.reference.trim().length < 3) return `Enter the ${PAY_LABEL[p.method]} reference / approval code.`;
      if (p.method === 'paystack' && !p.reference) return 'Collect the Paystack payment first (use the Collect button), or choose another method.';
    }
    return null;
  };

  const complete = async () => {
    const v = validate();
    if (v) { toast(v, 'error'); return; }
    setSaving(true);
    try {
      const recordedAt = new Date().toISOString();
      const transactionAt = backdateValue ? new Date(backdateValue).toISOString() : recordedAt;
      const backdateRequested = !!backdateValue;
      let payments: PendingSale['payments'] = pays.filter((p) => Number(p.amount) > 0).map((p) => ({ method: p.method, amount: Number(p.amount), reference: p.reference.trim() || undefined }));
      if (autoFill) payments = [{ method: 'cash', amount: total }];
      if (receiptRef.trim() && (await db.pending_sales.toArray()).some((x) => x.receipt_ref?.toLowerCase() === receiptRef.trim().toLowerCase())) throw new Error('That receipt number has already been used on this device. Check the number and try again.');
      if (creditMode) {
        if(!online){
          const pendingForAccount=(await db.pending_sales.toArray()).filter(x=>x.credit_sale&&x.credit_account_id===creditCustomer!.account_id&&['pending','syncing','error'].includes(x.status));
          const provisionalOutstanding=pendingForAccount.reduce((sum,x)=>sum+Math.max(0,x.total-x.payments.reduce((paid,p)=>paid+p.amount,0)),0);
          const availableCredit=Number(creditCustomer!.credit_limit)-Number(creditCustomer!.balance)-provisionalOutstanding;
          const requestedCredit=Math.max(0,total-paid);
          if(requestedCredit>availableCredit)throw new Error('This sale exceeds the locally available credit limit. Connect and refresh the account before continuing.');
          const localSale=await saveSaleLocal({
            branch_id:profile!.branch_id!,cashier_name:profile!.full_name||'Staff',cashier_id:profile!.id,
            receipt_ref:receiptRef.trim()||undefined,customer_name:creditCustomer!.full_name,
            notes:invoiceCtx?('Invoice '+invoiceCtx.no):undefined,
            items:cart.map(l=>({drug_id:l.drug.id,name:l.drug.name,quantity:l.qty,unit_price:l.price,discount:discAmt(l.qty*l.price,l.d)})),
            services:svcs.map(v=>({service_id:v.service_id,description:v.description,quantity:v.qty,unit_price:v.price,discount:discAmt(v.qty*v.price,v.d)})),
            discount:T.invDisc,payments,
          });
          const localCreditSale:PendingSale={...localSale,credit_sale:true,credit_account_id:creditCustomer!.account_id!,customer_id:creditCustomer!.customer_id,due_date:creditDueDate};
          await db.pending_sales.update(localSale.id,{credit_sale:true,credit_account_id:creditCustomer!.account_id!,customer_id:creditCustomer!.customer_id,due_date:creditDueDate});
          setDone(localCreditSale);
          setCreditCustomer({...creditCustomer!,balance:Number(creditCustomer!.balance)+requestedCredit});
          if(invoiceCtx?.wishIds.length){const r=await runOrQueue('wish.fulfil',{ids:invoiceCtx.wishIds},'Wish list: mark '+invoiceCtx.wishIds.length+' request(s) fulfilled (invoice '+invoiceCtx.no+')');if(r.error)toast('Sale saved, but the wish list could not be updated: '+r.error,'error');}
          setInvoiceCtx(null);setCart([]);setSvcs([]);setInvDisc(noDisc());setCustomer('');setReceiptRef('');setBackdateValue('');setPays([{method:'cash',amount:'',reference:''}]);setQ('');
          setCreditMode(false);setCreditQuery('');setCreditMatches([]);setCreditDueDate(new Date(Date.now()+30*86400000).toISOString().slice(0,10));
          toast('Credit sale saved on this device. It will be checked against live stock and the credit limit when the connection returns.','ok');
          return;
        }
        const saleId=uid();
        const soldAt=transactionAt;
        const payload={
          id:saleId,local_ref:saleId,branch_id:profile!.branch_id,customer_id:creditCustomer!.customer_id,
          sold_at:soldAt,backdate_requested:backdateRequested,cashier_name:profile!.full_name||'Staff',cashier_id:profile!.id,
          receipt_ref:receiptRef.trim()||undefined,customer_name:creditCustomer!.full_name,
          notes:invoiceCtx?`Invoice ${invoiceCtx.no}`:undefined,due_date:creditDueDate,
          items:cart.map(l=>({drug_id:l.drug.id,name:l.drug.name,quantity:l.qty,unit_price:l.price,discount:discAmt(l.qty*l.price,l.d)})),
          services:svcs.map(v=>({service_id:v.service_id,description:v.description,quantity:v.qty,unit_price:v.price,discount:discAmt(v.qty*v.price,v.d)})),
          discount:T.invDisc,payments,
        };
        const {data,error}=await supabase.rpc('process_credit_sale',{p_sale:payload});
        if(error)throw error;
        const sale:PendingSale={id:saleId,local_ref:saleId,branch_id:profile!.branch_id!,sold_at:soldAt,created_at:recordedAt,backdate_requested:backdateRequested,
          cashier_name:profile!.full_name||'Staff',cashier_id:profile!.id,receipt_ref:payload.receipt_ref,
          customer_name:creditCustomer!.full_name,notes:payload.notes,items:payload.items,services:payload.services,
          line_discount:T.lineDisc,discount:T.invDisc,subtotal,total,payments,alloc:[],status:'synced',attempts:0,
          receipt_no:data?.receipt_no,needs_review:data?.needs_review};
        setDone(sale);
        if(invoiceCtx?.wishIds.length){const r=await runOrQueue('wish.fulfil',{ids:invoiceCtx.wishIds},`Wish list: mark ${invoiceCtx.wishIds.length} request(s) fulfilled (invoice ${invoiceCtx.no})`);if(r.error)toast(`Sale saved, but the wish list could not be updated: ${r.error}`,'error');}
        setInvoiceCtx(null);setCart([]);setSvcs([]);setInvDisc(noDisc());setCustomer('');setReceiptRef('');setPays([{method:'cash',amount:'',reference:''}]);setQ('');
        setCreditMode(false);setCreditQuery('');setCreditCustomer(null);setCreditMatches([]);setCreditDueDate(new Date(Date.now()+30*86400000).toISOString().slice(0,10));
        void syncAll(profile!.branch_id);
        return;
      }
      const sale = await saveSaleLocal({
        branch_id: profile!.branch_id!,
        cashier_name: profile!.full_name || 'Staff',
        cashier_id: profile!.id,
        receipt_ref: receiptRef.trim() || undefined,
        customer_name: customer.trim() || undefined,
        sold_at: transactionAt,
        backdate_requested: backdateRequested,
        notes: invoiceCtx ? `Invoice ${invoiceCtx.no}` : undefined,
        items: cart.map((l) => ({ drug_id: l.drug.id, name: l.drug.name, quantity: l.qty, unit_price: l.price, discount: discAmt(l.qty * l.price, l.d) })),
        services: svcs.map((v) => ({ service_id: v.service_id, description: v.description, quantity: v.qty, unit_price: v.price, discount: discAmt(v.qty * v.price, v.d) })),
        discount: T.invDisc,
        payments,
      });
      setDone(sale);
      if (invoiceCtx?.wishIds.length) {
        const r = await runOrQueue('wish.fulfil', { ids: invoiceCtx.wishIds }, `Wish list: mark ${invoiceCtx.wishIds.length} request(s) fulfilled (invoice ${invoiceCtx.no})`);
        if (r.error) toast(`Sale saved, but the wish list could not be updated: ${r.error}`, 'error');
      }
      setInvoiceCtx(null);
      setCart([]); setSvcs([]); setInvDisc(noDisc()); setCustomer(''); setReceiptRef(''); setBackdateValue(''); setPays([{ method: 'cash', amount: '', reference: '' }]); setQ('');
      setCreditMode(false);setCreditQuery('');setCreditCustomer(null);setCreditMatches([]);
      syncAll(profile!.branch_id); // background upload
    } catch (e: any) {
      toast(friendly(e?.message || 'Could not save the sale.'), 'error');
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); if (!saving && hasLines) complete(); } };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  if (!drugs || !batches || custodyStamp === null) return <Spinner label="Loading stock…" />;

  return (
    <div className="grid gap-4 pb-20 lg:grid-cols-[1fr_400px] lg:pb-0">
      <div className="min-w-0">
        {!custodyReady && <Card className="mb-3 border border-warn p-3 text-sm text-warn">Connect and sync stock custody before making a sale. This ensures the till excludes stock already issued to other staff.</Card>}
      {custodyReady && <p className="mb-3 text-xs text-muted">{gated ? 'You can sell only the stock the administrator has allocated to you. When it runs low, ask for more under Staff stock.' : 'Stock issued to you is included in your sellable balance. Stock issued to other staff is excluded from this till.'}</p>}
      <div className="mb-3 flex items-center gap-2">
          <SearchInput inputRef={searchRef} onKeyDown={onScan} value={q} onChange={setQ} placeholder="Search name, generic or scan barcode…  (F2)" className="flex-1" />
          <CameraButton onCode={scanned} label="Camera" />
          <span className="hidden items-center gap-1 text-xs text-muted sm:flex"><ScanBarcode size={16} />Scanner ready</span>
        </div>
        {!drugs.length ? (
          <Card><Empty title="No products on this device yet" hint="Connect to the internet once so the catalogue can download, or add products in Inventory." /></Card>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {results.map((d) => {
              const a = avail.get(d.id) ?? 0;
              const exp = nearest.get(d.id);
              const soon = exp ? daysUntil(exp) <= 90 : false;
              return (
                <button key={d.id} disabled={a < 1} onClick={() => add(d)}
                  className="lift group flex flex-col rounded-2xl border border-line bg-surface p-3 text-left shadow-card hover:border-brand disabled:cursor-not-allowed disabled:opacity-50">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-medium leading-snug">{d.name}</p>
                    {d.requires_prescription && <span title="Prescription required" className="shrink-0 text-warn"><ShieldAlert size={16} /></span>}
                  </div>
                  <p className="truncate text-xs text-muted">{d.generic_name || d.category || d.unit_type}</p>
                  <div className="mt-2 flex flex-wrap items-end justify-between gap-x-3 gap-y-1.5">
                    <span className="text-base font-semibold tnum">{money(d.selling_price)}</span>
                    <div className="flex flex-wrap items-center gap-1">
                      {soon && a > 0 && <Badge tone="warn">Exp {exp}</Badge>}
                      <Badge tone={a < 1 ? 'bad' : a <= d.reorder_level ? 'warn' : 'ok'}>{a < 1 ? 'Out' : `${num(a)} left`}</Badge>
                    </div>
                  </div>
                </button>
              );
            })}
            {!results.length && <div className="col-span-full"><Empty title="No matching product" hint="Not stocked? Record it in the Wish List so the pharmacy can plan to stock it." /></div>}
          </div>
        )}
      </div>

      <Card ref={cartRef} className="flex h-fit flex-col lg:sticky lg:top-0">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="font-semibold">Current sale{invoiceCtx && <span className="ml-2 text-xs font-normal text-brand">{invoiceCtx.no}</span>}</h2>
          <div className="flex items-center gap-3">
            {hasLines && <button className="flex items-center gap-1 text-xs text-muted hover:text-fg" onClick={hold} title="Park this sale and serve the next customer"><PauseCircle size={14} />Hold</button>}
            {held.length > 0 && <button className="flex items-center gap-1 text-xs font-medium text-brand" onClick={() => setHeldOpen(true)}><Clock3 size={14} />Held ({held.length})</button>}
            {hasLines && <button className="text-xs text-muted hover:text-bad" onClick={() => { setCart([]); setSvcs([]); setInvDisc(noDisc()); setInvoiceCtx(null); }}>Clear</button>}
          </div>
        </div>
        <div className="max-h-[38vh] overflow-y-auto">
          {!hasLines && <Empty title="Cart is empty" hint="Search or scan a product, or add a service charge." />}
          <ul className="divide-y divide-line">
            {cart.map((l) => (
              <li key={l.drug.id} className={`px-4 py-2.5 ${flashId === l.drug.id ? 'anim-flash' : ''}`}>
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-medium leading-snug">{l.drug.name}</p>
                  <button aria-label={`Remove ${l.drug.name}`} onClick={() => setQty(l.drug.id, 0)} className="text-muted hover:text-bad"><Trash2 size={15} /></button>
                </div>
                {l.drug.requires_prescription && !canEditPrice && <p className="mt-0.5 text-xs text-warn">Prescription item: confirm with the pharmacist.</p>}
                <div className="mt-1.5 flex items-center justify-between">
                  <div className="flex items-center gap-1">
                    <Button size="sm" aria-label="Decrease" onClick={() => setQty(l.drug.id, l.qty - 1)}><Minus size={14} /></Button>
                    <input aria-label="Quantity" inputMode="numeric" className="h-8 w-12 rounded-md border border-line bg-surface text-center text-sm tnum" value={l.qty}
                      onChange={(e) => { const n = parseInt(e.target.value.replace(/\D/g, ''), 10); if (!Number.isNaN(n)) setQty(l.drug.id, n); }} />
                    <Button size="sm" aria-label="Increase" onClick={() => setQty(l.drug.id, l.qty + 1)}><Plus size={14} /></Button>
                  </div>
                  <div className="flex items-center gap-2 text-sm tnum">
                    {canEditPrice
                      ? <input aria-label="Unit price" inputMode="decimal" className="h-8 w-20 rounded-md border border-line bg-surface px-2 text-right" value={l.price}
                          onChange={(e) => setCart((c) => c.map((x) => (x.drug.id === l.drug.id ? { ...x, price: Math.max(0, Number(e.target.value) || 0) } : x)))} />
                      : <span className="text-muted">{money(l.price)}</span>}
                    <span className="w-20 text-right font-semibold">{money(l.qty * l.price - discAmt(l.qty * l.price, l.d))}</span>
                  </div>
                </div>
                {pol.allowed && <div className="mt-1 flex items-center justify-end gap-2 text-xs text-muted"><span>Discount</span><DiscInput label={`Discount for ${l.drug.name}`} d={l.d} onChange={(d) => setCart((c) => c.map((x) => (x.drug.id === l.drug.id ? { ...x, d } : x)))} />{discAmt(l.qty * l.price, l.d) > 0 && <span className="tnum text-ok">−{money(discAmt(l.qty * l.price, l.d))}</span>}</div>}
              </li>
            ))}
            {svcs.map((v) => (
              <li key={v.key} className="bg-brand/[0.03] px-4 py-2.5">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-medium leading-snug"><span className="mr-1.5 rounded bg-brand/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand">Service</span>{v.description}</p>
                  <button aria-label={`Remove ${v.description}`} onClick={() => setSvcs((a) => a.filter((x) => x.key !== v.key))} className="text-muted hover:text-bad"><Trash2 size={15} /></button>
                </div>
                <div className="mt-1.5 flex items-center justify-between">
                  <div className="flex items-center gap-1">
                    <Button size="sm" aria-label="Fewer units" onClick={() => setSvcs((a) => a.flatMap((x) => (x.key === v.key ? (x.qty > 1 ? [{ ...x, qty: x.qty - 1 }] : []) : [x])))}><Minus size={14} /></Button>
                    <span className="w-12 text-center text-sm tnum">{v.qty}</span>
                    <Button size="sm" aria-label="More units" onClick={() => setSvcs((a) => a.map((x) => (x.key === v.key ? { ...x, qty: x.qty + 1 } : x)))}><Plus size={14} /></Button>
                  </div>
                  <div className="flex items-center gap-2 text-sm tnum">
                    {canEditSvcPrice
                      ? <input aria-label="Service unit cost" inputMode="decimal" className="h-8 w-20 rounded-md border border-line bg-surface px-2 text-right" value={v.price} onChange={(e) => setSvcs((a) => a.map((x) => (x.key === v.key ? { ...x, price: Math.max(0, Number(e.target.value) || 0) } : x)))} />
                      : <span className="text-muted">{money(v.price)}</span>}
                    <span className="w-20 text-right font-semibold">{money(v.qty * v.price - discAmt(v.qty * v.price, v.d))}</span>
                  </div>
                </div>
                {pol.allowed && <div className="mt-1 flex items-center justify-end gap-2 text-xs text-muted"><span>Discount</span><DiscInput label={`Discount for ${v.description}`} d={v.d} onChange={(d) => setSvcs((a) => a.map((x) => (x.key === v.key ? { ...x, d } : x)))} />{discAmt(v.qty * v.price, v.d) > 0 && <span className="tnum text-ok">−{money(discAmt(v.qty * v.price, v.d))}</span>}</div>}
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-3 border-t border-line p-4">
          {canBackdate && <Field label="Backdated transaction date & time" hint="Leave blank to use the current time. Historical dates are available only while online and are recorded in the audit trail."><Input type="datetime-local" value={backdateValue} onChange={(e) => setBackdateValue(e.target.value)} /></Field>}
          <label className="block text-sm"><span className="mb-1 block font-medium">{needRef ? 'Receipt book number' : 'Receipt book number (optional)'}</span>
            <Input aria-label="Receipt book number" data-scan-ignore placeholder={needRef ? 'Number on the paper receipt' : 'Only if you also write a paper receipt'} value={receiptRef} maxLength={60} onChange={(e) => setReceiptRef(e.target.value)} />
            {!needRef && <span className="mt-1 block text-[11px] text-muted">The system numbers every receipt for you.</span>}
          </label>
          <div className="flex items-center gap-2">
            <Input className="flex-1" placeholder="Customer (optional)" value={customer} onChange={(e) => setCustomer(e.target.value)} />
            <Button size="sm" onClick={() => setSvcOpen(true)} title="Add a service charge to this invoice"><Wrench size={14} />Service</Button>
          </div>
          {canRecordCredit&&<label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line p-3 text-sm"><input type="checkbox" checked={creditMode} onChange={e=>{setCreditMode(e.target.checked);setCreditCustomer(null);setCreditMatches([]);setCreditQuery('');setPays([{method:'cash',amount:'',reference:''}]);}} className="mt-0.5 accent-[var(--brand)]"/><span><b>Record as authorised customer credit</b><span className="mt-0.5 block text-xs text-muted">Only use after approving the customer's credit account. Credit sales are submitted online, checked against the branch limit and recorded in the receivables ledger.</span></span></label>}
          {creditMode&&<div className="space-y-3 rounded-xl border border-brand/30 bg-brand/[0.04] p-3">
            <div><p className="text-sm font-semibold">Select an existing account</p><p className="mt-1 text-xs text-muted">Search by customer name, phone number, customer ID or account ID.</p></div>
            <Input value={creditQuery} onChange={e=>{setCreditQuery(e.target.value);setCreditCustomer(null);}} placeholder="Search credit customer…" />
            {creditMatches.length>0&&<div className="max-h-44 space-y-1 overflow-auto rounded-lg border border-line bg-surface">{creditMatches.map(hit=><button type="button" key={hit.customer_id} onClick={()=>{setCreditCustomer(hit);setCustomer(hit.full_name);setCreditLimit(String(hit.credit_limit||50000));setCreditQuery(hit.full_name);setCreditMatches([]);}} className="w-full border-b border-line px-3 py-2 text-left last:border-0 hover:bg-surface2"><span className="flex justify-between gap-2 text-sm"><b>{hit.full_name}</b><span className="text-xs text-muted">{hit.account_id?'Credit account':'No account'}</span></span><span className="mt-0.5 block text-xs text-muted">{hit.phone||'No phone'} · Balance {money(Number(hit.balance)||0)}</span></button>)}</div>}
            {creditCustomer&&<div className="rounded-lg border border-line bg-surface p-3"><p className="text-sm font-semibold">{creditCustomer.full_name}</p><p className="mt-1 text-xs text-muted">{creditCustomer.phone||'No phone number'} · {creditCustomer.account_id?'Account '+creditCustomer.account_id:'No account yet'}</p>{creditCustomer.account_id&&creditCustomer.is_active?<p className="mt-2 text-xs font-semibold text-ok">Active · Current balance {money(Number(creditCustomer.balance)||0)} · Limit {money(Number(creditCustomer.credit_limit)||0)}</p>:<><label className="mt-2 block text-xs font-medium">Authorised credit limit<input inputMode="decimal" value={creditLimit} onChange={e=>setCreditLimit(e.target.value)} className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2"/></label><Button className="mt-2 w-full" variant="primary" disabled={saving||!online} onClick={async()=>{const limit=Number(creditLimit);if(!(limit>0))return toast('Enter a credit limit above zero.','error');setSaving(true);const {data,error}=await supabase.rpc('open_customer_credit_account',{p_customer_id:creditCustomer.customer_id,p_credit_limit:limit,p_branch:profile!.branch_id});if(error)toast(friendly(error.message),'error');else{setCreditCustomer({...creditCustomer,account_id:data,credit_limit:limit,is_active:true});toast('Customer credit account authorised.','ok');}setSaving(false);}}>Open credit account</Button></>}</div>}
            {!creditCustomer&&<div className="rounded-lg border border-dashed border-line p-3"><p className="text-xs font-semibold">Or create a new customer</p><div className="mt-2 grid gap-2 sm:grid-cols-2"><Input value={newCreditName} onChange={e=>setNewCreditName(e.target.value)} placeholder="Full name"/><Input value={newCreditPhone} onChange={e=>setNewCreditPhone(e.target.value)} placeholder="Phone number"/></div><label className="mt-2 block text-xs font-medium">Approved credit limit<input inputMode="decimal" value={creditLimit} onChange={e=>setCreditLimit(e.target.value)} className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2"/></label><Button className="mt-2 w-full" variant="primary" disabled={!online||saving||!newCreditName.trim()||!newCreditPhone.trim()} onClick={async()=>{if(!(Number(creditLimit)>0))return toast('Enter a credit limit above zero.','error');setSaving(true);try{const {data:existing,error:lookupError}=await supabase.from('customers').select('id,full_name,phone').eq('phone',newCreditPhone.trim()).limit(1).maybeSingle();if(lookupError)throw lookupError;if(existing)throw new Error('A customer with this phone number already exists. Search and select that customer instead.');const {data:created,error:createError}=await supabase.from('customers').insert({full_name:newCreditName.trim(),phone:newCreditPhone.trim()}).select('id').single();if(createError)throw createError;const limit=Number(creditLimit);const {data:accountId,error:accountError}=await supabase.rpc('open_customer_credit_account',{p_customer_id:created.id,p_credit_limit:limit,p_branch:profile!.branch_id});if(accountError)throw accountError;const hit:CreditHit={customer_id:created.id,full_name:newCreditName.trim(),phone:newCreditPhone.trim(),account_id:accountId,credit_limit:limit,balance:0,is_active:true};setCreditCustomer(hit);setCustomer(hit.full_name);setCreditQuery(hit.full_name);setNewCreditName('');setNewCreditPhone('');toast('Customer and credit account created.','ok');}catch(error:any){toast(friendly(error?.message||'Could not create customer.'),'error');}finally{setSaving(false);}}}>Create customer &amp; open credit account</Button></div>}
            <label className="block text-xs font-medium">Due date<input type="date" value={creditDueDate} min={todayISO()} onChange={e=>setCreditDueDate(e.target.value)} className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2"/></label>
            <p className="text-[11px] leading-5 text-muted">The full invoice is charged to the credit ledger. Any cash or bank payment recorded below is credited to the account only when verified. {online?'The server checks the live limit and stock at submission.':'This sale is queued locally against the cached balance and is not posted to the ledger until the server validates it after reconnection.'}</p>
          </div>}
          {pol.allowed && <div className="flex items-center justify-between text-sm"><span className="text-muted">Invoice discount{profile?.role !== 'admin' ? ` (up to ${pol.max_pct}%)` : ''}</span><DiscInput label="Invoice discount" d={invDisc} onChange={setInvDisc} /></div>}
          {discProblem && <p role="alert" className="rounded-md bg-badsoft px-2 py-1.5 text-xs text-bad">{discProblem}</p>}
          <div className="space-y-1 text-sm tnum">
            <div className="flex justify-between text-muted"><span>Subtotal</span><span>{money(subtotal)}</span></div>
            {T.lineDisc > 0 && <div className="flex justify-between text-muted"><span>Item discounts</span><span>-{money(T.lineDisc)}</span></div>}
            {T.invDisc > 0 && <div className="flex justify-between text-muted"><span>Invoice discount</span><span>-{money(T.invDisc)}</span></div>}
            <div className="flex justify-between text-lg font-semibold"><span>Total</span><span>{money(total)}</span></div>
          </div>

          <div className="space-y-2">
            {pays.map((p, i) => (
              <div key={i} className="rounded-lg border border-line p-2">
                <div className="flex gap-2">
                  <Select aria-label="Payment method" value={p.method} className="w-36" onChange={(e) => setPays((a) => a.map((x, k) => (k === i ? { ...x, method: e.target.value as PayMethod, reference: '', amount: e.target.value === 'paystack' && !x.amount ? String(Math.max(0, total - paid) || total) : x.amount } : x)))}>
                    {METHODS.map((m) => <option key={m} value={m}>{PAY_LABEL[m]}</option>)}
                  </Select>
                  <Input aria-label="Amount" inputMode="decimal" placeholder={autoFill ? String(total || '') : 'Amount'} value={p.amount}
                    onChange={(e) => setPays((a) => a.map((x, k) => (k === i ? { ...x, amount: e.target.value.replace(/[^\d.]/g, '') } : x)))} />
                  {pays.length > 1 && <button aria-label="Remove payment" className="text-muted hover:text-bad" onClick={() => setPays((a) => a.filter((_, k) => k !== i))}><X size={16} /></button>}
                </div>
                {(p.method === 'transfer' || p.method === 'pos_terminal') && (
                  <Input className="mt-2" placeholder={p.method === 'transfer' ? 'Transfer ID / reference' : 'POS approval code / RRN'} value={p.reference}
                    onChange={(e) => setPays((a) => a.map((x, k) => (k === i ? { ...x, reference: e.target.value } : x)))} />
                )}
                {p.method === 'paystack' && (
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-md bg-surface2 px-2 py-1.5 text-sm">
                    {p.reference ? <span className="text-ok">Paid · confirmed by Paystack <span className="text-xs text-muted">({p.reference})</span></span>
                      : <><span className="text-muted">Not collected yet</span><Button size="sm" variant="primary" disabled={!(Number(p.amount) > 0)} onClick={() => setPayIdx(i)}>Collect {money(Number(p.amount) || 0)}</Button></>}
                  </div>
                )}
                {due > 0 && i === pays.length - 1 && !autoFill && <button className="mt-1 text-xs text-brand" onClick={() => setPays((a) => a.map((x, k) => (k === i ? { ...x, amount: String((Number(x.amount) || 0) + due) } : x)))}>Fill remaining {money(due)}</button>}
              </div>
            ))}
            <button className="text-xs font-medium text-brand" onClick={() => setPays((a) => [...a, { method: 'transfer', amount: '', reference: '' }])}>+ Split payment</button>
          </div>

          {!autoFill && <div className="flex justify-between text-sm tnum"><span className="text-muted">{due > 0 ? 'Still due' : 'Change'}</span><span className={due > 0 ? 'font-semibold text-bad' : 'font-semibold text-ok'}>{money(due > 0 ? due : change)}</span></div>}
          {creditMode&&<div className="rounded-lg bg-surface2 px-3 py-2 text-xs"><div className="flex justify-between"><span>Paid now</span><b>{money(paid)}</b></div><div className="mt-1 flex justify-between"><span>New credit balance (before submission)</span><b>{money(due)}</b></div></div>}
          <Button variant="primary" size="lg" className="w-full" loading={saving} disabled={!hasLines || !!discProblem || (needRef && !receiptRef.trim()) || (creditMode&&(!creditCustomer?.account_id||!creditCustomer.is_active))} onClick={complete}>{creditMode?'Record authorised credit sale':'Complete sale'} · {money(total)}</Button>
          <Button className="w-full" disabled={!hasLines} onClick={async () => { setPrintNo(await nextInvoiceNo()); setTimeout(() => window.print(), 120); }}><Printer size={16} />Print invoice (before payment)</Button>
          <p className="text-center text-[11px] text-muted">Ctrl + Enter to complete · Transfer / POS payments are verified later against the bank statement</p>
        </div>
      </Card>
      {hasLines && (
        <div className="fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-3 border-t border-line bg-surface px-4 py-3 shadow-card lg:hidden no-print">
          <div><p className="text-xs text-muted">{cart.reduce((s, l) => s + l.qty, 0) + svcs.length} item(s)</p><p className="text-lg font-semibold tnum">{money(total)}</p></div>
          <Button variant="primary" size="lg" onClick={() => cartRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Review &amp; pay</Button>
        </div>
      )}
      {payIdx !== null && pays[payIdx] && (
        <PaystackModal amount={Number(pays[payIdx].amount) || 0} purpose="pos" onClose={() => setPayIdx(null)}
          onSuccess={(reference) => { setPays((a) => a.map((x, k) => (k === payIdx ? { ...x, reference } : x))); setPayIdx(null); toast('Paystack payment confirmed.'); }} />
      )}
      {heldOpen && (
        <Modal title="Held sales" onClose={() => setHeldOpen(false)}>
          {!held.length ? <p className="py-4 text-center text-sm text-muted">Nothing on hold.</p> : (
            <ul className="divide-y divide-line">
              {held.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0 text-sm"><p className="font-medium">{h.customer || 'Walk-in customer'}</p><p className="text-xs text-muted">{h.lines.length} item(s) · {money(h.lines.reduce((s, l) => s + l.qty * l.price, 0))} · {new Date(h.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</p></div>
                  <div className="flex gap-1"><Button size="sm" variant="primary" onClick={() => resume(h)}>Resume</Button><Button size="sm" onClick={() => dropHeld(h.id)}>Delete</Button></div>
                </li>
              ))}
            </ul>
          )}
        </Modal>
      )}
      {svcOpen && <ServicePicker canManage={canManageServices} onClose={() => setSvcOpen(false)} onPick={(v) => setSvcs((a) => [...a, { key: uid(), service_id: v.service_id, description: v.description, price: v.price, qty: v.qty, d: noDisc() }])} />}
      {printNo && createPortal(
        <div className="printable print-only bg-white p-8 text-black">
          <h1 className="text-xl font-bold">{settings.business_name ?? 'AkaaPharmacy'}</h1>
          {settings.business_address && <p>{settings.business_address}</p>}
          <h2 className="mt-4 text-lg font-semibold">INVOICE {printNo}</h2>
          <p>Date: {fmtDate(todayISO())}{customer ? ` · Customer: ${customer}` : ''}</p>
          <table className="mt-4 w-full border-collapse text-sm">
            <thead><tr className="border-b border-black text-left"><th className="py-1">Description</th><th>Qty</th><th>Unit price</th><th>Discount</th><th className="text-right">Amount</th></tr></thead>
            <tbody>
              {cart.map((l) => <tr key={l.drug.id} className="border-b border-gray-300"><td className="py-1">{l.drug.name}</td><td>{l.qty}</td><td>{money(l.price)}</td><td>{discAmt(l.qty * l.price, l.d) ? money(discAmt(l.qty * l.price, l.d)) : '—'}</td><td className="text-right">{money(l.qty * l.price - discAmt(l.qty * l.price, l.d))}</td></tr>)}
              {svcs.map((v) => <tr key={v.key} className="border-b border-gray-300"><td className="py-1">{v.description} <span className="text-xs">(service)</span></td><td>{v.qty}</td><td>{money(v.price)}</td><td>{discAmt(v.qty * v.price, v.d) ? money(discAmt(v.qty * v.price, v.d)) : '—'}</td><td className="text-right">{money(v.qty * v.price - discAmt(v.qty * v.price, v.d))}</td></tr>)}
            </tbody>
          </table>
          <div className="mt-3 text-right text-sm">
            <p>Subtotal: {money(subtotal)}</p>
            {T.lineDisc > 0 && <p>Item discounts: -{money(T.lineDisc)}</p>}
            {T.invDisc > 0 && <p>Invoice discount: -{money(T.invDisc)}</p>}
            <p className="text-lg font-bold">Total: {money(total)}</p>
          </div>
          <p className="mt-4 text-xs">This invoice does not reserve stock. Prices and availability are as at the time of printing.</p>
        </div>, document.body)}
      {done && <ReceiptModal sale={done} onClose={() => { setDone(null); searchRef.current?.focus(); }} />}
    </div>
  );
}
