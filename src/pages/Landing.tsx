import { useEffect, useState } from 'react';
import { ArrowRight, BadgeCheck, ChevronDown, ClipboardList, CreditCard, Mail, MapPin, PackageCheck, Phone, ShieldCheck, ShoppingBag, Smartphone, Truck } from 'lucide-react';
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
    // /home repeats the front page, so keep it out of search results (the front page at / is the one to find)
    let robots: HTMLMetaElement | null = null;
    if (window.location.pathname.startsWith('/home')) { robots = document.createElement('meta'); robots.name = 'robots'; robots.content = 'noindex'; document.head.appendChild(robots); }
    let alive = true;
    void supabase.rpc('public_site').then(({ data, error }) => {
      if (!alive) return;
      if (!error && data && typeof data === 'object' && (data as any).business) { setSite(data as Site); try { localStorage.setItem(CACHE, JSON.stringify(data)); } catch { /* ignore */ } }
      setLoaded(true);
    });
    return () => { alive = false; robots?.remove(); };
  }, []);

  const name = site?.business.name || 'AKAA PHARMACY';
  const phones = site?.business.phone ? [{ label: site.business.phone, href: 'tel:' + site.business.phone.replace(/[^\d+]/g, '') }] : PHARMACY.phones;
  const address = site?.business.address || PHARMACY.addresses[0];
  const ads = site?.ads ?? [];
  const featured = site?.featured ?? [];
  const emails = PHARMACY.email;

  const STEPS = [
    [ShoppingBag, 'Choose your medicines', 'Browse the shop and add what you need to your cart. Prescription medicines ask for a clear photo of the prescription.'],
    [CreditCard, 'Pay your way', 'Pay online with a card or bank through Paystack, or send a bank transfer and the pharmacy confirms it.'],
    [BadgeCheck, 'A pharmacist checks', 'Every prescription is reviewed and approved by a pharmacist before anything is dispensed.'],
    [Truck, 'Delivered or collected', 'Have it brought to your address and follow the rider, or collect it with your pickup code.'],
  ] as const;
  const FAQ: [string, string][] = [
    ['Do I need an account to order?', 'Yes. Tap "Open the shop" to sign in. If you do not have an account yet, you can ask for one on the sign-in page and the pharmacy will set it up for you.'],
    ['How can I pay?', 'You can pay online with a card or bank through Paystack, or choose bank transfer and send your payment reference. The pharmacy confirms transfers before preparing your order.'],
    ['Can I buy prescription medicines online?', 'Yes, with a clear photo of the prescription. A pharmacist reviews it first, and the order only moves on once it is approved.'],
    ['Can someone else collect my order?', 'Yes. After you pay, the app shows a pickup code. Share it with the person you trust and they can collect it with that code.'],
    ['How do I know where my delivery is?', 'When the rider picks up your order, the app shows their last reported position. A delivery code confirms the handover to you.'],
  ];
  const nav = [['#about', 'About'], ['#how', 'How it works'], ['#products', 'Products'], ['#faq', 'Questions'], ['#contact', 'Contact']] as const;

  return (
    <div className="min-h-screen bg-white text-slate-800">
      <div className="hidden bg-[#0b6548] text-xs text-emerald-50 sm:block">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-1.5">
          <span className="flex items-center gap-1.5"><MapPin size={13} />{address}</span>
          <span className="flex items-center gap-4">{phones.map((p) => <a key={p.href} href={p.href} className="flex items-center gap-1.5 hover:underline"><Phone size={13} />{p.label}</a>)}</span>
        </div>
      </div>
      <header className="sticky top-0 z-30 border-b border-slate-100 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <a href={window.location.pathname.startsWith('/home') ? '/home' : '/'} aria-label={name + ' home'}><AkaaBrand size={40} /></a>
          <nav aria-label="Site" className="flex items-center gap-1 text-sm font-semibold">
            {nav.map(([h, l]) => <a key={h} href={h} className="hidden rounded-full px-3 py-2 text-slate-600 hover:bg-slate-100 lg:block">{l}</a>)}
            <a href="/shop" className="rounded-full bg-[#078b50] px-4 py-2 text-white shadow-sm hover:bg-emerald-800">Order online</a>
          </nav>
        </div>
      </header>

      <main>
        <section className="relative overflow-hidden bg-gradient-to-br from-[#087b49] via-[#078b50] to-[#0b6548] text-white">
          <div className="pointer-events-none absolute -right-16 -top-16 h-72 w-72 rounded-full border-[28px] border-white/10" />
          <div className="mx-auto grid max-w-6xl gap-8 px-4 py-14 sm:py-20 md:grid-cols-[1.2fr_.8fr] md:items-center">
            <div>
              <p className="inline-flex rounded-full border border-white/25 bg-white/10 px-3 py-1 text-[11px] font-extrabold uppercase tracking-[.16em]">AKAA-FIRST ENTERPRISE LTD</p>
              <h1 className="mt-4 text-3xl font-black leading-tight sm:text-5xl">Your pharmacy in Calabar. <span className="text-[#ffe2df]">Care you can trust.</span></h1>
              <p className="mt-3 max-w-xl text-base leading-7 text-emerald-50">Quality medicines and health products from {name}. Order from your phone, pay safely, and have it delivered or collect it in store. A pharmacist checks every prescription.</p>
              <div className="mt-6 flex flex-wrap gap-3">
                <a href="/shop" className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-3 font-extrabold text-emerald-900 shadow hover:bg-emerald-50"><ShoppingBag size={18} />Order online<ArrowRight size={16} /></a>
                {phones[0] && <a href={phones[0].href} className="inline-flex items-center gap-2 rounded-xl border border-white/40 px-5 py-3 font-bold text-white hover:bg-white/10"><Phone size={18} />Call {phones[0].label}</a>}
              </div>
            </div>
            <ul className="grid gap-3 text-sm">
              {[[ShieldCheck, 'Pharmacist-checked', 'Prescription medicines are approved by a pharmacist.'], [Truck, 'Delivery or pickup', 'Get it brought to you, or collect with your code.'], [PackageCheck, 'Clear order tracking', 'See each step from order to doorstep.']].map(([Icon, t, d]: any) => (
                <li key={t} className="flex gap-3 rounded-2xl border border-white/15 bg-white/10 p-4"><Icon size={22} className="mt-0.5 shrink-0" /><span><b className="block">{t}</b><span className="text-emerald-50">{d}</span></span></li>
              ))}
            </ul>
          </div>
        </section>

        <section id="about" className="mx-auto max-w-6xl px-4 py-12">
          <div className="grid gap-8 md:grid-cols-2 md:items-center">
            <div>
              <p className="text-[11px] font-extrabold uppercase tracking-[.18em] text-emerald-700">About us</p>
              <h2 className="mt-1 text-2xl font-black text-slate-900 sm:text-3xl">A neighbourhood pharmacy, now a tap away</h2>
              <p className="mt-3 leading-7 text-slate-600">{name} serves Calabar from {PHARMACY.addresses.length > 1 ? 'two locations' : 'our store'}. You can still walk in, and you can now also order from home, pay securely and follow your delivery on your phone.</p>
              <p className="mt-3 leading-7 text-slate-600">Our team keeps careful stock records, and prescription medicines are only released after a pharmacist has approved them.</p>
            </div>
            <ul className="grid gap-3 sm:grid-cols-2">
              {PHARMACY.addresses.map((a, i) => <li key={a} className="rounded-2xl border border-slate-100 bg-slate-50 p-4 text-sm"><span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">Branch {i + 1}</span><p className="mt-1 flex gap-2 leading-6 text-slate-700"><MapPin size={16} className="mt-1 shrink-0 text-emerald-700" />{a}</p></li>)}
            </ul>
          </div>
        </section>

        {ads.length > 0 && (
          <section className="mx-auto max-w-6xl px-4 pb-4" aria-label="Offers and announcements">
            <div className="grid gap-4 md:grid-cols-2">
              {ads.map((a) => {
                const inner = (
                  <article className="group flex h-full overflow-hidden rounded-3xl border border-slate-100 bg-white shadow-[0_6px_22px_rgba(15,50,30,.06)] transition hover:shadow-lg">
                    {a.image_path && <img src={img(a.image_path)} alt="" loading="lazy" className="h-full w-32 shrink-0 object-cover sm:w-44" />}
                    <div className="flex min-w-0 flex-1 flex-col justify-center p-4 sm:p-5"><h3 className="text-lg font-black text-slate-900">{a.title}</h3>{a.body && <p className="mt-1 text-sm leading-6 text-slate-600">{a.body}</p>}</div>
                  </article>
                );
                return a.link_url ? <a key={a.id} href={a.link_url} className="block">{inner}</a> : <div key={a.id}>{inner}</div>;
              })}
            </div>
          </section>
        )}

        <section id="how" className="bg-[#f6f9f7]">
          <div className="mx-auto max-w-6xl px-4 py-12">
            <p className="text-[11px] font-extrabold uppercase tracking-[.18em] text-emerald-700">How it works</p>
            <h2 className="mt-1 text-2xl font-black text-slate-900 sm:text-3xl">Ordering takes four simple steps</h2>
            <ol className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {STEPS.map(([Icon, t, d], i) => (
                <li key={t} className="rounded-2xl border border-slate-100 bg-white p-5 shadow-sm">
                  <span className="mb-3 flex items-center gap-2 text-emerald-800"><span className="grid h-9 w-9 place-items-center rounded-full bg-emerald-50"><Icon size={18} /></span><span className="text-xs font-extrabold uppercase tracking-wider">Step {i + 1}</span></span>
                  <h3 className="font-extrabold text-slate-900">{t}</h3><p className="mt-1 text-sm leading-6 text-slate-600">{d}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="products" className="mx-auto max-w-6xl px-4 py-12">
          <div className="mb-5 flex items-end justify-between gap-3"><div><p className="text-[11px] font-extrabold uppercase tracking-[.18em] text-emerald-700">What we stock</p><h2 className="text-2xl font-black text-slate-900 sm:text-3xl">Popular products</h2></div><a href="/shop" className="hidden items-center gap-1 text-sm font-bold text-emerald-800 sm:inline-flex">See the whole shop<ArrowRight size={15} /></a></div>
          {!loaded && !site ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-busy="true">{Array.from({ length: 4 }, (_, i) => <div key={i} className="h-36 animate-pulse rounded-2xl bg-slate-100" />)}</div>
            : featured.length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {featured.map((p) => (
                <a key={p.id} href="/shop" className="flex flex-col rounded-2xl border border-slate-100 bg-white p-4 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">{p.category || 'Medicine'}{p.requires_prescription ? ' · Prescription' : ''}</span>
                  <b className="mt-1 line-clamp-2 text-sm text-slate-900">{p.name}</b>
                  <span className="mt-0.5 line-clamp-1 text-xs text-slate-500">{p.headline || p.generic_name || ''}</span>
                  <span className="mt-auto pt-3 text-base font-black text-emerald-800">{fmt(p.price)}</span>
                </a>
              ))}
            </div>
            : <p className="rounded-2xl border border-slate-100 bg-white p-8 text-center text-sm text-slate-500">Our full range is in the shop. Sign in to browse and order.</p>}
          {!!site?.categories.length && <div className="mt-5 flex flex-wrap gap-2" aria-label="Categories">{site.categories.map((c) => <a key={c} href="/shop" className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-emerald-300">{c}</a>)}</div>}
        </section>

        <section id="faq" className="bg-[#f6f9f7]">
          <div className="mx-auto max-w-3xl px-4 py-12">
            <p className="text-[11px] font-extrabold uppercase tracking-[.18em] text-emerald-700">Questions</p>
            <h2 className="mt-1 text-2xl font-black text-slate-900 sm:text-3xl">Things people ask us</h2>
            <div className="mt-5 divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white">
              {FAQ.map(([q, a]) => (
                <details key={q} className="group p-4">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-bold text-slate-900">{q}<ChevronDown size={18} className="shrink-0 text-emerald-700 transition group-open:rotate-180" /></summary>
                  <p className="mt-2 text-sm leading-6 text-slate-600">{a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section id="contact" className="mx-auto max-w-6xl px-4 py-12">
          <div className="grid gap-6 md:grid-cols-2">
            <div>
              <p className="text-[11px] font-extrabold uppercase tracking-[.18em] text-emerald-700">Contact</p>
              <h2 className="mt-1 text-2xl font-black text-slate-900 sm:text-3xl">Visit or call us</h2>
              <ul className="mt-3 space-y-2 text-sm leading-6 text-slate-600">{PHARMACY.addresses.map((a) => <li key={a} className="flex items-start gap-2"><MapPin size={17} className="mt-1 shrink-0 text-emerald-700" />{a}</li>)}</ul>
              <div className="mt-4 flex flex-wrap gap-2">{phones.map((p) => <a key={p.href} href={p.href} className="inline-flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-2.5 text-sm font-bold text-emerald-900"><Phone size={16} />{p.label}</a>)}
                <a href={'mailto:' + emails} className="inline-flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-2.5 text-sm font-bold text-emerald-900"><Mail size={16} />Email us</a></div>
            </div>
            <div className="rounded-3xl bg-gradient-to-br from-[#087b49] to-[#0b6548] p-6 text-white">
              <ClipboardList size={26} /><h3 className="mt-3 text-xl font-black">Ready to order?</h3>
              <p className="mt-1 text-sm leading-6 text-emerald-50">Open the shop, add what you need and pay by card, bank or transfer. You can install it on your phone like an app.</p>
              <div className="mt-4 flex flex-wrap gap-2"><a href="/shop" className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2.5 font-extrabold text-emerald-900">Open the shop<ArrowRight size={15} /></a><a href="/shop" className="inline-flex items-center gap-2 rounded-xl border border-white/40 px-4 py-2.5 font-bold"><Smartphone size={16} />Install the app</a></div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-slate-50">
        <div className="mx-auto grid max-w-6xl gap-6 px-4 py-8 text-sm text-slate-600 sm:grid-cols-3">
          <div><AkaaBrand size={34} /><p className="mt-2 text-xs leading-5">Quality medicines and health products, Calabar.</p></div>
          <div><b className="text-slate-900">Site</b><ul className="mt-2 space-y-1">{nav.map(([h, l]) => <li key={h}><a href={h} className="hover:underline">{l}</a></li>)}<li><a href="/shop" className="hover:underline">Online shop</a></li></ul></div>
          <div><b className="text-slate-900">For the team</b><ul className="mt-2 space-y-1"><li><a href="/login" className="hover:underline">Staff sign in</a></li><li><a href="/courier" className="hover:underline">Rider app</a></li></ul></div>
        </div>
        <div className="border-t border-slate-200 py-4 text-center text-xs text-slate-400">© {new Date().getFullYear()} {name}. All rights reserved.</div>
      </footer>
    </div>
  );
}
