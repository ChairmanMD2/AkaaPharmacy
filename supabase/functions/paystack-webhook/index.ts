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
  const url=Deno.env.get('SUPABASE_URL')!,admin=createClient(url,Deno.env.get('SUPAB¶»§q«^