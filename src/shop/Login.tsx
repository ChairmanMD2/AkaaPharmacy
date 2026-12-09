import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { supabase, errMsg } from '../lib/supabase';
import { AkaaBrand } from './Brand';
import { inputCls } from './ui';

export function CustomerLogin() {
  const { signIn, sendReset } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [mode, setMode] = useState<'login' | 'reset' | 'request'>('login');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [sent, setSent] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setMessage('');
    if (mode === 'request') {
      const { error } = await supabase.rpc('request_customer_account', { p_name: name, p_phone: phone || null, p_email: email, p_message: note || null });
      setBusy(false);
      if (error) { setMessage(errMsg(error)); return; }
      setSent(true); return;
    }
    const result = mode === 'login' ? await signIn(email, password) : await sendReset(email);
    setBusy(false);
    if (mode === 'reset' && !result) { setSent(true); return; }
    if (result) setMessage(result);
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[radial-gradient(circle_at_top_left,_#e8f5ed,_#f7faf8_55%,_#fff4f2)] p-4">
      <div className="w-full max-w-md overflow-hidden rounded-[28px] border border-emerald-100 bg-white shadow-[0_24px_70px_rgba(16,70,45,.12)]">
        <div className="border-b border-slate-100 bg-gradient-to-r from-emerald-50 via-white to-red-50 p-6 sm:p-7">
          <AkaaBrand size={54} />
          <h1 className="mt-5 text-2xl font-black text-slate-900">{mode === 'login' ? 'Welcome back' : mode === 'request' ? 'Ask for an account' : 'Reset your password'}</h1>
          <p className="mt-1 text-sm leading-6 text-slate-500">
            {mode === 'login' ? 'Sign in to order medicines, pay and follow your delivery.' : mode === 'request' ? 'Tell us who you are. The pharmacy will accept your request and send you your sign-in details.' : 'Enter the email address linked to your AKAA PHARMACY account.'}
          </p>
        </div>
        <div className="p-6 sm:p-7">
          {sent ? (
            <div className="space-y-4">
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm leading-6 text-emerald-900">{mode === 'request' ? <><b>Request received.</b><br />The pharmacy will contact you at {email} or by phone once your account is ready.</> : <><b>Check your email.</b><br />If an account exists for {email}, a reset link is on its way. Look in your spam folder too.</>}</div>
              <button onClick={() => { setMode('login'); setSent(false); setMessage(''); setName(''); setPhone(''); setNote(''); }} className="w-full rounded-xl bg-emerald-700 py-3 font-bold text-white">Back to sign in</button>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              {mode === 'request' && <>
                <label className="block text-sm font-semibold text-slate-700">Your name<input required minLength={2} value={name} onChange={(e) => setName(e.target.value)} className={inputCls} autoComplete="name" /></label>
                <label className="block text-sm font-semibold text-slate-700">Phone number<input value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} type="tel" autoComplete="tel" /></label>
              </>}
              <label className="block text-sm font-semibold text-slate-700">Email address
                <input required type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} />
              </label>
              {mode === 'login' && (
                <label className="block text-sm font-semibold text-slate-700">Password
                  <input required type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} />
                </label>
              )}
              {mode === 'request' && <label className="block text-sm font-semibold text-slate-700">Anything we should know? (optional)<textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} className={inputCls} /></label>}
              {message && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{message}</p>}
              <button disabled={busy} className="w-full rounded-xl bg-[#078b50] py-3.5 font-bold text-white shadow-sm transition hover:bg-emerald-800 disabled:opacity-60">
                {busy ? (mode === 'login' ? 'Signing in…' : 'Sending…') : mode === 'login' ? 'Sign in' : mode === 'request' ? 'Send my request' : 'Send reset link'}
              </button>
              <button type="button" onClick={() => { setMode(mode === 'login' ? 'reset' : 'login'); setMessage(''); }} className="w-full py-1 text-sm font-semibold text-emerald-800 hover:underline">
                {mode === 'login' ? 'Forgot password?' : 'Back to sign in'}
              </button>
              {mode === 'login' && <button type="button" onClick={() => { setMode('request'); setMessage(''); }} className="w-full py-1 text-sm font-semibold text-slate-600 hover:underline">New here? Ask for an account</button>}
            </form>
          )}
          <div className="mt-5 rounded-2xl border border-emerald-100 bg-emerald-50/70 p-3.5 text-xs leading-5 text-emerald-950">
            <ShieldCheck className="mr-1 inline" size={15} />Accounts are accepted by AKAA PHARMACY for your safety.
          </div>
        </div>
      </div>
    </div>
  );
}
