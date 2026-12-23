/**
 * SafePune — SOS Page
 * =====================
 * LOCATION: apps/web/app/(auth)/sos/page.tsx
 *
 * The full-screen emergency interface. Shown after an SOS is triggered
 * and during its entire lifecycle until the alert is resolved or cancelled.
 *
 * STATES THIS PAGE HANDLES:
 *
 *   idle       → Pre-trigger screen: "Tap and hold to trigger SOS"
 *   triggering → Spinner: "Sending emergency alert…"
 *   active     → Live emergency UI (the primary view)
 *   resolving  → Responder acknowledged: "Help is on the way"
 *   resolved   → Summary screen: duration, contacts notified
 *   cancelled  → Brief confirmation: "Alert cancelled"
 *   error      → Error state with retry and dismiss options
 *
 * ACTIVE STATE LAYOUT:
 *
 *   ┌──────────────────────────────────────────┐
 *   │  RED STATUS BAR — "EMERGENCY ACTIVE"     │
 *   ├──────────────────────────────────────────┤
 *   │  LIVE MAP (location trail polyline)      │
 *   │                                          │
 *   ├──────────────────────────────────────────┤
 *   │  CONTACTS PANEL (notification statuses)  │
 *   │  POLICE STATION CARD (nearest)           │
 *   │  TIMER + ACCURACY RING                   │
 *   ├──────────────────────────────────────────┤
 *   │  [FAKE CALL]       [MARK SAFE] [CANCEL]  │
 *   └──────────────────────────────────────────┘
 *
 * FAKE CALL:
 *   The "Fake call" button triggers a fake incoming call UI (a full-screen
 *   overlay with a ringing animation) that the user can pretend to answer
 *   to create an excuse to leave a dangerous situation. Audio is NOT played
 *   (would be counterproductive if a threat is nearby).
 *
 * SOCKET CONNECTION:
 *   The socket is connected by sos-store.triggerSos(). This page does NOT
 *   create its own socket — it reads from the sos-store which the socket
 *   updates via events. If the user navigates to this page when an alert
 *   is already active (e.g. from the BottomNav), the socket was already
 *   connected by the layout's rehydrateSosSession() call.
 *
 * LOCATION TRAIL POLYLINE:
 *   The polyline is drawn by this page imperatively via the MapContext,
 *   using the locationTrail from sos-store. It updates on every
 *   sos:location_update socket event (via appendPing → trail update).
 */

'use client';

import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';

import { useMapContext } from '@/components/map/MapCanvas';
import { useContacts } from '@/hooks/useContacts';
import { useMapStore }   from '@/stores/map-store';

import {
  useSosStore,
  useSosStatus,
  useSosAlertId,
  useSosTrail,
  useSosLastPosition,
  useSosContacts,
  useSosSocketStatus,
  useSosErrorMessage,
  useSosTriggeredAt,
  useSosDuration,
  useSosIsActive,
  useSosIsTerminal,
  SosTriggerStatus,
} from '@/stores/sos-store';

import { useAuthStore }  from '@/stores/auth-store';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — DESIGN TOKENS
// ─────────────────────────────────────────────────────────────────────────────

const RED    = '#E05C5C';
const AMBER  = '#F4A642';
const TEAL   = '#7ECBA1';
const VIOLET = '#7C5CFC';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — DURATION FORMATTER
// ─────────────────────────────────────────────────────────────────────────────

function formatDuration(seconds: number | null): string {
  if (seconds === null) return '--:--';
  const m = Math.floor(seconds / 60).toString().padStart(2, '0');
  const s = (seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — TRAIL POLYLINE (map overlay component)
// Draws the location trail on the persistent MapCanvas.
// ─────────────────────────────────────────────────────────────────────────────

function TrailPolyline() {
  const { map, google } = useMapContext();
  const trail           = useSosTrail();
  const lastPos         = useSosLastPosition();
  const polylineRef     = useRef<google.maps.Polyline | null>(null);
  const markerRef       = useRef<google.maps.Marker | null>(null);

  // Build or update polyline
  useEffect(() => {
    const path = trail.map((p) => ({ lat: p.lat, lng: p.lng }));

    if (!polylineRef.current) {
      polylineRef.current = new google.maps.Polyline({
        path,
        strokeColor:   RED,
        strokeWeight:  3,
        strokeOpacity: 0.85,
        geodesic:      true,
        map,
      });
    } else {
      polylineRef.current.setPath(path);
    }
  }, [trail, map, google]);

  // Head marker (current position)
  useEffect(() => {
    if (!lastPos) return;

    const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
  <circle cx="12" cy="12" r="10" fill="${RED}20" stroke="${RED}" stroke-width="2"/>
  <circle cx="12" cy="12" r="5" fill="${RED}"/>
</svg>`.trim();

    const icon = {
      url:        `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`,
      size:       new google.maps.Size(24, 24),
      scaledSize: new google.maps.Size(24, 24),
      anchor:     new google.maps.Point(12, 12),
    };

    if (!markerRef.current) {
      markerRef.current = new google.maps.Marker({
        position: { lat: lastPos.lat, lng: lastPos.lng },
        map, icon, zIndex: 50, optimized: true,
        title: 'Current location',
      });
    } else {
      markerRef.current.setPosition({ lat: lastPos.lat, lng: lastPos.lng });
    }

    // Pan map to keep the user centred
    map.panTo({ lat: lastPos.lat, lng: lastPos.lng });
  }, [lastPos, map, google]);

  useEffect(() => {
    return () => {
      polylineRef.current?.setMap(null);
      markerRef.current?.setMap(null);
    };
  }, []);

  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — STATUS BAR
// ─────────────────────────────────────────────────────────────────────────────

interface StatusBarProps {
  status:       SosTriggerStatus;
  socketStatus: string;
  durationSecs: number | null;
}

function StatusBar({ status, socketStatus, durationSecs }: StatusBarProps) {
  const configs: Partial<Record<SosTriggerStatus, { label: string; color: string; bg: string }>> = {
    triggering: { label: 'SENDING ALERT…',   color: RED,   bg: `${RED}15` },
    active:     { label: 'EMERGENCY ACTIVE', color: RED,   bg: `${RED}12` },
    resolving:  { label: 'HELP ON THE WAY',  color: AMBER, bg: `${AMBER}12` },
    resolved:   { label: 'ALERT RESOLVED',   color: TEAL,  bg: `${TEAL}12` },
    cancelled:  { label: 'ALERT CANCELLED',  color: '#6B7280', bg: 'rgba(107,114,128,0.1)' },
    error:      { label: 'ALERT ERROR',      color: AMBER, bg: `${AMBER}12` },
  };

  const cfg = configs[status] ?? configs.active!;

  return (
    <div
      className="pointer-events-auto flex items-center justify-between px-4 py-2.5
        border-b border-white/[0.06]"
      style={{ background: cfg.bg }}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <div className="flex items-center gap-2">
        {(status === 'active' || status === 'triggering') && (
          <div
            className="w-2 h-2 rounded-full animate-pulse flex-shrink-0"
            style={{ background: cfg.color }}
            aria-hidden="true"
          />
        )}
        <span
          className="text-xs font-bold tracking-widest font-mono"
          style={{ color: cfg.color }}
        >
          {cfg.label}
        </span>
      </div>

      <div className="flex items-center gap-3">
        {/* Socket status indicator */}
        <span className="text-[10px] font-mono text-gray-600" aria-label={`Connection: ${socketStatus}`}>
          {socketStatus === 'connected' ? '●' : '○'} {socketStatus}
        </span>

        {/* Duration */}
        {(status === 'active' || status === 'resolving') && (
          <span
            className="text-sm font-mono font-bold tabular-nums"
            style={{ color: cfg.color }}
            aria-label={`Alert duration: ${formatDuration(durationSecs)}`}
          >
            {formatDuration(durationSecs)}
          </span>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — CONTACTS PANEL
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Idle-screen notice: SOS texts the user's emergency contacts, so say so
 * plainly when there are none (or when we can't know because logged out).
 */
function NoContactsNotice() {
  const { data, isAuthenticated } = useContacts();
  const authChecked = useAuthStore((s) => s.authChecked);
  let text: string | null = null;
  let href = '/profile#contacts';
  let action = 'Add contacts';
  if (!isAuthenticated) {
    if (!authChecked) return null; // don't flash before the session check
    text = 'You are not logged in, so SOS cannot alert your emergency contacts.';
    href = '/login?returnTo=%2Fsos';
    action = 'Log in';
  } else if (data && data.total === 0) {
    text = 'You have no emergency contacts. SOS will alert the police, but nobody you know will get an SMS.';
  }
  if (!text) return null;
  return (
    <div className="relative z-10 mx-4 mt-3 px-4 py-3 rounded-xl bg-[#2A2112] border border-amber-500/40 shadow-lg flex items-start gap-3"
      role="status" data-testid="sos-no-contacts">
      <p className="flex-1 text-sm text-amber-300 leading-snug">{text}</p>
      <a href={href} className="text-sm font-semibold text-amber-200 underline whitespace-nowrap">{action} →</a>
    </div>
  );
}

function ContactsPanel() {
  const contacts = useSosContacts();

  if (contacts.length === 0) {
    return (
      <div className="px-4 py-3 border-b border-white/[0.04]">
        <p className="text-xs text-gray-600">No emergency contacts configured.</p>
        <button
          onClick={() => window.location.href = '/profile#contacts'}
          className="text-xs text-violet-400 hover:text-violet-300 mt-0.5 transition-colors"
        >
          Add contacts →
        </button>
      </div>
    );
  }

  return (
    <div className="px-4 py-3 border-b border-white/[0.04]">
      <h2 className="text-[10px] font-medium text-gray-600 uppercase tracking-widest mb-2">
        Contacts notified
      </h2>
      <div className="flex flex-col gap-1.5">
        {contacts.map((c) => (
          <div key={c.contactId} className="flex items-center gap-2.5">
            {/* Avatar initial */}
            <div
              className="w-7 h-7 rounded-full flex items-center justify-center
                bg-white/[0.05] border border-white/[0.08] flex-shrink-0 text-xs font-medium text-gray-400"
              aria-hidden="true"
            >
              {c.contactPhone.slice(-2)}
            </div>

            <div className="flex-1 min-w-0">
              <p className="text-xs text-gray-300 font-mono truncate">{c.contactPhone}</p>
            </div>

            {/* Status */}
            <span
              className={`text-[10px] font-medium px-2 py-0.5 rounded-full flex-shrink-0 ${
                c.delivered
                  ? 'bg-teal-500/10 text-teal-400'
                  : 'bg-amber-500/10 text-amber-400'
              }`}
              aria-label={c.delivered ? 'Notification delivered' : 'Notification pending'}
            >
              {c.delivered ? 'Notified' : 'Pending'}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — ACCURACY RING
// Visual indicator of GPS accuracy. Tighter ring = better fix.
// ─────────────────────────────────────────────────────────────────────────────

function AccuracyRing({ accuracyMeters }: { accuracyMeters: number | null }) {
  const quality = accuracyMeters === null ? 'unknown'
    : accuracyMeters < 10  ? 'excellent'
    : accuracyMeters < 30  ? 'good'
    : accuracyMeters < 100 ? 'fair'
    : 'poor';

  const configs = {
    excellent: { color: TEAL,   label: 'GPS excellent' },
    good:      { color: TEAL,   label: 'GPS good'      },
    fair:      { color: AMBER,  label: 'GPS fair'      },
    poor:      { color: RED,    label: 'GPS poor'       },
    unknown:   { color: '#6B7280', label: 'GPS unknown' },
  };

  const cfg = configs[quality];

  return (
    <div className="flex items-center gap-2" aria-label={cfg.label}>
      {/* Animated rings */}
      <div className="relative w-6 h-6 flex items-center justify-center" aria-hidden="true">
        <div
          className="absolute w-5 h-5 rounded-full border animate-ping opacity-30"
          style={{ borderColor: cfg.color }}
        />
        <div
          className="w-2.5 h-2.5 rounded-full"
          style={{ background: cfg.color }}
        />
      </div>
      <div>
        <p className="text-[10px] font-mono text-gray-600 uppercase tracking-wide">{cfg.label}</p>
        {accuracyMeters !== null && (
          <p className="text-[10px] font-mono" style={{ color: cfg.color }}>
            ±{Math.round(accuracyMeters)}m
          </p>
        )}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — FAKE CALL OVERLAY
// ─────────────────────────────────────────────────────────────────────────────

interface FakeCallOverlayProps {
  onDismiss: () => void;
}

function FakeCallOverlay({ onDismiss }: FakeCallOverlayProps) {
  const user = useAuthStore((s) => s.user);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-between
        bg-[#0E1117] py-16 px-6"
      role="dialog"
      aria-modal="true"
      aria-label="Incoming call (fake call for safety)"
    >
      {/* Caller info */}
      <div className="flex flex-col items-center gap-4 mt-8">
        <div className="w-24 h-24 rounded-full bg-violet-600/20 border border-violet-500/30
          flex items-center justify-center animate-pulse">
          <span className="text-4xl font-bold text-violet-400" aria-hidden="true">
            {user?.fullName?.charAt(0) ?? 'S'}
          </span>
        </div>
        <div className="text-center">
          <p className="text-sm text-gray-500 mb-1">Incoming call from</p>
          <p className="text-2xl font-bold text-white">SafePune Safety</p>
          <p className="text-gray-500 mt-1 font-mono text-sm">+91 98765 43210</p>
        </div>
        <p className="text-xs text-gray-600 text-center max-w-xs leading-relaxed">
          This is a simulated call to help you exit a dangerous situation safely.
          Pretend to take the call.
        </p>
      </div>

      {/* Call controls */}
      <div className="flex items-end justify-between w-full max-w-xs">
        {/* Decline (dismiss overlay) */}
        <div className="flex flex-col items-center gap-2">
          <button
            onClick={onDismiss}
            aria-label="Decline fake call"
            className="w-16 h-16 rounded-full bg-red-600 flex items-center justify-center
              shadow-xl shadow-red-600/30 hover:bg-red-500 transition-colors
              focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5"
              strokeLinecap="round" strokeLinejoin="round" className="w-7 h-7" aria-hidden="true">
              <path d="M16.5 8.3A9.97 9.97 0 0012 7c-1.5 0-2.9.33-4.2.9M4.01 4.01l15.98 15.98M7.76 7.76A9.97 9.97 0 003 12c0 2.18.7 4.2 1.88 5.83M22 12a9.97 9.97 0 00-1.77-5.67"/>
            </svg>
          </button>
          <span className="text-xs text-gray-600">Decline</span>
        </div>

        {/* Ringing animation */}
        <div className="flex flex-col items-center gap-2 mb-2" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="w-1 rounded-full bg-gray-700 animate-bounce"
              style={{
                height: `${8 + i * 6}px`,
                animationDelay: `${i * 0.1}s`,
              }}
            />
          ))}
        </div>

        {/* Accept (also dismiss — there's no real call) */}
        <div className="flex flex-col items-center gap-2">
          <button
            onClick={onDismiss}
            aria-label="Answer fake call"
            className="w-16 h-16 rounded-full bg-teal-500 flex items-center justify-center
              shadow-xl shadow-teal-500/30 hover:bg-teal-400 transition-colors
              focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-400"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5"
              strokeLinecap="round" strokeLinejoin="round" className="w-7 h-7" aria-hidden="true">
              <path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 014.69 12 19.79 19.79 0 011.62 3.33a2 2 0 012-1.72h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L8.09 9.91a16 16 0 006 6l.91-.91a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z"/>
            </svg>
          </button>
          <span className="text-xs text-gray-600">Answer</span>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — RESOLVED / CANCELLED SUMMARY
// ─────────────────────────────────────────────────────────────────────────────

interface SummaryScreenProps {
  status:      SosTriggerStatus;
  durationSecs: number | null;
  contactCount: number;
  onDismiss:   () => void;
}

function SummaryScreen({ status, durationSecs, contactCount, onDismiss }: SummaryScreenProps) {
  const isResolved = status === 'resolved';

  return (
    <div className="pointer-events-auto absolute inset-0 flex flex-col items-center
      justify-center bg-[#0E1117] px-6 z-20"
      role="alertdialog"
      aria-modal="true"
      aria-label={isResolved ? 'Alert resolved summary' : 'Alert cancelled'}
    >
      {/* Icon */}
      <div
        className="w-20 h-20 rounded-full flex items-center justify-center mb-6"
        style={{
          background: isResolved ? `${TEAL}15` : 'rgba(107,114,128,0.1)',
          border: `1px solid ${isResolved ? `${TEAL}30` : 'rgba(107,114,128,0.2)'}`,
        }}
        aria-hidden="true"
      >
        {isResolved ? (
          <svg viewBox="0 0 24 24" fill="none" stroke={TEAL} strokeWidth="2.5"
            strokeLinecap="round" strokeLinejoin="round" className="w-9 h-9">
            <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/>
            <polyline points="22 4 12 14.01 9 11.01"/>
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="2.5"
            strokeLinecap="round" strokeLinejoin="round" className="w-9 h-9">
            <circle cx="12" cy="12" r="10"/>
            <line x1="15" y1="9" x2="9" y2="15"/>
            <line x1="9" y1="9" x2="15" y2="15"/>
          </svg>
        )}
      </div>

      {/* Heading */}
      <h1 className="text-2xl font-bold text-white mb-2">
        {isResolved ? "You're safe" : 'Alert cancelled'}
      </h1>
      <p className="text-sm text-gray-500 text-center leading-relaxed mb-8 max-w-xs">
        {isResolved
          ? 'Your emergency alert has been resolved. Your contacts have been notified that you are safe.'
          : 'Your SOS alert has been cancelled. Your contacts have been notified.'}
      </p>

      {/* Stats */}
      <div className="flex gap-6 mb-8">
        <div className="text-center">
          <p className="text-2xl font-bold font-mono text-white">
            {formatDuration(durationSecs)}
          </p>
          <p className="text-xs text-gray-600 mt-0.5">Duration</p>
        </div>
        <div className="w-px bg-white/[0.06]" aria-hidden="true" />
        <div className="text-center">
          <p className="text-2xl font-bold font-mono" style={{ color: TEAL }}>
            {contactCount}
          </p>
          <p className="text-xs text-gray-600 mt-0.5">Notified</p>
        </div>
      </div>

      {/* Dismiss */}
      <button
        onClick={onDismiss}
        className="w-full max-w-xs h-12 rounded-2xl font-semibold text-sm
          bg-white/[0.05] border border-white/10 text-gray-300
          hover:bg-white/[0.08] hover:border-white/20 transition-all
          focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
      >
        Return to map
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — PRE-TRIGGER HOLD BUTTON
// "Tap and hold" to prevent accidental triggers.
// ─────────────────────────────────────────────────────────────────────────────

interface HoldButtonProps {
  onTrigger: () => void;
}

function HoldButton({ onTrigger }: HoldButtonProps) {
  const [progress, setProgress] = useState(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const HOLD_MS     = 1500; // Hold 1.5 seconds to confirm
  const TICK_MS     = 50;

  const startHold = () => {
    if (intervalRef.current) return;
    let elapsed = 0;
    intervalRef.current = setInterval(() => {
      elapsed += TICK_MS;
      const pct = Math.min((elapsed / HOLD_MS) * 100, 100);
      setProgress(pct);
      if (elapsed >= HOLD_MS) {
        cancelHold();
        onTrigger();
      }
    }, TICK_MS);
  };

  const cancelHold = () => {
    if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
    setProgress(0);
  };

  useEffect(() => () => { if (intervalRef.current) clearInterval(intervalRef.current); }, []);

  const circumference = 2 * Math.PI * 44;
  const offset        = circumference - (progress / 100) * circumference;

  return (
    <div className="flex flex-col items-center gap-4 py-8">
      <div className="relative">
        {/* Progress ring */}
        <svg width="112" height="112" className="absolute inset-0 -rotate-90" aria-hidden="true">
          <circle cx="56" cy="56" r="44" fill="none"
            stroke="rgba(255,255,255,0.06)" strokeWidth="5"/>
          <circle cx="56" cy="56" r="44" fill="none"
            stroke={RED} strokeWidth="5" strokeLinecap="round"
            strokeDasharray={circumference} strokeDashoffset={offset}
            style={{ transition: progress === 0 ? 'none' : 'stroke-dashoffset 0.05s linear' }}
          />
        </svg>

        {/* Button */}
        <button
          onMouseDown={startHold} onMouseUp={cancelHold} onMouseLeave={cancelHold}
          onTouchStart={startHold} onTouchEnd={cancelHold}
          aria-label="Hold to trigger SOS emergency alert"
          className="w-28 h-28 rounded-full flex flex-col items-center justify-center
            bg-red-600/10 border-2 border-red-600/30 transition-all
            hover:bg-red-600/15 hover:border-red-600/50
            focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500
            active:scale-95 select-none cursor-pointer"
          style={{ touchAction: 'none' }}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke={RED} strokeWidth="2.5"
            strokeLinecap="round" strokeLinejoin="round" className="w-8 h-8 mb-1" aria-hidden="true">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
            <line x1="12" y1="9" x2="12" y2="13"/>
            <line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
          <span className="text-xs font-bold text-red-500 tracking-wide">SOS</span>
        </button>
      </div>

      <p className="text-xs text-gray-600 text-center">
        Hold the button for 1.5 seconds to trigger an emergency alert
      </p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 10 — SOS PAGE
// ─────────────────────────────────────────────────────────────────────────────

export default function SosPage() {
  const router = useRouter();

  // ── Store ─────────────────────────────────────────────────────────────────
  const status        = useSosStatus();
  const alertId       = useSosAlertId();
  const trail         = useSosTrail();
  const lastPos       = useSosLastPosition();
  const contacts      = useSosContacts();
  const socketStatus  = useSosSocketStatus();
  const errorMessage  = useSosErrorMessage();
  const triggeredAt   = useSosTriggeredAt();
  const durationSecs  = useSosDuration();
  const isActive      = useSosIsActive();
  const isTerminal    = useSosIsTerminal();

  const triggerSos    = useSosStore((s) => s.triggerSos);
  const resolveAlert  = useSosStore((s) => s.resolveAlert);
  const cancelAlert   = useSosStore((s) => s.cancelAlert);
  const resetSos      = useSosStore((s) => s.resetSos);

  const fitBounds     = useMapStore((s) => s.fitBounds);
  const panTo         = useMapStore((s) => s.panTo);

  // ── Local UI state ────────────────────────────────────────────────────────
  const [showFakeCall, setShowFakeCall] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  // ── Try to access map context ─────────────────────────────────────────────
  let mapContextAvailable = false;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useMapContext();
    mapContextAvailable = true;
  } catch {
    mapContextAvailable = false;
  }

  // ── Pan to user on mount if position is available ─────────────────────────
  useEffect(() => {
    if (lastPos) {
      panTo({ lat: lastPos.lat, lng: lastPos.lng }, 16);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Fit trail on terminal state ───────────────────────────────────────────
  useEffect(() => {
    if (isTerminal && trail.length > 1) {
      fitBounds(trail.map((p) => ({ lat: p.lat, lng: p.lng })), 60);
    }
  }, [isTerminal, trail, fitBounds]);

  // ── Handlers ─────────────────────────────────────────────────────────────
  const handleTrigger = useCallback(async () => {
    await triggerSos('button', ''); // Token empty — socket reads from httpOnly cookie
  }, [triggerSos]);

  const handleResolve = useCallback(async () => {
    await resolveAlert();
  }, [resolveAlert]);

  const handleCancel = useCallback(async () => {
    if (!confirmCancel) { setConfirmCancel(true); return; }
    setConfirmCancel(false);
    await cancelAlert('Cancelled by user');
  }, [confirmCancel, cancelAlert]);

  const handleDismiss = useCallback(() => {
    resetSos();
    router.replace('/dashboard');
  }, [resetSos, router]);

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <>
      {/* ── Map trail overlay ───────────────────────────────────────────── */}
      {mapContextAvailable && (isActive || isTerminal) && (
        <TrailPolyline />
      )}

      {/* ── Fake call overlay ────────────────────────────────────────────── */}
      {showFakeCall && (
        <FakeCallOverlay onDismiss={() => setShowFakeCall(false)} />
      )}

      {/* ── Summary / terminal screen ───────────────────────────────────── */}
      {isTerminal && (
        <SummaryScreen
          status={status}
          durationSecs={durationSecs}
          contactCount={contacts.filter((c) => c.delivered).length}
          onDismiss={handleDismiss}
        />
      )}

      {/* ── Main SOS UI ─────────────────────────────────────────────────── */}
      {!isTerminal && !showFakeCall && (
        <div
          className="pointer-events-auto absolute inset-0 flex flex-col bg-[#0E1117]/90 z-20"
          style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 64px)' }}
        >
          {/* Status bar */}
          {status !== 'idle' && (
            <StatusBar
              status={status}
              socketStatus={socketStatus}
              durationSecs={durationSecs}
            />
          )}

          {/* Error banner */}
          {errorMessage && (
            <div
              className="flex items-start gap-3 mx-4 mt-3 px-4 py-3 rounded-xl
                bg-amber-500/10 border border-amber-500/20"
              role="alert"
              aria-live="assertive"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke={AMBER} strokeWidth="2"
                strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true">
                <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
                <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
              </svg>
              <p className="text-sm text-amber-400 leading-snug">{errorMessage}</p>
            </div>
          )}

          {/* Main content area — flex-1 to fill available space */}
          <div className="flex-1 overflow-y-auto">

            {/* ── IDLE: hold-button trigger ─────────────────────────────── */}
            {status === 'idle' && (
              <div className="flex flex-col h-full">
                <NoContactsNotice />
                <div className="flex-1 flex items-center justify-center">
                  <HoldButton onTrigger={handleTrigger} />
                </div>

                {/* Info box */}
                <div className="mx-4 mb-4 p-4 rounded-2xl bg-white/[0.03] border border-white/[0.06]">
                  <h2 className="text-sm font-semibold text-white mb-2">What happens when you trigger SOS?</h2>
                  <ul className="space-y-1.5" role="list">
                    {[
                      'Your GPS location is sent to all your emergency contacts',
                      'The nearest Pune Police station receives an alert',
                      'Your live location is tracked until you mark yourself safe',
                      'Contacts can view your real-time location in the app',
                    ].map((item) => (
                      <li key={item} className="flex items-start gap-2 text-xs text-gray-500">
                        <span className="mt-0.5 w-1.5 h-1.5 rounded-full bg-violet-500 flex-shrink-0" aria-hidden="true"/>
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

            {/* ── TRIGGERING: spinner ───────────────────────────────────── */}
            {status === 'triggering' && (
              <div className="flex flex-col items-center justify-center flex-1 py-12 gap-4">
                <div className="relative">
                  <div className="w-20 h-20 rounded-full bg-red-500/10 border border-red-500/20
                    flex items-center justify-center">
                    <svg className="w-8 h-8 text-red-400 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3"
                        strokeDasharray="31.4" strokeDashoffset="10" strokeLinecap="round"/>
                    </svg>
                  </div>
                </div>
                <div className="text-center">
                  <p className="text-base font-semibold text-white">Sending emergency alert…</p>
                  <p className="text-sm text-gray-500 mt-1">Notifying your contacts via SMS</p>
                </div>
              </div>
            )}

            {/* ── ACTIVE / RESOLVING ────────────────────────────────────── */}
            {(status === 'active' || status === 'resolving') && (
              <div className="flex flex-col">
                {/* Location info */}
                <div className="px-4 py-3 border-b border-white/[0.04] flex items-center justify-between">
                  <AccuracyRing accuracyMeters={lastPos?.accuracyMeters ?? null} />
                  {lastPos && (
                    <p className="text-[10px] font-mono text-gray-700">
                      {lastPos.lat.toFixed(5)}, {lastPos.lng.toFixed(5)}
                    </p>
                  )}
                </div>

                {/* Trail point count */}
                <div className="px-4 py-2 border-b border-white/[0.04]">
                  <p className="text-[10px] font-mono text-gray-700">
                    {trail.length} location point{trail.length !== 1 ? 's' : ''} recorded
                  </p>
                </div>

                {/* Contacts */}
                <ContactsPanel />

                {/* Resolving state message */}
                {status === 'resolving' && (
                  <div
                    className="mx-4 my-3 px-4 py-3 rounded-xl flex items-center gap-3"
                    style={{ background: `${AMBER}10`, border: `1px solid ${AMBER}25` }}
                    role="status"
                    aria-live="polite"
                  >
                    <div className="w-2 h-2 rounded-full animate-pulse flex-shrink-0"
                      style={{ background: AMBER }} aria-hidden="true"/>
                    <p className="text-xs font-medium" style={{ color: AMBER }}>
                      Responder acknowledged — help is on the way
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* ── ACTION BUTTONS ───────────────────────────────────────────── */}
          {status !== 'idle' && status !== 'triggering' && !isTerminal && (
            <div className="px-4 py-4 border-t border-white/[0.06] flex flex-col gap-3">

              {/* Fake call button */}
              <button
                onClick={() => setShowFakeCall(true)}
                className="w-full h-10 rounded-xl text-sm font-medium
                  bg-white/[0.04] border border-white/[0.08] text-gray-400
                  hover:bg-white/[0.07] hover:text-gray-300 transition-all
                  flex items-center justify-center gap-2
                  focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                aria-label="Trigger fake incoming call for safety"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                  strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
                  <path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 014.69 12 19.79 19.79 0 011.62 3.33a2 2 0 012-1.72h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L8.09 9.91a16 16 0 006 6l.91-.91a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z"/>
                </svg>
                Fake incoming call
              </button>

              {/* Resolve + Cancel row */}
              <div className="flex gap-3">
                {/* Cancel — destructive, two-tap */}
                <button
                  onClick={handleCancel}
                  aria-label={confirmCancel ? 'Confirm cancel alert' : 'Cancel SOS alert'}
                  className={`flex-1 h-11 rounded-xl text-sm font-medium transition-all
                    border focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-500
                    ${confirmCancel
                      ? 'bg-gray-600 border-gray-500 text-white'
                      : 'bg-white/[0.04] border-white/10 text-gray-500 hover:border-white/20'}`}
                >
                  {confirmCancel ? 'Confirm cancel' : 'Cancel'}
                </button>

                {/* Mark safe — primary */}
                <button
                  onClick={handleResolve}
                  aria-label="Mark yourself as safe and resolve the alert"
                  className="flex-2 flex-grow-[2] h-11 rounded-xl text-sm font-semibold
                    flex items-center justify-center gap-2 text-white transition-all
                    focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-400"
                  style={{
                    background: `linear-gradient(135deg, ${TEAL}DD, ${TEAL}AA)`,
                    boxShadow:  `0 4px 16px ${TEAL}30`,
                  }}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5"
                    strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
                    <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/>
                    <polyline points="22 4 12 14.01 9 11.01"/>
                  </svg>
                  I'm safe now
                </button>
              </div>
            </div>
          )}

          {/* Idle — back button */}
          {status === 'idle' && (
            <div className="px-4 py-4 border-t border-white/[0.06]">
              <button
                onClick={() => router.back()}
                className="w-full h-11 rounded-xl text-sm font-medium
                  bg-white/[0.04] border border-white/10 text-gray-500
                  hover:bg-white/[0.07] transition-all
                  focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                aria-label="Go back to dashboard"
              >
                Back to map
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}