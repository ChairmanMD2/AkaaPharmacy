import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pencil, Plus, UserRound } from 'lucide-react';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, PageHeader, SearchInput, Spinner, Table, Td } from '../components/ui';
import { useToast } from '../components/toast';
import { useOnline } from '../lib/hooks';
import { supabase, errMsg } from '../lib/supabase';
import { fmtDateTime } from '../lib/format';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { Tabs } from '../components/ui';
import AppAccounts from './customers/AppAccounts';

type Customer = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  user_id: string | null;
  created_at: string;
};

type CustomerForm = {
  full_name: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
};

const emptyForm: CustomerForm = {
  full_name: '',
  phone: '',
  email: '',
  address: '',
  notes: '',
};

export default function Customers() {
  const toast = useToast();
  const { profile } = useAuth();
  const [params] = useSearchParams();
  const [section, setSection] = useState<'directory' | 'app'>(params.get('tab') === 'requests' ? 'app' : 'directory');
  const online = useOnline();
  const [rows, setRows] = useState<Customer[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [form, setForm] = useState<CustomerForm>(emptyForm);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!online) {
      setError('Connect to the internet to load the customer directory.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    const { data, error: fetchError } = await supabase
      .from('customers')
      .select('id,full_name,phone,email,address,notes,user_id,created_at')
      .order('full_name', { ascending: true })
      .limit(1000);
    if (fetchError) {
      setError(errMsg(fetchError));
      setLoading(false);
      return;
    }
    setRows((data ?? []) as Customer[]);
    setLoading(false);
  }, [online]);

  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((c) =>
      [c.full_name, c.phone ?? '', c.email ?? '', c.address ?? '', c.notes ?? '']
        .join(' ')
        .toLowerCase()
        .includes(q),
    );
  }, [rows, query]);

  const openAdd = () => {
    setEditing(null);
    setForm(emptyForm);
    setModalOpen(true);
  };

  const openEdit = (customer: Customer) => {
    setEditing(customer);
    setForm({
      full_name: customer.full_name ?? '',
      phone: customer.phone ?? '',
      email: customer.email ?? '',
      address: customer.address ?? '',
      notes: customer.notes ?? '',
    });
    setModalOpen(true);
  };

  const save = async () => {
    if (!form.full_name.trim()) {
      toast('Enter the customer’s full name.', 'error');
      return;
    }
    if (!form.phone.trim() && !form.email.trim()) {
      toast('Enter at least a phone number or email address.', 'error');
      return;
    }

    setBusy(true);
    const payload = {
      full_name: form.full_name.trim(),
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
      address: form.address.trim() || null,
      notes: form.notes.trim() || null,
    };
    const result = editing
      ? await supabase.from('customers').update(payload).eq('id', editing.id)
      : await supabase.from('customers').insert(payload);
    setBusy(false);

    if (result.error) {
      const message = result.error.code === '23505'
        ? 'A customer with that phone number or email already exists.'
        : errMsg(result.error);
      toast(message, 'error');
      return;
    }

    toast(editing ? 'Customer record updated.' : 'Customer added.');
    setModalOpen(false);
    setEditing(null);
    setForm(emptyForm);
    await load();
  };

  return (
    <>
      <PageHeader
        title="Customers"
        subtitle="Customer directory and contact records"
        actions={<Button variant="primary" onClick={openAdd} disabled={!online}><Plus size={16} />Add customer</Button>}
      />

      <Tabs value={section} onChange={setSection} tabs={[{ id: 'directory', label: 'Customer records' }, { id: 'app', label: 'App accounts & requests' }]} />
      {section === 'app' && <AppAccounts isAdmin={profile?.role === 'admin'} initialTab={params.get('tab') === 'requests' ? 'requests' : undefined} />}
      {section === 'directory' && <>
      <Card className="p-3">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <SearchInput value={query} onChange={setQuery} placeholder="Search name, phone, email or address…" className="min-w-52 flex-1" />
          <Badge>{shown.length} of {rows.length} customers</Badge>
        </div>
        {loading ? <Spinner /> : error ? <ErrorBox message={error} onRetry={load} /> : !shown.length ? (
          <Empty
            title={rows.length ? 'No matching customers' : 'No customer records yet'}
            hint={rows.length ? 'Try a different search term.' : 'Add a customer record here, or create one during a permitted POS customer/credit workflow.'}
          />
        ) : (
          <Table head={['Customer', 'Phone', 'Email', 'Address', 'Account', 'Added', '']}>
            {shown.map((customer) => (
              <tr key={customer.id} className="hover:bg-surface2">
                <Td>
                  <div className="font-medium">{customer.full_name}</div>
                  {customer.notes && <div className="max-w-56 truncate text-xs text-muted" title={customer.notes}>{customer.notes}</div>}
                </Td>
                <Td className="text-sm text-muted">{customer.phone || '—'}</Td>
                <Td className="text-sm text-muted">{customer.email || '—'}</Td>
                <Td className="max-w-56 truncate text-sm text-muted" title={customer.address || ''}>{customer.address || '—'}</Td>
                <Td>{customer.user_id ? <Badge tone="ok">Registered</Badge> : <Badge>Guest record</Badge>}</Td>
                <Td className="text-xs text-muted">{fmtDateTime(customer.created_at)}</Td>
                <Td><div className="flex justify-end"><Button size="sm" onClick={() => openEdit(customer)} disabled={!online}><Pencil size={14} />Edit</Button></div></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card className="mt-4 flex items-start gap-3 p-4 text-sm">
        <UserRound size={18} className="mt-0.5 shrink-0 text-brand" />
        <div>
          <p className="font-medium">Customer record versus login account</p>
          <p className="mt-1 text-muted">Editing here changes the pharmacy’s customer contact record. It does not change a customer’s password, sign-in credentials or authentication profile. Customer records linked to a registered account are marked Registered.</p>
        </div>
      </Card>

      </>}
      {modalOpen && (
        <Modal
          title={editing ? 'Edit customer record' : 'Add customer'}
          onClose={() => { if (!busy) setModalOpen(false); }}
          wide
          footer={<>
            <Button onClick={() => setModalOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={!online} onClick={save}>{editing ? 'Save changes' : 'Add customer'}</Button>
          </>}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Full name *" className="sm:col-span-2"><Input autoFocus value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></Field>
            <Field label="Phone number"><Input inputMode="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
            <Field label="Email address"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Address" className="sm:col-span-2"><Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>
            <Field label="Staff notes" hint="For customer-service context only; do not store passwords or payment-card details." className="sm:col-span-2"><Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </>
  );
}
