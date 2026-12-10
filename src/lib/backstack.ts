/**
 * Step-by-step "Back" for the phone's back button / browser back, in every app.
 *
 *  1. Layers  – anything that sits on top of a screen (a pop-up, a side drawer, the menu, a bottom sheet) takes
 *               one history step when it opens, so Back closes it and stays on the same screen.
 *  2. Typing  – if a text box that has text in it still has focus, Back clears that text first (one step) and only
 *               the next Back leaves the screen. (Android already uses the first Back to hide the keyboard.)
 *  3. Exit    – the customer and courier apps, when installed, ask before the last Back would close them.
 *
 * It listens in the capture phase on `window`, ahead of the router, and swallows only the pops it handles itself.
 */
import { useEffect, useRef } from 'react';

type Layer = { id: number; close: () => void };
const layers: Layer[] = [];
let seq = 0;
let swallow = 0;            // pops we caused ourselves (undoing a step, closing a layer by code) that nobody else should see
let started = false;
let pendingBack: boolean | null = null;   // direction of the traversal that is about to raise popstate (Navigation API; null = unknown)

type Nav = { currentEntry?: { index: number } | null } & EventTarget;
const nav = (): Nav | undefined => (window as unknown as { navigation?: Nav }).navigation;

const TEXT_TYPES = new Set(['text', 'search', 'email', 'tel', 'url', 'password', 'number', '']);
type Field = HTMLInputElement | HTMLTextAreaElement;
const isTextField = (el: Element | null): el is Field => {
  if (!el) return false;
  if (el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && TEXT_TYPES.has((el as HTMLInputElement).type);
};
// Some browsers move focus off the text box just before they report Back, so remember the box the person was typing in.
let lastField: Field | null = null;
let blurredAt = 0;
function trackFocus() {
  document.addEventListener('focusin', (e) => { const t = e.target as Element; if (isTextField(t)) { lastField = t; blurredAt = 0; } }, true);
  document.addEventListener('focusout', (e) => { if (e.target === lastField) blurredAt = Date.now(); }, true);
}
function typedField(): Field | null {
  const el = lastField;
  if (!el || !el.isConnected || el.readOnly || el.disabled || !el.value) return null;
  const active = document.activeElement === el;
  return active || (blurredAt > 0 && Date.now() - blurredAt < 700) ? el : null;
}
/** Clear a field in a way React notices (it listens for the input event, not for .value changes). */
function clearField(el: Field) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, '');
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function onPop(e: PopStateEvent) {
  const wentBack = pendingBack ?? true;
  pendingBack = null;

  if (swallow > 0) { swallow--; e.stopImmediatePropagation(); return; }

  // 1. a layer's own history entry was just left: close that layer and nothing else
  const top = layers[layers.length - 1];
  const cur = (window.history.state as { akaLayer?: number } | null)?.akaLayer;
  if (top && cur !== top.id && wentBack) {
    e.stopImmediatePropagation();
    layers.pop();
    top.close();
    return;
  }
  // an entry left behind by a layer that was closed after the page had already moved on: step over it
  if (cur && !layers.some((l) => l.id === cur) && wentBack) {
    e.stopImmediatePropagation();
    swallow = 0;
    window.history.back();
    return;
  }

  // 2. text in a focused box: clear it, stay on this screen
  if (wentBack) {
    const field = typedField();
    if (field) {
      e.stopImmediatePropagation();
      clearField(field);
      swallow++;                      // the undo below raises one more pop
      window.history.go(1);
    }
  }
}

export function startBackStack() {
  if (started || typeof window === 'undefined') return;
  started = true;
  trackFocus();
  window.addEventListener('popstate', onPop, true);
  // the browser tells us, before popstate, which way a history traversal is going
  nav()?.addEventListener?.('navigate', (ev) => {
    const e = ev as unknown as { navigationType?: string; destination?: { index: number } };
    const cur = nav()?.currentEntry?.index;
    pendingBack = e.navigationType === 'traverse' && e.destination && cur != null ? e.destination.index < cur : null;
  });
}

/** Put a layer on the history. Returns a function that closes it from code (Cancel button, after saving, …). */
function pushLayer(close: () => void): () => void {
  startBackStack();
  const id = ++seq;
  const layer: Layer = { id, close };
  layers.push(layer);
  window.history.pushState({ ...(window.history.state ?? {}), akaBase: false, akaLayer: id }, '');
  return () => {
    const i = layers.indexOf(layer);
    if (i < 0) return;                         // already closed by Back
    layers.splice(i, 1);
    const onTop = (window.history.state as { akaLayer?: number } | null)?.akaLayer === id;
    if (onTop) { swallow++; window.history.back(); }   // remove its history step without touching the screen underneath
  };
}

/** While `open` is true, Back closes this layer (calls onClose) instead of leaving the screen. */
export function useBackLayer(open: boolean, onClose: () => void) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const release = pushLayer(() => closeRef.current());
    return release;
  }, [open]);
}

/* ------------------------------------------------------------------ exit guard */

export const isInstalledApp = () => {
  try {
    return window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true
      || /(^|[?&])source=pwa/.test(window.location.search);
  } catch { return false; }
};

/**
 * Keeps one spare history step above the first screen so the last Back is caught, then calls onExitAttempt.
 * `atRoot()` says whether the visible screen is the app's home; if it is not, Back first goes home.
 * Returns { stay() } to put the spare step back after the person chooses to stay.
 */
export function installExitGuard(opts: { atRoot: () => boolean; goHome: () => void; onExitAttempt: () => void }) {
  startBackStack();
  const guard = () => { window.history.pushState({ ...(window.history.state ?? {}), akaBase: false, akaGuard: true }, ''); };
  const st0 = window.history.state as { akaGuard?: boolean } | null;
  if (!st0?.akaGuard) {                       // (React runs effects twice in development: only set up once)
    window.history.replaceState({ ...(window.history.state ?? {}), akaBase: true }, '');
    guard();
  }
  const h = () => {
    const st = window.history.state as { akaBase?: boolean } | null;
    if (!st?.akaBase) return;
    if (layers.length) return;
    if (!opts.atRoot()) { opts.goHome(); window.history.replaceState({ ...(window.history.state ?? {}), akaBase: true }, ''); guard(); return; }
    opts.onExitAttempt();
  };
  // runs after the capture handler above, so layers/typing have already had their turn
  window.addEventListener('popstate', h);
  return { stay: guard, dispose: () => window.removeEventListener('popstate', h) };
}

/** Leave the app: the native shell can close itself; a web app can only step back past its first page. */
export async function leaveApp() {
  try {
    const { Capacitor } = await import('@capacitor/core');
    if (Capacitor.isNativePlatform()) { const { App } = await import('@capacitor/app'); await App.exitApp(); return; }
  } catch { /* not native */ }
  try { window.close(); } catch { /* only works for windows a script opened */ }
  window.history.back();
}
