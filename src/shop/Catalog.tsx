import { useBackLayer } from '../lib/backstack';
import { useMemo, useState } from 'react';
import { Heart, PackageCheck, Pill, RefreshCw, Search, ShieldCheck, X } from 'lucide-react';
import type { Cart, Product } from './types';
import { fmt } from './format';
import { Empty, Stepper } from './ui';

type Props = {
  catalog: Product[]; loading: boolean; online: boolean; cart: Cart; savedIds: string[];
  onSetQty: (id: string, qty: number) => void; onAdd: (id: string) => void; onToggleSaved: (id: string) => void; onRefresh: () => void;
  notify: (m: string) => void;
};
type Sort = 'featured' | 'name' | 'price_low' | 'price_high';

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

export function Catalog({ catalog, loading, online, cart, savedIds, onSetQty, onAdd, onToggleSaved, onRefresh, notify }: Props) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [sort, setSort] = useState<Sort>('featured');
  const [savedOnly, setSavedOnly] = useState(false);
  const [inStockOnly, setInStockOnly] = useState(false);
  const [active, setActive] = useState<Product | null>(null);

  const categories = useMemo(() => ['All', ...Array.from(new Set(catalog.map((p) => p.category || 'Other'))).sort()], [catalog]);
  const products = useMemo(() => {
    const words = norm(query).split(' ').filter(Boolean);
    const list = catalog.filter((p) => {
      if (category !== 'All' && (p.category || 'Other') !== category) return false;
      if (savedOnly && !savedIds.includes(p.id)) return false;
      if (inStockOnly && !p.in_stock) return false;
      if (!words.length) return true;
      const hay = norm([p.name, p.generic_name, p.category, p.nafdac_number].filter(Boolean).join(' '));
      return words.every((w) => hay.includes(w));
    });
    // "Recommended": things you can buy now come first, then the catalogue order from the server.
    return [...list].sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name)
      : sort === 'price_low' ? a.selling_price - b.selling_price
      : sort === 'price_high' ? b.selling_price - a.selling_price
      : Number(b.in_stock) - Number(a.in_stock));
  }, [catalog, category, query, savedOnly, inStockOnly, savedIds, sort]);

  const add = (p: Product) => { onAdd(p.id); notify(`${p.name} added to your cart.`); };

  return (
    <>
      <div className="sticky top-[57px] z-20 -mx-3 mb-3 space-y-2 bg-[#f6f9f7]/95 px-3 pb-2 pt-1 backdrop-blur sm:static sm:mx-0 sm:px-0">
        <div className="relative">
          <Search className="absolute left-3.5 top-3.5 text-slate-400" size={18} aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search medicines"
            placeholder="Search by name, generic name or NAFDAC number"
            className="w-full rounded-2xl border border-slate-200 bg-white py-3.5 pl-11 pr-10 text-sm outline-none transition focus:border-emerald-600 focus:ring-4 focus:ring-emerald-50" />
          {query && <button aria-label="Clear search" onClick={() => setQuery('')} className="absolute right-2.5 top-2.5 rounded-full p-1.5 text-slate-400"><X size={16} /></button>}
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Categories">
          {categories.map((c) => (
            <button key={c} role="tab" aria-selected={category === c} onClick={() => setCategory(c)}
              className={`shrink-0 rounded-full px-4 py-2 text-xs font-bold transition ${category === c ? 'bg-emerald-800 text-white' : 'border border-slate-200 bg-white text-slate-600'}`}>{c}</button>
          ))}
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm font-bold text-slate-800" aria-live="polite">{products.length} {products.length === 1 ? 'medicine' : 'medicines'}</p>
        <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><input type="checkbox" checked={inStockOnly} onChange={(e) => setInStockOnly(e.target.checked)} className="accent-emerald-700" />In stock only</label>
        <button onClick={() => setSavedOnly((v) => !v)} aria-pressed={savedOnly} className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold ${savedOnly ? 'border-red-200 bg-red-50 text-red-700' : 'border-slate-200 bg-white text-slate-600'}`}><Heart size={14} fill={savedOnly ? 'currentColor' : 'none'} />Saved ({savedIds.length})</button>
        <select aria-label="Sort medicines" value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700">
          <option value="featured">Recommended</option><option value="name">Name A–Z</option><option value="price_low">Price: low to high</option><option value="price_high">Price: high to low</option>
        </select>
        <button onClick={onRefresh} disabled={!online} aria-label="Refresh catalogue" className="grid h-9 w-9 place-items-center rounded-xl border border-slate-200 bg-white text-emerald-800 disabled:opacity-40"><RefreshCw size={15} /></button>
      </div>

      {loading && !catalog.length ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5" aria-busy="true">{Array.from({ length: 10 }, (_, i) => <div key={i} className="h-52 animate-pulse rounded-2xl bg-slate-100" />)}</div>
      ) : products.length ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5">
          {products.map((p) => <ProductCard key={p.id} p={p} qty={cart[p.id] || 0} saved={savedIds.includes(p.id)} onOpen={() => setActive(p)} onAdd={() => add(p)} onSetQty={(n) => onSetQty(p.id, n)} onToggleSaved={() => onToggleSaved(p.id)} />)}
        </div>
      ) : (
        <Empty icon={<PackageCheck size={30} />}
          title={savedOnly ? 'No saved medicines yet' : 'No medicines found'}
          text={savedOnly ? 'Tap the heart on a medicine to keep it here.' : catalog.length ? 'Try another spelling, or clear the filters.' : 'Connect to the internet once to load the pharmacy catalogue.'}
          action={(savedOnly || query || category !== 'All' || inStockOnly) && <button onClick={() => { setSavedOnly(false); setQuery(''); setCategory('All'); setInStockOnly(false); }} className="text-sm font-bold text-emerald-800">Clear filters</button>} />
      )}

      <p className="mt-6 flex items-start gap-2 rounded-2xl border border-emerald-100 bg-white p-4 text-xs leading-5 text-slate-500"><ShieldCheck size={17} className="mt-0.5 shrink-0 text-emerald-700" />Prescription medicines need a valid prescription and a pharmacist's approval. The pharmacy confirms stock before you pay.</p>

      {active && <ProductSheet p={active} qty={cart[active.id] || 0} saved={savedIds.includes(active.id)} onClose={() => setActive(null)} onAdd={() => { add(active); setActive(null); }} onToggleSaved={() => onToggleSaved(active.id)} />}
    </>
  );
}

function ProductCard({ p, qty, saved, onOpen, onAdd, onSetQty, onToggleSaved }: { p: Product; qty: number; saved: boolean; onOpen: () => void; onAdd: () => void; onSetQty: (n: number) => void; onToggleSaved: () => void }) {
  return (
    <article className={`flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-white shadow-[0_4px_16px_rgba(15,50,30,.045)] ${qty ? 'border-emerald-300' : 'border-slate-100'}`}>
      <div className="relative flex h-20 items-center justify-center bg-gradient-to-br from-emerald-50 via-white to-red-50 sm:h-24">
        <div className="grid h-12 w-12 place-items-center rounded-2xl bg-white text-emerald-800 shadow-sm"><Pill size={24} /></div>
        <button onClick={onToggleSaved} aria-pressed={saved} aria-label={saved ? `Remove ${p.name} from saved` : `Save ${p.name}`} className={`absolute right-2 top-2 grid h-9 w-9 place-items-center rounded-full border bg-white/90 ${saved ? 'border-red-100 text-red-600' : 'border-slate-100 text-slate-400'}`}><Heart size={16} fill={saved ? 'currentColor' : 'none'} /></button>
        {p.requires_prescription && <span className="absolute bottom-2 left-2 rounded-full bg-amber-100 px-2 py-0.5 text-[9px] font-extrabold tracking-wide text-amber-900">Rx</span>}
      </div>
      <div className="flex flex-1 flex-col p-3">
        <button onClick={onOpen} className="text-left">
          <p className="line-clamp-2 min-h-10 text-[13px] font-extrabold leading-5 text-slate-900">{p.name}</p>
          <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-500">{p.generic_name || p.category || 'Medicine'}</p>
        </button>
        <div className="mt-auto pt-2">
          <p className="text-base font-black text-emerald-800">{fmt(p.selling_price)}</p>
          <p className={`mt-0.5 flex items-center gap-1.5 text-[10px] font-semibold ${p.in_stock ? 'text-emerald-700' : 'text-red-600'}`}><span className={`h-1.5 w-1.5 rounded-full ${p.in_stock ? 'bg-emerald-500' : 'bg-red-400'}`} />{p.in_stock ? 'In stock' : 'Out of stock'}</p>
          <div className="mt-2.5">
            {qty > 0 ? <Stepper qty={qty} onChange={onSetQty} label={p.name} />
              : <button disabled={!p.in_stock} onClick={onAdd} className="w-full rounded-xl bg-[#078b50] py-2.5 text-xs font-extrabold text-white active:scale-[.98] disabled:bg-slate-200 disabled:text-slate-400">{p.in_stock ? 'Add to cart' : 'Unavailable'}</button>}
          </div>
        </div>
      </div>
    </article>
  );
}

function ProductSheet({ p, qty, saved, onClose, onAdd, onToggleSaved }: { p: Product; qty: number; saved: boolean; onClose: () => void; onAdd: () => void; onToggleSaved: () => void }) {
  useBackLayer(true, onClose);
  const rows: [string, string][] = [['Generic name', p.generic_name || 'Not listed'], ['Category', p.category || 'Medicine'], ['Pack / unit', p.unit_type || 'Not specified'], ['NAFDAC number', p.nafdac_number || 'Not listed']];
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/55 sm:items-center sm:p-4" onClick={onClose} role="presentation">
      <div role="dialog" aria-modal="true" aria-label={p.name} onClick={(e) => e.stopPropagation()} className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl">
        <div className="flex items-start justify-between gap-3">
          <div><p className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">Medicine details</p><h2 className="mt-1 text-xl font-black text-slate-900">{p.name}</h2></div>
          <button onClick={onClose} aria-label="Close" className="rounded-full bg-slate-100 p-2"><X size={18} /></button>
        </div>
        <div className="my-4 flex items-center justify-between gap-3 rounded-2xl bg-gradient-to-r from-emerald-50 to-red-50 p-4">
          <div><p className="text-2xl font-black text-emerald-800">{fmt(p.selling_price)}</p><p className={`text-xs font-semibold ${p.in_stock ? 'text-emerald-700' : 'text-red-600'}`}>{p.in_stock ? 'In stock' : 'Currently unavailable'}</p></div>
          <button onClick={onToggleSaved} aria-pressed={saved} className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold ${saved ? 'border-red-200 bg-white text-red-700' : 'border-slate-200 bg-white text-slate-600'}`}><Heart size={15} fill={saved ? 'currentColor' : 'none'} />{saved ? 'Saved' : 'Save'}</button>
        </div>
        <dl className="grid grid-cols-2 gap-3 text-sm">{rows.map(([k, v]) => <div key={k} className="rounded-xl bg-slate-50 p-3"><dt className="text-[10px] font-bold uppercase text-slate-400">{k}</dt><dd className="mt-1 break-words font-semibold text-slate-800">{v}</dd></div>)}</dl>
        {p.requires_prescription && <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">This medicine needs a prescription. You will be asked to upload it at checkout, and a pharmacist must approve it before it is dispensed.</p>}
        <button disabled={!p.in_stock} onClick={onAdd} className="mt-4 w-full rounded-xl bg-[#078b50] py-3.5 font-extrabold text-white disabled:bg-slate-200 disabled:text-slate-400">{!p.in_stock ? 'Currently unavailable' : qty ? `Add one more (${qty} in cart)` : 'Add to cart'}</button>
      </div>
    </div>
  );
}
