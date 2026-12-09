import { useCallback, useEffect, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { supabase, errMsg } from '../lib/supabase';
import { playChime } from '../lib/notifications';

export type ChatMessage = { id: string; room_id: string; sender_id: string; body: string; created_at: string };
export type RoomInfo = { id: string; kind: 'team' | 'direct' | 'support'; title: string; last_body: string | null; last_at: string; unread: number };

const hm = (iso: string) => new Date(iso).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' });
const day = (iso: string) => new Date(iso).toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric', month: 'short' });

/** One conversation: history, live updates, and a box to reply. Used by staff and by the customer's help tab. */
export function ChatPanel({ roomId, meId, names, tone = 'staff', onError }: { roomId: string; meId: string; names?: Record<string, string>; tone?: 'staff' | 'shop'; onError: (m: string) => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const end = useRef<HTMLDivElement>(null);

  const read = useCallback(() => { void supabase.rpc('chat_mark_read', { p_room: roomId }); }, [roomId]);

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

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [messages.length, loading]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    const { error } = await supabase.rpc('chat_send', { p_room: roomId, p_body: body });
    setSending(false);
    if (error) return onError(errMsg(error));
    setText('');
  };

  const mine = tone === 'shop' ? 'bg-emerald-700 text-white' : 'bg-brand text-brand-fg';
  const theirs = tone === 'shop' ? 'bg-slate-100 text-slate-800' : 'bg-surface2 text-fg';
  let lastDay = '';
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3" aria-live="polite">
        {loading && <p className="py-6 text-center text-sm opacity-60">Loading…</p>}
        {!loading && messages.length === 0 && <p className="py-6 text-center text-sm opacity-60">No messages yet. Say hello.</p>}
        {messages.map((m) => {
          const d = day(m.created_at), header = d !== lastDay; lastDay = d;
          const isMine = m.sender_id === meId;
          return (
            <div key={m.id}>
              {header && <p className="my-2 text-center text-[10px] font-semibold uppercase tracking-wider opacity-50">{d}</p>}
              <div className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${isMine ? mine : theirs}`}>
                  {!isMine && names?.[m.sender_id] && <p className="mb-0.5 text-[11px] font-bold opacity-70">{names[m.sender_id]}</p>}
                  <p className="whitespace-pre-wrap break-words">{m.body}</p>
                  <p className="mt-0.5 text-right text-[10px] opacity-60">{hm(m.created_at)}</p>
                </div>
              </div>
            </div>
          );
        })}
        <div ref={end} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void send(); }} className="flex items-end gap-2 border-t border-slate-200/60 p-2 dark:border-slate-700/60">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={2000} placeholder="Write a message…" aria-label="Message"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
          className="max-h-28 min-h-10 flex-1 resize-none rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100" />
        <button disabled={sending || !text.trim()} aria-label="Send" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-700 text-white disabled:opacity-40"><Send size={17} /></button>
      </form>
    </div>
  );
}
