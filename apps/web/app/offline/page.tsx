/**
 * SafePune — Offline fallback
 * ============================
 * FILE: apps/web/app/offline/page.tsx
 *
 * Served by public/sw.js (production only) when a page navigation fails
 * because there is no connection. Fully static, so the service worker can
 * pre-cache it. "Call 112" is a tel: link: it works without data.
 */

'use client';

import { cssColor } from '@/lib/theme';

export default function OfflinePage() {
  return (
    <main className="min-h-screen flex items-center justify-center px-6 bg-canvas">
      <div className="w-full max-w-sm flex flex-col items-center gap-6 text-center">
        <div className="w-14 h-14 rounded-2xl bg-overlay/[0.04] border border-line/[0.08]
          flex items-center justify-center" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('ink-400')} strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" className="w-7 h-7">
            <line x1="1" y1="1" x2="23" y2="23"/>
            <path d="M16.72 11.06A10.94 10.94 0 0119 12.55M5 12.55a10.94 10.94 0 015.17-2.39M10.71 5.05A16 16 0 0122.58 9M1.42 9a15.91 15.91 0 014.7-2.88M8.53 16.11a6 6 0 016.95 0"/>
            <line x1="12" y1="20" x2="12.01" y2="20"/>
          </svg>
        </div>

        <div>
          <h1 className="text-2xl font-bold tracking-tight text-ink">You&rsquo;re offline</h1>
          <p className="mt-2 text-sm text-ink-500 leading-relaxed">
            SafePune needs a connection for scores, maps and routes. In an emergency,
            calling 112 still works without mobile data.
          </p>
        </div>

        <a
          href="tel:112"
          className="w-full h-12 rounded-2xl font-semibold text-sm flex items-center justify-center gap-2
            bg-danger-600 hover:bg-danger-500 text-on-accent
            focus:outline-none focus-visible:ring-2 focus-visible:ring-danger-400"
          aria-label="Call 112, India emergency number"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
            <path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07 19.5 19.5 0 01-6-6 19.79 19.79 0 01-3.07-8.67A2 2 0 014.11 2h3a2 2 0 012 1.72c.13.96.36 1.9.7 2.81a2 2 0 01-.45 2.11L8.09 9.91a16 16 0 006 6l1.27-1.27a2 2 0 012.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0122 16.92z"/>
          </svg>
          Call 112
        </a>

        <button
          type="button"
          onClick={() => window.location.reload()}
          className="w-full h-12 rounded-2xl font-semibold text-sm border border-line/10
            text-ink-200 hover:border-line/25 bg-overlay/[0.04]
            focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
        >
          Retry
        </button>
      </div>
    </main>
  );
}
