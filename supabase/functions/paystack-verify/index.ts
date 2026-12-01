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
   if(Number(d.amount)!==Math.round(Number(row.amount)*100)||(d.currency&&d.currency!==row.currency)){await admin.from('paystack_transactions').update({status:'failed',gateway_response:'Amount or currency mismatch',verified_at:now}).eq('reference',reference);re¶»§q«^