/**
 * SafePune — Back button
 * FILE: apps/web/components/ui/BackButton.tsx
 *
 *   <BackButton />                      previous map screen, or /dashboard (useGoBack)
 *   <BackButton href="/" label="Home"/> a fixed page
 *   <BackButton onClick={…} />          something else, e.g. cancel the SOS countdown
 *
 * Always the first item of a screen's top row. At least 44 x 44 px.
 */

'use client';

import Link from 'next/link';

import { useGoBack } from '@/hooks/useGoBack';

interface BackButtonProps {
  label?:     string;
  /** Accessible name, when it should say more than the label. */
  ariaLabel?: string;
  href?:      string;
  onClick?:   () => void;
  /** Arrow only below 768 px, for rows without room for the label. */
  compact?:   boolean;
  /**
   * header:   in a page header (default)
   * floating: over the map, same look and height as the search bar
   * wide:     full-width button inside the page
   */
  variant?:   'header' | 'floating' | 'wide';
}

const BASE = `pointer-events-auto flex-shrink-0 inline-flex items-center justify-center gap-1.5
  text-sm font-medium text-ink-300 hover:text-ink border border-line/10 hover:border-line/20 transition-colors
  focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500`;

const LOOKS = {
  header:   'h-11 min-w-[44px] rounded-xl bg-overlay/[0.05]',
  floating: 'h-12 min-w-[48px] rounded-2xl bg-surface/95 backdrop-blur-md shadow-xl',
  wide:     'h-11 w-full rounded-xl bg-overlay/[0.05]',
} as const;

export default function BackButton({
  label = 'Back', ariaLabel, href, onClick, compact = false, variant = 'header',
}: BackButtonProps) {
  const goBack = useGoBack();
  const className = `${BASE} ${LOOKS[variant]} ${compact ? 'md:pl-2.5 md:pr-3.5' : 'pl-2.5 pr-3.5'}`;
  const content = (
    <>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
        strokeLinejoin="round" className="w-[18px] h-[18px] flex-shrink-0" aria-hidden="true">
        <path d="M19 12H5M12 19l-7-7 7-7"/>
      </svg>
      <span className={compact ? 'hidden md:inline' : undefined}>{label}</span>
    </>
  );

  return href ? (
    <Link href={href} aria-label={ariaLabel ?? label} data-testid="back-button" className={className}>{content}</Link>
  ) : (
    <button type="button" onClick={onClick ?? goBack} aria-label={ariaLabel ?? label} data-testid="back-button"
      className={className}>{content}</button>
  );
}
