import { createClient } from 'npm:@supabase/supabase-js@2';
const json=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
async function hmac(secret:string,text:string){const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-512'},false,['sign']);const sig=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(text));return [...new Uint8Array(sig)].map(x=>x.toString(16).padStart(2,'0')).join('');}
function equal(a:string,b:string){if(a.length!==b.length)return false;let n=0;for(let i=0;i<a.length;i++)n|=a.charCodeAt(i)^b.charCodeAt(i);return n===0;}
Deno.serve(async(req)=>{
 if(req.method!=='POST')return json(405,{error:'POST only'});
 try{
  const secret=Deno.env.get('PAYSTACK_SECRET_KEY');if(!secret)return json(503,{error:'Paystack is not configured.'});
  const raw=await req.text(),signature=req.headers.get('x-paystack-signature')||'';if(!signature)return json(401,{error:'Missing webhook signature.'});
  const expected=await hmac(secret,raw);if(!equal(signature.toLowerCase(),expected.toLowerCase()))return json(401,{error:'Invalid webhook signature.'});
  const event=JSON.parse(raw);if(event.event!=='charge.success')return json(200,{received:true,ignored:true});
  const reference=String(event.data?.reference||'');if(!reference)return json(400,{error:'Missing reference.'});
  const url=Deno.env.get('SUPABASE_URL')!,admin=createClient(url,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
  const{data:row}=await admin.from('paystack_transactions').select('*').eq('reference',reference).maybeSingle();if(!row)return json(404,{error:'Unknown reference.'});
  if(row.status!=='success'){
   const response=await fetch('https://api.paystack.co/transaction/verify/'+encodeURIComponent(reference),{headers:{Authorization:'Bearer '+secret}});
   const body=await response.json().catch(()=>null);if(!response.ok||!body?.status)return json(202,{received:true,verification:'pending'});
   const d=body.data||{};if(d.status!=='success')return json(200,{received:true,paid:false});
   if(Number(d.amount)!==Math.round(Number(row.amount)*100)||(d.currency&&d.currency!==row.currency)){await admin.from('paystack_transactions').update({status:'failed',gateway_response:'Amount or currency mismatch',verified_at:new Date().toISOString()}).eq('reference',reference);return json(400,{error:'Amount or currency mismatch.'});}
   await admin.from('paystack_transactions').update({status:'success',channel:d.channel||null,gateway_response:d.gateway_response||null,paid_at:d.paid_at||new Date().toISOString(),verified_at:new Date().toISOString()}).eq('reference',reference).eq('status','initiated');
  }
  if(row.purpose==='order'&&row.claimed_order){const{data:starter}=await admin.from('profiles').select('role').eq('id',row.initiated_by).maybeSingle();if(starter?.role==='customer'){const{error}=await admin.rpc('claim_customer_paystack_order',{p_order:row.claimed_order,p_reference:reference});if(error)return json(202,{received:true,verification:'payment received; order reconciliation pending'});}}
  return json(200,{received:true,paid:true});
 }catch(e){console.error('paystack-webhook',e);return json(500,{error:'Webhook processing failed.'});}
});