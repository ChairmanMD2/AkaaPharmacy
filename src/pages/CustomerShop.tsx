import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Cloud, CloudOff, CreditCard, FileText, Heart, LogOut, Mail, MapPin, Minus, PackageCheck, Phone, Plus, RefreshCw, Save, Search, ShieldCheck, ShoppingBag, ShoppingCart, Smartphone, Trash2, Upload, UserRound, X } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useOnline } from '../lib/hooks';
import { db, type CustomerDraft } from '../lib/db';
import { pushOutbox, runOrQueue } from '../lib/outbox';
import { markOffline } from '../lib/connectivity';
import { supabase, errMsg, isNetworkError } from '../lib/supabase';
const LiveDeliveryMap = lazy(() => import('../components/TrackMap'));

type Product = { id:string; name:string; generic_name:string|null; category:string|null; unit_type:string; selling_price:number; requires_prescription:boolean; in_stock:boolean; nafdac_number?:string|null };
type Order = { id:string; order_no:string; subtotal:number; delivery_fee:number; total:number; status:string; review_status:string|null; customer_payment_status:string; customer_payment_method?:string|null; customer_payment_reference?:string|null; customer_payment_submitted_at?:string|null; requires_prescription:boolean; refund_due?:boolean; created_at:string; order_items?:any[]; delivery_jobs?:any[]; timeline?:{from_status:string|null;to_status:string;label:string;created_at:string}[]; payment_history?:{method:string;amount:number;status:string;reference:string|null;created_at:string;verified_at:string|null}[] };
type ShopTab = 'shop'|'checkout'|'orders'|'account';
type CustomerAddress = {id:string;user_id?:string;label:string;recipient_name:string;phone:string;address:string;city?:string|null;delivery_notes?:string|null;is_default:boolean};
type CustomerRefund = {id:string;order_id:string;order_no:string;amount:number;status:string;payout_method?:string|null;payout_reference?:string|null;payout_note?:string|null;created_at:string;updated_at:string;approved_at?:string|null;paid_at?:string|null};
const STAFF_SHOP_ROLES = ['admin','pharmacist','cashier','inventory_officer','courier','rider'];
const fmt = (n:number) => new Intl.NumberFormat('en-NG',{style:'currency',currency:'NGN',maximumFractionDigits:2}).format(Number(n)||0);
const statusText:Record<string,string> = { placed:'Order received',payment_confirmed:'Payment confirmed',pharmacist_approved:'Prescription approved',allocated:'Items reserved',packed:'Being prepared',dispatched:'Out for delivery',delivered:'Delivered',failed_delivery:'Delivery issue',cancelled:'Cancelled',returned:'Returned' };
const deliveryStatusText:Record<string,string> = { assigned:'Rider assigned',picked_up:'Picked up',in_transit:'On the way',delivered:'Delivered',failed:'Delivery attempt unsuccessful',returned:'Returned to pharmacy',cancelled:'Delivery cancelled' };
const paymentStatusText:Record<string,string> = { pending_verification:'Awaiting verification',verified:'Payment confirmed',rejected:'Needs attention' };
const uuid = () => crypto.randomUUID();


function AkaaBrand({compact=false,size=44}:{compact?:boolean;size?:number}) {
  return <div className="flex min-w-0 items-center gap-2.5">
    <svg width={size} height={size} viewBox="0 0 80 80" aria-label="AKAA PHARMACY Rx logo" role="img" className="shrink-0">
      <path d="M29 4h22v24h25v22H51v26H29V50H4V28h25z" fill="#078b50"/>
      <text x="40" y="46" textAnchor="middle" fontFamily="Arial,sans-serif" fontWeight="700" fontSize="20" fill="#fff">Rx</text>
    </svg>
    <div className="min-w-0 leading-tight">
      <p className="truncate text-[15px] font-black tracking-tight text-[#c52d24] sm:text-lg">AKAA PHARMACY</p>
      {!compact&&<p className="truncate text-[9px] font-extrabold tracking-[.13em] text-[#078b50] sm:text-[10px]">AKAA-FIRST ENTERPRISE LTD</p>}
      {!compact&&<p className="hidden text-[10px] italic text-[#c52d24] sm:block">For quality pharmaceutical & allied services</p>}
    </div>
  </div>;
}

function Manifest() {
  useEffect(() => {
    let link=document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if(!link){link=document.createElement('link');link.rel='manifest';document.head.appendChild(link);}
    link.href='/shop.webmanifest';
    document.title='AKAA PHARMACY | Online Store';
    return () => { if(link) link.href='/manifest.webmanifest'; };
  },[]);
  return null;
}

function CustomerLogin() {
  const { signIn, sendReset } = useAuth();
  const [email,setEmail]=useState('');
  const [password,setPassword]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [mode,setMode]=useState<'login'|'reset'>('login');
  const [sent,setSent]=useState(false);
  const submit=async(e:React.FormEvent)=>{
    e.preventDefault();setBusy(true);setMessage('');
    const result=mode==='login'?await signIn(email,password):await sendReset(email);
    setBusy(false);
    if(mode==='reset'&&!result){setSent(true);return;}
    if(result)setMessage(result);
  };
  return <div className="min-h-screen bg-[radial-gradient(circle_at_top_left,_#e8f5ed,_#f7faf8_55%,_#fff4f2)] flex items-center justify-center p-4">
    <div className="w-full max-w-md overflow-hidden rounded-[28px] border border-emerald-100 bg-white shadow-[0_24px_70px_rgba(16,70,45,.12)]">
      <div className="border-b border-slate-100 bg-gradient-to-r from-emerald-50 via-white to-red-50 p-6 sm:p-7">
        <AkaaBrand size={54}/>
        <p className="mt-5 inline-flex items-center rounded-full bg-emerald-100 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-emerald-900">Your pharmacy, closer to you</p>
        <h1 className="mt-3 text-2xl font-black text-slate-900">{mode==='login'?'Welcome back':'Reset your password'}</h1>
        <p className="mt-1 text-sm leading-6 text-slate-500">{mode==='login'?'Sign in to browse medicines, place orders and follow your delivery.':'Enter the email address linked to your AKAA PHARMACY account.'}</p>
      </div>
      <div className="p-6 sm:p-7">
        {sent?<div className="space-y-4"><div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm leading-6 text-emerald-900"><b>Check your email.</b><br/>If an account exists for {email}, a password reset link has been requested. Check your inbox and spam folder.</div><button onClick={()=>{setMode('login');setSent(false);setMessage('');}} className="w-full rounded-xl bg-emerald-700 py-3 font-bold text-white">Return to sign in</button></div>:<form onSubmit={submit} className="space-y-4">
          <label className="block text-sm font-semibold text-slate-700">Email address<input required type="email" autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 outline-none transition focus:border-emerald-600 focus:bg-white focus:ring-4 focus:ring-emerald-50"/></label>
          {mode==='login'&&<label className="block text-sm font-semibold text-slate-700">Password<input required type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 outline-none transition focus:border-emerald-600 focus:bg-white focus:ring-4 focus:ring-emerald-50"/></label>}
          {message&&<p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{message}</p>}
          <button disabled={busy} className="w-full rounded-xl bg-[#078b50] py-3.5 font-bold text-white shadow-sm transition hover:bg-emerald-800 disabled:opacity-60">{busy?(mode==='login'?'Signing in…':'Requesting link…'):mode==='login'?'Sign in securely':'Send reset link'}</button>
          <button type="button" onClick={()=>{setMode(mode==='login'?'reset':'login');setMessage('');setSent(false);}} className="w-full py-1 text-sm font-semibold text-emerald-800 hover:underline">{mode==='login'?'Forgot password?':'Back to sign in'}</button>
        </form>}
        <div className="mt-5 rounded-2xl border border-emerald-100 bg-emerald-50/70 p-3.5 text-xs leading-5 text-emerald-950"><ShieldCheck className="mr-1 inline" size={15}/>Customer accounts are managed securely by AKAA PHARMACY. Active pharmacy staff can also sign in for storefront testing.</div>
        <p className="mt-4 text-center text-[11px] text-slate-400">Secure customer ordering · Pharmacist review · Delivery updates</p>
      </div>
    </div>
  </div>;
}

function distanceMetres(a:{lat:number;lng:number},b:{lat:number;lng:number}) {
  const rad=(v:number)=>v*Math.PI/180;
  const dLat=rad(b.lat-a.lat), dLng=rad(b.lng-a.lng);
  const x=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLng/2)**2;
  return 6371000*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x));
}

function initialShopTab(): ShopTab { const v=window.location.hash.slice(1); return v==='checkout'||v==='orders'||v==='account'?v:'shop'; }

export default function CustomerShop() {
  const { session,profile,loading,signOut,refreshProfile }=useAuth();
  const online=useOnline();
  const [catalog,setCatalog]=useState<Product[]>([]);
  const [orders,setOrders]=useState<Order[]>([]);
  const [cart,setCart]=useState<Record<string,number>>({});
  const [query,setQuery]=useState('');
  const [category,setCategory]=useState('All');
  const [address,setAddress]=useState('');
  const [phone,setPhone]=useState('');
  const [notes,setNotes]=useState('');
  const [report,setReport]=useState<File|null>(null);
  const [prescriber,setPrescriber]=useState('');
  const [busy,setBusy]=useState(false);
  const [toast,setToast]=useState('');
  const [installPrompt,setInstallPrompt]=useState<any>(null);
  const [drafts,setDrafts]=useState<CustomerDraft[]>([]);
  const [paymentInfo,setPaymentInfo]=useState<any>(null);
  const [payMethod,setPayMethod]=useState<Record<string,'bank_transfer'|'demo'|'paystack'>>({});
  const [payRef,setPayRef]=useState<Record<string,string>>({});
  const [tab,setTab]=useState<ShopTab>(initialShopTab);
  const [sort,setSort]=useState<'featured'|'name'|'price_low'|'price_high'>('featured');
  const [savedOnly,setSavedOnly]=useState(false);
  const [savedIds,setSavedIds]=useState<string[]>([]);
  const [activeProduct,setActiveProduct]=useState<Product|null>(null);
  const [savedAddresses,setSavedAddresses]=useState<CustomerAddress[]>([]);
  const [addressLabel,setAddressLabel]=useState('Home');
  const [saveAddressOnCheckout,setSaveAddressOnCheckout]=useState(true);
  const [profileName,setProfileName]=useState('');
  const [profilePhone,setProfilePhone]=useState('');
  const [profileSaving,setProfileSaving]=useState(false);
  const [refunds,setRefunds]=useState<CustomerRefund[]>([]);
  const [refundsLoading,setRefundsLoading]=useState(false);
  const [refundsError,setRefundsError]=useState('');
  const draftSyncLock=useRef(false);
  const flushLock=useRef(false);
  const [ordersCachedAt,setOrdersCachedAt]=useState<string|null>(null);
  const [refundsCachedAt,setRefundsCachedAt]=useState<string|null>(null);
  const [queuedPaymentIds,setQueuedPaymentIds]=useState<string[]>([]);
  const [customerPosition,setCustomerPosition]=useState<{lat:number;lng:number;at:number}|null>(null);
  const [customerLocationWatching,setCustomerLocationWatching]=useState(false);
  const [customerPositionError,setCustomerPositionError]=useState('');
  const customerLocationWatch=useRef<number|null>(null);

  const staffShopAccess=!!profile?.is_active&&STAFF_SHOP_ROLES.includes(profile.role);
  const notify=(m:string)=>{setToast(m);window.setTimeout(()=>setToast(''),4200);};
  const stopCustomerLocation=()=>{
    if(customerLocationWatch.current!==null&&navigator.geolocation)navigator.geolocation.clearWatch(customerLocationWatch.current);
    customerLocationWatch.current=null;
    setCustomerLocationWatching(false);
  };
  const startCustomerLocation=()=>{
    if(!navigator.geolocation){setCustomerPositionError('Location access is not available on this device.');return;}
    if(customerLocationWatch.current!==null)navigator.geolocation.clearWatch(customerLocationWatch.current);
    setCustomerPositionError('');
    customerLocationWatch.current=navigator.geolocation.watchPosition(
      position=>{
        setCustomerPosition({lat:position.coords.latitude,lng:position.coords.longitude,at:Date.now()});
        setCustomerPositionError('');
      },
      error=>{
        setCustomerPositionError(error.code===1?'Allow location access to calculate how close the courier is.':'Could not read your location. Turn on GPS and try again.');
        if(customerLocationWatch.current!==null)navigator.geolocation.clearWatch(customerLocationWatch.current);
        customerLocationWatch.current=null;
        setCustomerLocationWatching(false);
      },
      {enableHighAccuracy:true,maximumAge:10000,timeout:15000},
    );
    setCustomerLocationWatching(true);
  };
  const navigateTab=useCallback((next:ShopTab,replace=false)=>{const url=window.location.pathname+window.location.search+'#'+next;window.history[replace?'replaceState':'pushState']({akaShopTab:next},'',url);setTab(next);window.scrollTo({top:0,behavior:'auto'});},[]);
  const goBack=useCallback(()=>{if(window.history.state?.akaShopTab&&window.history.state.akaShopTab!=='shop'){window.history.back();return;}navigateTab('shop',true);},[navigateTab]);
  useEffect(()=>{const back=()=>{const v=window.location.hash.slice(1);setTab(v==='checkout'||v==='orders'||v==='account'?v:'shop');};window.addEventListener('popstate',back);return()=>window.removeEventListener('popstate',back);},[]);
  const refreshOrders=useCallback(async()=>{
    if(!profile?.id)return;
    const cacheKey='customer.orders.'+profile.id;
    if(!online){
      const cached=await db.cache.get(cacheKey);
      if(cached){setOrders((cached.data||[]) as Order[]);setOrdersCachedAt(cached.at);}
      return;
    }
    const {data,error}=await supabase.rpc('customer_my_orders');
    if(!error){
      const rows=(Array.isArray(data)?data:[]) as unknown as Order[];
      setOrders(rows);setOrdersCachedAt(null);
      await db.cache.put({key:cacheKey,data:rows,at:new Date().toISOString()});
    }else if(isNetworkError(error)){markOffline();}
  },[profile?.id,online]);

  const refreshDrafts=useCallback(async()=>{if(!profile?.id)return;setDrafts(await db.customer_orders.where('user_id').equals(profile.id).toArray());},[profile?.id]);

  const refreshAddresses=useCallback(async()=>{
    if(!profile?.id)return;
    const cacheKey='customer.addresses.'+profile.id;
    const cached=await db.cache.get(cacheKey);
    if(cached)setSavedAddresses((cached.data||[]) as CustomerAddress[]);
    if(!online)return;
    const {data,error}=await supabase.from('customer_addresses').select('id,label,recipient_name,phone,address,city,delivery_notes,is_default').eq('user_id',profile.id).order('is_default',{ascending:false}).order('updated_at',{ascending:false});
    if(error){if(isNetworkError(error))markOffline();else notify(errMsg(error));return;}
    let rows=(data||[]) as CustomerAddress[];
    const queued=await db.outbox.toArray();
    queued.filter(op=>op.payload?.user_id===profile.id).sort((a,b)=>a.created_at.localeCompare(b.created_at)).forEach(op=>{
      if(op.type==='customer.address.save'&&op.payload?.row)rows=[...rows.filter(a=>a.id!==op.payload.row.id),op.payload.row as CustomerAddress];
      if(op.type==='customer.address.delete')rows=rows.filter(a=>a.id!==op.payload.id);
    });
    setSavedAddresses(rows);await db.cache.put({key:cacheKey,data:rows,at:new Date().toISOString()});
    const primary=rows.find(a=>a.is_default)||rows[0];
    if(primary){setAddress(v=>v||primary.address);setPhone(v=>v||primary.phone);setAddressLabel(primary.label||'Home');}
  },[profile?.id,online]);

  const refreshRefunds=useCallback(async()=>{
    if(!profile?.id)return;
    const cacheKey='customer.refunds.'+profile.id;
    if(!online){
      const cached=await db.cache.get(cacheKey);
      if(cached){setRefunds((cached.data||[]) as CustomerRefund[]);setRefundsCachedAt(cached.at);setRefundsError('Showing the last saved refund history. It may be out of date until you reconnect.');}
      else setRefundsError('Refund history has not yet been saved on this device. Connect once to load it.');
      setRefundsLoading(false);return;
    }
    setRefundsLoading(true);setRefundsError('');
    const {data,error}=await supabase.rpc('customer_my_refunds');
    if(error){setRefundsError(errMsg(error));if(isNetworkError(error))markOffline();}
    else{const rows=(Array.isArray(data)?data:[]) as CustomerRefund[];setRefunds(rows);setRefundsCachedAt(null);await db.cache.put({key:cacheKey,data:rows,at:new Date().toISOString()});}
    setRefundsLoading(false);
  },[profile?.id,online]);

  const saveCurrentAddress=useCallback(async()=>{
    if(!profile?.id||!address.trim()||!phone.trim())return false;
    const exists=savedAddresses.some(a=>a.address.trim().toLowerCase()===address.trim().toLowerCase()&&a.phone.trim()===phone.trim());
    if(exists)return true;
    const row:CustomerAddress={id:uuid(),user_id:profile.id,label:addressLabel.trim()||'Home',recipient_name:profile.full_name||profileName.trim()||'Customer',phone:phone.trim(),address:address.trim(),delivery_notes:notes.trim()||null,is_default:savedAddresses.length===0};
    const saved=await runOrQueue('customer.address.save',{row,user_id:profile.id},'Save customer delivery address');
    if(saved.error){notify(saved.error);return false;}
    const next=[...savedAddresses,row];setSavedAddresses(next);
    await db.cache.put({key:'customer.addresses.'+profile.id,data:next,at:new Date().toISOString()});
    notify(saved.queued?'Address saved on this device and queued to sync.':'Delivery address saved to your account.');
    return true;
  },[profile?.id,profile?.full_name,profileName,address,phone,notes,addressLabel,savedAddresses]);

  const loadCatalog=useCallback(async()=>{
    if(!profile?.id)return;
    const cached=await db.cache.get('customer.catalog');
    if(cached?.data){
      const saved=(cached.data as any[]).map(p=>{
        const {available,...safeProduct}=p;
        return {...safeProduct,in_stock:typeof p.in_stock==='boolean'?p.in_stock:Number(available)>0};
      });
      setCatalog(saved as Product[]);
    }
    if(!online)return;
    const {data,error}=await supabase.rpc('customer_public_catalog');
    if(!error&&data){setCatalog(data as Product[]);await db.cache.put({key:'customer.catalog',data,at:new Date().toISOString()});}
  },[profile?.id,online]);

  const syncDrafts=useCallback(async()=>{
    if(!profile?.id||!online||draftSyncLock.current)return;
    draftSyncLock.current=true;setBusy(true);
    try{
      const waiting=await db.customer_orders.where('user_id').equals(profile.id).toArray();
      const queue=waiting.filter(x=>x.status==='queued'||x.status==='syncing');
      for(const draft of queue){
        try{
          await db.customer_orders.update(draft.id,{status:'syncing',error:undefined});
          const isStaff=profile.role!=='customer';
          const orderPayload:any={client_order_id:draft.id,fulfilment:'delivery',payment_mode:'prepaid',customer_phone:draft.payload.customer_phone,delivery_address:draft.payload.delivery_address,delivery_notes:draft.payload.delivery_notes,items:draft.payload.items};
          if(isStaff)orderPayload.customer_name=profile.full_name;
          const {data:orderId,error}=await supabase.rpc(isStaff?'create_customer_test_order':'create_order',{p_order:orderPayload});
          if(error)throw error;
          if(draft.report){
            const ext=draft.reportType==='application/pdf'?'pdf':draft.reportType==='image/png'?'png':draft.reportType==='image/webp'?'webp':'jpg';
            const path=profile.id+'/'+orderId+'/'+draft.id+'.'+ext;
            const up=await supabase.storage.from('prescriptions').upload(path,draft.report,{contentType:draft.reportType||'application/octet-stream',upsert:true});
            if(up.error)throw up.error;
            const {error:rxError}=await supabase.rpc('add_prescription',{p_order:orderId,p_file_path:path,p_prescriber:draft.prescriber||null,p_note:draft.reportNote||null,p_client_id:draft.id});
            if(rxError)throw rxError;
          }
          await db.customer_orders.update(draft.id,{status:'submitted',order_id:orderId,error:undefined});
          notify('Your order has reached AKAA PHARMACY for review.');
        }catch(e:any){
          if(isNetworkError(e)){await db.customer_orders.update(draft.id,{status:'queued',error:undefined});markOffline();notify('Connection interrupted. Your order remains safely queued on this device.');break;}
          await db.customer_orders.update(draft.id,{status:'error',error:errMsg(e)});
        }
      }
    }finally{
      draftSyncLock.current=false;setBusy(false);await refreshDrafts();await refreshOrders();
    }
  },[profile?.id,profile?.role,profile?.full_name,online,refreshDrafts,refreshOrders]);

  const refreshWishlist=useCallback(async()=>{
    if(!profile?.id)return;
    if(!online){try{setSavedIds(JSON.parse(localStorage.getItem('akaa_shop_saved_'+profile.id)||'[]'));}catch{setSavedIds([]);}return;}
    const {data,error}=await supabase.from('customer_saved_items').select('drug_id').eq('user_id',profile.id);
    if(error){if(isNetworkError(error))markOffline();return;}
    let ids=(data||[]).map((x:any)=>x.drug_id as string);
    const queued=await db.outbox.toArray();
    queued.filter(op=>op.type==='customer.wishlist'&&op.payload?.user_id===profile.id).sort((a,b)=>a.created_at.localeCompare(b.created_at)).forEach(op=>{
      ids=op.payload.action==='save'?[...new Set([...ids,op.payload.drug_id])]:ids.filter(id=>id!==op.payload.drug_id);
    });
    setSavedIds(ids);localStorage.setItem('akaa_shop_saved_'+profile.id,JSON.stringify(ids));
  },[profile?.id,online]);

  useEffect(()=>{if(!profile?.id)return;setPhone(profile.phone||'');setProfileName(profile.full_name||'');setProfilePhone(profile.phone||'');try{setSavedIds(JSON.parse(localStorage.getItem('akaa_shop_saved_'+profile.id)||'[]'));}catch{setSavedIds([]);}void loadCatalog();void refreshOrders();void refreshDrafts();void refreshAddresses();void refreshRefunds();void refreshWishlist();void db.meta.get('customer-profile-'+profile.id).then(row=>{if(row?.value){setProfileName(row.value.full_name||profile.full_name||'');setProfilePhone(row.value.phone||'');}});},[profile?.id,profile?.full_name,profile?.phone,loadCatalog,refreshOrders,refreshDrafts,refreshAddresses,refreshRefunds,refreshWishlist]);
  useEffect(()=>{
    if(!profile?.id)return;
    const key='customer.payment.info.'+profile.id;
    if(!online){void db.cache.get(key).then(row=>{if(row?.data)setPaymentInfo(row.data);});return;}
    let active=true;
    supabase.rpc('customer_payment_info').then(async({data,error})=>{
      if(!active)return;
      if(!error&&data){setPaymentInfo(data);await db.cache.put({key,data,at:new Date().toISOString()});}
      else if(isNetworkError(error)){markOffline();const row=await db.cache.get(key);if(active&&row?.data)setPaymentInfo(row.data);}
    });
    return()=>{active=false;};
  },[profile?.id,online]);
  useEffect(()=>{if(profile?.id)localStorage.setItem('akaa_shop_saved_'+profile.id,JSON.stringify(savedIds));},[savedIds,profile?.id]);
  useEffect(()=>()=>{if(customerLocationWatch.current!==null&&navigator.geolocation)navigator.geolocation.clearWatch(customerLocationWatch.current);},[]);
  const flushOfflineChanges=useCallback(async()=>{
    if(!profile?.id||!online||flushLock.current)return;
    flushLock.current=true;
    try{
      await pushOutbox();
      await syncDrafts();
      await Promise.all([refreshWishlist(),refreshAddresses(),refreshRefunds(),refreshOrders(),refreshDrafts()]);
      const queued=await db.outbox.toArray();
      const profilePending=queued.some(op=>op.type==='customer.profile'&&op.payload?.user_id===profile.id);
      if(!profilePending){
        const key='customer-profile-'+profile.id;
        if(await db.meta.get(key)){await db.meta.delete(key);await refreshProfile();}
      }
    }finally{flushLock.current=false;}
  },[profile?.id,online,syncDrafts,refreshWishlist,refreshAddresses,refreshRefunds,refreshOrders,refreshDrafts,refreshProfile]);
  useEffect(()=>{if(online)void flushOfflineChanges();},[online,profile?.id,flushOfflineChanges]);
  useEffect(()=>{
    if(!profile?.id)return;
    const refreshQueued=async()=>{
      const queued=await db.outbox.toArray();
      setQueuedPaymentIds(queued.filter(op=>op.type==='customer.payment.submit'&&op.payload?.user_id===profile.id).map(op=>op.payload.order_id));
    };
    void refreshQueued();
    if(online){const id=window.setInterval(()=>void refreshQueued(),2500);return()=>window.clearInterval(id);}
  },[profile?.id,online]);
  useEffect(()=>{
    const ch=supabase.channel('customer-orders-'+profile?.id)
      .on('postgres_changes',{event:'*',schema:'public',table:'orders'},()=>{void refreshOrders();})
      .on('postgres_changes',{event:'*',schema:'public',table:'delivery_jobs'},()=>{void refreshOrders();})
      .on('postgres_changes',{event:'*',schema:'public',table:'order_events'},()=>{void refreshOrders();})
      .subscribe();
    return()=>{void supabase.removeChannel(ch);};
  },[profile?.id,refreshOrders]);
  useEffect(()=>{
    if(tab!=='orders'||!online||!orders.some(o=>o.delivery_jobs?.some((j:any)=>['picked_up','in_transit'].includes(j.status))))return;
    const id=window.setInterval(()=>{if(document.visibilityState==='visible')void refreshOrders();},10000);
    return()=>window.clearInterval(id);
  },[tab,online,orders,refreshOrders]);
  useEffect(()=>{
    const handler=(e:Event)=>{e.preventDefault();setInstallPrompt(e);};
    window.addEventListener('beforeinstallprompt',handler);
    return()=>window.removeEventListener('beforeinstallprompt',handler);
  },[]);
  useEffect(()=>{
    if(!profile?.id)return;
    try{const v=JSON.parse(localStorage.getItem('akaa_shop_cart_'+profile.id)||'{}');setCart(v);}catch{setCart({});}
  },[profile?.id]);
  useEffect(()=>{if(profile?.id)localStorage.setItem('akaa_shop_cart_'+profile.id,JSON.stringify(cart));},[cart,profile?.id]);

  const products=useMemo(()=>catalog.filter(p=>(category==='All'||(p.category||'Other')===category)&&(!query.trim()||[p.name,p.generic_name||'',p.category||'',p.nafdac_number||''].join(' ').toLowerCase().includes(query.toLowerCase()))&&(!savedOnly||savedIds.includes(p.id))).sort((a,b)=>sort==='name'?a.name.localeCompare(b.name):sort==='price_low'?a.selling_price-b.selling_price:sort==='price_high'?b.selling_price-a.selling_price:0),[catalog,category,query,savedOnly,savedIds,sort]);
  const categories=useMemo(()=>['All',...Array.from(new Set(catalog.map(p=>p.category||'Other'))).sort()], [catalog]);
  const cartLines=useMemo(()=>Object.entries(cart).map(([id,qty])=>({product:catalog.find(p=>p.id===id),qty})).filter(x=>x.product&&x.qty>0) as {product:Product;qty:number}[],[cart,catalog]);
  const subtotal=cartLines.reduce((s,l)=>s+l.product.selling_price*l.qty,0);
  const requiresRx=cartLines.some(l=>l.product.requires_prescription);
  const count=cartLines.reduce((s,l)=>s+l.qty,0);
  const bankTransferReady=!!(String(paymentInfo?.bank_name||'').trim()&&String(paymentInfo?.bank_account_name||'').trim()&&String(paymentInfo?.bank_account_number||'').trim());

  const submitOrder=async()=>{
    if(!profile?.id)return;
    if(!cartLines.length)return notify('Your cart is empty.');
    if(!phone.trim()||!address.trim())return notify('Enter your delivery phone number and address.');
    if(requiresRx&&!report)return notify('A medical report or prescription is required for this order.');
    if(report&&(report.size>5*1024*1024||!['application/pdf','image/jpeg','image/png','image/webp'].includes(report.type)))return notify('Attach a PDF or JPG, PNG or WebP image under 5 MB.');
    const id=uuid();
    const draft:CustomerDraft={id,user_id:profile.id,created_at:new Date().toISOString(),status:'queued',payload:{customer_phone:phone.trim(),delivery_address:address.trim(),delivery_notes:notes.trim(),items:cartLines.map(l=>({drug_id:l.product.id,quantity:l.qty}))},report:report||undefined,reportType:report?.type,reportName:report?.name,prescriber};
    await db.customer_orders.add(draft);
    if(saveAddressOnCheckout&&online)await saveCurrentAddress();
    setCart({});setReport(null);setNotes('');navigateTab('orders',true);await refreshDrafts();
    if(online)await syncDrafts();else notify('Saved offline. We will send your order automatically when your connection returns.');
  };

  const payOrder=async(o:Order)=>{
    if(o.status!=='allocated'||o.review_status!=='approved'||o.customer_payment_status==='paid')return notify('This order is not ready for payment yet.');
    const method=payMethod[o.id]||'bank_transfer';
    const reference=(payRef[o.id]||'').trim();
    if(queuedPaymentIds.includes(o.id))return notify('Your transfer reference is already saved and waiting to sync.');
    if(o.customer_payment_submitted_at)return notify('Your payment details are already awaiting pharmacy verification.');
    if(method==='bank_transfer'&&!bankTransferReady)return notify('Bank transfer is unavailable until verified receiving account details are configured. Contact AKAA PHARMACY.');
    if(method==='bank_transfer'&&reference.length<4)return notify('Enter your bank transfer reference (at least 4 characters).');
    if(method==='demo'&&(!online||!staffShopAccess||!paymentInfo?.demo_enabled))return notify('Demo payment is only available online in staff testing mode.');
    if(method==='paystack'&&(!online||!paymentInfo?.paystack_enabled))return notify('Paystack initiation requires an internet connection and an enabled account.');
    if(!profile?.id)return notify('Sign in again before submitting payment details.');
    if(!online&&method!=='bank_transfer')return notify('Only a bank-transfer reference can be saved offline. Paystack and test requests require a live connection.');
    setBusy(true);
    try{
      if(method==='bank_transfer'&&!online){
        const existing=(await db.outbox.toArray()).find(op=>op.type==='customer.payment.submit'&&op.payload?.user_id===profile.id&&op.payload?.order_id===o.id);
        if(existing){setQueuedPaymentIds(ids=>ids.includes(o.id)?ids:[...ids,o.id]);notify('This bank-transfer reference is already queued for synchronisation.');return;}
        const saved=await runOrQueue('customer.payment.submit',{user_id:profile.id,order_id:o.id,method:'bank_transfer',reference},'Submit bank-transfer reference for order '+o.order_no);
        if(saved.error)throw new Error(saved.error);
        if(saved.queued){
          setQueuedPaymentIds(ids=>[...new Set([...ids,o.id])]);
          notify('Transfer reference saved offline. It will be submitted for pharmacy verification when the connection returns. This order is not marked paid.');
        }else{
          notify('Transfer reference submitted. Pharmacy staff must verify the bank credit before confirming payment.');
          await refreshOrders();
        }
        return;
      }
      if(!online)return notify('Reconnect before using this payment method.');
      if(method==='paystack'){
        const {data,error}=await supabase.functions.invoke('paystack-init',{body:{action:'init',purpose:'order',order_id:o.id,amount:Number(o.total),email:profile.email||undefined,callback_url:window.location.origin+'/shop/payment-return'}});
        if(error)throw error;
        if(!data?.authorization_url)throw new Error(data?.error||'Could not start Paystack payment.');
        window.location.assign(data.authorization_url);return;
      }
      const {error}=await supabase.rpc('customer_submit_payment',{p_order:o.id,p_method:method,p_reference:reference||null});
      if(error)throw error;
      notify(method==='demo'?'Demo request submitted. This is not a real payment; pharmacy staff must review it.':'Transfer reference submitted. Pharmacy staff will verify the bank credit before confirming payment.');
      await refreshOrders();
    }catch(e:any){notify(errMsg(e));}finally{setBusy(false);}
  };

  useEffect(()=>{
    const ref=new URLSearchParams(window.location.search).get('reference');
    if(!ref||!session||!online)return;
    let alive=true;
    (async()=>{setBusy(true);const {data,error}=await supabase.functions.invoke('paystack-verify',{body:{reference:ref}});if(!alive)return;setBusy(false);if(error)notify('Payment is awaiting confirmation. Refresh your orders in a moment.');else if(data?.status==='success')notify('Payment confirmed securely by Paystack.');else notify(data?.message||'Payment is not confirmed yet.');window.history.replaceState({},'', '/shop/payment-return');await refreshOrders();})();
    return()=>{alive=false;};
  },[session,online,refreshOrders]);

  const toggleSaved=async(id:string)=>{
    if(!profile?.id)return;
    const exists=savedIds.includes(id);
    const next=exists?savedIds.filter(x=>x!==id):[...savedIds,id];
    setSavedIds(next);localStorage.setItem('akaa_shop_saved_'+profile.id,JSON.stringify(next));
    const result=await runOrQueue('customer.wishlist',{user_id:profile.id,drug_id:id,action:exists?'remove':'save'},exists?'Remove saved medicine':'Save medicine to wishlist');
    if(result.error){setSavedIds(savedIds);localStorage.setItem('akaa_shop_saved_'+profile.id,JSON.stringify(savedIds));notify(result.error);}
    else if(result.queued)notify('Wishlist change saved offline and queued to sync.');
  };
  const saveProfile=async()=>{
    if(!profile?.id)return;
    const full_name=profileName.trim(),phoneValue=profilePhone.trim()||null;
    if(full_name.length<2||full_name.length>100)return notify('Enter a display name between 2 and 100 characters.');
    setProfileSaving(true);
    try{
      const result=await runOrQueue('customer.profile',{user_id:profile.id,full_name,phone:phoneValue},'Update customer profile');
      if(result.error)throw new Error(result.error);
      if(result.queued){
        await db.meta.put({key:'customer-profile-'+profile.id,value:{full_name,phone:phoneValue,updated_at:new Date().toISOString()}});
        notify('Profile changes saved on this device and queued to sync.');
      }else{
        await db.meta.delete('customer-profile-'+profile.id);
        notify('Your profile details have been updated.');
        await refreshProfile();
      }
    }catch(e:any){notify(errMsg(e));}
    finally{setProfileSaving(false);}
  };
  const deleteAddress=async(id:string)=>{
    if(!profile?.id)return;
    const result=await runOrQueue('customer.address.delete',{id,user_id:profile.id},'Remove saved delivery address');
    if(result.error)return notify(result.error);
    const next=savedAddresses.filter(a=>a.id!==id);setSavedAddresses(next);
    await db.cache.put({key:'customer.addresses.'+profile.id,data:next,at:new Date().toISOString()});
    notify(result.queued?'Address removal saved offline and queued to sync.':'Saved address removed.');
  };
  const copyText=async(value:string,label:string)=>{
    try{await navigator.clipboard.writeText(value);notify(`${label} copied.`);}
    catch{notify('Copy is not available on this browser. Please select and copy the details manually.');}
  };
  const cancelOrder=async(order:Order)=>{
    if(!window.confirm(`Cancel order ${order.order_no}? This cannot be undone.`))return;
    setBusy(true);
    try{
      const {error}=await supabase.rpc('customer_cancel_order',{p_order:order.id,p_reason:'Cancelled by customer from storefront'});
      if(error)throw error;
      notify('Your order has been cancelled and any reserved stock released.');
      await refreshOrders();
    }catch(e:any){notify(errMsg(e));}
    finally{setBusy(false);}
  };

  const signOutCustomer=async()=>{await signOut();setCart({});};
  if(loading)return <div className="min-h-screen grid place-items-center bg-[#f4f8f7] text-emerald-800">Loading your pharmacy…</div>;
  if(!session)return <CustomerLogin/>;
  if(!profile)return <div className="min-h-screen grid place-items-center">Loading your account…</div>;
  if(!profile.is_active||(profile.role!=='customer'&&!staffShopAccess))return <div className="min-h-screen grid place-items-center bg-[#f4f8f7] p-5"><div className="max-w-sm rounded-2xl bg-white p-6 text-center shadow"><ShieldCheck className="mx-auto mb-3 text-emerald-700" size={34}/><h1 className="font-bold text-xl">Account access unavailable</h1><p className="my-2 text-sm text-slate-500">This account is inactive or does not have customer or staff access. Contact the pharmacy administrator for help.</p><button onClick={signOutCustomer} className="mt-2 rounded-lg bg-emerald-700 px-5 py-2 text-white">Sign out</button></div></div>;

  return <div className="min-h-screen bg-[#f6f9f7] pb-28 text-slate-800 sm:pb-10">
    <Manifest/>
    <header className="sticky top-0 z-30 border-b border-emerald-100 bg-white/95 shadow-[0_2px_14px_rgba(15,60,37,.04)] backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-3 py-2.5 sm:px-5 sm:py-3">
        <button onClick={()=>navigateTab('shop')} aria-label="AKAA PHARMACY home"><AkaaBrand compact size={42}/></button>
        <div className="hidden items-center gap-1 rounded-full bg-slate-100 p-1 sm:flex">
          {([['shop','Shop medicines'],['orders','My orders'],['account','My account']] as const).map(([key,label])=><button key={key} onClick={()=>navigateTab(key)} className={`rounded-full px-4 py-2 text-sm font-semibold transition ${tab===key?'bg-white text-emerald-800 shadow-sm':'text-slate-600 hover:text-slate-900'}`}>{label}</button>)}
        </div>
        <div className="flex items-center gap-2">
          <span className={`hidden items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold sm:flex ${online?'bg-emerald-50 text-emerald-800':'bg-amber-50 text-amber-800'}`}>{online?<Cloud size={14}/>:<CloudOff size={14}/>} {online?'Online':'Offline'}</span>
          <button onClick={()=>navigateTab('account')} title="My account" className="grid h-10 w-10 place-items-center rounded-full bg-emerald-50 text-emerald-800 hover:bg-emerald-100"><UserRound size={19}/></button>
        </div>
      </div>
    </header>
    <main className="mx-auto max-w-7xl px-3 pt-4 sm:px-5 sm:pt-6">
      {tab==='shop'?<>
        {staffShopAccess&&<div className="mb-4 rounded-2xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950"><b>Staff testing mode.</b> Orders submitted here remain subject to the normal pharmacy review, stock allocation and payment verification workflow.</div>}
        {!online&&<div className="mb-4 flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"><CloudOff size={18} className="mt-0.5 shrink-0"/>You are offline. Your saved catalogue, cart, wishlist, profile edits, addresses and previous order/refund history remain available on this device. New orders and permitted customer changes will sync automatically when the server is reachable. Pharmacy approval, courier location updates and payment verification still require a connection.</div>}
        <section className="relative mb-5 overflow-hidden rounded-[28px] bg-gradient-to-br from-[#087b49] via-[#078b50] to-[#0b6548] p-5 text-white shadow-[0_14px_36px_rgba(6,92,53,.16)] sm:p-7">
          <div className="pointer-events-none absolute -right-10 -top-12 h-56 w-56 rounded-full border-[24px] border-white/10"/><div className="pointer-events-none absolute -bottom-24 right-24 h-48 w-48 rounded-full bg-white/5"/>
          <div className="relative max-w-2xl">
            <p className="mb-2 inline-flex rounded-full border border-white/20 bg-white/10 px-3 py-1 text-[10px] font-extrabold uppercase tracking-[.18em] text-emerald-50">AKAA-FIRST ENTERPRISE LTD</p>
            <h1 className="max-w-xl text-2xl font-black leading-tight sm:text-4xl">Quality medicines. <span className="text-[#ffe2df]">Care you can trust.</span></h1>
            <p className="mt-2 max-w-lg text-sm leading-6 text-emerald-50 sm:text-base">Browse our available medicines, submit your order and let our pharmacy team guide it through review, payment and delivery.</p>
            <div className="mt-4 flex flex-wrap gap-2 text-[11px] font-semibold"><span className="rounded-full bg-white/15 px-3 py-1.5">Pharmacist review</span><span className="rounded-full bg-white/15 px-3 py-1.5">Secure payments</span><span className="rounded-full bg-white/15 px-3 py-1.5">Order tracking</span></div>
          </div>
          <div className="absolute bottom-4 right-4 hidden rounded-2xl border border-white/20 bg-white/10 p-3 text-center sm:block"><div className="text-3xl font-black text-white">Rx</div><div className="text-[9px] font-bold tracking-[.18em] text-emerald-100">AKAA PHARMACY</div></div>
        </section>
        <div className="mb-4 flex flex-col gap-3 lg:flex-row">
          <div className="relative min-w-0 flex-1"><Search className="absolute left-3.5 top-3.5 text-slate-400" size={18}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search medicine, generic name or NAFDAC number" className="w-full rounded-2xl border border-slate-200 bg-white py-3.5 pl-11 pr-4 text-sm outline-none transition focus:border-emerald-600 focus:ring-4 focus:ring-emerald-50"/></div>
          <div className="flex gap-2">
            <button onClick={()=>setSavedOnly(v=>!v)} className={`flex flex-1 items-center justify-center gap-2 rounded-2xl border px-4 py-3 text-sm font-semibold lg:flex-none ${savedOnly?'border-red-200 bg-red-50 text-red-700':'border-slate-200 bg-white text-slate-600'}`}><Heart size={17} fill={savedOnly?'currentColor':'none'}/>Saved ({savedIds.length})</button>
            <button onClick={()=>{void loadCatalog();}} disabled={!online} title="Refresh catalogue" className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl border border-slate-200 bg-white text-emerald-800 disabled:opacity-40"><RefreshCw size={17}/></button>
            <button onClick={()=>navigateTab('checkout')} className="flex shrink-0 items-center justify-center gap-2 rounded-2xl bg-[#078b50] px-4 py-3 text-sm font-bold text-white shadow-sm"><ShoppingCart size={18}/>Cart ({count})</button>
          </div>
        </div>
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex gap-2 overflow-x-auto pb-1">{categories.map(c=><button key={c} onClick={()=>setCategory(c)} className={`shrink-0 rounded-full px-4 py-2 text-xs font-bold transition ${category===c?'bg-emerald-800 text-white':'border border-slate-200 bg-white text-slate-600 hover:border-emerald-300'}`}>{c}</button>)}</div>
          <label className="flex shrink-0 items-center gap-2 text-xs font-semibold text-slate-500">Sort by
            <select value={sort} onChange={e=>setSort(e.target.value as typeof sort)} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none focus:border-emerald-600"><option value="featured">Recommended</option><option value="name">Name</option><option value="price_low">Price: low to high</option><option value="price_high">Price: high to low</option></select>
          </label>
        </div>
        <div className="mb-3 flex items-center justify-between"><p className="text-sm font-bold text-slate-800">{savedOnly?'Saved medicines':'Browse medicines'} <span className="font-normal text-slate-400">({products.length})</span></p><p className="text-[11px] text-slate-400">Prices in Nigerian naira (₦)</p></div>
        {products.length?<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5">{products.map(p=><article key={p.id} className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-[0_4px_16px_rgba(15,50,30,.045)] transition hover:-translate-y-0.5 hover:shadow-md">
          <div className="relative flex h-24 items-center justify-center bg-gradient-to-br from-emerald-50 via-white to-red-50 sm:h-28"><div className="grid h-14 w-14 place-items-center rounded-2xl bg-white text-emerald-800 shadow-sm"><ShoppingBag size={27}/></div><button onClick={()=>toggleSaved(p.id)} aria-label={savedIds.includes(p.id)?'Remove from saved medicines':'Save medicine'} className={`absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-full border bg-white/90 ${savedIds.includes(p.id)?'border-red-100 text-red-600':'border-slate-100 text-slate-400'}`}><Heart size={16} fill={savedIds.includes(p.id)?'currentColor':'none'}/></button>{p.requires_prescription&&<span className="absolute bottom-2 left-2 rounded-full bg-amber-100 px-2 py-1 text-[9px] font-extrabold tracking-wide text-amber-900">PRESCRIPTION</span>}</div>
          <div className="flex flex-1 flex-col p-3 sm:p-3.5">
            <button onClick={()=>setActiveProduct(p)} className="text-left"><p className="line-clamp-2 min-h-10 text-[13px] font-extrabold leading-5 text-slate-900">{p.name}</p><p className="mt-1 line-clamp-1 text-[11px] text-slate-500">{p.generic_name||p.category||'Medicine'}</p></button>
            <div className="mt-auto pt-3"><p className="text-base font-black text-emerald-800">{fmt(p.selling_price)}</p><div className="mt-1 flex items-center gap-1.5"><span className={`h-1.5 w-1.5 rounded-full ${p.in_stock?'bg-emerald-500':'bg-red-400'}`}/><span className={`text-[10px] font-semibold ${p.in_stock?'text-emerald-700':'text-red-600'}`}>{p.in_stock?'In stock':'Out of stock'}</span></div>
              <div className="mt-3 flex items-center gap-2"><button onClick={()=>setActiveProduct(p)} className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-2 text-[11px] font-bold text-slate-600 hover:bg-slate-50">Details</button><button aria-label="Add one to cart" disabled={!p.in_stock||(cart[p.id]||0)>=50} onClick={()=>setCart(c=>({...c,[p.id]:Math.min(50,(c[p.id]||0)+1)}))} className="grid h-9 w-10 shrink-0 place-items-center rounded-lg bg-[#078b50] text-white disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400"><Plus size={17}/></button></div>
              {cart[p.id]>0&&<p className="mt-1 text-center text-[10px] font-semibold text-emerald-800">{cart[p.id]} in your cart</p>}
            </div>
          </div>
        </article>)}</div>:<div className="rounded-2xl border border-slate-100 bg-white p-10 text-center"><PackageCheck className="mx-auto mb-2 text-emerald-700" size={30}/><p className="font-bold text-slate-800">{savedOnly?'No saved medicines yet':'No medicines found'}</p><p className="mt-1 text-sm text-slate-500">{savedOnly?'Tap the heart on a medicine to save it here.':catalog.length?'Try a different search or category.':'Connect to the internet to load the pharmacy catalogue.'}</p>{savedOnly&&<button onClick={()=>setSavedOnly(false)} className="mt-3 text-sm font-bold text-emerald-800">Browse all medicines</button>}</div>}
        <div className="mt-6 flex items-start gap-2 rounded-2xl border border-emerald-100 bg-white p-4 text-xs leading-5 text-slate-500"><ShieldCheck size={17} className="mt-0.5 shrink-0 text-emerald-700"/>Prescription medicines require a valid prescription and pharmacist approval. An uploaded report does not guarantee approval or dispensing. Product availability is confirmed by the pharmacy before payment.</div>
      </>:tab==='orders'?<>
        <div className="mb-5 flex items-center justify-between gap-3"><div><p className="text-[10px] font-extrabold uppercase tracking-[.18em] text-emerald-700">Your Akaa account</p><h1 className="text-2xl font-black text-slate-900">My orders</h1><p className="mt-1 text-sm text-slate-500">Follow pharmacy review, payment and delivery from one place.</p></div><button onClick={()=>{void refreshOrders();void refreshDrafts();}} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm font-bold text-emerald-800"><RefreshCw size={15}/>Refresh</button></div>
        {drafts.filter(d=>d.status!=='submitted').map(d=><div key={d.id} className="mb-3 rounded-2xl border border-amber-200 bg-amber-50 p-4"><div className="flex items-center justify-between"><b className="text-sm text-amber-900">Order waiting to sync</b><span className="text-xs text-amber-800">{d.status==='error'?'Needs attention':'Saved on this device'}</span></div><p className="mt-1 text-xs text-amber-800">{new Date(d.created_at).toLocaleString()} · {d.payload.items.length} product(s)</p>{d.error&&<p className="mt-2 text-xs text-red-700">{d.error}</p>}<button onClick={()=>{void db.customer_orders.update(d.id,{status:'queued',error:undefined}).then(()=>syncDrafts());}} disabled={!online||busy} className="mt-2 rounded-lg bg-amber-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40">Retry sync</button></div>)}
        {orders.map(o=>{
          const job=o.delivery_jobs?.[0];
          const location=job?.last_location;
          const locationDate=location?.recorded_at?new Date(location.recorded_at):null;
                     const locationAge=locationDate?Math.max(0,Math.floor((Date.now()-locationDate.getTime())/60000)):null;
           const customerLocationAge=customerPosition?Math.max(0,Math.floor((Date.now()-customerPosition.at)/1000)):null;
           const courierDistance=customerPosition&&location?.lat!=null&&location?.lng!=null
             ?distanceMetres(customerPosition,{lat:Number(location.lat),lng:Number(location.lng)}):null;
           const distanceIsFresh=customerLocationAge!==null&&customerLocationAge<=60&&locationAge!==null&&locationAge<=2;
          const timeline=o.timeline?.length?o.timeline:[{from_status:null,to_status:'placed',label:'Order received',created_at:o.created_at}];
          const canCancel=['placed','allocated'].includes(o.status)&&!o.customer_payment_submitted_at&&o.customer_payment_status!=='paid';
          return <article key={o.id} className="mb-4 overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-[0_4px_18px_rgba(15,50,30,.045)]">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 p-4 sm:px-5"><div><p className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">Order reference</p><p className="mt-0.5 text-lg font-black text-slate-900">{o.order_no}</p><p className="mt-1 text-xs text-slate-500">{new Date(o.created_at).toLocaleString()}</p></div><span className="rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-extrabold text-emerald-800">{statusText[o.status]||o.status}</span></div>
            <div className="grid gap-4 p-4 sm:p-5 lg:grid-cols-[1.2fr_.8fr]">
              <div>
                <h3 className="mb-2 text-sm font-extrabold text-slate-800">Order summary</h3>
                <div className="space-y-2 border-b border-slate-100 pb-3">{(o.order_items||[]).map((it:any,i:number)=><div key={i} className="flex justify-between gap-3 text-xs"><span className="min-w-0 text-slate-600">{it.quantity} × {it.drugs?.name||'Medicine'}</span><span className="shrink-0 font-semibold text-slate-800">{fmt(it.line_total)}</span></div>)}</div>
                <div className="mt-3 space-y-1.5 text-xs"><div className="flex justify-between"><span className="text-slate-500">Medicines subtotal</span><span>{fmt(o.subtotal)}</span></div><div className="flex justify-between"><span className="text-slate-500">Delivery</span><span>{fmt(o.delivery_fee)}</span></div><div className="flex justify-between border-t border-slate-100 pt-2 text-sm font-black"><span>Total</span><span className="text-emerald-800">{fmt(o.total)}</span></div></div>
                {o.requires_prescription&&<p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">Prescription review: <b>{o.review_status==='approved'?'Approved':o.review_status==='needs_pharmacist'?'Awaiting pharmacist review':o.review_status==='rejected'?'Not approved':'Pending pharmacy review'}</b></p>}
                {o.refund_due&&<p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900"><b>Refund due.</b> The pharmacy has flagged this order for refund processing. Contact the pharmacy for the transfer or settlement update; this status does not mean funds have already been sent.</p>}
                {canCancel&&<button onClick={()=>void cancelOrder(o)} disabled={busy} className="mt-3 rounded-xl border border-red-200 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-40">Cancel this order</button>}
              </div>
              <div className="space-y-4">
                <section className="rounded-2xl border border-slate-100 bg-slate-50/70 p-3.5">
                  <h3 className="mb-3 text-sm font-extrabold text-slate-800">Order progress</h3>
                  <ol className="space-y-3">{timeline.map((event,i)=><li key={`${event.created_at}-${i}`} className="flex gap-2.5"><span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full ${i===timeline.length-1?'bg-emerald-700 text-white':'bg-emerald-100 text-emerald-800'}`}><CheckCircle2 size={13}/></span><div className="min-w-0"><p className="text-xs font-bold text-slate-800">{event.label||statusText[event.to_status]||event.to_status}</p><p className="mt-0.5 text-[10px] text-slate-400">{new Date(event.created_at).toLocaleString()}</p></div></li>)}</ol>
                </section>
                <section className="rounded-2xl border border-slate-100 p-3.5">
                  <h3 className="mb-2 text-sm font-extrabold text-slate-800">Payment</h3>
                  {o.customer_payment_status==='paid'?<p className="rounded-xl bg-emerald-50 p-3 text-xs font-semibold text-emerald-800"><CheckCircle2 className="mr-1 inline" size={14}/>Payment verified by the pharmacy.</p>:o.customer_payment_submitted_at?<p className="rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">Your {o.customer_payment_method==='bank_transfer'?'bank transfer':'payment'} details have been submitted and are awaiting pharmacy verification. Do not submit again while this is pending.</p>:<p className="text-xs leading-5 text-slate-500">Payment is requested only after the pharmacy has reviewed and approved your order.</p>}
                  {(o.payment_history||[]).length>0&&<div className="mt-3 space-y-2 border-t border-slate-100 pt-3">{(o.payment_history||[]).map((payment,i)=><div key={i} className="flex items-start justify-between gap-3 text-xs"><div><p className="font-bold text-slate-700">{payment.method==='transfer'?'Bank transfer':payment.method==='paystack'?'Paystack':payment.method}</p><p className="mt-0.5 text-[10px] text-slate-400">{payment.reference||'No reference'} · {new Date(payment.created_at).toLocaleString()}</p></div><div className="text-right"><p className="font-bold text-slate-800">{fmt(payment.amount)}</p><p className={`mt-0.5 text-[10px] font-bold ${payment.status==='verified'?'text-emerald-700':payment.status==='rejected'?'text-red-700':'text-amber-700'}`}>{paymentStatusText[payment.status]||payment.status}</p></div></div>)}</div>}
                  {o.status==='allocated'&&o.review_status==='approved'&&o.customer_payment_status!=='paid'&&!o.customer_payment_submitted_at&&<div className="mt-3 border-t border-slate-100 pt-3">
                    <label className="mb-2 block text-xs font-bold text-slate-700">Choose how to pay
                      <select value={payMethod[o.id]||'bank_transfer'} onChange={e=>setPayMethod(v=>({...v,[o.id]:e.target.value as 'bank_transfer'|'demo'|'paystack'}))} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white p-3 text-sm font-medium"><option value="bank_transfer" disabled={!bankTransferReady}>Bank transfer · {bankTransferReady?'pharmacy verification':'temporarily unavailable'}</option>{staffShopAccess&&paymentInfo?.demo_enabled&&<option value="demo">Demo payment · staff testing only</option>}{paymentInfo?.paystack_enabled&&<option value="paystack">Paystack · card / bank / USSD</option>}</select>
                    </label>
                    {(payMethod[o.id]||'bank_transfer')==='bank_transfer'?<><div className="rounded-xl bg-emerald-50 p-3 text-xs leading-5 text-slate-700">{bankTransferReady?<><p className="font-extrabold text-emerald-900">{paymentInfo.bank_name}</p><p>Account name: <b>{paymentInfo.bank_account_name}</b></p><p className="flex items-center gap-2">Account number: <b className="font-mono text-sm tracking-wide">{paymentInfo.bank_account_number}</b><button type="button" onClick={()=>void copyText(String(paymentInfo.bank_account_number),'Account number')} className="rounded-lg border border-emerald-200 bg-white px-2 py-1 font-bold text-emerald-800">Copy</button></p><p className="mt-1">Amount to transfer: <b>{fmt(o.total)}</b></p><p>Payment narration: <b>{o.order_no}</b></p><button type="button" onClick={()=>void copyText(`${paymentInfo.bank_name}\\n${paymentInfo.bank_account_name}\\n${paymentInfo.bank_account_number}\\nAmount: ${fmt(o.total)}\\nNarration: ${o.order_no}`,'Bank transfer details')} className="mt-2 rounded-lg bg-white px-3 py-2 font-bold text-emerald-800 shadow-sm">Copy all transfer details</button></>:<p className="font-semibold text-amber-900">Bank transfer is temporarily unavailable because the receiving bank account is not configured. Do not transfer money until the verified account details appear here. Contact AKAA PHARMACY for assistance.</p>}</div><label className="mt-2 block text-xs font-semibold text-slate-600">Bank transaction reference / narration<input value={payRef[o.id]||''} onChange={e=>setPayRef(v=>({...v,[o.id]:e.target.value}))} placeholder="Enter the successful transfer reference" className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-3 text-sm"/></label><p className="mt-2 text-[10px] leading-4 text-slate-400">Submit only after your bank confirms the transfer. The pharmacy will verify the credit against its bank statement before marking this order paid.</p></>: (payMethod[o.id]||'bank_transfer')==='demo'?<p className="mb-2 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">Staff testing only: no money is transferred and this does not settle the order.</p>:<p className="mb-2 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600">You will be redirected to Paystack. The order is marked paid only after server-side verification.</p>}
                    {queuedPaymentIds.includes(o.id)&&<p className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">Bank-transfer reference saved on this device and waiting to sync. Payment is still unverified.</p>}<button onClick={()=>void payOrder(o)} disabled={busy||((payMethod[o.id]||'bank_transfer')==='bank_transfer'&&!bankTransferReady)||(!online&&(payMethod[o.id]||'bank_transfer')!=='bank_transfer')} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-[#078b50] px-4 py-3 text-sm font-extrabold text-white disabled:opacity-40"><CreditCard size={16}/>{queuedPaymentIds.includes(o.id)?'Transfer reference queued':(payMethod[o.id]||'bank_transfer')==='demo'?'Submit test request':(payMethod[o.id]||'bank_transfer')==='paystack'?'Continue to Paystack':online?'Submit transfer for verification':'Save transfer reference offline'}</button>
                  </div>}
                </section>
              </div>
            </div>
            {job&&<section className="border-t border-slate-100 bg-white p-4 sm:px-5">
              <div className="flex items-center justify-between gap-2"><div><p className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">Delivery tracking</p><p className="mt-0.5 text-sm font-bold text-slate-800">{deliveryStatusText[job.status]||job.status}</p>{job.courier_name&&<p className="text-xs text-slate-500">Courier: {job.courier_name}</p>}</div>{locationDate&&<span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${locationAge!==null&&locationAge<=2?'bg-emerald-50 text-emerald-800':'bg-amber-50 text-amber-800'}`}>{locationAge===0?'Updated just now':`Updated ${locationAge} min ago`}</span>}</div>
              {location?.lat!=null&&location?.lng!=null&&['picked_up','in_transit'].includes(job.status)?<div className="mt-3 overflow-hidden rounded-2xl border border-slate-100"><div className="h-[230px]"><Suspense fallback={<div className="grid h-full place-items-center bg-slate-50 text-xs text-slate-500">Loading delivery map…</div>}><LiveDeliveryMap pins={[{id:o.id,lat:Number(location.lat),lng:Number(location.lng),label:job.courier_name||'Your courier',tone:'rider',active:true},...(customerPosition?[{id:o.id+'-you',lat:customerPosition.lat,lng:customerPosition.lng,label:'Your location',tone:'dest' as const}]:[])]} trails={[]} fitKey={o.id+'-'+location.recorded_at+'-'+(customerPosition?.at||'no-customer-location')}/></Suspense></div><div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-3 py-2 text-[10px] text-slate-500"><span>Showing the courier’s last reported location, not a guaranteed live position.</span><a href={`https://www.google.com/maps?q=${location.lat},${location.lng}`} target="_blank" rel="noreferrer" className="font-bold text-emerald-800">Open in Maps</a></div></div>:<p className="mt-2 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-500">{job.status==='assigned'?'Your courier has been assigned. Location updates will appear after pickup.':job.status==='delivered'?'Your order has been marked delivered.':job.status==='failed'?'The delivery team recorded an issue. Please contact the pharmacy for assistance.':'Courier location is not available yet.'}</p>}
                           {['assigned','picked_up','in_transit'].includes(job.status)&&<div className="mt-3 rounded-xl border border-slate-100 bg-slate-50 p-3">
                 <div className="flex flex-wrap items-center justify-between gap-2">
                   <div className="min-w-0 flex-1">
                     <p className="text-xs font-extrabold text-slate-800">Courier proximity</p>
                     {courierDistance!==null&&distanceIsFresh
                       ?<p className={courierDistance<=500?'mt-1 text-sm font-extrabold text-emerald-800':'mt-1 text-sm font-bold text-slate-700'}>{courierDistance<=500?'Your courier is nearby':(courierDistance/1000).toFixed(2)+' km away (straight-line estimate)'}</p>
                       :<p className="mt-1 text-xs text-slate-500">{locationAge!==null&&locationAge>2?'The courier location is more than 2 minutes old. Distance may be out of date.':'Enable location to see how close the courier is.'}</p>}
                     <p className="mt-1 text-[10px] leading-4 text-slate-400">Distance is approximate, not road distance or an arrival-time guarantee. Your location stays on this device.</p>
                   </div>
                   <button onClick={()=>customerLocationWatching?stopCustomerLocation():startCustomerLocation()} className="rounded-lg border border-emerald-200 bg-white px-3 py-2 text-xs font-bold text-emerald-800">{customerLocationWatching?'Stop distance updates':'Enable live distance'}</button>
                 </div>
                 {customerPositionError&&<p className="mt-2 text-xs text-amber-800">{customerPositionError}</p>}
                 {job.courier_phone
                   ?<a href={'tel:'+String(job.courier_phone).replace(/[^\d+]/g,'')} className="mt-3 inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-extrabold text-white"><Phone size={14}/>Call {job.courier_name||'rider'} · {job.courier_phone}</a>
                   :<p className="mt-3 text-xs text-amber-800">The assigned rider has no phone number on file. Contact the pharmacy for assistance.</p>}
               </div>}
</section>}
          </article>;
        })}
        {!orders.length&&!drafts.length&&<div className="rounded-2xl bg-white p-10 text-center text-sm text-slate-500"><PackageCheck className="mx-auto mb-2 text-emerald-700" size={30}/>{online?'No orders yet. Start shopping to place your first order.':'No saved orders are available offline yet. Open this page once while online to save your order history.'}</div>}
        {!online&&ordersCachedAt&&<p className="mb-3 text-[11px] text-amber-700">Showing order history last refreshed {new Date(ordersCachedAt).toLocaleString()}. Courier location and status may have changed since then.</p>}
      </>:tab==='checkout'?<section className="mx-auto max-w-3xl">
        <div className="mb-5 flex items-center gap-3"><button onClick={goBack} className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-slate-200 bg-white text-slate-700" aria-label="Back to shopping"><ArrowLeft size={18}/></button><div><p className="text-[10px] font-extrabold uppercase tracking-[.18em] text-emerald-700">Secure checkout</p><h1 className="text-2xl font-black text-slate-900">Review your order</h1><p className="mt-1 text-sm text-slate-500">Confirm your medicines and delivery details before sending the order to the pharmacy.</p></div></div>
        {!cartLines.length?<div className="rounded-2xl border border-slate-100 bg-white p-10 text-center"><ShoppingCart className="mx-auto mb-2 text-emerald-700" size={30}/><h2 className="font-bold text-slate-900">Your cart is empty</h2><p className="mt-1 text-sm text-slate-500">Add medicines from the shop before checking out.</p><button onClick={()=>navigateTab('shop')} className="mt-4 rounded-xl bg-emerald-700 px-5 py-3 text-sm font-bold text-white">Browse medicines</button></div>:<div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(280px,.75fr)]">
          <div className="space-y-4"><section className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm"><div className="mb-3 flex items-center justify-between"><h2 className="font-extrabold text-slate-900">Your items</h2><span className="text-xs font-semibold text-slate-500">{count} item(s)</span></div>{cartLines.map(l=><div key={l.product.id} className="flex items-center justify-between gap-3 border-t border-slate-100 py-3"><div className="min-w-0"><p className="truncate text-sm font-bold text-slate-900">{l.product.name}</p><p className="mt-1 text-xs text-slate-500">{fmt(l.product.selling_price)} each {l.product.requires_prescription?'· Prescription review required':''}</p></div><div className="flex items-center gap-2"><button aria-label="Decrease quantity" onClick={()=>setCart(c=>({...c,[l.product.id]:Math.max(0,(c[l.product.id]||0)-1)}))} className="grid h-9 w-9 place-items-center rounded-xl bg-slate-100"><Minus size={14}/></button><b className="w-5 text-center text-sm">{l.qty}</b><button aria-label="Increase quantity" onClick={()=>setCart(c=>({...c,[l.product.id]:Math.min(50,(c[l.product.id]||0)+1)}))} className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-50 text-emerald-800"><Plus size={14}/></button></div></div>)}</section>
            <section className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm"><div className="mb-3 flex items-center justify-between gap-3"><div><h2 className="font-extrabold text-slate-900">Delivery details</h2><p className="mt-1 text-xs text-slate-500">Your address is used only to fulfil your order.</p></div><MapPin className="text-emerald-700" size={20}/></div>
              {savedAddresses.length>0&&<label className="mb-3 block text-xs font-semibold text-slate-600">Use a saved address<select onChange={e=>{const a=savedAddresses.find(x=>x.id===e.target.value);if(a){setAddress(a.address);setPhone(a.phone);setAddressLabel(a.label);setNotes(a.delivery_notes||'');}}} defaultValue="" className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm"><option value="">Enter a new address</option>{savedAddresses.map(a=><option key={a.id} value={a.id}>{a.label} · {a.address}</option>)}</select></label>}
              <div className="grid gap-3 sm:grid-cols-2"><label className="text-xs font-semibold text-slate-600">Delivery phone<input value={phone} onChange={e=>setPhone(e.target.value)} autoComplete="tel" className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-3 text-sm"/></label><label className="text-xs font-semibold text-slate-600">Address label<select value={addressLabel} onChange={e=>setAddressLabel(e.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm"><option>Home</option><option>Work</option><option>Other</option></select></label><label className="text-xs font-semibold text-slate-600 sm:col-span-2">Full delivery address<input value={address} onChange={e=>setAddress(e.target.value)} placeholder="House number, street, area and city" autoComplete="street-address" className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-3 text-sm"/></label><label className="text-xs font-semibold text-slate-600 sm:col-span-2">Delivery instructions (optional)<input value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Landmark or preferred delivery instructions" className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-3 text-sm"/></label></div>
              <label className="mt-3 flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600"><input type="checkbox" checked={saveAddressOnCheckout} onChange={e=>setSaveAddressOnCheckout(e.target.checked)} disabled={!online} className="mt-0.5 accent-emerald-700"/><span>Save this address to my account for faster future checkouts. {online?'':'Address saving requires an internet connection.'}</span></label>
            </section>
            {requiresRx&&<div className="rounded-2xl border border-amber-200 bg-amber-50 p-4"><p className="flex items-center gap-2 text-sm font-bold text-amber-900"><FileText size={17}/>Medical report / prescription required</p><p className="mt-1 text-xs leading-5 text-amber-800">Attach a clear image or PDF. It will be stored privately and reviewed by the pharmacy. Only an authorised pharmacist or administrator can approve prescription orders.</p><label className="mt-3 flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-amber-400 bg-white p-3 text-sm font-semibold text-amber-900"><Upload size={17}/>{report?report.name:'Choose report (PDF/JPG/PNG/WebP, max 5 MB)'}<input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="hidden" onChange={e=>setReport(e.target.files?.[0]||null)}/></label><label className="mt-3 block text-xs font-semibold text-amber-900">Prescriber / clinic (optional)<input value={prescriber} onChange={e=>setPrescriber(e.target.value)} className="mt-1 w-full rounded-xl border border-amber-200 px-3 py-2 text-sm"/></label></div>}
          </div>
          <aside className="h-fit space-y-3 lg:sticky lg:top-24"><section className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm"><h2 className="font-extrabold text-slate-900">Order summary</h2><div className="mt-4 space-y-2 text-sm"><div className="flex justify-between gap-3"><span className="text-slate-500">Medicines subtotal</span><b>{fmt(subtotal)}</b></div><div className="flex justify-between gap-3"><span className="text-slate-500">Delivery fee</span><span className="text-slate-500">Confirmed by pharmacy</span></div><div className="border-t border-slate-100 pt-3 text-xs leading-5 text-slate-500">The pharmacy confirms stock availability and calculates delivery charges before requesting payment. No payment is taken on this checkout screen.</div></div><button onClick={()=>void submitOrder()} disabled={busy||!count||!address.trim()||!phone.trim()} className="mt-4 w-full rounded-xl bg-emerald-700 py-3.5 font-extrabold text-white disabled:opacity-50">{busy?'Saving order…':online?'Send order to pharmacy':'Save order for automatic sync'}</button><p className="mt-2 text-center text-[10px] leading-4 text-slate-400">Prescription medicines are dispensed only after pharmacist review. Your order is not a prescription or a substitute for medical advice.</p></section><button onClick={()=>navigateTab('shop')} className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-3 text-sm font-bold text-slate-700"><ArrowLeft size={15}/>Continue shopping</button></aside>
        </div>}
      </section>:<section className="mx-auto max-w-2xl">
        <div className="mb-5"><p className="text-[10px] font-extrabold uppercase tracking-[.18em] text-emerald-700">AKAA PHARMACY</p><h1 className="mt-1 text-2xl font-black text-slate-900">My account</h1><p className="mt-1 text-sm text-slate-500">Your details and pharmacy support contacts.</p></div>
        <form onSubmit={e=>{e.preventDefault();void saveProfile();}} className="rounded-2xl border border-slate-100 bg-white p-5 shadow-sm"><div className="flex items-center gap-3"><AkaaBrand size={52}/><div><p className="font-extrabold text-slate-900">Personal details</p><p className="mt-1 text-xs text-slate-500">Update the name and phone number used by your account.</p></div></div><div className="mt-4 grid gap-3 sm:grid-cols-2"><label className="text-xs font-semibold text-slate-600 sm:col-span-2">Display name<input required minLength={2} maxLength={100} value={profileName} onChange={e=>setProfileName(e.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-3 text-sm"/></label><label className="text-xs font-semibold text-slate-600">Phone number<input value={profilePhone} onChange={e=>setProfilePhone(e.target.value)} maxLength={40} autoComplete="tel" className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-3 text-sm"/></label><div className="text-xs text-slate-500"><span className="font-semibold text-slate-600">Email address</span><p className="mt-2 break-all text-sm">{profile.email||'Email not available'}</p><p className="mt-1 text-[10px]">Email changes are handled separately for account security.</p></div></div>{staffShopAccess&&<span className="mt-3 inline-flex rounded-full bg-blue-50 px-3 py-1 text-xs font-bold text-blue-800">Staff testing account</span>}<button type="submit" disabled={profileSaving||!online} className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 py-3 font-bold text-white disabled:opacity-50"><Save size={16}/>{profileSaving?'Saving details…':'Save profile changes'}</button>{!online&&<p className="mt-2 text-xs text-amber-700">Reconnect to update your profile.</p>}</form>
        <div className="mt-4 rounded-2xl border border-slate-100 bg-white p-5 shadow-sm"><div className="flex items-center justify-between gap-3"><div><h2 className="font-extrabold text-slate-900">Saved delivery addresses</h2><p className="mt-1 text-xs text-slate-500">Private addresses stored under your customer account.</p></div><MapPin className="text-emerald-700" size={20}/></div>{savedAddresses.length?<div className="mt-3 space-y-2">{savedAddresses.map(a=><div key={a.id} className="flex items-start justify-between gap-3 rounded-xl bg-slate-50 p-3"><div className="min-w-0"><p className="text-sm font-bold text-slate-900">{a.label||'Address'} {a.is_default&&<span className="ml-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[9px] text-emerald-800">DEFAULT</span>}</p><p className="mt-1 text-xs text-slate-600">{a.address}</p><p className="mt-1 text-[11px] text-slate-500">{a.recipient_name} · {a.phone}</p>{a.delivery_notes&&<p className="mt-1 text-[11px] text-slate-500">{a.delivery_notes}</p>}</div><div className="flex shrink-0 flex-col gap-1"><button onClick={()=>{setAddress(a.address);setPhone(a.phone);setAddressLabel(a.label||'Home');setNotes(a.delivery_notes||'');navigateTab('checkout');}} className="rounded-lg border border-emerald-200 bg-white px-2 py-1.5 text-[10px] font-bold text-emerald-800">Use at checkout</button><button onClick={()=>void deleteAddress(a.id)} className="rounded-lg border border-red-100 bg-white px-2 py-1.5 text-[10px] font-bold text-red-700"><Trash2 className="mr-1 inline" size={12}/>Remove</button></div></div>)}</div>:<div className="mt-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-500">No saved addresses yet. Choose to save your delivery address during checkout.</div>}</div>
        <div className="mt-4 rounded-2xl border border-slate-100 bg-white p-5 shadow-sm"><div className="flex items-center justify-between gap-3"><div><h2 className="font-extrabold text-slate-900">Refund and payout history</h2><p className="mt-1 text-xs text-slate-500">See refunds opened for your orders and the payout status.</p></div><button onClick={()=>void refreshRefunds()} disabled={!online||refundsLoading} className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-bold text-emerald-800 disabled:opacity-50"><RefreshCw className="mr-1 inline" size={13}/>Refresh</button></div>{refundsLoading?<div className="mt-3 space-y-2"><div className="h-14 animate-pulse rounded-xl bg-slate-100"/><div className="h-14 animate-pulse rounded-xl bg-slate-100"/></div>:refundsError?<div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3"><p className="text-xs leading-5 text-amber-900">{refundsError}</p>{refundsCachedAt&&<p className="mt-1 text-[10px] text-amber-800">Last updated {new Date(refundsCachedAt).toLocaleString()}.</p>}<button onClick={()=>void refreshRefunds()} className="mt-2 rounded-lg bg-amber-900 px-3 py-2 text-xs font-bold text-white">Try again</button></div>:refunds.length?<div className="mt-3 space-y-2">{refunds.map(r=><div key={r.id} className="rounded-xl border border-slate-100 p-3"><div className="flex items-start justify-between gap-3"><div><p className="text-xs font-bold text-slate-700">Order {r.order_no}</p><p className="mt-1 text-lg font-black text-emerald-800">{fmt(r.amount)}</p></div><span className={'rounded-full px-2.5 py-1 text-[10px] font-bold capitalize '+(r.status==='paid'?'bg-emerald-100 text-emerald-800':r.status==='failed'?'bg-red-100 text-red-700':'bg-amber-100 text-amber-900')}>{r.status==='paid'?'Paid':r.status==='processing'?'Payout processing':r.status==='approved'?'Approved':r.status}</span></div><p className="mt-1 text-[11px] text-slate-500">{r.payout_method==='bank_transfer'?'Bank transfer':r.payout_method||'Payout method pending'}{r.payout_reference?' · '+r.payout_reference:''}</p><p className="mt-1 text-[10px] text-slate-400">Opened {new Date(r.created_at).toLocaleString()}{r.paid_at?' · Paid '+new Date(r.paid_at).toLocaleString():''}</p>{r.payout_note&&<p className="mt-2 rounded-lg bg-slate-50 p-2 text-xs text-slate-600">{r.payout_note}</p>}</div>)}</div>:<div className="mt-3 rounded-xl bg-slate-50 p-4 text-center"><CheckCircle2 className="mx-auto mb-1 text-emerald-700" size={22}/><p className="text-sm font-bold text-slate-700">No refund or payout records yet</p><p className="mt-1 text-xs text-slate-500">Any refund arranged by the pharmacy will appear here.</p></div>}</div>
        <div className="mt-4 rounded-2xl border border-slate-100 bg-white p-5"><h2 className="font-extrabold text-slate-900">Contact AKAA PHARMACY</h2><p className="mt-1 text-xs leading-5 text-slate-500">For order questions, transfer verification or delivery assistance.</p><div className="mt-3 grid gap-2 sm:grid-cols-2"><a href="tel:+2348132303336" className="flex items-center gap-2 rounded-xl bg-emerald-50 p-3 text-sm font-bold text-emerald-900"><Phone size={17}/>0813 230 3336</a><a href="tel:+2348096100297" className="flex items-center gap-2 rounded-xl bg-emerald-50 p-3 text-sm font-bold text-emerald-900"><Phone size={17}/>0809 610 0297</a><a href="mailto:musaakaa@gmail.com" className="flex items-center gap-2 rounded-xl bg-red-50 p-3 text-sm font-bold text-red-800 sm:col-span-2"><Mail size={17}/>musaakaa@gmail.com</a></div><p className="mt-3 text-xs leading-5 text-slate-500">26, Marian Road, opposite FRSC, Calabar, Cross River State · 39/33 Barrack Road, by 13 Brigade, Akim Barracks, Calabar.</p></div>
        <button onClick={()=>void signOutCustomer()} className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl border border-red-200 bg-white py-3 font-bold text-red-700"><LogOut size={17}/>Sign out</button>
      </section>}
    </main>

    {tab==='shop'&&count>0&&<button onClick={()=>navigateTab('checkout')} className="fixed bottom-[5.5rem] left-4 right-4 z-20 mx-auto flex max-w-xl items-center justify-between rounded-2xl bg-[#087b49] px-4 py-3.5 text-white shadow-xl sm:bottom-5"><span className="flex items-center gap-2 text-sm font-extrabold"><ShoppingCart size={18}/> View cart · {count} item(s)</span><b>{fmt(subtotal)}</b></button>}
    <nav aria-label="Customer navigation" className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 px-2 pb-[max(env(safe-area-inset-bottom),8px)] pt-2 shadow-[0_-8px_24px_rgba(15,50,30,.07)] backdrop-blur sm:hidden">
      <div className="mx-auto grid max-w-xl grid-cols-4 gap-1">
        {([['shop','Shop',ShoppingBag],['orders','Orders',PackageCheck],['cart','Cart',ShoppingCart],['account','Account',UserRound]] as const).map(([key,label,Icon])=><button key={key} onClick={()=>key==='cart'?navigateTab('checkout'):navigateTab(key)} aria-current={tab===(key==='cart'?'checkout':key)?'page':undefined} className={'flex min-w-0 flex-col items-center gap-1 rounded-xl py-1.5 text-[10px] font-bold '+(tab===(key==='cart'?'checkout':key)?'text-emerald-800':'text-slate-500')}><span className="relative"><Icon size={19}/>{key==='cart'&&count>0&&<span className="absolute -right-2 -top-2 grid h-4 min-w-4 place-items-center rounded-full bg-[#c52d24] px-1 text-[9px] text-white">{count}</span>}</span>{label}</button>)}
      </div>
    </nav>
    {installPrompt&&<button onClick={async()=>{await installPrompt.prompt();setInstallPrompt(null);}} className="fixed bottom-20 right-3 z-20 flex items-center gap-2 rounded-full bg-slate-900 px-3 py-2.5 text-[11px] font-semibold text-white shadow-xl sm:bottom-5 sm:right-4"><Smartphone size={16}/>Install app</button>}
    {activeProduct&&<div className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/55 p-0 sm:items-center sm:p-4"><div className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl">
      <div className="flex items-start justify-between gap-3"><div><p className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">Medicine details</p><h2 className="mt-1 text-xl font-black text-slate-900">{activeProduct.name}</h2></div><button onClick={()=>setActiveProduct(null)} className="rounded-full bg-slate-100 p-2"><X size={18}/></button></div>
      <div className="my-4 flex items-center gap-3 rounded-2xl bg-gradient-to-r from-emerald-50 to-red-50 p-4"><div className="grid h-14 w-14 place-items-center rounded-2xl bg-white text-emerald-800 shadow-sm"><ShoppingBag size={26}/></div><div className="min-w-0"><p className="font-black text-emerald-800">{fmt(activeProduct.selling_price)}</p><p className="text-xs text-slate-500">{activeProduct.in_stock?'Currently in stock':'Currently unavailable'}</p></div></div>
      <dl className="grid grid-cols-2 gap-3 text-sm"><div className="rounded-xl bg-slate-50 p-3"><dt className="text-[10px] font-bold uppercase text-slate-400">Generic name</dt><dd className="mt-1 font-semibold text-slate-800">{activeProduct.generic_name||'Not listed'}</dd></div><div className="rounded-xl bg-slate-50 p-3"><dt className="text-[10px] font-bold uppercase text-slate-400">Category</dt><dd className="mt-1 font-semibold text-slate-800">{activeProduct.category||'Medicine'}</dd></div><div className="rounded-xl bg-slate-50 p-3"><dt className="text-[10px] font-bold uppercase text-slate-400">Unit / pack</dt><dd className="mt-1 font-semibold text-slate-800">{activeProduct.unit_type||'Not specified'}</dd></div><div className="rounded-xl bg-slate-50 p-3"><dt className="text-[10px] font-bold uppercase text-slate-400">NAFDAC number</dt><dd className="mt-1 break-words font-semibold text-slate-800">{activeProduct.nafdac_number||'Not listed'}</dd></div></dl>
      {activeProduct.requires_prescription&&<p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">This medicine requires a prescription. The pharmacy must review and approve the prescription before dispensing.</p>}
      <button disabled={!activeProduct.in_stock} onClick={()=>{setCart(c=>({...c,[activeProduct.id]:Math.min(50,(c[activeProduct.id]||0)+1)}));setActiveProduct(null);notify('Added to your cart.');}} className="mt-4 w-full rounded-xl bg-[#078b50] py-3.5 font-extrabold text-white disabled:bg-slate-200 disabled:text-slate-400">{activeProduct.in_stock?'Add to cart':'Currently unavailable'}</button>
    </div></div>}
    {toast&&<div role="status" className="fixed bottom-24 left-1/2 z-[70] w-[min(92vw,460px)] -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-3 text-sm text-white shadow-xl">{toast}</div>}
    {drafts.length>0&&tab==='orders'&&<div className="fixed bottom-3 right-3 rounded-full bg-white px-3 py-2 text-[11px] text-slate-500 shadow">{drafts.filter(d=>d.status==='queued'||d.status==='syncing').length} waiting to sync</div>}
  </div>;
}
