import { useState } from 'react';
import { Plus, Search, Trash2 } from 'lucide-react';
import { supabase, errMsg } from '../lib/supabase';
import { useAsync } from '../lib/hooks';
import { runOrQueue } from '../lib/outbox';
import { uid, money } from '../lib/format';
import { Button, Empty, Field, Input, Modal, Spinner } from './ui';
import { useToast } from './toast';

export interface ServiceRow { id: string; description: string; unit_cost: number }

/** Saved service charges (consultation, injection, delivery…): pick one, or type a new one and optionally keep it for next time. */
export function ServicePicker({ canManage, onPick, onClose }: { canManage: boolean; onPick: (s: { service_id?: string; description: string; price: number; qty: number }) => void; onClose: () => void }) {
  const toast = useToast();
  const [q, setQ] = useState('');
  const [desc, setDesc] = useState('');
  const [cost, setCost] = useState('');
  const [units, setUnits] = useState('1');
  const [save, setSave] = useState(true);
  const list = useAsync(async () => {
    const { data, error } = await supabase.from('service_catalog').select('id,description,unit_cost').eq('is_active', true).order('description');
    if (error) throw error;
    return (data ?? []).map((r: any) => ({ ...r, unit_cost: Number(r.unit_cost) })) as ServiceRow[];
  }, [], { cacheKey: 'services.list' });
  const shown = (list.data ?? []).filter((s) => s.description.toLowerCase().includes(q.trim().toLowerCase()));

  const addNew = async () => {
    const d = desc.trim(), c = Number(cost);
    if (!d) return toast('Describe the service.', 'error');
    if (!(c >= 0) || cost === '') return toast('Enter the unit cost.', 'error');
    const n = Math.max(1, parseInt(units, 10) || 1);
    let id: string | undefined;
    if (save) {
      id = uid();
      const r = await runOrQueue('service.add', { row: { id, description: d, unit_cost: c } }, `Save service “${d}”`);
      if (r.error) {
        if (/duplicate|already/i.test(r.error)) { toast('A saved service with that description already exists. Pick it from the list.', 'error'); return; }
        toast(r.error, 'error'); return;
      }
      toast(r.queued ? 'Service saved on this device and will be stored online later.' : 'Service saved for next time.');
      list.reload();
    }
    onPick({ service_id: id, description: d, price: c, qty: n });
    onClose();
  };
  const remove = async (s: ServiceRow) => {
    const { error } = await supabase.from('service_catalog').update({ is_active: false, updated_at: new Date().toISOString() }).eq('id', s.id);
    if (error) return toast(errMsg(error), 'error');
    toast('Removed from the saved list.'); list.reload();
  };

  return (
    <Modal title="Service charges" onClose={onClose} wide>
      <div className="grid gap-5 md:grid-cols-2">
        <div>
          <h3 className="mb-2 text-sm font-semibold">Saved services</h3>
          <div className="relative mb-2"><Search size={14} className="absolute left-2.5 top-3 text-muted" /><Input className="pl-8" placeholder="Search saved services…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {list.loading && !list.data ? <Spinner /> : !shown.length ? <Empty title={list.data?.length ? 'No match' : 'No saved services yet'} hint="Add one on the right and tick “save for next time”." /> : (
            <ul className="max-h-72 divide-y divide-line overflow-auto rounded-lg border border-line">
              {shown.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <button className="min-w-0 flex-1 text-left hover:text-brand" onClick={() => { onPick({ service_id: s.id, description: s.description, price: s.unit_cost, qty: 1 }); onClose(); }}>
                    <span className="block truncate font-medium">{s.description}</span><span className="text-xs text-muted tnum">{money(s.unit_cost)} per unit</span>
                  </button>
                  <Button size="sm" onClick={() => { onPick({ service_id: s.id, description: s.description, price: s.unit_cost, qty: 1 }); onClose(); }}><Plus size={14} />Add</Button>
                  {canManage && <button aria-label={`Remove ${s.description}`} className="text-muted hover:text-bad" onClick={() => remove(s)}><Trash2 size={15} /></button>}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3 className="mb-2 text-sm font-semibold">New service</h3>
          <div className="grid gap-3">
            <Field label="Description of the service *"><Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="e.g. Blood pressure check" /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Unit cost *"><Input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value.replace(/[^\d.]/g, ''))} /></Field>
              <Field label="Number of units"><Input inputMode="numeric" value={units} onChange={(e) => setUnits(e.target.value.replace(/\D/g, ''))} /></Field>
            </div>
            <p className="text-sm tnum">Total: <b>{money((Number(cost) || 0) * Math.max(1, parseInt(units, 10) || 1))}</b></p>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />Save for next time</label>
            <Button variant="primary" onClick={addNew}><Plus size={16} />Add to this invoice</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
