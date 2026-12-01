import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, Cloud, CloudOff, CreditCard, FileText, LogOut, MapPin, Minus, PackageCheck, Plus, Search, ShieldCheck, ShoppingBag, ShoppingCart, Smartphone, Truck, Upload, X } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useOnline } from '../lib/hooks';
import { db, type CustomerDraft } from '../lib/db';
import { supabase, errMsg, isNetworkError } from '../lib/supabase';
import { Logo } from '../components/Layout';

type Product = { id:string; name:string; generic_name:string|null; category:string|null; unit_type:string; selling_price:number; requires_prescription:boolean; available:number };
type Order = { id:string; order_no:string; subtotal:number; delivery_fee:number; total:number; status:string; review_status:string|null; customer_payment_status:string; customer_payment_method?:string|null; customer_payment_reference?:string|null; customer_payment_submitted_at?:string|null; requires_prescription:boolean; created_at:string; order_items?:any[]; delivery_jobs?:any[] };
const fmt = (n:number) => new Intl.NumberFormat('en-NG',{style:'currency',currency:'NGN',maximumFractionDigits:2}).format(Number(n)||0);
const statusText:Record<string,string> = { placed:'Received by pharmacy',payment_confirmed:'Payment confirmed',pharmacist_approved:'Prescription approved',allocated:'Stock reserved',packed:'Being prepared',dispatched:'Out for delivery',delivered:'Delivered',failed_de¶»§q«^