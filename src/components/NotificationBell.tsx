import { useBackLayer } from '../lib/backstack';
import { useEffect, useRef, useState } from 'react';
import { Bell, BellOff, Check, Volume2, VolumeX } from 'lucide-react';
import { setSoundMuted, soundMuted, type AppNotification } from '../lib/notifications';
import { disablePush, enablePush, pushStatus, type PushStatus } from '../lib/push';

const dot: Record<AppNotification['severity'], string> = { info: 'bg-sky-500', success: 'bg-emerald-500', warning: 'bg-amber-500', urgent: 'bg-red-500' };
const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? 'now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
};

/** Bell with an unread count and a dropdown list. Used by the staff app, the courier app and the customer app. */
export function NotificationBell({ items, unread, onRead, onOpen, align = 'right', tone = 'staff' }: {
  items: AppNotification[]; unread: number; onRead: (ids?: string[]) => void; onOpen: (n: AppNotification) => void; align?: 'left' | 'right'; tone?: 'staff' | 'shop';
}) {
  const [open, setOpen] = useState(false);
  const [muted, setMuted] = useState(soundMuted());
  const [pushState, setPushState] = useState<PushStatus>('unsupported');
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMsg, setPushMsg] = useState('');
  useEffect(() => { if (open) void pushStatus().then(setPushState); }, [open]);
  const box = useRef<HTMLDivElement>(null);
  useBackLayer(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h);
  }, [open]);
  const btn = tone === 'shop' ? 'grid h-10 w-10 place-items-center rounded-full bg-emerald-50 text-emerald-800 hover:bg-emerald-100' : 'relative rounded-md p-2 text-muted hover:bg-surface2 hover:text-fg';
  return (
    <div className="relative" ref={box}>
      <button aria-label={unread ? `${unread} unread notifications` : 'Notifications'} aria-expanded={open} onClick={() => setOpen((o) => !o)} className={`relative ${btn}`}>
        <Bell size={tone === 'shop' ? 19 : 18} />
        {unread > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className={`fixed inset-x-3 top-[4.25rem] z-50 max-h-[80vh] overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-800 shadow-xl sm:absolute sm:inset-x-auto sm:top-auto sm:mt-2 sm:w-[22rem] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 ${align === 'right' ? 'sm:right-0' : 'sm:left-0'}`}>
          <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2 dark:border-slate-800">
            <p className="text-sm font-bold">Notifications</p>
            <div className="flex items-center gap-1">
              <button title={muted ? 'Turn sound on' : 'Turn sound off'} aria-label={muted ? 'Turn sound on' : 'Turn sound off'} onClick={() => { setSoundMuted(!muted); setMuted(!muted); }} className="rounded-md p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800">{muted ? <VolumeX size={15} /> : <Volume2 size={15} />}</button>
              {unread > 0 && <button onClick={() => onRead()} className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400"><Check size={13} />Mark all read</button>}
            </div>
          </div>
          {pushState !== 'unsupported' && (
            <div className="border-b border-slate-100 px-3 py-2 text-xs dark:border-slate-800">
              {pushState === 'on' ? (
                <div className="flex items-center justify-between gap-2 text-emerald-800 dark:text-emerald-300"><span className="flex items-center gap-1.5"><Bell size={13} />Alerts when the app is closed: on</span>
                  <button disabled={pushBusy} onClick={async () => { setPushBusy(true); await disablePush(); setPushState(await pushStatus()); setPushBusy(false); }} className="rounded-md px-2 py-1 font-semibold hover:bg-emerald-50 dark:hover:bg-slate-800">Turn off</button></div>
              ) : pushState === 'blocked' ? (
                <p className="flex items-center gap-1.5 text-amber-900 dark:text-amber-300"><BellOff size={13} />Alerts are blocked. Allow notifications for this app in your phone or browser settings.</p>
              ) : (
                <button disabled={pushBusy} onClick={async () => { setPushBusy(true); setPushMsg(''); const r = await enablePush(); if (!r.ok) setPushMsg(r.message ?? ''); setPushState(await pushStatus()); setPushBusy(false); }} className="flex w-full items-center gap-2 rounded-lg bg-amber-50 px-2 py-2 text-left text-amber-900 disabled:opacity-60 dark:bg-amber-950 dark:text-amber-200">
                  <BellOff size={14} className="shrink-0" /><span>{pushBusy ? 'Switching on…' : 'Turn on alerts for when the app is closed, so you hear about new activity straight away.'}</span>
                </button>
              )}
              {pushMsg && <p className="mt-1 text-red-700 dark:text-red-300">{pushMsg}</p>}
            </div>
          )}
          <ul className="max-h-[60vh] overflow-y-auto">
            {items.length === 0 && <li className="px-4 py-8 text-center text-sm text-slate-500">Nothing new yet.</li>}
            {items.map((n) => (
              <li key={n.id}>
                <button onClick={() => { onRead([n.id]); setOpen(false); onOpen(n); }} className={`flex w-full gap-3 px-3 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800 ${n.read_at ? 'opacity-60' : ''}`}>
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.read_at ? 'bg-slate-300' : dot[n.severity]}`} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2"><span className="truncate text-sm font-semibold">{n.title}</span><span className="shrink-0 text-[10px] text-slate-500">{ago(n.created_at)}</span></span>
                    {n.body && <span className="mt-0.5 line-clamp-2 block text-xs text-slate-600 dark:text-slate-400">{n.body}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
