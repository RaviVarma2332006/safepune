/**
 * SafePune — BottomNav
 * ======================
 * LOCATION: apps/web/components/nav/BottomNav.tsx
 *
 * Mobile-first persistent bottom navigation bar. Fixed at the bottom of the
 * authenticated shell layout. Four tabs: Map, Routes, SOS, Profile.
 *
 * DESIGN DECISIONS:
 *
 *   Tab order — Map (home), Routes, SOS (centre, promoted), Profile.
 *   SOS is positioned third and visually dominant: larger touch target,
 *   red fill, pulse ring when an alert is active. The user must be able
 *   to find and hit this under stress, in poor lighting, with one hand.
 *
 *   Touch targets — every tab is at minimum 44×44px (Apple/Google HIG).
 *   The SOS button is 56×56px so it can't be missed.
 *
 *   Safe area — `pb-safe` (env(safe-area-inset-bottom)) ensures the nav
 *   clears the home indicator bar on iPhones with notches and Android
 *   gesture navigation bars. Without this, the bar is partially obscured
 *   on modern phones.
 *
 *   Active state — current route is detected via Next.js `usePathname()`.
 *   Active icon and label are rendered in the brand accent colour.
 *   A dot indicator replaces the label on the active non-SOS tab.
 *
 *   SOS active state — when `useSosIsActive()` returns true, the SOS
 *   button shows a red pulse ring and "ACTIVE" label instead of "SOS".
 *   Tapping navigates to /sos (the live SOS screen) rather than triggering
 *   a new alert.
 *
 *   Badge counter — unread notifications on the Profile tab.
 *
 *   Haptic feedback — `navigator.vibrate(10)` on each tap gives tactile
 *   confirmation on Android. Silently ignored on iOS (not supported).
 *
 * RESPONSIVENESS:
 *   Hidden on md+ screens where a sidebar navigation is used instead.
 *   Controlled by `md:hidden` on the outer wrapper.
 */

'use client';

import React, { useCallback, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useSosIsActive, useSosStatus } from '@/stores/sos-store';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

interface NavTab {
  id:       string;
  label:    string;
  href:     string;
  icon:     (active: boolean) => ReactNode;
  /** Match rule: 'exact' = only this path; 'prefix' = this path and any sub-routes */
  match:    'exact' | 'prefix';
  /** Badge count shown as a red bubble. 0 = no badge. */
  badge?:   number;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — SVG ICONS
// Heroicons v2 style — 24×24 viewBox, 1.5 stroke width.
// Active: filled variant. Inactive: outline variant.
// ─────────────────────────────────────────────────────────────────────────────

function MapIcon({ active }: { active: boolean }) {
  return active ? (
    // Filled map
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M8.161 2.58a1.875 1.875 0 011.678 0l4.993 2.498c.106.052.23.052.336 0l3.869-1.935A1.875 1.875 0 0121.75 4.82v12.485c0 .71-.401 1.36-1.037 1.677l-4.875 2.437a1.875 1.875 0 01-1.676 0l-4.994-2.497a.375.375 0 00-.336 0l-3.868 1.935A1.875 1.875 0 012.25 19.18V6.695c0-.71.401-1.36 1.036-1.677l4.875-2.437zM9 6a.75.75 0 01.75.75V15a.75.75 0 01-1.5 0V6.75A.75.75 0 019 6zm6.75 3a.75.75 0 00-1.5 0v8.25a.75.75 0 001.5 0V9z"
        clipRule="evenodd"
      />
    </svg>
  ) : (
    // Outline map
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" className="w-6 h-6" aria-hidden="true">
      <path d="M9 6.75V15m6-6v8.25m-3-11.25l4.72-1.575A.75.75 0 0117.25 6v11.25a.75.75 0 01-.553.72l-4.697 1.566a.75.75 0 01-.5 0L7.05 17.97A.75.75 0 016.75 17.25V6a.75.75 0 01.197-.515L9 3.75" />
    </svg>
  );
}

function RoutesIcon({ active }: { active: boolean }) {
  return active ? (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M11.54 22.351l.07.04.028.016a.76.76 0 00.723 0l.028-.015.071-.041a16.975 16.975 0 001.144-.742 19.58 19.58 0 002.683-2.282c1.944-2.079 3.456-4.788 3.456-8.827a8.25 8.25 0 00-16.5 0c0 4.039 1.512 6.748 3.456 8.827a19.58 19.58 0 002.682 2.282 16.975 16.975 0 001.144.742zM12 13.5a3 3 0 100-6 3 3 0 000 6z"
        clipRule="evenodd"
      />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" className="w-6 h-6" aria-hidden="true">
      <path d="M15 10.5a3 3 0 11-6 0 3 3 0 016 0z" />
      <path d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1115 0z" />
    </svg>
  );
}

function ReportIcon({ active }: { active: boolean }) {
  return active ? (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M4.848 2.771A49.144 49.144 0 0112 2.25c2.43 0 4.817.178 7.152.52 1.978.292 3.348 2.024 3.348 3.97v6.02c0 1.946-1.37 3.678-3.348 3.97a48.901 48.901 0 01-3.476.383.39.39 0 00-.297.17l-2.755 4.133a.75.75 0 01-1.248 0l-2.755-4.133a.39.39 0 00-.297-.17 48.9 48.9 0 01-3.476-.384c-1.978-.29-3.348-2.024-3.348-3.97V6.741c0-1.946 1.37-3.68 3.348-3.97z"
        clipRule="evenodd"
      />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" className="w-6 h-6" aria-hidden="true">
      <path d="M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 01.865-.501 48.172 48.172 0 003.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0012 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018z" />
    </svg>
  );
}

function ProfileIcon({ active }: { active: boolean }) {
  return active ? (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M7.5 6a4.5 4.5 0 119 0 4.5 4.5 0 01-9 0zM3.751 20.105a8.25 8.25 0 0116.498 0 .75.75 0 01-.437.695A18.683 18.683 0 0112 22.5c-2.786 0-5.433-.608-7.812-1.7a.75.75 0 01-.437-.695z"
        clipRule="evenodd"
      />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" className="w-6 h-6" aria-hidden="true">
      <path d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
    </svg>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — SOS BUTTON (extracted for clarity)
// ─────────────────────────────────────────────────────────────────────────────

interface SosButtonProps {
  /** An alert is really running (SOS store), not just "the SOS page is open". */
  isActive:      boolean;
  isCurrentPage: boolean;
  status:        string;
  onTap:         () => void;
}

function SosButton({ isActive, isCurrentPage, status, onTap }: SosButtonProps) {
  const isTriggering = status === 'triggering';

  return (
    <button
      onClick={onTap}
      aria-label={isActive ? 'View active SOS alert' : 'Open SOS'}
      aria-current={isCurrentPage ? 'page' : undefined}
      aria-live="polite"
      aria-atomic="true"
      className="relative h-full px-2 flex flex-col items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-danger-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas rounded-2xl"
    >
      {/* Outer pulse ring — only when SOS is active */}
      {isActive && (
        <>
          <span
            aria-hidden="true"
            className="absolute w-14 h-14 rounded-full bg-danger-500/20 animate-ping pointer-events-none"
          />
          <span
            aria-hidden="true"
            className="absolute w-14 h-14 rounded-full bg-danger-500/10 animate-pulse pointer-events-none"
          />
        </>
      )}

      {/* Button circle: 44 px + label stay inside the 64 px bar: the label is not cut off and page content cannot touch the button */}
      <span
        className={[
          'relative z-10 w-11 h-11 rounded-full flex items-center justify-center',
          'shadow-lg transition-all duration-200',
          isTriggering
            ? 'bg-danger-600/70 scale-95 shadow-danger-500/20'
            : isActive
            ? 'bg-danger-500 shadow-danger-500/50 scale-105'
            : 'bg-danger-600 shadow-danger-600/40 active:scale-95',
        ].join(' ')}
      >
        {isTriggering ? (
          /* Spinner while triggering */
          <svg
            className="w-6 h-6 text-on-accent animate-spin"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3"
              strokeDasharray="31.4" strokeDashoffset="10" strokeLinecap="round"/>
          </svg>
        ) : isActive ? (
          /* Waveform / broadcast icon when active */
          <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2"
            strokeLinecap="round" strokeLinejoin="round" className="w-6 h-6" aria-hidden="true">
            <path d="M2.5 12c0-5.25 4.25-9.5 9.5-9.5S21.5 6.75 21.5 12s-4.25 9.5-9.5 9.5" />
            <path d="M6 12a6 6 0 006-6" />
            <path d="M6 12a6 6 0 0 0 6 6" />
            <circle cx="12" cy="12" r="2" fill="white" stroke="none" />
          </svg>
        ) : (
          /* Shield with exclamation when idle */
          <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5"
            strokeLinecap="round" strokeLinejoin="round" className="w-6 h-6" aria-hidden="true">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
        )}
      </span>

      {/* Label beneath button */}
      <span
        className={[
          'mt-0.5 text-[10px] leading-3 font-bold tracking-widest font-mono',
          isActive
            ? 'text-danger-400'
            : isTriggering
            ? 'text-danger-label/70'
            : 'text-danger-label',
        ].join(' ')}
      >
        {isTriggering ? 'SENDING' : isActive ? 'ACTIVE' : 'SOS'}
      </span>
    </button>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — REGULAR TAB
// ─────────────────────────────────────────────────────────────────────────────

interface TabItemProps {
  tab:      NavTab;
  active:   boolean;
  onTap:    () => void;
}

function TabItem({ tab, active, onTap }: TabItemProps) {
  const accentColor = 'text-accent-400';
  const mutedColor  = 'text-ink-500';

  return (
    <Link
      href={tab.href}
      onClick={onTap}
      aria-label={tab.label}
      aria-current={active ? 'page' : undefined}
      className="relative flex flex-col items-center justify-center gap-0.5 min-w-[44px] min-h-[44px] px-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas rounded-lg"
    >
      {/* Badge */}
      {!!tab.badge && tab.badge > 0 && (
        <span
          aria-label={`${tab.badge} unread`}
          className="absolute top-0 right-1.5 w-4 h-4 rounded-full bg-danger-500 flex items-center justify-center"
        >
          <span className="text-[9px] font-bold text-on-accent leading-none">
            {tab.badge > 9 ? '9+' : tab.badge}
          </span>
        </span>
      )}

      {/* Icon */}
      <span className={`transition-colors duration-150 ${active ? accentColor : mutedColor}`}>
        {tab.icon(active)}
      </span>

      {/* Label / active dot */}
      {active ? (
        <span className={`w-1 h-1 rounded-full ${accentColor.replace('text-', 'bg-')}`} />
      ) : (
        <span className={`text-[10px] font-medium tracking-tight ${mutedColor}`}>
          {tab.label}
        </span>
      )}
    </Link>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — BOTTOM NAV COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

interface BottomNavProps {
  /** Unread notification count for the Profile badge. */
  notificationCount?: number;
}

export default function BottomNav({ notificationCount = 0 }: BottomNavProps) {
  const pathname    = usePathname();
  const router      = useRouter();
  const sosIsActive = useSosIsActive();
  const sosStatus   = useSosStatus();

  // ── Haptic helper ─────────────────────────────────────────────────────────
  const vibrate = useCallback(() => {
    try {
      if (typeof window !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate(10);
      }
    } catch { /* silently ignored on iOS */ }
  }, []);

  // ── Tab definitions ───────────────────────────────────────────────────────
  const tabs: NavTab[] = [
    {
      id:    'map',
      label: 'Map',
      href:  '/dashboard',
      match: 'exact',
      icon:  (active) => <MapIcon active={active} />,
    },
    {
      id:    'routes',
      label: 'Routes',
      href:  '/routes',
      match: 'prefix',
      icon:  (active) => <RoutesIcon active={active} />,
    },
    // SOS occupies the centre slot — rendered separately below
    {
      id:    'report',
      label: 'Report',
      href:  '/report',
      match: 'prefix',
      icon:  (active) => <ReportIcon active={active} />,
    },
    {
      id:    'profile',
      label: 'Profile',
      href:  '/profile',
      match: 'prefix',
      badge: notificationCount,
      icon:  (active) => <ProfileIcon active={active} />,
    },
  ];

  // ── Active state resolver ─────────────────────────────────────────────────
  const isTabActive = (tab: NavTab): boolean => {
    if (tab.match === 'exact') return pathname === tab.href;
    return pathname.startsWith(tab.href);
  };

  // ── SOS tap: navigate, don't re-trigger if already active ────────────────
  const handleSosTap = useCallback(() => {
    vibrate();
    router.push('/sos');
  }, [router, vibrate]);

  const handleTabTap = useCallback(() => {
    vibrate();
  }, [vibrate]);

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <>
      {/*
        Spacer that pushes page content above the nav bar.
        Height matches the nav (64px) + safe area inset so content
        is never hidden behind the bar.
      */}
      <div className="h-16 md:hidden" aria-hidden="true" />

      {/* Nav bar — md:hidden so desktop uses sidebar nav instead */}
      <nav
        aria-label="Main navigation"
        className={[
          'fixed bottom-0 left-0 right-0 z-40',
          'md:hidden',
          'flex items-center justify-around',
          'bg-canvas/95 backdrop-blur-md',
          'border-t border-line/[0.06]',
          'shadow-nav',
        ].join(' ')}
        // 64 px of bar plus the safe area below it
        style={{ height: 'var(--nav-h)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      >
        {/* Left two tabs: Map, Routes */}
        {tabs.slice(0, 2).map((tab) => (
          <TabItem
            key={tab.id}
            tab={tab}
            active={isTabActive(tab)}
            onTap={handleTabTap}
          />
        ))}

        {/* Centre: SOS button */}
        <SosButton
          isActive={sosIsActive}
          isCurrentPage={pathname.startsWith('/sos')}
          status={sosStatus}
          onTap={handleSosTap}
        />

        {/* Right two tabs: Report, Profile */}
        {tabs.slice(2).map((tab) => (
          <TabItem
            key={tab.id}
            tab={tab}
            active={isTabActive(tab)}
            onTap={handleTabTap}
          />
        ))}
      </nav>
    </>
  );
}