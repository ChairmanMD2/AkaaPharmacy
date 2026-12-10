import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, Check, CheckCheck, Clock, Send, TriangleAlert } from 'lucide-react';
import { supabase, errMsg } from '../lib/supabase';
import { playChime } from '../lib/notifications';

export type ChatMessage = { id: string; room_id: string; sender_id: string; body: string; created_at: string; state?: 'sending' | 'failed' };
export type RoomInfo = { id: string; kind: 'team' | 'direct' | 'support'; title: string; last_body: string | null; last_at: string; unread: number };

const hm = (iso: string) => new Date(iso).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' });
const dayKey = (iso: string) => new Date(iso).toDateString();
function dayLabel(iso: string): string {
  const d = new Date(iso), today = new Date();
  const diff = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric', month: 'short' });
}

const COLOURS = ['bg-emerald-600', 'bg-sky-600', 'bg-violet-600', 'bg-amber-600', 'bg-rose-600', 'bg-teal-600', 'bg-indigo-600', 'bg-orange-600'];
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
/** A round badge with the person's initials; the colour is always the same for the same name. */
export function Avatar({ name, size = 36, className = '' }: { name: string; size?: number; className?: string }) {
  let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return <span aria-hidden className={`grid shrink-0 place-items-center rounded-full font-bold text-white ${COLOURS[h % COLOURS.length]} ${className}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }}>{initials(name)}</span>;
}

export type ChatHeader = { title: string; subtitle?: string };

/**
 * One conversation: who you are talking to, the messages (grouped by sender, with times and day dividers), live updates
 * and a box to reply. Used by staff, riders and the customer's help tab.
 */
export function ChatPanel({ roomId, meId, names, header, fallbackName = 'Colleague', tone = 'staff', onBack, onError }: {
  roomId: string; meId: string; names?: Record<string, string>; header?: ChatHeader; fallbackName?: string; tone?: 'staff' | 'shop'; onBack?: () => void; onError: (m: string) => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [ownNames, setOwnNames] = useState<Record<string, string>>({});
  const [newBelow, setNewBelow] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(true);
  const shop = tone === 'shop';

  const read = useCallback(() => { void supabase.rpc('chat_mark_read', { p_room: roomId }); }, [roomId]);

  // Colleagues' names, when the screen did not bring them (riders' team chat).
  useEffect(() => {
    if (names || shop) return;
    let alive = true;
    void supabase.rpc('chat_staff_directory').then(({ data }) => { if (alive && Array.isArray(data)) setOwnNames(Object.fromEntries((data as { id: string; full_name: string }[]).map((p) => [p.id, p.full_name]))); });
    return () => { alive = false; };
  }, [names, shop]);
  const nameOf = (id: string) => names?.[id] ?? ownNames[id] ?? fallbackName;

  useEffect(() => {
    let alive = true;
    setMessages([]); setLoading(true);
    void supabase.from('chat_messages').select('id,room_id,sender_id,body,created_at').eq('room_id', roomId).order('created_at', { ascending: false }).limit(100).then(({ data, error }) => {
      if (!alive) return;
      if (error) onError(errMsg(error)); else setMessages(((data ?? []) as ChatMessage[]).reverse());
      setLoading(false); read();
    });
    const ch = supabase.channel('chat-' + roomId)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages', filter: 'room_id=eq.' + roomId }, (p) => {
        const m = p.new as ChatMessage;
        setMessages((cur) => (cur.some((x) => x.id === m.id) ? cur : [...cur, m]));
        if (m.sender_id !== meId) { playChime('info'); read(); }
      })
      .subscribe();
    return () => { alive = false; void supabase.removeChannel(ch); };
  }, [roomId, meId, read, onError]);

  const toEnd = (smooth = true) => { const el = scroller.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' }); };
  const onScroll = () => {
    const el = scroller.current; if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (atBottom.current) setNewBelow(false);
  };
  useLayoutEffect(() => {
    if (loading) return;
    const last = messages[messages.length - 1];
    if (!last) return;
    if (atBottom.current || last.sender_id === meId) toEnd(messages.length > 1); else setNewBelow(true);
  }, [messages.length, loading, meId]);
  useEffect(() => { if (!loading) toEnd(false); }, [loading]);

  const grow = () => { const el = box.current; if (!el) return; el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 120) + 'px'; };
  useEffect(grow, [text]);

  const deliver = async (tmpId: string, body: string) => {
    const { data, error } = await supabase.rpc('chat_send', { p_room: roomId, p_body: body });
    if (error) {
      setMessages((cur) => cur.map((m) => (m.id === tmpId ? { ...m, state: 'failed' } : m)));
      return onError(errMsg(error));
    }
    const realId = data as string;
    setMessages((cur) => (cur.some((m) => m.id === realId) ? cur.filter((m) => m.id !== tmpId) : cur.map((m) => (m.id === tmpId ? { ...m, id: realId, state: undefined } : m))));
  };
  const send = () => {
    const body = text.trim();
    if (!body) return;
    const tmpId = 'tmp-' + crypto.randomUUID();
    setMessages((cur) => [...cur, { id: tmpId, room_id: roomId, sender_id: meId, body, created_at: new Date().toISOString(), state: 'sending' }]);
    setText('');
    void deliver(tmpId, body);
    box.current?.focus();
  };
  const retry = (m: ChatMessage) => { setMessages((cur) => cur.map((x) => (x.id === m.id ? { ...x, state: 'sending' } : x))); void deliver(m.id, m.body); };
  const discard = (m: ChatMessage) => setMessages((cur) => cur.filter((x) => x.id !== m.id));

  const c = shop
    ? { head: 'bg-white border-slate-100', mine: 'bg-emerald-700 text-white', theirs: 'bg-white text-slate-800 ring-1 ring-slate-100', pill: 'bg-slate-100 text-slate-500', send: 'bg-emerald-700', field: 'border-slate-200 bg-slate-50 text-slate-900 focus:border-emerald-600', bg: 'bg-[#eef4f0]', sub: 'text-slate-500', title: 'text-slate-900' }
    : { head: 'bg-surface border-line', mine: 'bg-brand text-brand-fg', theirs: 'bg-surface text-fg ring-1 ring-line', pill: 'bg-surface2 text-muted', send: 'bg-brand text-brand-fg', field: 'border-line bg-surface2 text-fg focus:border-brand', bg: 'bg-surface2/60', sub: 'text-muted', title: 'text-fg' };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {header && (
        <div className={`flex items-center gap-3 border-b px-3 py-2.5 ${c.head}`}>
          {onBack && <button onClick={onBack} aria-label="Back to conversations" className={`-ml-1 rounded-full px-2 py-1 text-xl leading-none md:hidden ${c.sub}`}>‹</button>}
          <Avatar name={header.title} size={40} />
          <div className="min-w-0"><p className={`truncate text-sm font-bold ${c.title}`}>{header.title}</p>{header.subtitle && <p className={`truncate text-xs ${c.sub}`}>{header.subtitle}</p>}</div>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <div ref={scroller} onScroll={onScroll} className={`h-full overflow-y-auto px-3 py-3 ${c.bg}`} aria-live="polite">
          {loading && <p className="py-8 text-center text-sm opacity-60">Loading messages…</p>}
          {!loading && messages.length === 0 && (
            <div className="mx-auto mt-10 max-w-xs text-center">
              <Avatar name={header?.title ?? 'Chat'} size={56} className="mx-auto" />
              <p className={`mt-3 text-sm font-bold ${c.title}`}>{header ? `Start the conversation with ${header.title}` : 'No messages yet'}</p>
              <p className={`mt-1 text-xs ${c.sub}`}>Type a message below and press send.</p>
            </div>
          )}
          {messages.map((m, i) => {
            const prev = messages[i - 1], next = messages[i + 1];
            const isMine = m.sender_id === meId;
            const newDay = !prev || dayKey(prev.created_at) !== dayKey(m.created_at);
            const groupStart = newDay || prev.sender_id !== m.sender_id || new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() > 5 * 60000;
            const groupEnd = !next || next.sender_id !== m.sender_id || dayKey(next.created_at) !== dayKey(m.created_at) || new Date(next.created_at).getTime() - new Date(m.created_at).getTime() > 5 * 60000;
            const who = nameOf(m.sender_id);
            return (
              <div key={m.id} className={groupStart ? 'mt-3' : 'mt-0.5'}>
                {newDay && <p className="mb-2 text-center"><span className={`inline-block rounded-full px-3 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${c.pill}`}>{dayLabel(m.created_at)}</span></p>}
                <div className={`flex items-end gap-2 ${isMine ? 'justify-end' : 'justify-start'}`}>
                  {!isMine && <span className="w-7 shrink-0">{groupEnd && <Avatar name={who} size={28} />}</span>}
                  <div className={`max-w-[80%] ${isMine ? 'items-end' : 'items-start'} flex flex-col`}>
                    {!isMine && groupStart && <p className={`mb-0.5 ml-1 text-[11px] font-bold ${c.sub}`}>{who}</p>}
                    <div className={`whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm leading-5 shadow-sm ${isMine ? `${c.mine} ${groupEnd ? 'rounded-br-md' : ''}` : `${c.theirs} ${groupEnd ? 'rounded-bl-md' : ''}`} ${m.state === 'sending' ? 'opacity-70' : ''}`}>{m.body}</div>
                    {(groupEnd || m.state) && (
                      <p className={`mt-0.5 flex items-center gap-1 px-1 text-[10px] ${m.state === 'failed' ? 'text-red-600' : c.sub}`}>
                        {m.state === 'sending' ? <><Clock size={10} />Sending…</>
                          : m.state === 'failed' ? <><TriangleAlert size={10} />Not sent. <button className="font-bold underline" onClick={() => retry(m)}>Try again</button> · <button className="underline" onClick={() => discard(m)}>Remove</button></>
                          : <>{hm(m.created_at)}{isMine && (m.id.startsWith('tmp-') ? <Check size={11} /> : <CheckCheck size={11} aria-label="Sent" />)}</>}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        {newBelow && <button onClick={() => { toEnd(); setNewBelow(false); }} className={`absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full px-3 py-1.5 text-xs font-bold text-white shadow-lg ${c.send}`}><ArrowDown size={13} />New messages</button>}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); send(); }} className={`flex items-end gap-2 border-t p-2 ${c.head}`}>
        <textarea ref={box} value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={2000} placeholder="Write a message…" aria-label="Message"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(min-width: 640px)').matches) { e.preventDefault(); send(); } }}
          className={`max-h-[120px] min-h-10 flex-1 resize-none rounded-2xl border px-3.5 py-2 text-sm outline-none ${c.field}`} />
        <button disabled={!text.trim()} aria-label="Send message" className={`grid h-10 w-10 shrink-0 place-items-center rounded-full text-white transition active:scale-95 disabled:opacity-40 ${c.send}`}><Send size={17} /></button>
      </form>
    </div>
  );
}
