/**
 * SafePune — frame for the public text pages (/learn-more, /privacy, /terms)
 * FILE: apps/web/components/site/InfoPage.tsx
 *
 * Same header, footer and colours as the landing page. Static apart from the
 * theme menu: no map, no login state, no API calls. So it looks the same logged in and logged out.
 */

import type { ReactNode } from 'react';

import { ThemeMenu } from '@/components/ui/ThemeToggle';

const NAV_LINKS = [
  { label: 'Dashboard', href: '/dashboard' },
  { label: 'Heatmap',   href: '/heatmap' },
  { label: 'Routes',    href: '/routes' },
  { label: 'Report',    href: '/report' },
];

const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-soft';

/** The landing page's font. */
const FONT_CSS = "@import url('https://fonts.googleapis.com/css2?family=Syne:wght@400;500;600;700;800&display=swap');";

function Logo({ size }: { size: string }) {
  return (
    <a href="/" className={`flex items-center gap-2 sm:gap-3 rounded-lg ${FOCUS}`} aria-label="SafePune home">
      <span className={`${size} rounded-lg flex items-center justify-center bg-brand`}>
        <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.8" strokeLinecap="round"
          strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
        </svg>
      </span>
      <span className="text-lg font-bold tracking-tight">Safe<span className="text-brand">Pune</span></span>
    </a>
  );
}

export function LinkButton({ href, children, primary = false }: { href: string; children: ReactNode; primary?: boolean }) {
  return (
    <a href={href} className={`flex items-center justify-center px-6 py-3 rounded-xl font-semibold text-center transition-colors ${FOCUS}
      ${primary
        ? 'bg-brand hover:bg-brand-hover text-on-accent'
        : 'border border-site-line hover:border-brand text-site-fg'}`}>
      {children}
    </a>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10 sm:mt-12">
      <h2 className="text-xl sm:text-2xl font-bold mb-4">{title}</h2>
      {children}
    </section>
  );
}

export function BulletList({ items }: { items: ReactNode[] }) {
  return (
    <ul className="space-y-3">
      {items.map((item, i) => (
        <li key={i} className="flex items-start gap-3 leading-relaxed text-site-body">
          <span className="mt-2.5 w-1.5 h-1.5 rounded-full bg-brand flex-shrink-0" aria-hidden="true"/>
          <span className="min-w-0">{item}</span>
        </li>
      ))}
    </ul>
  );
}

export default function InfoPage({ title, intro, children }: { title: string; intro: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col bg-site-base text-site-fg"
      style={{ fontFamily: "'Syne', var(--font-display), sans-serif" }}>
      <style dangerouslySetInnerHTML={{ __html: FONT_CSS }} />

      <header className="sticky top-0 z-50 bg-site-base border-b border-site-line">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 sm:gap-3">
            <Logo size="w-8 h-8" />
            <span className="font-mono text-xs px-2 py-0.5 rounded-full text-site-teal bg-site-teal/10 border border-site-teal/20">DEMO</span>
          </div>
          <nav aria-label="Main" className="hidden md:flex items-center gap-6 text-sm text-site-muted">
            {NAV_LINKS.map(({ label, href }) => (
              <a key={href} href={href} className={`hover:text-ink transition-colors rounded ${FOCUS}`}>{label}</a>
            ))}
          </nav>
          <div className="flex items-center gap-2 sm:gap-3">
          <ThemeMenu />
          <a href="/dashboard" className={`text-sm px-4 sm:px-5 py-2 rounded-lg font-semibold text-on-accent bg-brand
            hover:bg-brand-hover transition-colors whitespace-nowrap ${FOCUS}`}>
            Open map
          </a>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-3xl mx-auto px-4 sm:px-6 py-10 sm:py-16">
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight">{title}</h1>
        <p className="mt-4 text-base sm:text-lg leading-relaxed text-site-body">{intro}</p>
        {children}
      </main>

      <footer className="py-10 px-6 border-t border-site-line">
        <div className="max-w-6xl mx-auto flex flex-col md:flex-row items-center justify-between gap-4">
          <Logo size="w-7 h-7" />
          <p className="text-sm text-center text-site-muted">
            Built for the women of Pune. Demo version: the crime data is synthetic.
          </p>
          <nav aria-label="Footer" className="flex flex-wrap justify-center gap-4 text-sm text-site-muted">
            <a href="/learn-more" className={`hover:text-ink transition-colors rounded ${FOCUS}`}>How SOS works</a>
            <a href="/privacy" className={`hover:text-ink transition-colors rounded ${FOCUS}`}>Privacy</a>
            <a href="/terms" className={`hover:text-ink transition-colors rounded ${FOCUS}`}>Terms</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
