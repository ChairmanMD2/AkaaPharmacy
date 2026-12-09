import { useEffect, useState } from 'react';
import { ArrowRight, MapPin, Phone, ShieldCheck, ShoppingBag, Smartphone, Truck } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { AkaaBrand } from '../shop/Brand';
import { fmt } from '../shop/format';
import { PHARMACY } from '../shop/contact';

type Site = {
  business: { name: string; address: string; phone: string };
  ads: { id: string; title: string; body: string | null; image_path: string | null; link_url: string | null }[];
  featured: { id: string; name: string; generic_name: string | null; category: string | null; price: number; headline: string | null; requires_prescription: boolean }[];
  categories: string[];
};
const CACHE = 'akaa_public_site';
const img = (path: string | null) => (path ? supabase.storage.from('site-media').getPublicUrl(path).data.publicUrl : '');

/** The public home page of the site: who we are, what we sell, current adverts, and the way into the shop. */
export default function Landing() {
  const [site, setSite] = useState<Site | null>(() => { try { const c = JSON.parse(localStorage.getItem(CACHE) || 'null'); return c && c.business ? c : null; } catch { return null; } });
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    document.title = 'AKAA PHARMACY | Quality medicines, delivered';
    let alive = true;
    void supabase.rpc('public_site').then(({ data, error }) => {
      if (!alive) return;
      if (!error && data && typeof data === 'object' && (data as any).business) { setSite(data as Site); try { localStorage.setItem(CACHE, JSON.stringify(data)); } catch { /* ignore */ } }
      setLoaded(true);
    });
    return () => { alive = false; };
  }, []);

  const name = site?.business.name || 'AKAA PHARMACY';
  const phones = site?.business.phone ? [{ label: site.business.phone, href: 'tel:' + site.business.phone.replace(/[^\d+]/g, '') }] : PHARMACY.phones;
  const address = site?.business.address || PHARMACY.addresses[0];
  const ads = site?.ads ?? [];
  const featured = site?.featured ?? [];

  return (
    <div className="min-h-screen bg-[#f6f9f7] text-slate-800">
      <header className="sticky top-0 z-30 border-b border-emerald-100 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <AkaaBrand size={40} />
          <nav className="flex items-center gap-2 text-sm font-semibold">
            <a href="#products" className="hidden rounded-full px-3 py-2 text-slate-600 hover:bg-slate-100 sm:block">Products</a>
            <a href="#contact" className="hidden rounded-full px-3 py-2 text-slate-600 hover:bg-slate-100 sm:block">Contact</a>
            <a href="/shop" className="rounded-full bg-[#078b50] px-4 py-2 text-white shadow-sm hover:bg-emerald-800">Open the shop</a>
          </nav>
        </div>
      </header>

      <section className="relative overflow-hidden bg-gradient-to-br from-[#087b49] via-[#078b50] to-[#0b6548] text-white">
        <div className="pointer-events-none absolute -right-16 -top-16 h-72 w-72 rounded-full border-[28px] border-white/10" />
        <div className="mx-auto grid max-w-6xl gap-8 px-4 py-12 sm:py-16 md:grid-cols-[1.2fr_.8fr] md:items-center">
          <div>
            <p className="inline-flex rounded-full border border-white/25 bg-white/10 px-3 py-1 text-[11px] font-extrabold uppercase tracking-[.16em]">AKAA-FIRST ENTERPRISE LTD</p>
            <h1 className="mt-4 text-3xl font-black leading-tight sm:text-5xl">Quality medicines. <span className="text-[#ffe2df]">Care you can trust.</span></h1>
            <p className="mt-3 max-w-xl text-base leading-7 text-emerald-50">Order from {name}, pay safely, and follow your delivery from your phone. A pharmacist checks every prescription before it is dispensed.</p>
            <div className="mt-6 flex flex-wrap gap-3">
              <a href="/shop" className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-3 font-extrabold text-emerald-900 shadow hover:bg-emerald-50"><ShoppingBag size={18} />Shop medicines<ArrowRight size={16} /></a>
              <a href="/shop" className="inline-flex items-center gap-2 rounded-xl border border-white/40 px-5 py-3 font-bold text-white hover:bg-white/10"><Smartphone size={18} />Install the app</a>
            </div>
          </div>
          <ul className="grid gap-3 text-sm">
            {[[ShieldCheck, 'Pharmacist-checked', 'Prescription medicines are approved by a pharmacist.'], [Truck, 'Delivery or pickup', 'Get it brought to you, or collect with your code.'], [Smartphone, 'Works on your phone', 'Install it like an app. Browse even when your signal is weak.']].map(([Icon, t, d]: any) => (
              <li key={t} className="flex gap-3 rounded-2xl border border-white/15 bg-white/10 p-4"><Icon size={22} className="mt-0.5 shrink-0" /><span><b className="block">{t}</b><span className="text-emerald-50">{d}</span></span></li>
            ))}
          </ul>
        </div>
      </section>

      {ads.length > 0 && (
        <section className="mx-auto max-w-6xl px-4 pt-8" aria-label="Offers and announcements">
          <div className="grid gap-4 md:grid-cols-2">
            {ads.map((a) => {
              const inner = (
                <article className="group flex h-full overflow-hidden rounded-3xl border border-slate-100 bg-white shadow-[0_6px_22px_rgba(15,50,30,.06)] transition hover:shadow-lg">
                  {a.image_path && <img src={img(a.image_path)} alt="" loading="lazy" className="h-full w-32 shrink-0 object-cover sm:w-44" />}
                  <div className="flex min-w-0 flex-1 flex-col justify-center p-4 sm:p-5"><h2 className="text-lg font-black text-slate-900">{a.title}</h2>{a.body && <p className="mt-1 text-sm leading-6 text-slate-600">{a.body}</p>}{a.link_url && <span className="mt-2 inline-flex items-center gap-1 text-sm font-bold text-emerald-800">Find out more<ArrowRight size={14} /></span>}</div>
                </article>
              );
              return a.link_url ? <a key={a.id} href={a.link_url} className="block">{inner}</a> : <div key={a.id}>{inner}</div>;
            })}
          </div>
        </section>
      )}

      <section id="products" className="mx-auto max-w-6xl px-4 py-10">
        <div className="mb-4 flex items-end justify-between gap-3"><div><p className="text-[11px] font-extrabold uppercase tracking-[.18em] text-emerald-700">What we stock</p><h2 className="text-2xl font-black text-slate-900">Featured products</h2></div><a href="/shop" className="text-sm font-bold text-emerald-800">See everything in the shop →</a></div>
        {!loaded && !site ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-busy="true">{Array.from({ length: 4 }, (_, i) => <div key={i} className="h-36 animate-pulse rounded-2xl bg-slate-100" />)}</div>
          : featured.length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {featured.map((p) => (
              <a key={p.id} href="/shop" className="flex flex-col rounded-2xl border border-slate-100 bg-white p-4 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">{p.category || 'Medicine'}{p.requires_prescription ? ' · Rx' : ''}</span>
                <b className="mt-1 line-clamp-2 text-sm text-slate-900">{p.name}</b>
                <span className="mt-0.5 line-clamp-1 text-xs text-slate-500">{p.headline || p.generic_name || ''}</span>
                <span className="mt-auto pt-3 text-base font-black text-emerald-800">{fmt(p.price)}</span>
              </a>
            ))}
          </div>
          : <p className="rounded-2xl border border-slate-100 bg-white p-8 text-center text-sm text-slate-500">Our full range is in the shop. Sign in to browse and order.</p>}
        {!!site?.categories.length && <div className="mt-5 flex flex-wrap gap-2" aria-label="Categories">{site.categories.map((c) => <a key={c} href="/shop" className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-emerald-300">{c}</a>)}</div>}
      </section>

      <section id="contact" className="border-t border-slate-200 bg-white">
        <div className="mx-auto grid max-w-6xl gap-6 px-4 py-10 md:grid-cols-2">
          <div><h2 className="text-xl font-black text-slate-900">Visit or call us</h2><p className="mt-2 flex items-start gap-2 text-sm leading-6 text-slate-600"><MapPin size={17} className="mt-1 shrink-0 text-emerald-700" />{address}</p>
            <div className="mt-3 flex flex-wrap gap-2">{phones.map((p) => <a key={p.href} href={p.href} className="inline-flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-2.5 text-sm font-bold text-emerald-900"><Phone size={16} />{p.label}</a>)}</div></div>
          <div className="rounded-2xl bg-slate-50 p-5 text-sm leading-6 text-slate-600"><b className="text-slate-900">Ordering online</b><p className="mt-1">Create or request your account, add what you need, and pay by card, bank or transfer. Prescription medicines need a clear photo of your prescription.</p><a href="/shop" className="mt-3 inline-flex items-center gap-2 rounded-xl bg-[#078b50] px-4 py-2.5 font-bold text-white">Go to the shop<ArrowRight size={15} /></a></div>
        </div>
        <div className="border-t border-slate-100 py-4 text-center text-xs text-slate-400">© {new Date().getFullYear()} {name} · <a href="/login" className="underline">Staff sign in</a></div>
      </section>
    </div>
  );
}
