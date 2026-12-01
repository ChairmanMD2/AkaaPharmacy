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
  if(body.action==='status')return json(20¶»§q«^