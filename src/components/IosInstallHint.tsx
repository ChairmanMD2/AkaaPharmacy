import { useEffect, useState } from 'react';
import { Share, X } from 'lucide-react';
import { isInstalledApp } from '../lib/backstack';

const KEY = 'akaa_ios_install_hint';
const QUIET_DAYS = 30;

/** iPhones and iPads have no install button, so once in a while we show where it is. Shown only in Safari (not once installed). */
export function isAppleTouchDevice() {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); // iPadOS says "Mac"
}

export function IosInstallHint({ appName }: { appName: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!isAppleTouchDevice() || isInstalledApp()) return;
    try { const at = Number(localStorage.getItem(KEY) ?? 0); if (at && Date.now() - at < QUIET_DAYS * 86400000) return; } catch { /* private mode: just show it */ }
    const t = setTimeout(() => setShow(true), 4000);
    return () => clearTimeout(t);
  }, []);
  if (!show) return null;
  const close = () => { setShow(false); try { localStorage.setItem(KEY, String(Date.now())); } catch { /* ignore */ } };
  return (
    <div role="status" className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+5.5rem)] z-50 mx-auto flex max-w-md items-start gap-3 rounded-2xl border border-line bg-surface p-3 text-sm shadow-card sm:bottom-6 no-print">
      <Share size={18} className="mt-0.5 shrink-0 text-brand" aria-hidden />
      <p className="min-w-0 flex-1 leading-5">Put <b>{appName}</b> on your Home Screen: tap <b>Share</b>, then <b>Add to Home Screen</b>.</p>
      <button onClick={close} aria-label="Close" className="-m-1 grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted hover:bg-surface2"><X size={16} /></button>
    </div>
  );
}
