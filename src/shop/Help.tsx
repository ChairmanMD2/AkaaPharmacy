import { useCallback, useEffect, useState } from 'react';
import { MessageCircle, Phone } from 'lucide-react';
import { supabase, errMsg } from '../lib/supabase';
import { ChatPanel } from '../chat/ChatPanel';
import { PHARMACY } from './contact';
import { Empty, Header } from './ui';

/** The customer's own chat with the pharmacy. */
export function Help({ meId, online, notify }: { meId: string; online: boolean; notify: (m: string) => void }) {
  const [room, setRoom] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const onError = useCallback((m: string) => notify(m), [notify]);
  useEffect(() => {
    if (!online) return;
    let alive = true;
    void supabase.rpc('chat_open_support').then(({ data, error }) => {
      if (!alive) return;
      if (error) { setUnavailable(true); if (!/does not exist|schema cache|Could not find/i.test(error.message)) notify(errMsg(error)); } else setRoom(data as string);
    });
    return () => { alive = false; };
  }, [online, notify]);

  return (
    <section className="mx-auto max-w-2xl">
      <Header eyebrow="AKAA PHARMACY" title="Chat with us" text="Ask about an order, a medicine or your delivery. A member of staff will reply here." />
      {room ? (
        <div className="h-[calc(100dvh-17rem)] min-h-[22rem] overflow-hidden rounded-2xl border border-slate-100 bg-white shadow-sm"><ChatPanel roomId={room} meId={meId} tone="shop" header={{ title: 'AKAA PHARMACY', subtitle: 'Our team replies here' }} fallbackName="AKAA PHARMACY" onError={onError} /></div>
      ) : (
        <Empty icon={<MessageCircle size={30} />} title={online ? (unavailable ? 'Chat is not available yet' : 'Opening chat…') : 'Chat needs an internet connection'}
          text="You can always call us."
          action={<div className="flex flex-wrap justify-center gap-2">{PHARMACY.phones.map((p) => <a key={p.href} href={p.href} className="inline-flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-2.5 text-sm font-bold text-emerald-900"><Phone size={15} />{p.label}</a>)}</div>} />
      )}
    </section>
  );
}
