import { useCallback, useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ExternalLink, ImagePlus, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, PageHeader, Spinner, Textarea } from '../components/ui';
import { useToast } from '../components/toast';
import { useOnline } from '../lib/hooks';
import { db } from '../lib/db';
import { errMsg, supabase } from '../lib/supabase';

type Ad = { id: string; title: string; body: string | null; image_path: string | null; link_url: string | null; active: boolean; sort_order: number; starts_at: string | null; ends_at: string | null };
type Featured = { drug_id: string; headline: string | null; sort_order: number };

export const mediaUrl = (path: string | null | undefined) => (path ? supabase.storage.from('site-media').getPublicUrl(path).data.publicUrl : '');

/** The administrator's control of the public welcome page: adverts and featured products. */
export default function SiteContent() {
  const toast = useToast();
  const online = useOnline();
  const [ads, setAds] = useState<Ad[]>([]);
  const [featured, setFeatured] = useState<Featured[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [edit, setEdit] = useState<Partial<Ad> | null>(null);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [pick, setPick] = useState('');
  const drugs = useLiveQuery(() => db.drugs.toArray(), [], []);
  const nameOf = (id: string) => drugs.find((d) => d.id === id)?.name ?? 'Product';

  const load = useCallback(async () => {
    if (!online) { setError('Connect to the internet to manage the website.'); setLoading(false); return; }
    const [a, f] = await Promise.all([
      supabase.from('site_ads').select('id,title,body,image_path,link_url,active,sort_order,starts_at,ends_at').order('sort_order').order('created_at', { ascending: false }),
      supabase.from('site_featured').select('drug_id,headline,sort_order').order('sort_order'),
    ]);
    if (a.error) setError(errMsg(a.error)); else { setError(''); setAds((a.data ?? []) as Ad[]); }
    setFeatured((f.data ?? []) as Featured[]); setLoading(false);
  }, [online]);
  useEffect(() => { void load(); }, [load]);

  const saveAd = async () => {
    if (!edit?.title?.trim()) return toast('Give the advert a title.', 'error');
    if (edit.link_url && !/^(https?:\/\/|\/)/i.test(edit.link_url.trim())) return toast('The link must start with https:// or /', 'error');
    setBusy(true);
    let image_path = edit.image_path ?? null;
    if (file) {
      if (file.size > 3 * 1024 * 1024 || !/^image\/(jpeg|png|webp)$/.test(file.type)) { setBusy(false); return toast('Use a JPG, PNG or WebP picture under 3 MB.', 'error'); }
      const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
      const path = `ads/${crypto.randomUUID()}.${ext}`;
      const up = await supabase.storage.from('site-media').upload(path, file, { contentType: file.type, cacheControl: '31536000' });
      if (up.error) { setBusy(false); return toast(errMsg(up.error), 'error'); }
      image_path = path;
    }
    const row = { title: edit.title.trim(), body: edit.body?.trim() || null, link_url: edit.link_url?.trim() || null, image_path, active: edit.active ?? true, sort_order: Number(edit.sort_order) || 0, starts_at: edit.starts_at || null, ends_at: edit.ends_at || null };
    const r = edit.id ? await supabase.from('site_ads').update(row).eq('id', edit.id) : await supabase.from('site_ads').insert(row);
    setBusy(false);
    if (r.error) return toast(errMsg(r.error), 'error');
    toast('Advert saved.'); setEdit(null); setFile(null); void load();
  };
  const removeAd = async (a: Ad) => {
    if (!window.confirm(`Delete the advert “${a.title}”?`)) return;
    const { error: e } = await supabase.from('site_ads').delete().eq('id', a.id);
    if (e) return toast(errMsg(e), 'error');
    if (a.image_path) void supabase.storage.from('site-media').remove([a.image_path]);
    void load();
  };
  const addFeatured = async () => {
    if (!pick) return;
    const { error: e } = await supabase.from('site_featured').upsert({ drug_id: pick, sort_order: featured.length }, { onConflict: 'drug_id' });
    if (e) return toast(errMsg(e), 'error');
    setPick(''); void load();
  };
  const setHeadline = async (id: string, headline: string) => { await supabase.from('site_featured').update({ headline: headline.trim() || null }).eq('drug_id', id); };
  const removeFeatured = async (id: string) => { const { error: e } = await supabase.from('site_featured').delete().eq('drug_id', id); if (e) return toast(errMsg(e), 'error'); void load(); };

  if (loading) return <Spinner />;
  const options = drugs.filter((d) => d.is_active && !featured.some((f) => f.drug_id === d.id)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 400);
  return (
    <>
      <PageHeader title="Website & adverts" subtitle="What visitors see on the welcome page of the site" actions={<a href="/" target="_blank" rel="noreferrer"><Button><ExternalLink size={15} />View welcome page</Button></a>} />
      {error && <ErrorBox message={error} onRetry={load} />}

      <Card className="mb-4">
        <div className="flex items-center justify-between border-b border-line p-3"><div><h2 className="font-semibold">Adverts and announcements</h2><p className="text-xs text-muted">Shown at the top of the welcome page, in the order below.</p></div><Button variant="primary" onClick={() => { setFile(null); setEdit({ active: true, sort_order: ads.length }); }}><Plus size={15} />New advert</Button></div>
        {ads.length === 0 ? <Empty title="No adverts yet" hint="Add a banner for a promotion, a new product or an announcement." /> : (
          <ul className="divide-y divide-line">
            {ads.map((a) => (
              <li key={a.id} className="flex items-center gap-3 p-3">
                {a.image_path ? <img src={mediaUrl(a.image_path)} alt="" className="h-14 w-20 shrink-0 rounded-lg object-cover" /> : <div className="grid h-14 w-20 shrink-0 place-items-center rounded-lg bg-surface2 text-muted"><ImagePlus size={18} /></div>}
                <div className="min-w-0 flex-1"><p className="truncate font-medium">{a.title}</p><p className="truncate text-xs text-muted">{a.body || a.link_url || 'No text'}</p></div>
                <Badge tone={a.active ? 'ok' : 'neutral'}>{a.active ? 'Showing' : 'Hidden'}</Badge>
                <Button size="sm" onClick={() => { setFile(null); setEdit(a); }}><Pencil size={14} /></Button>
                <Button size="sm" variant="danger" onClick={() => void removeAd(a)}><Trash2 size={14} /></Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <div className="border-b border-line p-3"><h2 className="flex items-center gap-2 font-semibold"><Star size={16} />Featured products</h2><p className="text-xs text-muted">Products you want visitors to notice. Only the name, category and price are shown publicly.</p></div>
        <div className="flex flex-wrap items-end gap-2 border-b border-line p-3">
          <Field label="Add a product" className="min-w-60 flex-1"><select value={pick} onChange={(e) => setPick(e.target.value)} className="h-10 w-full rounded-lg border border-line bg-surface px-2 text-sm"><option value="">Choose…</option>{options.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
          <Button variant="primary" disabled={!pick} onClick={() => void addFeatured()}>Add</Button>
        </div>
        {featured.length === 0 ? <Empty title="Nothing featured yet" /> : (
          <ul className="divide-y divide-line">
            {featured.map((f) => (
              <li key={f.drug_id} className="flex flex-wrap items-center gap-2 p-3">
                <span className="min-w-40 flex-1 font-medium">{nameOf(f.drug_id)}</span>
                <Input className="max-w-xs" defaultValue={f.headline ?? ''} placeholder="Short line (optional)" maxLength={120} onBlur={(e) => void setHeadline(f.drug_id, e.target.value)} />
                <Button size="sm" variant="danger" onClick={() => void removeFeatured(f.drug_id)}><Trash2 size={14} /></Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {edit && (
        <Modal title={edit.id ? 'Edit advert' : 'New advert'} onClose={() => setEdit(null)} wide footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void saveAd()}>Save advert</Button></>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Title *" className="sm:col-span-2"><Input value={edit.title ?? ''} maxLength={120} onChange={(e) => setEdit({ ...edit, title: e.target.value })} autoFocus /></Field>
            <Field label="Text" className="sm:col-span-2"><Textarea rows={2} maxLength={400} value={edit.body ?? ''} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></Field>
            <Field label="Link when tapped (optional)" hint="Start with https:// or /shop"><Input value={edit.link_url ?? ''} onChange={(e) => setEdit({ ...edit, link_url: e.target.value })} /></Field>
            <Field label="Picture (JPG, PNG or WebP, under 3 MB)"><input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm" /></Field>
            <Field label="Position (smaller shows first)"><Input inputMode="numeric" value={String(edit.sort_order ?? 0)} onChange={(e) => setEdit({ ...edit, sort_order: Number(e.target.value.replace(/\D/g, '')) })} /></Field>
            <Field label="Show it"><label className="flex h-10 items-center gap-2 text-sm"><input type="checkbox" checked={edit.active ?? true} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} className="accent-emerald-700" />Visible on the welcome page</label></Field>
            <Field label="Start (optional)"><Input type="datetime-local" value={edit.starts_at ? edit.starts_at.slice(0, 16) : ''} onChange={(e) => setEdit({ ...edit, starts_at: e.target.value ? new Date(e.target.value).toISOString() : null })} /></Field>
            <Field label="End (optional)"><Input type="datetime-local" value={edit.ends_at ? edit.ends_at.slice(0, 16) : ''} onChange={(e) => setEdit({ ...edit, ends_at: e.target.value ? new Date(e.target.value).toISOString() : null })} /></Field>
          </div>
          {edit.image_path && !file && <img src={mediaUrl(edit.image_path)} alt="" className="mt-3 max-h-40 rounded-lg" />}
        </Modal>
      )}
    </>
  );
}
