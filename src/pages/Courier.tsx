import { useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, Download, LogOut, MapPin, MessagesSquare, Navigation, Phone, Radio, Truck, Wallet, WifiOff } from 'lucide-react';
import { NotificationBell } from '../components/NotificationBell';
import { useNotifications } from '../lib/notifications';
import { ChatPanel } from '../chat/ChatPanel';
import { Capacitor } from '@capacitor/core';
import { ExitPrompt } from '../components/ExitPrompt';
import { installExitGuard, isInstalledApp, leaveApp } from '../lib/backstack';
import { can } from '../lib/permissions';
import { providerLabel, statusLabel } from '../lib/humanize';
import { useAuth } from '../lib/auth';
import { errMsg, supabase } from '../lib/supabase';
import { useAsync, useOnline } from '../lib/hooks';
import { pushOutbox } from '../lib/outbox';
import { onReconnect } from '../lib/connectivity';
import { startRealtime } from '../lib/realtime';
import { useRiderTracking } from '../lib/tracking';
import { fmtDateTime, money } from '../lib/format';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, Spinner, Textarea } from '../components/ui';
import { SignaturePad, type SignaturePadHandle } from '../components/SignaturePad';
import { useToast } from '../components/toast';
import { IosInstallHint } from '../components/IosInstallHint';

const COLS = 'id,order_id,status,recipient_name,recipient_phone,address,notes,items_summary,cod_amount,assigned_at,delivered_at,failure_reason,provider,courier_name';
const ACTIVE = ['assigned', 'picked_up', 'in_transit'];

/**
 * The rider's own app: opened at /courier and installable on the phone as "AKAA PHARMACY Courier".
 * Shows only the jobs assigned to this rider, shares live location while on the road, and records the customer's sign-off.
 */
export default function Courier() {
  const { profile, signOut } = useAuth();
  const toast = useToast();
  const online = useOnline();
  const [deliver, setDeliver] = useState<any | null>(null);
  const [fail, setFail] = useState<any | null>(null);
  const [failText, setFailText] = useState('');
  const [share, setShare] = useState(true);
  const [installEvt, setInstallEvt] = useState<any>(null);
  const tabFromHash = (): 'jobs' | 'earnings' | 'chat' => { const v = window.location.hash.slice(1); return v === 'earnings' || v === 'chat' ? v : 'jobs'; };
  const [tab, setTab] = useState<'jobs' | 'earnings' | 'chat'>(tabFromHash);
  const [exitAsk, setExitAsk] = useState(false);
  const guard = useRef<ReturnType<typeof installExitGuard> | null>(null);
  const goTab = (next: 'jobs' | 'earnings' | 'chat') => {
    if (next === tab) return;
    window.history.pushState({ akaCourierTab: next }, '', window.location.pathname + window.location.search + '#' + next);
    setTab(next); window.scrollTo({ top: 0, behavior: 'auto' });
  };
  useEffect(() => { const h = () => setTab(tabFromHash()); window.addEventListener('popstate', h); return () => window.removeEventListener('popstate', h); }, []);
  const [teamRoom, setTeamRoom] = useState<string | null>(null);
  const [chatError, setChatError] = useState('');
  const chatAllowed = can(profile?.role, 'chat', profile?.permission_keys);
  const alerts = useNotifications(profile?.id, (n) => toast(n.title + (n.body ? ' — ' + n.body : ''), n.severity === 'urgent' || n.severity === 'warning' ? 'error' : 'info'));
  useEffect(() => {
    if (tab !== 'chat' || teamRoom || !online || !chatAllowed) return;
    setChatError('');
    void supabase.rpc('chat_team_room').then(({ data, error }) => { if (error) setChatError('Chat could not open. Please try again in a moment.'); else if (data) setTeamRoom(data as string); });
  }, [tab, teamRoom, online, chatAllowed]);

  // Install as its own app ("AKAA PHARMACY Courier") rather than the full pharmacy app.
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    const old = link?.getAttribute('href') ?? null;
    link?.setAttribute('href', '/courier.webmanifest');
    const appleTitle = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
    const prevApple = appleTitle?.content ?? null; appleTitle?.setAttribute('content', 'AKAA Courier');
    const prevTitle = document.title; document.title = 'AKAA PHARMACY Courier';
    const h = (e: Event) => { e.preventDefault(); setInstallEvt(e); };
    window.addEventListener('beforeinstallprompt', h);
    return () => { window.removeEventListener('beforeinstallprompt', h); if (old) link?.setAttribute('href', old); if (prevApple !== null) appleTitle?.setAttribute('content', prevApple); document.title = prevTitle; };
  }, []);

  const jobs = useAsync(async () => {
    const { data, error } = await supabase.from('delivery_jobs').select(COLS).order('assigned_at', { ascending: false }).limit(60);
    if (error) throw error;
    return data as any[];
  }, [], { cacheKey: 'courier.jobs' });

  // live refresh when the office assigns a job, and upload anything saved while offline (location trail)
  useEffect(() => startRealtime(() => undefined), []);
  useEffect(() => { const run = () => { void pushOutbox(); }; const off = onReconnect(run); const t = setInterval(() => { if (navigator.onLine) run(); }, 20000); return () => { off(); clearInterval(t); }; }, []);

  const performance = useAsync(async () => {
    if (!profile?.id) return { commissions: [], reviews: [] };
    const [c, r] = await Promise.all([
      supabase.from('courier_commissions').select('id,commission_amount,status,earned_at,delivery_job_id,order_id,commission_rate').eq('payee_user_id', profile.id).order('earned_at', { ascending: false }).limit(100),
      supabase.from('delivery_reviews').select('id,rating,comment,created_at,delivery_job_id').eq('courier_id', profile.id).order('created_at', { ascending: false }).limit(50),
    ]);
    if (c.error) throw c.error;
    if (r.error) throw r.error;
    return { commissions: c.data ?? [], reviews: r.data ?? [] };
  }, [profile?.id], { cacheKey: 'courier.performance.' + (profile?.id ?? '') });

  const list = jobs.data ?? [];
  const deliveredCount = list.filter((j) => j.status === 'delivered').length;
  const failedCount = list.filter((j) => j.status === 'failed' || j.status === 'returned').length;
  const commissionRows = performance.data?.commissions ?? [];
  const reviews = performance.data?.reviews ?? [];
  const earnedCommission = commissionRows.filter((c: any) => c.status !== 'paid').reduce((n: number, c: any) => n + Number(c.commission_amount || 0), 0);
  const paidCommission = commissionRows.filter((c: any) => c.status === 'paid').reduce((n: number, c: any) => n + Number(c.commission_amount || 0), 0);
  const averageRating = reviews.length ? reviews.reduce((n: number, r: any) => n + Number(r.rating || 0), 0) / reviews.length : null;
  const active = list.filter((j) => ACTIVE.includes(j.status));
  const done = list.filter((j) => !ACTIVE.includes(j.status));
  const onRoad = active.filter((j) => j.status === 'picked_up' || j.status === 'in_transit');
  const onRoadCount = useRef(0);
  onRoadCount.current = onRoad.length;
  // Installed app: Back goes tab by tab, then asks before closing. A delivery in progress gets a clear warning.
  useEffect(() => {
    if (!isInstalledApp() && !Capacitor.isNativePlatform()) return;
    const g = installExitGuard({
      atRoot: () => tabFromHash() === 'jobs',
      goHome: () => { window.history.replaceState({ akaCourierTab: 'jobs' }, '', window.location.pathname + window.location.search + '#jobs'); setTab('jobs'); },
      onExitAttempt: () => setExitAsk(true),
    });
    guard.current = g;
    return () => { g.dispose(); guard.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const tracking = useRiderTracking(share ? onRoad.map((j) => j.id) : [], share && onRoad.length > 0);

  const step = async (j: any, status: string, note?: string) => {
    const { error } = await supabase.rpc('courier_update_job', { p_job: j.id, p_status: status, p_note: note ?? null });
    if (error) return toast(errMsg(error), 'error');
    toast(status === 'failed' ? 'Marked as failed.' : status === 'picked_up' ? 'Picked up. Drive safely!' : 'On the way.');
    setFail(null); setFailText(''); jobs.reload();
  };
  const mapsUrl = (a: string) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(a)}&travelmode=driving`;

  return (
    <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col bg-bg">
      <IosInstallHint appName="AKAA Courier" />
      <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 bg-brand px-4 pb-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] text-white shadow">
        <div><p className="text-base font-semibold leading-tight">AKAA PHARMACY Courier</p><p className="text-xs text-white/80">{profile?.full_name}</p></div>
        <div className="flex items-center gap-2">
          {!online && <span className="inline-flex items-center gap-1 rounded-full bg-white/20 px-2 py-1 text-xs"><WifiOff size={12} />Offline</span>}
          {alerts.available && <NotificationBell tone="staff" items={alerts.items} unread={alerts.unread} onRead={(ids) => void alerts.markRead(ids)} onOpen={(n) => { if (n.link?.startsWith('/chat')) goTab('chat'); }} />}
          {installEvt && <Button size="sm" onClick={async () => { installEvt.prompt(); await installEvt.userChoice?.catch(() => null); setInstallEvt(null); }}><Download size={14} />Install</Button>}
          <button aria-label="Sign out" onClick={signOut} className="rounded-lg p-2 hover:bg-white/15"><LogOut size={18} /></button>
        </div>
      </header>

      <main className="flex-1 space-y-3 p-3 pb-24 sm:p-4 sm:pb-24">
        {tab === 'chat' && <Card className="h-[calc(100dvh-11rem)] min-h-[20rem] overflow-hidden">{teamRoom && profile ? <ChatPanel roomId={teamRoom} meId={profile.id} header={{ title: 'Team chat', subtitle: 'Pharmacy staff and riders' }} onError={(m) => toast(m, 'error')} /> : <p className="p-6 text-center text-sm text-muted">{!chatAllowed ? 'Chat has not been switched on for your account. Ask the administrator.' : chatError || (online ? 'Opening chat…' : 'Chat needs a connection.')}</p>}</Card>}
        {tab === 'earnings' && <Card className="p-3">
          <div className="mb-2 flex items-center justify-between"><b className="text-sm">Delivery performance & earnings</b><Badge tone="ok">{deliveredCount} successful</Badge></div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-surface2 p-2"><p className="text-[11px] text-muted">Delivered</p><b className="text-lg tnum">{deliveredCount}</b></div>
            <div className="rounded-lg bg-surface2 p-2"><p className="text-[11px] text-muted">Other outcomes</p><b className="text-lg tnum">{failedCount}</b></div>
            <div className="rounded-lg bg-surface2 p-2"><p className="text-[11px] text-muted">Commission payable</p><b className="text-lg tnum">{money(earnedCommission)}</b></div>
            <div className="rounded-lg bg-surface2 p-2"><p className="text-[11px] text-muted">Commission paid</p><b className="text-lg tnum">{money(paidCommission)}</b></div>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
            <span>Customer rating: <b className="text-fg">{averageRating === null ? 'No ratings yet' : averageRating.toFixed(1) + ' / 5'}</b></span>
            <span>· {reviews.length} review(s)</span>
            {performance.loading && <span>Updating…</span>}
          </div>
          {reviews.length > 0 && <ul className="mt-2 space-y-1 border-t border-line pt-2">{reviews.slice(0,3).map((r:any)=><li key={r.id} className="flex justify-between gap-2 text-xs"><span>{'★'.repeat(Number(r.rating))}{'☆'.repeat(5-Number(r.rating))} {r.comment || 'Customer rating'}</span><span className="shrink-0 text-muted">{fmtDateTime(r.created_at)}</span></li>)}</ul>}
          {performance.error && <p className="mt-2 text-xs text-warn">Earnings and ratings could not refresh. Your delivery tasks remain available.</p>}
        </Card>}
        {tab === 'jobs' && <>
        {onRoad.length > 0 && (
          <Card className="flex items-center justify-between gap-3 p-3 text-sm">
            <span className="flex items-center gap-2"><Radio size={16} className={tracking.state === 'tracking' ? 'text-ok' : 'text-warn'} />
              {!share ? 'Location sharing is off' : tracking.state === 'tracking' ? 'Sharing your live location with the pharmacy' : tracking.state === 'denied' ? 'Location is blocked. Allow it in the browser settings.' : tracking.state === 'unsupported' ? 'This phone cannot share location.' : 'Finding your location…'}</span>
            <label className="flex shrink-0 items-center gap-1.5 text-xs"><input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />Share</label>
          </Card>
        )}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Card className="p-3"><p className="text-xs text-muted">Active jobs</p><p className="text-2xl font-semibold tnum">{active.length}</p></Card>
          <Card className="p-3"><p className="text-xs text-muted">On the road</p><p className="text-2xl font-semibold tnum">{onRoad.length}</p></Card>
          <Card className="p-3"><p className="text-xs text-muted">Connection</p><p className="text-sm font-semibold">{online ? 'Online' : 'Offline'}</p></Card>
        </div>
        {jobs.loading && !jobs.data ? <Spinner /> : jobs.error ? <ErrorBox message={jobs.error} onRetry={jobs.reload} /> : (
          <>
            {!active.length && <Card><Empty title="No deliveries assigned" hint="New jobs appear here by themselves when the pharmacy assigns them to you." /></Card>}
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {active.map((j) => (
              <Card key={j.id} className="flex h-full flex-col space-y-2 p-4">
                <div className="flex items-start justify-between gap-2"><p className="text-lg font-semibold leading-tight">{j.recipient_name}</p><Badge tone={j.status === 'in_transit' ? 'info' : 'warn'}>{statusLabel(j.status)}</Badge></div>
                <p className="flex gap-2 text-sm"><MapPin size={16} className="mt-0.5 shrink-0 text-muted" />{j.address}{j.notes ? ` (${j.notes})` : ''}</p>
                <p className="text-sm text-muted">{j.items_summary}</p>
                {Number(j.cod_amount) > 0 && <p className="rounded-md bg-warnsoft px-2 py-1.5 text-sm text-warn">Collect cash: <b>{money(j.cod_amount)}</b></p>}
                <div className="grid grid-cols-2 gap-2">
                  <a href={mapsUrl(j.address)} target="_blank" rel="noreferrer" className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-line bg-surface text-sm font-medium"><Navigation size={16} />Directions</a>
                  {j.recipient_phone ? <a href={`tel:${j.recipient_phone}`} className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-line bg-surface text-sm font-medium"><Phone size={16} />Call</a> : <span />}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {j.status === 'assigned' && <Button size="lg" onClick={() => step(j, 'picked_up')}>Picked up</Button>}
                  {j.status !== 'in_transit' && <Button size="lg" onClick={() => step(j, 'in_transit')}>On the way</Button>}
                  <Button size="lg" variant="primary" className="col-span-2 min-h-12" onClick={() => setDeliver(j)}><Check size={18} />Delivered · customer sign-off</Button>
                  <Button className="col-span-2" onClick={() => setFail(j)}>Could not deliver</Button>
                </div>
              </Card>
            ))}
            </div>
            {done.length > 0 && (
              <section className="pt-2">
                <h2 className="mb-1 px-1 text-xs font-semibold uppercase tracking-wide text-muted">Recent</h2>
                <ul className="space-y-2">{done.map((j) => <li key={j.id} className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-sm"><span className="min-w-0"><span className="block truncate font-medium">{j.recipient_name}</span><span className="text-xs text-muted">{j.delivered_at ? fmtDateTime(j.delivered_at) : j.failure_reason}{j.provider ? ' · '+providerLabel(j.provider) : ''}</span><span className="block text-xs text-muted">{money(commissionRows.filter((c:any)=>c.delivery_job_id===j.id).reduce((n:number,c:any)=>n+Number(c.commission_amount||0),0))} commission</span></span><Badge tone={j.status === 'delivered' ? 'ok' : 'bad'}>{statusLabel(j.status)}</Badge></li>)}</ul>
              </section>
            )}
          </>
        )}
        </>}
        <p className="pb-4 pt-2 text-center text-[11px] text-muted">Keep this app open on the screen while you ride. If you switch to another app or lock the phone, your location stops reaching the pharmacy until you come back. Not installed? In Chrome tap ⋮ then “Install app” or “Add to Home screen”.</p>
      </main>

      <nav aria-label="Courier navigation" className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 pb-[max(env(safe-area-inset-bottom),6px)] pt-1.5 backdrop-blur">
        <div className={`mx-auto grid max-w-3xl gap-1 px-2 ${chatAllowed ? 'grid-cols-3' : 'grid-cols-2'}`}>
          {([['jobs', 'Deliveries', Truck], ['earnings', 'Earnings', Wallet], ['chat', 'Chat', MessagesSquare]] as const).filter(([k]) => k !== 'chat' || chatAllowed).map(([k, l, Icon]) => (
            <button key={k} onClick={() => goTab(k)} aria-current={tab === k ? 'page' : undefined} className={`flex flex-col items-center gap-0.5 rounded-xl py-1.5 text-[11px] font-semibold ${tab === k ? 'text-brand' : 'text-muted'}`}>
              <span className="relative"><Icon size={20} />{k === 'jobs' && active.length > 0 && <span className="absolute -right-2.5 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-bad px-1 text-[9px] text-white">{active.length}</span>}</span>{l}
            </button>
          ))}
        </div>
      </nav>
      {exitAsk && <ExitPrompt title="Leave AKAA PHARMACY Courier?" message={onRoadCount.current > 0 ? `You have ${onRoadCount.current} delivery on the road. Your live location is shared only while this app is open on the screen, so the pharmacy and the customer will stop seeing you move.` : undefined} onStay={() => { setExitAsk(false); guard.current?.stay(); }} onExit={() => { setExitAsk(false); void leaveApp(); }} />}
      {deliver && <SignOff job={deliver} online={online} onClose={() => setDeliver(null)} onDone={() => { setDeliver(null); jobs.reload(); }} />}
      {fail && (
        <Modal title="Could not deliver" onClose={() => setFail(null)} footer={<><Button onClick={() => setFail(null)}>Cancel</Button><Button variant="danger" disabled={!failText.trim()} onClick={() => step(fail, 'failed', failText)}>Mark failed</Button></>}>
          <Field label="What happened? *"><Textarea value={failText} onChange={(e) => setFailText(e.target.value)} placeholder="Customer unreachable, wrong address…" /></Field>
        </Modal>
      )}
    </div>
  );
}

function SignOff({ job, online, onClose, onDone }: { job: any; online: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const pad = useRef<SignaturePadHandle>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [cash, setCash] = useState(Number(job.cod_amount) > 0 ? String(job.cod_amount) : '');
  const [signed, setSigned] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!online) return toast('You need a connection to confirm a delivery. Try again when you have signal.', 'error');
    if (code.length !== 6) return toast('Enter the 6-digit code the customer received.', 'error');
    if (!name.trim()) return toast('Enter the name of the person who received it.', 'error');
    if (!signed) return toast('The customer must sign before you can confirm the delivery.', 'error');
    setBusy(true);
    let pos: GeolocationPosition | null = null;
    try { pos = await new Promise<GeolocationPosition>((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 15000, maximumAge: 20000 })); } catch { /* handled below */ }
    if (!pos) { setBusy(false); return toast('Your location is needed to confirm the delivery. Allow location for this app in the browser, then try again.', 'error'); }
    const { data: res, error } = await supabase.rpc('confirm_delivery', {
      p_job: job.id, p_code: code, p_recipient: name.trim(), p_collected: cash === '' ? null : Number(cash), p_photo: null,
      p_signature: pad.current?.toDataURL() ?? null, p_lat: pos.coords.latitude, p_lng: pos.coords.longitude,
    });
    setBusy(false);
    if (error) return toast(errMsg(error), 'error');
    if (res && res.ok === false) return toast(res.error || 'The delivery could not be confirmed.', 'error');
    toast('Delivery confirmed. Well done!');
    onDone();
  };

  return (
    <Modal title="Customer sign-off" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={submit}><CheckCircle2 size={16} />Confirm delivered</Button></>}>
      <div className="grid gap-3">
        <p className="text-sm text-muted">Deliver to <b className="text-fg">{job.recipient_name}</b>. Ask the customer for the 6-digit code they were sent, then let them sign. The signature and your location are both required.</p>
        <Field label="Customer's 6-digit code *"><Input inputMode="numeric" maxLength={6} autoFocus className="text-center text-xl tracking-[0.4em]" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field>
        <Field label="Received by (name) *"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {Number(job.cod_amount) > 0 && <Field label="Cash collected" hint={`Expected ${money(job.cod_amount)}. A difference is flagged for the office.`}><Input inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value.replace(/[^\d.]/g, ''))} /></Field>}
        {/* not wrapped in <Field>: a <label> would turn the lift of the finger into a click on "Clear signature" */}
        <div><p className="mb-1 text-sm font-medium">Customer signature *</p><SignaturePad ref={pad} onChange={(empty) => setSigned(!empty)} /></div>
        {!online && <p className="rounded-md bg-warnsoft p-2 text-xs text-warn">You are offline. Confirming a delivery needs a connection so the code can be checked.</p>}
      </div>
    </Modal>
  );
}
