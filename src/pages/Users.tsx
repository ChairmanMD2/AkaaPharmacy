import { useEffect, useState } from 'react';
import { Ban, CheckCircle2, Copy, KeyRound, LogOut, Mail, Pencil, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { callAdmin, errMsg, supabase } from '../lib/supabase';
import { useAsync } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { ROLE_LABEL, type Role } from '../lib/types';
import { Badge, Button, Card, Confirm, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Table, Td } from '../components/ui';
import { useToast } from '../components/toast';
import { PasswordConfirm } from '../components/PasswordConfirm';
import { fmtDateTime } from '../lib/format';

const ASSIGNABLE = Object.keys(ROLE_LABEL) as Role[];

type JobRole = {
  id: string;
  title: string;
  base_role: Role;
  description: string;
  is_system: boolean;
  is_active: boolean;
  staff_count: number;
  permissions: string[];
};

const DEFAULT_TITLE: Record<string, string> = {
  admin: 'General administrator',
  pharmacist: 'Pharmacist',
  cashier: 'Cashier',
  inventory_officer: 'Bulk inventory officer',
  courier: 'Courier',
  rider: 'Rider',
};

export default function Users() {
  const { profile, refreshProfile, sendReset } = useAuth();
  const toast = useToast();
  const [edit, setEdit] = useState<any | null>(null);
  const [adding, setAdding] = useState(false);
  const [resetFor, setResetFor] = useState<any | null>(null);
  const [suspendFor, setSuspendFor] = useState<any | null>(null);
  const [deleteFor, setDeleteFor] = useState<any | null>(null);
  const [secret, setSecret] = useState<{ email: string; password: string; created: boolean; role?: Role } | null>(null);
  const [dutyFor, setDutyFor] = useState<any | null>(null);
  const [dutyCatalog, setDutyCatalog] = useState<any[]>([]);
  const [dutyKeys, setDutyKeys] = useState<string[]>([]);
  const [dutyManaged, setDutyManaged] = useState(false);
  const [dutyBusy, setDutyBusy] = useState(false);
  const [roleManager, setRoleManager] = useState(false);

  const users = useAsync(async () => {
    const [p, b, o, r] = await Promise.all([
      supabase.from('profiles').select('*').order('created_at'),
      supabase.from('branches').select('id,name,code').order('name'),
      supabase.rpc('admin_user_overview'),
      supabase.rpc('admin_list_staff_job_roles'),
    ]);
    if (p.error) throw p.error;
    if (r.error) throw r.error;
    const ov = new Map(((o.data ?? []) as any[]).map((x) => [x.user_id as string, x]));
    return {
      users: (p.data as any[]).map((u) => ({ ...u, last_sign_in_at: ov.get(u.id)?.last_sign_in_at ?? null, banned: !!ov.get(u.id)?.banned_until })),
      branches: (b.data ?? []) as any[],
      roles: (r.data ?? []) as JobRole[],
    };
  }, [], { cacheKey: 'users.list' });
  const pendingCount = users.data?.users.filter((u) => !u.is_active).length ?? 0;

  const save = async (f: any) => {
    const changedJobRole = (f.job_role_id || null) !== (edit.job_role_id || null) || f.role !== edit.role;
    const { error } = await supabase.from('profiles').update({
      full_name: f.full_name.trim(), phone: f.phone.trim() || null, role: f.role,
      job_role_id: f.job_role_id || null, branch_id: f.branch_id || null, is_active: f.is_active,
    }).eq('id', edit.id);
    if (error) return toast(errMsg(error), 'error');
    if (changedJobRole && f.role !== 'admin') {
      const { error: resetError } = await supabase.rpc('admin_set_staff_permissions', {
        p_user: edit.id, p_permissions: [], p_managed: false,
        p_note: 'Staff job title changed; restored the new job-title permission template',
      });
      if (resetError) toast('User details were saved, but existing custom duties could not be reset: ' + errMsg(resetError), 'error');
      else toast('User updated. The new job-title duties now apply.');
    } else toast('User updated.');
    setEdit(null); users.reload(); if (edit.id === profile?.id) refreshProfile();
  };

  const create = async (f: any) => {
    const { data, error } = await callAdmin<{ id: string; email: string; temp_password: string }>({ action: 'create_user', ...f });
    if (error || !data) return toast(error ?? 'Could not create the user.', 'error');
    if (f.job_role_id && data.id) {
      const { error: roleError } = await supabase.from('profiles').update({ job_role_id: f.job_role_id }).eq('id', data.id);
      if (roleError) toast('The account was created, but its job title could not be saved: ' + errMsg(roleError), 'error');
    }
    setAdding(false); users.reload();
    setSecret({ email: data.email, password: data.temp_password, created: true, role: f.role });
  };

  const tempPassword = async () => {
    const { data, error } = await callAdmin<{ email: string; temp_password: string }>({ action: 'set_password', user_id: resetFor.id });
    setResetFor(null);
    if (error || !data) return toast(error ?? 'Could not reset the password.', 'error');
    setSecret({ email: data.email, password: data.temp_password, created: false, role: resetFor?.role });
  };

  const setSuspended = async (u: any, suspended: boolean) => {
    const { error } = await callAdmin({ action: 'set_suspended', user_id: u.id, suspended });
    if (error) return toast(error, 'error');
    toast(suspended ? `${u.full_name || u.email} is suspended and has been signed out everywhere.` : `${u.full_name || u.email} can sign in again.`);
    setSuspendFor(null); users.reload();
  };
  const signOutUser = async (u: any) => {
    const { error } = await callAdmin({ action: 'sign_out_user', user_id: u.id });
    if (error) return toast(error, 'error');
    toast(`${u.full_name || u.email} was signed out on every device.`);
  };
  const doDelete = async (password: string): Promise<string | null> => {
    const { data, error } = await callAdmin<{ deleted?: boolean; archived?: boolean }>({ action: 'delete_user', user_id: deleteFor.id, password });
    if (error) return error;
    toast(data?.archived ? 'This person has sales, deliveries or stock entries on record, which must be kept. The account was closed instead: it cannot sign in any more, and the records stay.' : 'Account deleted.');
    users.reload();
    return null;
  };

  const openDuties = async (u: any) => {
    if (u.role === 'admin') return toast('Administrator permissions are protected and cannot be reduced here.', 'info');
    if (u.role === 'customer') return toast('Customer accounts do not receive staff duties.', 'info');
    setDutyBusy(true);
    const [result, catalog] = await Promise.all([
      supabase.rpc('admin_get_staff_permissions', { p_user: u.id }),
      supabase.from('staff_permission_catalog').select('permission_key,module,label,description,sensitive,sort_order').order('sort_order'),
    ]);
    setDutyBusy(false);
    if (result.error || catalog.error) return toast(errMsg(result.error ?? catalog.error), 'error');
    setDutyFor(u);
    setDutyKeys((result.data?.permissions ?? []) as string[]);
    setDutyManaged(!!result.data?.managed);
    setDutyCatalog((catalog.data ?? []) as any[]);
  };

  const saveDuties = async (managed: boolean) => {
    if (!dutyFor) return;
    setDutyBusy(true);
    const { error } = await supabase.rpc('admin_set_staff_permissions', {
      p_user: dutyFor.id,
      p_permissions: managed ? dutyKeys : [],
      p_managed: managed,
      p_note: managed ? 'Administrator updated assigned staff duties' : 'Returned staff account to role defaults',
    });
    setDutyBusy(false);
    if (error) return toast(errMsg(error), 'error');
    toast(managed ? 'Staff duties saved and audited. Connected staff sessions refresh their access automatically.' : 'Staff defaults restored and audited. Connected staff sessions refresh automatically.');
    setDutyFor(null);
    users.reload();
  };

  const emailReset = async (u: any) => {
    if (!u.email) return toast('This user has no email on file.', 'error');
    const m = await sendReset(u.email);
    if (m) toast(m, 'error');
    else toast(`Reset link sent to ${u.email}.`);
  };

  return (
    <>
      <PageHeader title="Staff & roles" subtitle="Control job titles, individual screen access, duties, staff accounts and activation" actions={<div className="flex flex-wrap gap-2"><Button variant="primary" onClick={() => setRoleManager(true)}><ShieldCheck size={16} />Open role & duty manager</Button><Button onClick={() => setAdding(true)}><UserPlus size={16} />Add staff member</Button></div>} />
      <Card className="mb-4 border-brand/30 bg-brandsoft/30 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0"><h2 className="font-semibold">Modular role and duty assignment</h2><p className="mt-1 max-w-3xl text-sm text-muted">Create or edit job-title templates, select the screens and actions each title can access, then override duties for any individual staff member. Changes are refreshed automatically for connected staff sessions.</p></div>
          <Button variant="primary" onClick={() => setRoleManager(true)}><ShieldCheck size={16} />Manage job titles</Button>
        </div>
        <div className="mt-3 grid gap-2 text-xs sm:grid-cols-3">
          <div className="rounded-lg bg-surface p-2.5"><b>1. Job titles</b><span className="mt-1 block text-muted">Create, rename, deactivate or delete custom titles</span></div>
          <div className="rounded-lg bg-surface p-2.5"><b>2. Default duties</b><span className="mt-1 block text-muted">Select all, clear all, or pick specific screens and actions</span></div>
          <div className="rounded-lg bg-surface p-2.5"><b>3. Individual access</b><span className="mt-1 block text-muted">Override the defaults for each staff member</span></div>
        </div>
      </Card>
      {pendingCount > 0 && <Card className="mb-4 p-3 text-sm"><Badge tone="warn">{pendingCount} waiting for activation</Badge> <span className="text-muted">These accounts exist but cannot sign in to anything until you activate them (Edit).</span></Card>}
      <Card>
        {users.loading && !users.data ? <Spinner /> : users.error ? <ErrorBox message={users.error} onRetry={users.reload} /> : (
          <Table head={['Name', 'Email', 'Job title', 'Branch', 'Last sign-in', 'Status', '']}>
            {users.data!.users.map((u) => (
              <tr key={u.id}>
                <Td className="font-medium">{u.full_name || <span className="text-muted">(no name yet)</span>}{u.id === profile?.id && <span className="ml-1 text-xs text-muted">you</span>}<div className="text-xs font-normal text-muted">{u.phone ?? ''}</div></Td>
                <Td className="text-muted">{u.email ?? '—'}</Td>
                <Td>{users.data!.roles.find((r) => r.id === u.job_role_id)?.title ?? ROLE_LABEL[u.role as Role]}</Td><Td className="text-muted">{users.data!.branches.find((b) => b.id === u.branch_id)?.name ?? '—'}</Td>
                <Td className="text-xs text-muted">{u.last_sign_in_at ? fmtDateTime(u.last_sign_in_at) : 'never'}</Td>
                <Td><Badge tone={u.is_active ? 'ok' : u.banned ? 'bad' : 'warn'}>{u.is_active ? 'Active' : u.banned ? 'Suspended' : 'Waiting for activation'}</Badge></Td>
                <Td><div className="flex justify-end gap-1">
                  <Button size="sm" title="Give a temporary password" onClick={() => setResetFor(u)}><KeyRound size={14} /></Button>
                  <Button size="sm" title="Email a reset link" onClick={() => emailReset(u)}><Mail size={14} /></Button>
                  <Button size="sm" onClick={() => setEdit(u)}><Pencil size={14} />Edit</Button>
                  <Button size="sm" disabled={u.role === 'admin' || u.role === 'customer'} title={u.role === 'admin' ? 'Administrator permissions are protected' : u.role === 'customer' ? 'Customer accounts do not receive staff duties' : 'Assign individual duties'} onClick={() => void openDuties(u)}><ShieldCheck size={14} />Duties</Button>
                  {u.id !== profile?.id && <>
                    <Button size="sm" title="Sign out on every device" onClick={() => signOutUser(u)}><LogOut size={14} /></Button>
                    {u.is_active ? <Button size="sm" title="Suspend: block this account" onClick={() => setSuspendFor(u)}><Ban size={14} /></Button>
                      : <Button size="sm" title="Reactivate this account" onClick={() => setSuspended(u, false)}><CheckCircle2 size={14} /></Button>}
                    <Button size="sm" variant="danger" title="Delete this account" onClick={() => setDeleteFor(u)}><Trash2 size={14} /></Button>
                  </>}
                </div></Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <HowToSignIn />
      <p className="mt-3 text-xs text-muted">Temporary passwords always work. Emailed reset links need the pharmacy's official sender email to be connected by your technical support.</p>
      {edit && <EditUser user={edit} self={edit.id === profile?.id} branches={users.data?.branches ?? []} roles={users.data?.roles ?? []} onClose={() => setEdit(null)} onSave={save} />}
      {adding && <AddUser branches={users.data?.branches ?? []} roles={users.data?.roles ?? []} onClose={() => setAdding(false)} onCreate={create} />}
      {resetFor && <Confirm title="Give a temporary password?" confirmLabel="Generate password" onClose={() => setResetFor(null)} onConfirm={tempPassword}
        message={`This replaces the current password for ${resetFor.full_name || resetFor.email}. They must choose a new private password the next time they sign in.`} />}
      {suspendFor && <Confirm title="Suspend this account?" confirmLabel="Suspend" danger onClose={() => setSuspendFor(null)} onConfirm={() => setSuspended(suspendFor, true)}
        message={`${suspendFor.full_name || suspendFor.email} is signed out on every device straight away and cannot sign in until you reactivate the account. Their records are kept.`} />}
      {deleteFor && <PasswordConfirm title="Delete this account?" danger confirmLabel="Delete account" typeToConfirm={deleteFor.email ?? undefined} onClose={() => setDeleteFor(null)} onConfirm={doDelete}
        message={`This removes ${deleteFor.full_name || deleteFor.email} for good. If they already have sales, deliveries or stock entries on record, those records must stay, so the account is closed (cannot sign in) instead of erased.`} />}
      {dutyFor && <PermissionsDialog user={dutyFor} catalog={dutyCatalog} permissions={dutyKeys} managed={dutyManaged} busy={dutyBusy} onPermissionsChange={setDutyKeys} onClose={() => setDutyFor(null)} onSave={() => saveDuties(true)} onReset={() => saveDuties(false)} />}
      {roleManager && <JobRolesDialog roles={users.data?.roles ?? []} onClose={() => setRoleManager(false)} onChanged={users.reload} />}
      {secret && <SecretDialog {...secret} onClose={() => setSecret(null)} />}
    </>
  );
}

function SecretDialog({ email, password, created, role, onClose }: { email: string; password: string; created: boolean; role?: Role; onClose: () => void }) {
  const toast = useToast();
  const origin = window.location.origin;
  const rider = role === 'rider' || role === 'courier';
  const message = [
    'AKAA PHARMACY sign-in details',
    rider ? `Courier app: ${origin}/courier` : `Website: ${origin}`,
    `Email: ${email}`,
    `Temporary password: ${password}`,
    '',
    'Open the link, sign in with the email and temporary password, then choose your own new password when asked.',
    rider ? 'Install the courier app: in Chrome tap the ⋮ menu → “Install app” / “Add to Home screen”. Allow location when asked.' : 'On a computer: Chrome or Edge → “Install app” in the address bar.',
  ].join('\n');
  return (
    <Modal title={created ? 'Account created' : 'Temporary password ready'} onClose={onClose} footer={<Button variant="primary" onClick={onClose}>I have saved it</Button>}>
      <p className="mb-3 text-sm text-muted">Share these details with the user privately (not in a group chat). <b className="text-fg">This password is shown only once.</b> They will be asked to choose their own password at first sign-in.</p>
      <div className="space-y-2 rounded-lg border border-line bg-surface2 p-3 text-sm">
        <div><span className="text-xs text-muted">{rider ? 'Courier app address' : 'Website'}</span><div className="break-all font-medium">{rider ? `${origin}/courier` : origin}</div></div>
        <div><span className="text-xs text-muted">Email</span><div className="font-medium">{email}</div></div>
        <div><span className="text-xs text-muted">Temporary password</span>
          <div className="flex items-center justify-between gap-2"><code className="select-all text-lg font-semibold tracking-wider">{password}</code>
            <Button size="sm" onClick={async () => { try { await navigator.clipboard.writeText(password); toast('Copied.'); } catch { toast('Copy failed. Select and copy it manually.', 'error'); } }}><Copy size={14} />Copy</Button></div>
        </div>
      </div>
      <Button className="mt-3 w-full" onClick={async () => { try { await navigator.clipboard.writeText(message); toast('Message copied. Paste it into WhatsApp or SMS to the user.'); } catch { toast('Copy failed.', 'error'); } }}><Copy size={14} />Copy the full message to send them</Button>
    </Modal>
  );
}

function AddUser({ branches, roles, onClose, onCreate }: { branches: any[]; roles: JobRole[]; onClose: () => void; onCreate: (f: any) => Promise<void> }) {
  const defaultRole = roles.find((r) => r.title === 'Cashier' && r.is_active) ?? roles.find((r) => r.base_role === 'cashier' && r.is_active);
  const [f, setF] = useState({ email: '', full_name: '', phone: '', role: (defaultRole?.base_role ?? 'cashier') as Role, job_role_id: defaultRole?.id ?? '', branch_id: branches[0]?.id ?? '' });
  const [busy, setBusy] = useState(false);
  const selected = roles.find((r) => r.id === f.job_role_id);
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Modal title="Add user" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} disabled={!f.email || !f.full_name} onClick={async () => { setBusy(true); await onCreate({ ...f, role: selected?.base_role ?? f.role }); setBusy(false); }}>Create account</Button></>}>
      <p className="mb-3 text-sm text-muted">Choose a job title. Its permission template is the starting point; you can then assign or remove individual duties for this staff member.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Full name *"><Input autoFocus value={f.full_name} onChange={(e) => set('full_name', e.target.value)} /></Field>
        <Field label="Email *"><Input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} /></Field>
        <Field label="Job title">
          {roles.length ? <Select value={f.job_role_id} onChange={(e) => {
            const next = roles.find((r) => r.id === e.target.value);
            setF((x) => ({ ...x, job_role_id: e.target.value, role: next?.base_role ?? x.role }));
          }}>{roles.filter((r) => r.is_active).map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}</Select>
            : <Select value={f.role} onChange={(e) => set('role', e.target.value)}>{ASSIGNABLE.filter((r) => r !== 'customer').map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</Select>}
        </Field>
        <Field label="Branch"><Select value={f.branch_id} onChange={(e) => set('branch_id', e.target.value)}><option value="">None</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <Field label="Phone" className="sm:col-span-2"><Input value={f.phone} onChange={(e) => set('phone', e.target.value)} /></Field>
      </div>
    </Modal>
  );
}


function PermissionsDialog({ user, catalog, permissions, managed, busy, onPermissionsChange, onClose, onSave, onReset }: {
  user: any;
  catalog: { permission_key: string; module: string; label: string; description: string; sensitive: boolean; sort_order: number }[];
  permissions: string[];
  managed: boolean;
  busy: boolean;
  onPermissionsChange: (keys: string[]) => void;
  onClose: () => void;
  onSave: () => void;
  onReset: () => void;
}) {
  const [search, setSearch] = useState('');
  const filtered = catalog.filter((p) => [p.module, p.label, p.description, p.permission_key]
    .join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const groups = filtered.reduce((out, p) => {
    (out[p.module] ??= []).push(p);
    return out;
  }, {} as Record<string, typeof catalog>);

  const toggle = (key: string, checked: boolean) => {
    onPermissionsChange(checked ? [...new Set([...permissions, key])] : permissions.filter((x) => x !== key));
  };

  return (
    <Modal title={'Assign duties · ' + (user.full_name || user.email)} onClose={onClose} wide
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button onClick={onReset} disabled={busy}>Use role defaults</Button><Button variant="primary" loading={busy} onClick={onSave}>Save assigned duties</Button></>}>
      <div className="mb-3 rounded-lg border border-line bg-surface2 p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2"><b>{ROLE_LABEL[user.role as Role]}</b><Badge tone={managed ? 'info' : 'neutral'}>{managed ? 'Custom duties active' : 'Using role defaults'}</Badge><Badge>{permissions.length} / {catalog.length} duties selected</Badge></div>
        <p className="mt-1 text-xs text-muted">Each checkbox is an individual duty. A custom assignment replaces that person's role defaults; clearing all duties removes their staff-screen access. Use role defaults to restore the standard duties for this role.</p>
        <p className="mt-1 text-xs text-muted">Sensitive operations are also checked by the database. A screen checkbox alone cannot bypass server-side role, branch or approval rules.</p>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input aria-label="Search duties" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search access levels…" className="h-10 min-w-48 flex-1 rounded-lg border border-line bg-surface px-3 text-sm" />
        <Button size="sm" onClick={() => onPermissionsChange(catalog.map((p) => p.permission_key))} disabled={busy}>Select all access levels</Button>
        <Button size="sm" variant="secondary" onClick={() => onPermissionsChange([])} disabled={busy}>Clear all</Button>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {Object.entries(groups).map(([module, list]) => (
          <section key={module} className="rounded-xl border border-line p-3">
            <h3 className="mb-2 text-sm font-semibold">{module}</h3>
            <div className="space-y-2">
              {list.map((p) => (
                <label key={p.permission_key} className="flex cursor-pointer items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-0.5 accent-[var(--brand)]" checked={permissions.includes(p.permission_key)} onChange={(e) => toggle(p.permission_key,e.target.checked)} />
                  <span className="min-w-0"><span className="font-medium">{p.label}{p.sensitive && <span className="ml-1 text-[10px] text-warn">Sensitive</span>}</span><span className="block text-xs text-muted">{p.description}</span></span>
                </label>
              ))}
            </div>
          </section>
        ))}
        {!filtered.length && <p className="py-8 text-center text-sm text-muted">No duties match that search.</p>}
      </div>
    </Modal>
  );
}

function EditUser({ user, self, branches, roles, onClose, onSave }: { user: any; self: boolean; branches: any[]; roles: JobRole[]; onClose: () => void; onSave: (f: any) => void }) {
  const initialRole = roles.find((r) => r.id === user.job_role_id) ?? roles.find((r) => r.base_role === user.role && r.is_active);
  const [f, setF] = useState({ full_name: user.full_name ?? '', phone: user.phone ?? '', role: user.role as Role, job_role_id: user.job_role_id ?? initialRole?.id ?? '', branch_id: user.branch_id ?? '', is_active: user.is_active });
  return (
    <Modal title="Edit user" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => onSave(f)}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Full name"><Input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
        <Field label="Phone"><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Job title" hint={self ? 'You cannot change your own role.' : 'Changing this restores the selected title template.'}>
          {roles.length ? <Select value={f.job_role_id} disabled={self} onChange={(e) => {
            const next = roles.find((r) => r.id === e.target.value);
            setF({ ...f, job_role_id: e.target.value, role: next?.base_role ?? f.role });
          }}>{roles.map((r) => <option key={r.id} value={r.id}>{r.title}{!r.is_active ? ' (inactive)' : ''}</option>)}</Select>
            : <Select value={f.role} disabled={self} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>{ASSIGNABLE.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</Select>}
        </Field>
        <Field label="Branch"><Select value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value })}><option value="">None</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={f.is_active} disabled={self} onChange={(e) => setF({ ...f, is_active: e.target.checked })} />Account is active{self && <span className="text-xs text-muted">(you cannot deactivate yourself)</span>}</label>
      </div>
    </Modal>
  );
}


function JobRolesDialog({ roles, onClose, onChanged }: { roles: JobRole[]; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [edit, setEdit] = useState<JobRole | null>(null);
  const [deleteFor, setDeleteFor] = useState<JobRole | null>(null);
  const [busy, setBusy] = useState(false);
  const newRole = () => {
    const template = roles.find((r) => r.title === 'Cashier');
    setEdit({ id: '', title: '', base_role: 'cashier', description: '', is_system: false, is_active: true, staff_count: 0, permissions: [...(template?.permissions ?? [])] });
  };
  const save = async (f: JobRole) => {
    setBusy(true);
    const { error } = await supabase.rpc('admin_save_staff_job_role', {
      p_role_id: f.id || null, p_title: f.title, p_base_role: f.base_role,
      p_description: f.description, p_permissions: f.permissions, p_active: f.is_active,
    });
    setBusy(false);
    if (error) return toast(errMsg(error), 'error');
    toast('Job title and its permission template have been saved and audited.');
    setEdit(null); onChanged();
  };
  const remove = async () => {
    if (!deleteFor) return;
    setBusy(true);
    const { error } = await supabase.rpc('admin_delete_staff_job_role', { p_role_id: deleteFor.id });
    setBusy(false);
    if (error) return toast(errMsg(error), 'error');
    toast('Job title deleted. Its audit record has been retained.');
    setDeleteFor(null); onChanged();
  };
  return (
    <>
      <Modal title="Manage staff job titles" wide onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted">Job titles are templates, not fixed permission bundles. Each person's individual duties can still be changed separately.</p>
          <Button variant="primary" onClick={newRole}><UserPlus size={15} />Add job title</Button>
        </div>
        <div className="divide-y divide-line rounded-xl border border-line">
          {roles.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2"><b>{r.title}</b>{r.is_system && <Badge>System title</Badge>}{!r.is_active && <Badge tone="warn">Inactive</Badge>}</div>
                <p className="text-xs text-muted">{ROLE_LABEL[r.base_role] ?? r.base_role} access family · {r.permissions.length} default duties · {r.staff_count} assigned staff</p>
                {r.description && <p className="mt-1 text-xs text-muted">{r.description}</p>}
              </div>
              <div className="flex shrink-0 gap-1">
                <Button size="sm" onClick={() => setEdit(r)}><Pencil size={14} />Edit</Button>
                <Button size="sm" variant="danger" disabled={r.is_system || r.staff_count > 0} title={r.is_system ? 'Protected system title' : r.staff_count ? 'Reassign staff before deleting' : 'Delete job title'} onClick={() => setDeleteFor(r)}><Trash2 size={14} /></Button>
              </div>
            </div>
          ))}
          {!roles.length && <p className="p-6 text-center text-sm text-muted">No job titles have been created yet.</p>}
        </div>
        <p className="mt-3 text-xs text-muted">Administrator titles are protected. Other titles can be deleted only after every staff member has been reassigned, preserving the history of who held each title.</p>
      </Modal>
      {edit && <JobRoleEditor role={edit} roles={roles} busy={busy} onClose={() => setEdit(null)} onSave={save} />}
      {deleteFor && <Confirm title="Delete this job title?" confirmLabel="Delete title" danger onClose={() => setDeleteFor(null)} onConfirm={remove}
        message={`Delete ${deleteFor.title}? A title can only be removed after all staff have been reassigned. Its audit record will remain.`} />}
    </>
  );
}

function JobRoleEditor({ role, roles, busy, onClose, onSave }: {
  role: JobRole; roles: JobRole[]; busy: boolean; onClose: () => void; onSave: (r: JobRole) => void;
}) {
  const toast = useToast();
  const [catalog, setCatalog] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [f, setF] = useState<JobRole>({ ...role, permissions: [...(role.permissions ?? [])] });

  useEffect(() => {
    let alive = true;
    (async () => {
      const { data, error } = await supabase.from('staff_permission_catalog')
        .select('permission_key,module,label,description,sensitive,sort_order').order('sort_order');
      if (!alive) return;
      if (error) toast(errMsg(error), 'error');
      setCatalog((data ?? []) as any[]);
      setLoading(false);
    })();
    return () => { alive = false; };
  }, []);

  const filtered = catalog.filter((p) => [p.module,p.label,p.description,p.permission_key].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const groups = filtered.reduce((out, p) => { (out[p.module] ??= []).push(p); return out; }, {} as Record<string, any[]>);
  const toggle = (key: string, checked: boolean) => setF((x) => ({ ...x, permissions: checked ? [...new Set([...x.permissions,key])] : x.permissions.filter((v) => v !== key) }));
  const changeBaseRole = (value: Role) => {
    const template = roles.find((r) => r.title === (DEFAULT_TITLE[value] ?? 'Cashier'));
    setF((x) => ({ ...x, base_role: value, permissions: value === 'admin' ? [...catalog.map((p) => p.permission_key)] : [...(template?.permissions ?? [])] }));
  };
  const lockedAdmin = f.base_role === 'admin';
  return (
    <Modal title={role.id ? `Edit job title · ${role.title}` : 'Create job title'} wide onClose={onClose}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} disabled={!f.title.trim() || loading} onClick={() => onSave(f)}>Save title and duties</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Job title *"><Input autoFocus maxLength={80} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Application access family" hint={lockedAdmin ? 'Unrestricted administrator access is protected.' : role.staff_count > 0 ? 'Reassign staff before changing this title’s access family.' : 'This selects the underlying server authorization family.'}>
          <Select value={f.base_role} disabled={lockedAdmin || role.staff_count > 0} onChange={(e) => changeBaseRole(e.target.value as Role)}>
            {lockedAdmin && <option value="admin">Administrator</option>}
            <option value="pharmacist">Pharmacist</option><option value="cashier">Cashier / sales</option>
            <option value="inventory_officer">Inventory officer</option><option value="courier">Courier company</option><option value="rider">Rider</option>
          </Select>
        </Field>
        <Field label="Description" className="sm:col-span-2"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} maxLength={500} /></Field>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={f.is_active} disabled={lockedAdmin} onChange={(e) => setF({ ...f, is_active: e.target.checked })} />Available for new staff assignments</label>
      </div>
      <div className="mt-4 rounded-lg border border-line bg-surface2 p-3 text-sm">
        <b>Default duties for this job title</b>
        <p className="mt-1 text-xs text-muted">These defaults are applied when a staff account has no individual override. You can still change any person's duties independently in the Users list.</p>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <input aria-label="Search duties" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search duties…" className="h-10 min-w-44 flex-1 rounded-lg border border-line bg-surface px-3 text-sm" />
          <Button size="sm" onClick={() => setF((x) => ({ ...x, permissions: catalog.filter((p) => !['users','settings','system'].includes(p.permission_key)).map((p) => p.permission_key) }))} disabled={busy || loading || lockedAdmin}>Select all</Button>
          <Button size="sm" variant="secondary" onClick={() => setF((x) => ({ ...x, permissions: [] }))} disabled={busy || lockedAdmin}>Clear all</Button>
        </div>
        {lockedAdmin && <p className="mt-2 text-xs text-warn">Administrator job titles keep full access. Their duties cannot be reduced in this editor.</p>}
        {loading ? <Spinner /> : (
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {Object.entries(groups).map(([module,list]) => (
              <section key={module} className="rounded-lg border border-line bg-surface p-3">
                <h3 className="mb-2 text-sm font-semibold">{module}</h3>
                <div className="space-y-2">
                  {list.map((p) => (
                    <label key={p.permission_key} className="flex cursor-pointer items-start gap-2 text-sm">
                      <input type="checkbox" className="mt-0.5 accent-[var(--brand)]" checked={lockedAdmin || f.permissions.includes(p.permission_key)} disabled={lockedAdmin || busy || ['users','settings','system'].includes(p.permission_key)} onChange={(e) => toggle(p.permission_key,e.target.checked)} />
                      <span><span className="font-medium">{p.label}{p.sensitive && <span className="ml-1 text-[10px] text-warn">Sensitive</span>}{!lockedAdmin && ['users','settings','system'].includes(p.permission_key) && <span className="ml-1 text-[10px] text-warn">Administrator only</span>}</span><span className="block text-xs text-muted">{p.description}</span></span>
                    </label>
                  ))}
                </div>
              </section>
            ))}
            {!filtered.length && <p className="py-5 text-center text-sm text-muted">No duties match that search.</p>}
          </div>
        )}
      </div>
    </Modal>
  );
}


function HowToSignIn() {
  return (
    <details className="mt-4 rounded-xl border border-line bg-surface p-4 text-sm">
      <summary className="cursor-pointer font-semibold">How each person signs in, and what they can do</summary>
      <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-muted">
        <li>Click <b className="text-fg">Add user</b>, fill in their name and email, choose their <b className="text-fg">job title</b> and <b className="text-fg">branch</b> (a branch is needed to sell or receive stock), then <b className="text-fg">Create account</b>.</li>
        <li>Copy the message shown and send it to them privately. It has the website, their email and a one-time temporary password.</li>
        <li>They open the website on <b className="text-fg">their own device</b> (or a private/incognito window on the same computer, or sign out first), sign in with that email and temporary password, then choose a new password.</li>
        <li>Everyone can work at the same time. Administrators can manage job-title templates and open Duties beside each staff account to assign that person's individual screens and tasks. Database role checks remain an additional safeguard.</li>
      </ol>
      <ul className="mt-3 grid gap-x-6 gap-y-1 text-muted sm:grid-cols-2">
        <li><b className="text-fg">Administrator:</b> everything, including Users, Settings and discount permissions.</li>
        <li><b className="text-fg">Pharmacist:</b> selling, stock, receiving, orders, reports, voids and refunds.</li>
        <li><b className="text-fg">Cashier:</b> selling, taking payments, wish list, expenses, own cash-up.</li>
        <li><b className="text-fg">Inventory officer:</b> stock, receiving, packing orders, live tracking.</li>
        <li><b className="text-fg">Rider / courier:</b> only the Akaa Courier app at <code>/courier</code>.</li>
      </ul>
    </details>
  );
}
