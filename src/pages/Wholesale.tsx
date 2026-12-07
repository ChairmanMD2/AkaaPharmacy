import { useState } from 'react';
import { Pencil, RefreshCw, ShieldCheck } from 'lucide-react';
import { useAsync } from '../lib/hooks';
import { supabase, errMsg } from '../lib/supabase';
import { money, num } from '../lib/format';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, PageHeader, SearchInput, Spinner, Table, Td } from '../components/ui';
import { useToast } from '../components/toast';

interface WholesaleRow {
  drug_id: string;
  name: string;
  category: string | null;
  unit_type: string;
  wholesale_price: number | null;
  cost_price: number;
  total_stock: number;
}

export default function Wholesale() {
  const toast = useToast();
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<WholesaleRow | null>(null);
  const [wholesale, setWholesale] = useState('');
  const [cost, setCost] = useState('');
  const [busy, setBusy] = useState(false);

  const rows = useAsync(async () => {
    const { data, error } = await supabase.rpc('admin_wholesale_catalog');
    if (error) throw error;
    return (data ?? []) as WholesaleRow[];
  }, [], { cacheKey: 'wholesale.catalog' });

  const shown = (rows.data ?? []).filter((r) =>
    !q.trim() || `${r.name} ${r.category ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()),
  );

  const openEdit = (r: WholesaleRow) => {
    setEdit(r);
    setWholesale(r.wholesale_price == null ? '' : String(r.wholesale_price));
    setCost(String(r.cost_price ?? 0));
  };

  const save = async () => {
    if (!edit) return;
    const w = wholesale.trim() === '' ? null : Number(wholesale);
    const c = Number(cost);
    if ((w !== null && (!Number.isFinite(w) || w < 0)) || !Number.isFinite(c) || c < 0) {
      return toast('Enter valid non-negative prices.', 'error');
    }
    setBusy(true);
    const { error } = await supabase.rpc('admin_set_wholesale_prices', {
      p_drug: edit.drug_id,
      p_wholesale: w,
      p_cost: c,
    });
    setBusy(false);
    if (error) return toast(errMsg(error), 'error');
    toast('Wholesale and purchase-cost prices updated and audited.');
    setEdit(null);
    rows.reload();
  };

  return (
    <>
      <PageHeader title="Wholesale & master stock" subtitle="Administrator-only view of acquisition cost, trade pricing and total stock across branches"
        actions={<Button onClick={rows.reload}><RefreshCw size={15} />Refresh</Button>} />
      <Card className="mb-4 p-3">
        <div className="flex items-center gap-2 text-sm"><ShieldCheck size={17} className="text-ok" /><b>Restricted administrator workspace</b></div>
        <p className="mt-1 text-xs text-muted">Wholesale prices and purchase costs are not downloaded into ordinary staff catalogues. Price changes made here are recorded in the audit log.</p>
      </Card>
      <Card>
        <div className="border-b border-line p-3"><SearchInput value={q} onChange={setQ} placeholder="Search products or categories…" className="w-full" /></div>
        {rows.loading && !rows.data ? <Spinner /> : rows.error ? <ErrorBox message={rows.error} onRetry={rows.reload} /> : !shown.length ? <Empty title="No products found" /> : (
          <Table head={['Product','Category','Purchase cost','Wholesale','Total stock','']}>
            {shown.slice(0,500).map((r) => (
              <tr key={r.drug_id}>
                <Td><div className="font-medium">{r.name}</div><div className="text-xs text-muted">{r.unit_type}</div></Td>
                <Td className="text-muted">{r.category || '—'}</Td>
                <Td className="tnum">{money(r.cost_price)}</Td>
                <Td className="tnum">{r.wholesale_price == null ? 'Not set' : money(r.wholesale_price)}</Td>
                <Td className="tnum">{num(r.total_stock)}</Td>
                <Td><div className="flex justify-end"><Button size="sm" onClick={() => openEdit(r)}><Pencil size={14} />Edit prices</Button></div></Td>
              </tr>
            ))}
          </Table>
        )}
        {shown.length > 500 && <p className="border-t border-line p-3 text-center text-xs text-muted">Showing 500 of {shown.length.toLocaleString()} products. Refine your search.</p>}
      </Card>
      {edit && <Modal title={`Edit master pricing · ${edit.name}`} onClose={() => setEdit(null)}
        footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Save audited prices</Button></>}>
        <div className="grid gap-3">
          <Field label="Purchase / acquisition cost"><Input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></Field>
          <Field label="Wholesale / trade price" hint="Leave blank when this item has no wholesale price."><Input inputMode="decimal" value={wholesale} onChange={(e) => setWholesale(e.target.value)} /></Field>
          <p className="text-xs text-muted">These values are stored centrally and are not exposed in cashier, rider or ordinary inventory screens.</p>
        </div>
      </Modal>}
    </>
  );
}
