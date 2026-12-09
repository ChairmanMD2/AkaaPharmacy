import { createClient } from 'npm:@supabase/supabase-js@2';
const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS'};
const json=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{...cors,'Content-Type':'application/json'}});
const ref=()=>{const b=crypto.getRandomValues(new Uint8Array(18));return 'AKP'+[...b].map(x=>x.toString(16).padStart(2,'0')).join('');};
Deno.serve(async(req)=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers:cors});if(req.method!=='POST')return json(405,{error:'POST only'});
 try{
  const url=Deno.env.get('SUPABASE_URL')!,anon=Deno.env.get('SUPABASE_ANON_KEY')!,service=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,secret=Deno.env.get('PAYSTACK_SECRET_KEY');
  const caller=createClient(url,anon,{global:{headers:{Authorization:req.headers.get('Authorization')||''}}});
  const{data:who}=await caller.auth.getUser();if(!who?.user)return json(401,{error:'Please sign in again.'});
  const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const{data:me}=await admin.from('profiles').select('id,role,is_active,branch_id').eq('id',who.user.id).maybeSingle();
  if(!me?.is_active||!['customer','admin','pharmacist','cashier'].includes(me.role))return json(403,{error:'Not allowed.'});
  const body=await req.json().catch(()=>({}));
  if(body.action==='status')return json(200,{configured:Boolean(secret)});
  if(!secret)return json(503,{error:'Paystack is not configured on the server.'});
  const{data:setting}=await admin.from('app_settings').select('value').eq('key','paystack_enabled').maybeSingle();
  if(setting?.value!==true&&setting?.value!=='true')return json(503,{error:'Online payments are currently disabled by the pharmacy.'});
  const purpose=body.purpose==='order'?'order':'pos';
  if(me.role==='customer'&&purpose!=='order')return json(403,{error:'Customer payments must be linked to a pharmacy order.'});
  let amount=Number(body.amount),orderId:string|null=null,branchId:string|null=me.branch_id;
  if(purpose==='order'){
   const{data:o}=await admin.from('orders').select('id,branch_id,total,status,review_status,customer_payment_status,created_by,channel').eq('id',String(body.order_id||'')).maybeSingle();
   if(!o)return json(404,{error:'Order not found.'});
   if(me.role==='customer'){
    if(o.created_by!==me.id||o.channel!=='online')return json(403,{error:'You can only pay for your own customer order.'});
    if(o.status!=='allocated'||o.review_status!=='approved'||o.customer_payment_status==='paid')return json(409,{error:'The pharmacy has not approved and reserved this order for payment yet.'});
    amount=Number(o.total);branchId=o.branch_id;
   }else if(o.branch_id!==me.branch_id&&me.role!=='admin')return json(403,{error:'This order belongs to another branch.'});
   else amount=Number(o.total);
   orderId=o.id;
  }else if(!['admin','pharmacist','cashier'].includes(me.role))return json(403,{error:'Not allowed.'});
  if(!Number.isFinite(amount)||amount<100)return json(400,{error:'Paystack requires a payment of at least NGN 100.'});
  if(amount>20000000)return json(400,{error:'Amount exceeds the single-payment limit.'});
  const since=new Date(Date.now()-10*60_000).toISOString();
  const{count}=await admin.from('paystack_transactions').select('reference',{count:'exact',head:true}).eq('initiated_by',me.id).gte('created_at',since);
  if((count||0)>=(me.role==='customer'?5:15))return json(429,{error:'Too many payment attempts. Please wait before trying again.'});
  if(me.role==='customer'&&orderId){
   const expired=new Date(Date.now()-15*60_000).toISOString();
   await admin.from('paystack_transactions').update({status:'failed',gateway_response:'Checkout session expired'}).eq('claimed_order',orderId).eq('status','initiated').lt('created_at',expired);
   const{data:active}=await admin.from('paystack_transactions').select('reference').eq('claimed_order',orderId).eq('status','initiated').limit(1);
   if(active?.length)return json(409,{error:'A payment session is already active. Return to it or wait 15 minutes before retrying.'});
  }
  const email=who.user.email||String(body.email||'');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return json(400,{error:'A valid account email is required.'});
  let callback_url:string|undefined;
  try{const cb=new URL(String(body.callback_url||''));if(cb.origin===req.headers.get('origin'))callback_url=cb.toString();}catch{}
  const reference=ref();
  const{error:insertError}=await admin.from('paystack_transactions').insert({reference,branch_id:branchId,purpose,amount,currency:'NGN',customer_email:email,status:'initiated',claimed_order:me.role==='customer'?orderId:null,initiated_by:me.id});
  if(insertError)return json(500,{error:'Could not prepare a secure payment reference.'});
  const response=await fetch('https://api.paystack.co/transaction/initialize',{method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify({email,amount:Math.round(amount*100),currency:'NGN',reference,callback_url,metadata:{purpose,order_id:orderId,branch_id:branchId,customer_user_id:me.role==='customer'?me.id:null}})});
  const result=await response.json().catch(()=>null);
  if(!response.ok||!result?.status||!result?.data?.authorization_url){await admin.from('paystack_transactions').update({status:'failed',gateway_response:result?.message||'Initialization failed'}).eq('reference',reference);return json(502,{error:result?.message||'Paystack could not start the payment.'});}
  return json(200,{authorization_url:result.data.authorization_url,reference,amount,currency:'NGN'});
 }catch(e){console.error('paystack-init',e);return json(500,{error:'Could not initialize payment.'});}
});