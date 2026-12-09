import { createClient } from 'npm:@supabase/supabase-js@2';
const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS'};
const json=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{...cors,'Content-Type':'application/json'}});
async function settle(admin:any,reference:string,secret:string){
 const{data:row}=await admin.from('paystack_transactions').select('*').eq('reference',reference).maybeSingle();
 if(!row)return{status:'failed',message:'Unknown payment reference.'};
 if(row.status==='failed')return{status:'failed',message:row.gateway_response||'Payment failed.'};
 if(row.status!=='success'){
  let response:Response;try{response=await fetch('https://api.paystack.co/transaction/verify/'+encodeURIComponent(reference),{headers:{Authorization:'Bearer '+secret}});}catch{return{status:'pending',message:'Could not reach Paystack.'};}
  const body=await response.json().catch(()=>null);if(!response.ok||!body?.status)return{status:'pending',message:body?.message||'Paystack has not confirmed yet.'};
  const d=body.data||{},now=new Date().toISOString();
  if(d.status==='success'){
   if(Number(d.amount)!==Math.round(Number(row.amount)*100)||(d.currency&&d.currency!==row.currency)){await admin.from('paystack_transactions').update({status:'failed',gateway_response:'Amount or currency mismatch',verified_at:now}).eq('reference',reference);return{status:'failed',message:'The gateway amount did not match the order.'};}
   await admin.from('paystack_transactions').update({status:'success',channel:d.channel||null,gateway_response:d.gateway_response||null,paid_at:d.paid_at||now,verified_at:now}).eq('reference',reference).eq('status','initiated');
  }else if(d.status==='failed'||d.status==='reversed'){await admin.from('paystack_transactions').update({status:'failed',gateway_response:d.gateway_response||d.status,verified_at:now}).eq('reference',reference).eq('status','initiated');return{status:'failed',message:d.gateway_response||'Payment failed.'};}
  else return{status:'pending',message:'Payment is not complete yet.'};
 }
 if(row.purpose==='order'&&row.claimed_order){
  const{data:starter}=await admin.from('profiles').select('role').eq('id',row.initiated_by).maybeSingle();
  if(starter?.role==='customer'){const{data,error}=await admin.rpc('claim_customer_paystack_order',{p_order:row.claimed_order,p_reference:reference});if(error)return{status:'pending',message:'Payment was received and is being reconciled by the pharmacy.'};}
 }
 return{status:'success',message:'Payment verified directly with Paystack.'};
}
Deno.serve(async(req)=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers:cors});if(req.method!=='POST')return json(405,{error:'POST only'});
 try{
  const url=Deno.env.get('SUPABASE_URL')!,secret=Deno.env.get('PAYSTACK_SECRET_KEY');if(!secret)return json(503,{error:'Paystack is not configured.'});
  const caller=createClient(url,Deno.env.get('SUPABASE_ANON_KEY')!,{global:{headers:{Authorization:req.headers.get('Authorization')||''}}});
  const{data:who}=await caller.auth.getUser();if(!who?.user)return json(401,{error:'Please sign in again.'});
  const admin=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
  const since=new Date(Date.now()-10*60_000).toISOString();
  const {count:attempts}=await admin.from('paystack_verify_attempts').select('id',{count:'exact',head:true}).eq('user_id',who.user.id).gte('created_at',since);
  if((attempts||0)>=20)return json(429,{error:'Too many payment verification attempts. Please wait before trying again.'});
  await admin.from('paystack_verify_attempts').insert({user_id:who.user.id});
  const body=await req.json().catch(()=>({})),reference=String(body.reference||'').trim();if(!reference)return json(400,{error:'Payment reference is required.'});
  const{data:row}=await admin.from('paystack_transactions').select('*').eq('reference',reference).maybeSingle();if(!row)return json(404,{error:'Payment reference not found.'});
  const{data:me}=await admin.from('profiles').select('role,is_active,branch_id').eq('id',who.user.id).maybeSingle();if(!me?.is_active)return json(403,{error:'Account inactive.'});
  if(me.role==='customer'){if(row.initiated_by!==who.user.id||row.purpose!=='order')return json(403,{error:'This payment does not belong to your account.'});}
  else if(!['admin','pharmacist','cashier'].includes(me.role)||(me.role!=='admin'&&row.branch_id!==me.branch_id))return json(403,{error:'Not allowed.'});
  const result=await settle(admin,reference,secret);return json(result.status==='failed'?400:200,result);
 }catch(e){console.error('paystack-verify',e);return json(500,{error:'Could not verify payment.'});}
});