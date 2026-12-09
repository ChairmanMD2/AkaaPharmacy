import { useEffect } from 'react';

export function AkaaBrand({ compact = false, size = 44 }: { compact?: boolean; size?: number }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <svg width={size} height={size} viewBox="0 0 80 80" aria-label="AKAA PHARMACY Rx logo" role="img" className="shrink-0">
        <path d="M29 4h22v24h25v22H51v26H29V50H4V28h25z" fill="#078b50" />
        <text x="40" y="46" textAnchor="middle" fontFamily="Arial,sans-serif" fontWeight="700" fontSize="20" fill="#fff">Rx</text>
      </svg>
      <div className="min-w-0 leading-tight">
        <p className="truncate text-[15px] font-black tracking-tight text-[#c52d24] sm:text-lg">AKAA PHARMACY</p>
        {!compact && <p className="truncate text-[9px] font-extrabold tracking-[.13em] text-[#078b50] sm:text-[10px]">AKAA-FIRST ENTERPRISE LTD</p>}
      </div>
    </div>
  );
}

/** Points the browser at the customer app manifest (installable on phones) while the shop is open. */
export function ShopManifest() {
  useEffect(() => {
    let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!link) { link = document.createElement('link'); link.rel = 'manifest'; document.head.appendChild(link); }
    const el = link, previousTitle = document.title;
    el.href = '/shop.webmanifest';
    document.title = 'AKAA PHARMACY | Online Store';
    return () => { el.href = '/manifest.webmanifest'; document.title = previousTitle; };
  }, []);
  return null;
}
