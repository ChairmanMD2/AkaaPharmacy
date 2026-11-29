import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Eraser } from 'lucide-react';

export interface SignaturePadHandle { isEmpty: () => boolean; toDataURL: () => string | null; clear: () => void }

/** A box the customer signs in with a finger or mouse. Returns a small PNG (kept under ~40 KB). */
export const SignaturePad = forwardRef<SignaturePadHandle, { onChange?: (empty: boolean) => void }>(function SignaturePad({ onChange }, ref) {
  const cv = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);
  const setE = (v: boolean) => { setEmpty(v); onChange?.(v); };

  useEffect(() => {
    const c = cv.current!;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = c.clientWidth, h = c.clientHeight;
    c.width = w * dpr; c.height = h * dpr;
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr); g.lineWidth = 2.5; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#0f172a';
  }, []);

  const pt = (e: React.PointerEvent) => { const r = cv.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
  const down = (e: React.PointerEvent) => { drawing.current = true; try { cv.current!.setPointerCapture(e.pointerId); } catch { /* some browsers refuse; drawing still works */ } const g = cv.current!.getContext('2d')!; const [x, y] = pt(e); g.beginPath(); g.moveTo(x, y); g.lineTo(x + 0.01, y + 0.01); g.stroke(); setE(false); };
  const move = (e: React.PointerEvent) => { if (!drawing.current) return; const g = cv.current!.getContext('2d')!; const [x, y] = pt(e); g.lineTo(x, y); g.stroke(); };
  const up = () => { drawing.current = false; };
  const clear = () => { const c = cv.current!; c.getContext('2d')!.clearRect(0, 0, c.width, c.height); setE(true); };

  useImperativeHandle(ref, () => ({
    isEmpty: () => empty,
    clear,
    toDataURL: () => {
      if (empty) return null;
      const c = cv.current!;
      const out = document.createElement('canvas');            // shrink to a compact picture for storage
      const scale = Math.min(1, 480 / c.width);
      out.width = Math.round(c.width * scale); out.height = Math.round(c.height * scale);
      const g = out.getContext('2d')!;
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, out.width, out.height);
      g.drawImage(c, 0, 0, out.width, out.height);
      return out.toDataURL('image/png');
    },
  }), [empty]);

  return (
    <div>
      <div className="relative">
        <canvas ref={cv} aria-label="Customer signature" className="h-40 w-full touch-none rounded-lg border-2 border-dashed border-line bg-white" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
        {empty && <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-slate-400">Customer signs here</span>}
      </div>
      <button type="button" className="mt-1 inline-flex items-center gap-1 text-xs text-muted hover:text-fg" onClick={clear}><Eraser size={13} />Clear signature</button>
    </div>
  );
});
