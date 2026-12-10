import { LogOut } from 'lucide-react';

/** "Leave the app?" asked before the last Back press closes an installed app. Plain language, large buttons. */
export function ExitPrompt({ title = 'Leave the app?', message, onStay, onExit }: { title?: string; message?: string; onStay: () => void; onExit: () => void }) {
  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-slate-950/55 p-3 sm:items-center" role="alertdialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-sm rounded-3xl bg-white p-5 text-slate-800 shadow-2xl">
        <div className="mb-2 flex items-center gap-2"><span className="grid h-9 w-9 place-items-center rounded-full bg-emerald-50 text-emerald-800"><LogOut size={18} /></span><h2 className="text-lg font-extrabold">{title}</h2></div>
        {message && <p className="mb-4 text-sm text-slate-600">{message}</p>}
        <div className="grid grid-cols-2 gap-2">
          <button autoFocus onClick={onStay} className="h-12 rounded-xl bg-[#087b49] text-sm font-extrabold text-white">Stay</button>
          <button onClick={onExit} className="h-12 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700">Leave</button>
        </div>
      </div>
    </div>
  );
}
