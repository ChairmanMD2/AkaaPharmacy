import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MessageSquarePlus, Users } from 'lucide-react';
import { Badge, Card, Empty, ErrorBox, PageHeader, Select, Spinner } from '../components/ui';
import { useToast } from '../components/toast';
import { useAuth } from '../lib/auth';
import { useOnline } from '../lib/hooks';
import { errMsg, supabase } from '../lib/supabase';
import { Avatar, ChatPanel, type RoomInfo } from '../chat/ChatPanel';
import { ROLE_LABEL } from '../lib/types';

/** Staff chat: the team room, private messages between colleagues, and customer help threads. */
export default function Chat() {
  const { profile } = useAuth();
  const toast = useToast();
  const online = useOnline();
  const [params, setParams] = useSearchParams();
  const [rooms, setRooms] = useState<RoomInfo[]>([]);
  const [people, setPeople] = useState<{ id: string; full_name: string; role: string }[]>([]);
  const [active, setActive] = useState<string | null>(params.get('room'));
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const onError = useCallback((m: string) => toast(m, 'error'), [toast]);

  const load = useCallback(async () => {
    if (!online) { setLoading(false); return; }
    const [o, p] = await Promise.all([supabase.rpc('chat_overview'), supabase.rpc('chat_staff_directory')]);
    if (o.error) { setError(errMsg(o.error)); setLoading(false); return; }
    let list = ((o.data ?? []) as RoomInfo[]);
    if (!list.some((r) => r.kind === 'team')) {
      const t = await supabase.rpc('chat_team_room');
      if (!t.error) list = ((await supabase.rpc('chat_overview')).data ?? []) as RoomInfo[];
    }
    setRooms(list); setPeople(((p.data ?? []) as any[])); setError(''); setLoading(false);
    setActive((cur) => cur ?? list.find((r) => r.kind === 'team')?.id ?? list[0]?.id ?? null);
  }, [online]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const t = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 20000); return () => window.clearInterval(t); }, [load]);
  useEffect(() => { if (params.get('room')) { setActive(params.get('room')); setParams({}, { replace: true }); } }, [params, setParams]);

  const startDirect = async (userId: string) => {
    if (!userId) return;
    const { data, error: e } = await supabase.rpc('chat_open_direct', { p_user: userId });
    if (e) return toast(errMsg(e), 'error');
    await load(); setActive(data as string);
  };

  const names = useMemo(() => Object.fromEntries([...people.map((p) => [p.id, p.full_name]), [profile?.id ?? '', 'You']]), [people, profile?.id]);
  if (!online && !rooms.length) return <Card><Empty title="Chat needs an internet connection" hint="Reconnect to read and send messages." /></Card>;
  if (loading) return <Spinner />;
  if (error) return <ErrorBox message={error} onRetry={load} />;
  const current = rooms.find((r) => r.id === active);
  const kindLabel = { team: 'Team', direct: 'Private', support: 'Customer' } as const;
  const when = (iso: string) => { const d = new Date(iso); return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short' }); };

  return (
    <>
      <PageHeader title="Chat" subtitle="Talk to colleagues and answer customers" />
      <Card className="grid h-[calc(100dvh-11rem)] min-h-[26rem] grid-cols-1 overflow-hidden md:grid-cols-[18rem_1fr]">
        <aside className={`min-h-0 flex-col border-b border-line md:flex md:border-b-0 md:border-r ${active ? 'hidden md:flex' : 'flex'}`}>
          <div className="border-b border-line p-2">
            <label className="flex items-center gap-2 text-xs font-semibold text-muted"><MessageSquarePlus size={14} />New private message</label>
            <Select value="" onChange={(e) => void startDirect(e.target.value)}><option value="">Choose a colleague…</option>{people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</Select>
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {rooms.map((r) => (
              <li key={r.id}>
                <button onClick={() => setActive(r.id)} className={`flex w-full items-start gap-2 border-b border-line px-3 py-2.5 text-left hover:bg-surface2 ${r.id === active ? 'bg-brandsoft' : ''}`}>
                  {r.kind === 'team' ? <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand text-brand-fg"><Users size={18} /></span> : <Avatar name={r.title} size={40} />}
                  <span className="min-w-0 flex-1"><span className="flex items-center justify-between gap-2"><span className={`truncate text-sm ${r.unread > 0 ? 'font-extrabold' : 'font-semibold'}`}>{r.title}</span><span className="flex shrink-0 items-center gap-1.5"><span className="text-[10px] text-muted">{when(r.last_at)}</span>{r.unread > 0 && <Badge tone="brand">{r.unread}</Badge>}</span></span>
                    <span className={`block truncate text-xs ${r.unread > 0 ? 'font-semibold text-fg' : 'text-muted'}`}>{r.last_body ?? kindLabel[r.kind]}</span></span>
                </button>
              </li>
            ))}
            {rooms.length === 0 && <li className="p-4 text-sm text-muted">No conversations yet.</li>}
          </ul>
        </aside>
        <section className={`min-h-0 flex-col ${active ? 'flex' : 'hidden md:flex'}`}>
          {current ? <div className="min-h-0 flex-1">
            <ChatPanel key={current.id} roomId={current.id} meId={profile!.id} names={names} onError={onError} onBack={() => setActive(null)}
              header={{ title: current.title, subtitle: current.kind === 'team' ? `Everyone on the team · ${people.length + 1} people` : current.kind === 'support' ? 'Customer · help chat' : (ROLE_LABEL[people.find((p) => p.full_name === current.title)?.role as keyof typeof ROLE_LABEL] ?? 'Private message') }}
              fallbackName={current.kind === 'support' ? current.title : 'Colleague'} />
          </div> : <div className="grid flex-1 place-items-center text-sm text-muted">Choose a conversation</div>}
        </section>
      </Card>
    </>
  );
}
