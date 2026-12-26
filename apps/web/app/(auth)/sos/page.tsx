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
 *   The socket is connected by sos-store (cookie-authenticated). On load
 *   this page calls resumeActive(): an alert that is already open on the
 *   server is resumed (socket + GPS pings) instead of creating another.
 *
 * TRIGGER: hold 1.5 s → 5 s countdown (cancel or "send now") → POST /sos.
 * Clear states for: no GPS permission, offline, not logged in, no
 * contacts, resumed alert, and trigger errors.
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
import {
  addIconMarker,
  addLineOverlay,
  svgUrl,
  type IconMarker,
  type LineOverlay,
} from '@/components/map/map-overlays';
import BackButton from '@/components/ui/BackButton';
import { useContacts } from '@/hooks/useContacts';
import { useHideMapControls } from '@/hooks/useHideMapControls';
import { DETAIL_ZOOM, useMapStore } from '@/stores/map-store';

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
  useSosErrorKind,
  useSosNearestPolice,
  useSosResumed,
  useSosPingsSent,
  useSosLastPingAt,
  SosTriggerStatus,
  type SosErrorKind,
} from '@/stores/sos-store';
import type { SosContactNotification } from '@/types/api.types';

import { useAuthStore }  from '@/stores/auth-store';
import { cssColor, hexColor, useTheme, withAlpha } from '@/lib/theme';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — DESIGN TOKENS
// ─────────────────────────────────────────────────────────────────────────────

const RED   = cssColor('bad');
const AMBER = cssColor('fair');
const TEAL  = cssColor('good');
const GREY  = cssColor('ink-500');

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

const trailHeadUrl = () => svgUrl(`
<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
  <circle cx="12" cy="12" r="10" fill="${hexColor('bad')}20" stroke="${hexColor('bad')}" stroke-width="2"/>
  <circle cx="12" cy="12" r="5" fill="${hexColor('bad')}"/>
</svg>`);

function TrailPolyline() {
  const { map, gl } = useMapContext();
  const { theme }   = useTheme();
  const trail       = useSosTrail();
  const lastPos     = useSosLastPosition();
  const lineRef     = useRef<LineOverlay | null>(null);
  const markerRef   = useRef<IconMarker | null>(null);

  useEffect(() => {
    const source  = 'sos-trail';
    const overlay = addLineOverlay(map, source, [], () => [{
      id: 'sos-trail', type: 'line', source,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint:  { 'line-color': hexColor('bad'), 'line-width': 3, 'line-opacity': 0.85 },
    }]);
    lineRef.current = overlay;
    return () => {
      overlay.remove();
      lineRef.current = null;
      markerRef.current?.remove();
      markerRef.current = null;
    };
  }, [map]);

  useEffect(() => {
    lineRef.current?.setLines([{ path: trail.map((p) => ({ lat: p.lat, lng: p.lng })) }]);
  }, [trail, map]);

  useEffect(() => { markerRef.current?.setIcon(trailHeadUrl(), 24, 24); }, [theme]);

  // Head marker (current position)
  useEffect(() => {
    if (!lastPos) return;
    const position = { lat: lastPos.lat, lng: lastPos.lng };

    if (markerRef.current) {
      markerRef.current.setPosition(position);
    } else {
      markerRef.current = addIconMarker(gl, map, {
        position, url: trailHeadUrl(), width: 24, height: 24, title: 'Current location', zIndex: 50,
      });
    }

    // Pan map to keep the user centred
    map.panTo(position);
  }, [lastPos, map, gl]);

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
    triggering: { label: 'SENDING ALERT…',   color: RED,   bg: withAlpha(RED, 0.082) },
    active:     { label: 'EMERGENCY ACTIVE', color: RED,   bg: withAlpha(RED, 0.071) },
    resolving:  { label: 'ALERT ACTIVE',     color: AMBER, bg: withAlpha(AMBER, 0.071) },
    resolved:   { label: 'ALERT RESOLVED',   color: TEAL,  bg: withAlpha(TEAL, 0.071) },
    cancelled:  { label: 'ALERT CANCELLED',  color: GREY, bg: withAlpha(GREY, 0.1) },
    error:      { label: 'ALERT ERROR',      color: AMBER, bg: withAlpha(AMBER, 0.071) },
  };

  const cfg = configs[status] ?? configs.active!;

  return (
    <div
      className="pointer-events-auto flex items-center justify-between px-4 py-2.5
        border-b border-line/[0.06]"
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
        <span className="text-[10px] font-mono text-ink-600" aria-label={`Connection: ${socketStatus}`}>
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
    text = 'You have no emergency contacts, so nobody will get an SMS. SafePune does not alert the police: call 112 if you need help.';
  }
  if (!text) return null;
  return (
    <div className="relative z-10 mx-4 mt-3 px-4 py-3 rounded-xl bg-warn-panel border border-warn-500/40 shadow-lg flex items-start gap-3"
      role="status" data-testid="sos-no-contacts">
      <p className="flex-1 text-sm text-warn-300 leading-snug">{text}</p>
      <a href={href} className="text-sm font-semibold text-warn-200 underline whitespace-nowrap">{action} →</a>
    </div>
  );
}

/** Latest result per contact for the SOS message itself (follow-ups are separate). */
function alertResults(all: SosContactNotification[]): SosContactNotification[] {
  const byContact = new Map<string, SosContactNotification>();
  for (const c of all) if (c.kind === 'alert') byContact.set(c.contactId, c);
  return [...byContact.values()];
}

function ContactsPanel() {
  const contacts = alertResults(useSosContacts());
  const { data } = useContacts();
  const configured = data?.total ?? null;

  if (contacts.length === 0) {
    return (
      <div className="px-4 py-3 border-b border-line/[0.04]" data-testid="sos-contacts">
        {configured === 0 ? (
          <>
            <p className="text-xs text-ink-500">You have no emergency contacts, so nobody gets an SMS.</p>
            <a href="/profile#contacts" className="text-xs text-accent-400 hover:text-accent-300 mt-0.5 inline-block">Add contacts →</a>
          </>
        ) : (
          <p className="text-xs text-ink-500">Sending SMS to your emergency contacts…</p>
        )}
      </div>
    );
  }

  return (
    <div className="px-4 py-3 border-b border-line/[0.04]" data-testid="sos-contacts">
      <h2 className="text-[10px] font-medium text-ink-500 uppercase tracking-widest mb-2">
        SMS to your contacts (simulated in this demo)
      </h2>
      <div className="flex flex-col gap-1.5">
        {contacts.map((c) => (
          <div key={c.contactId} className="flex items-center gap-2.5">
            <div
              className="w-7 h-7 rounded-full flex items-center justify-center
                bg-overlay/[0.05] border border-line/[0.08] flex-shrink-0 text-xs font-medium text-ink-400"
              aria-hidden="true"
            >
              {c.name.charAt(0).toUpperCase()}
            </div>
            <p className="flex-1 min-w-0 text-xs text-ink-300 truncate">{c.name}</p>
            <span
              className={`text-[10px] font-medium px-2 py-0.5 rounded-full flex-shrink-0 ${
                c.status === 'sent' ? 'bg-ok-500/10 text-ok-400' : 'bg-danger-500/10 text-danger-400'
              }`}
              title={c.error ?? undefined}
            >
              {c.status === 'sent' ? 'SMS sent' : 'SMS failed'}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function PoliceCard() {
  const station = useSosNearestPolice();
  if (!station) return null;
  const distance = station.distanceM < 1000 ? `${station.distanceM} m` : `${(station.distanceM / 1000).toFixed(1)} km`;
  return (
    <div className="px-4 py-3 border-b border-line/[0.04] flex items-center gap-3" data-testid="sos-police">
      <div className="flex-1 min-w-0">
        <p className="text-[10px] font-medium text-ink-500 uppercase tracking-widest">Nearest police station</p>
        <p className="text-sm text-ink truncate">{station.name}</p>
        <p className="text-xs text-ink-500">{distance} away</p>
        <p className="text-xs text-ink-400 mt-1 leading-snug">
          Its name and distance are in the message to your contacts. SafePune does not alert the police:
          call 112 for emergency services.
        </p>
      </div>
      {station.phonePrimary && (
        <a href={`tel:${station.phonePrimary}`} className="text-xs font-semibold text-accent-300 border border-accent-500/30 rounded-lg px-3 py-2">
          Call station
        </a>
      )}
    </div>
  );
}

function Call112Button({ compact = false }: { compact?: boolean }) {
  return (
    <a
      href="tel:112"
      className={`w-full ${compact ? 'h-10' : 'h-11'} rounded-xl text-sm font-semibold flex items-center justify-center gap-2
        bg-danger-600 text-on-accent hover:bg-danger-500 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-danger-400`}
      aria-label="Call 112 emergency services"
      data-testid="sos-call-112"
    >
      Call 112
    </a>
  );
}

/** navigator.onLine, kept current. */
function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  return online;
}

/** Geolocation permission state where the Permissions API exists ('unknown' otherwise). */
function useGeoPermission(): PermissionState | 'unknown' {
  const [state, setState] = useState<PermissionState | 'unknown'>('unknown');
  useEffect(() => {
    let status: PermissionStatus | null = null;
    const onChange = () => { if (status) setState(status.state); };
    navigator.permissions?.query({ name: 'geolocation' })
      .then((st) => { status = st; setState(st.state); st.addEventListener('change', onChange); })
      .catch(() => setState('unknown'));
    return () => { status?.removeEventListener('change', onChange); };
  }, []);
  return state;
}

const ERROR_COPY: Record<SosErrorKind, { title: string; body: string }> = {
  geo_denied:      { title: 'Location permission is blocked', body: 'SOS needs your location. Allow location for this site in your browser settings, then try again. If you are in danger, call 112 now.' },
  geo_unavailable: { title: 'Could not get your location', body: 'Move near a window or turn on GPS, then try again. If you are in danger, call 112 now.' },
  offline:         { title: 'You are offline', body: 'The alert could not be sent. Call 112 now.' },
  unauthenticated: { title: 'You are not logged in', body: 'Log in to send SOS alerts to your contacts. You can still call 112.' },
  out_of_bounds:   { title: 'Outside Pune', body: 'SafePune SOS covers Pune only. Call 112.' },
  server:          { title: 'The alert could not be sent', body: 'Try again, or call 112 now.' },
};

function TriggerErrorPanel({ kind, message, onRetry }: { kind: SosErrorKind | null; message: string | null; onRetry: () => void }) {
  const copy = ERROR_COPY[kind ?? 'server'];
  return (
    <div className="mx-4 mt-6 p-4 rounded-2xl bg-danger-panel border border-danger-500/30 flex flex-col gap-3" role="alert" data-testid="sos-error" data-kind={kind ?? 'server'}>
      <div>
        <p className="text-base font-semibold text-danger-300">{copy.title}</p>
        <p className="text-sm text-danger-200/80 mt-1 leading-snug">{copy.body}</p>
        {message && kind === 'server' && <p className="text-xs text-danger-200/60 mt-1">{message}</p>}
      </div>
      <Call112Button />
      {kind === 'unauthenticated' ? (
        <a href="/login?returnTo=%2Fsos" className="w-full h-11 rounded-xl text-sm font-semibold flex items-center justify-center bg-overlay/[0.06] border border-line/10 text-ink-200">Log in</a>
      ) : (
        <button onClick={onRetry} className="w-full h-11 rounded-xl text-sm font-medium bg-overlay/[0.06] border border-line/10 text-ink-200">Try again</button>
      )}
    </div>
  );
}

/** 5-second countdown after the hold; the alert is sent at zero unless cancelled. */
function Countdown({ seconds, onCancel, onSendNow }: { seconds: number; onCancel: () => void; onSendNow: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center flex-1 py-10 gap-5" role="alertdialog" aria-live="assertive" data-testid="sos-countdown">
      <div className="w-28 h-28 rounded-full flex items-center justify-center border-4 border-danger-500 bg-danger-600/15">
        <span className="text-5xl font-bold text-danger-400 tabular-nums">{seconds}</span>
      </div>
      <div className="text-center">
        <p className="text-base font-semibold text-ink">Sending SOS in {seconds}s</p>
        <p className="text-sm text-ink-500 mt-1">Your contacts will get an SMS with a map link to where you are now</p>
      </div>
      <div className="flex gap-3 w-full max-w-xs">
        <button onClick={onCancel} className="flex-1 h-11 rounded-xl text-sm font-medium bg-overlay/[0.06] border border-line/10 text-ink-200">Cancel</button>
        <button onClick={onSendNow} className="flex-1 h-11 rounded-xl text-sm font-semibold bg-danger-600 text-on-accent">Send now</button>
      </div>
    </div>
  );
}

function LiveStatus() {
  const pingsSent  = useSosPingsSent();
  const lastPingAt = useSosLastPingAt();
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const ago = lastPingAt ? Math.max(0, Math.round((Date.now() - new Date(lastPingAt).getTime()) / 1000)) : null;
  return (
    <p className="text-[10px] font-mono text-ink-500" data-testid="sos-live-status">
      {pingsSent} location update{pingsSent !== 1 ? 's' : ''} saved{ago !== null ? ` · last ${ago}s ago` : ' · waiting for GPS'}
    </p>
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
    unknown:   { color: GREY, label: 'GPS unknown' },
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
        <p className="text-[10px] font-mono text-ink-600 uppercase tracking-wide">{cfg.label}</p>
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
        bg-canvas py-16 px-6"
      role="dialog"
      aria-modal="true"
      aria-label="Incoming call (fake call for safety)"
    >
      {/* Caller info */}
      <div className="flex flex-col items-center gap-4 mt-8">
        <div className="w-24 h-24 rounded-full bg-accent-600/20 border border-accent-500/30
          flex items-center justify-center animate-pulse">
          <span className="text-4xl font-bold text-accent-400" aria-hidden="true">
            {user?.fullName?.charAt(0) ?? 'S'}
          </span>
        </div>
        <div className="text-center">
          <p className="text-sm text-ink-500 mb-1">Incoming call from</p>
          <p className="text-2xl font-bold text-ink">SafePune Safety</p>
          <p className="text-ink-500 mt-1 font-mono text-sm">+91 98765 43210</p>
        </div>
        <p className="text-xs text-ink-600 text-center max-w-xs leading-relaxed">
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
            className="w-16 h-16 rounded-full bg-danger-600 flex items-center justify-center
              shadow-xl shadow-danger-600/30 hover:bg-danger-500 transition-colors
              focus:outline-none focus-visible:ring-2 focus-visible:ring-danger-500"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5"
              strokeLinecap="round" strokeLinejoin="round" className="w-7 h-7" aria-hidden="true">
              <path d="M16.5 8.3A9.97 9.97 0 0012 7c-1.5 0-2.9.33-4.2.9M4.01 4.01l15.98 15.98M7.76 7.76A9.97 9.97 0 003 12c0 2.18.7 4.2 1.88 5.83M22 12a9.97 9.97 0 00-1.77-5.67"/>
            </svg>
          </button>
          <span className="text-xs text-ink-600">Decline</span>
        </div>

        {/* Ringing animation */}
        <div className="flex flex-col items-center gap-2 mb-2" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="w-1 rounded-full bg-dot animate-bounce"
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
            className="w-16 h-16 rounded-full bg-ok-500 flex items-center justify-center
              shadow-xl shadow-ok-500/30 hover:bg-ok-400 transition-colors
              focus:outline-none focus-visible:ring-2 focus-visible:ring-ok-400"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5"
              strokeLinecap="round" strokeLinejoin="round" className="w-7 h-7" aria-hidden="true">
              <path d="M22 16.92v3a2 2 0 01-2.18 2 19.79 19.79 0 01-8.63-3.07A19.5 19.5 0 014.69 12 19.79 19.79 0 011.62 3.33a2 2 0 012-1.72h3a2 2 0 012 1.72c.127.96.361 1.903.7 2.81a2 2 0 01-.45 2.11L8.09 9.91a16 16 0 006 6l.91-.91a2 2 0 012.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0122 16.92z"/>
            </svg>
          </button>
          <span className="text-xs text-ink-600">Answer</span>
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
      justify-center bg-canvas px-6 z-20"
      role="alertdialog"
      aria-modal="true"
      aria-label={isResolved ? 'Alert resolved summary' : 'Alert cancelled'}
    >
      {/* Icon */}
      <div
        className="w-20 h-20 rounded-full flex items-center justify-center mb-6"
        style={{
          background: isResolved ? withAlpha(TEAL, 0.082) : withAlpha(GREY, 0.1),
          border: `1px solid ${isResolved ? withAlpha(TEAL, 0.188) : withAlpha(GREY, 0.2)}`,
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
          <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('ink-500')} strokeWidth="2.5"
            strokeLinecap="round" strokeLinejoin="round" className="w-9 h-9">
            <circle cx="12" cy="12" r="10"/>
            <line x1="15" y1="9" x2="9" y2="15"/>
            <line x1="9" y1="9" x2="15" y2="15"/>
          </svg>
        )}
      </div>

      {/* Heading */}
      <h1 className="text-2xl font-bold text-ink mb-2">
        {isResolved ? "You're safe" : 'Alert cancelled'}
      </h1>
      <p className="text-sm text-ink-500 text-center leading-relaxed mb-8 max-w-xs">
        {isResolved
          ? 'You ended the alert, and location updates have stopped.'
          : 'You cancelled the alert, and location updates have stopped.'}
        {contactCount > 0 && (isResolved
          ? ' Your contacts are being sent an SMS that you are safe (simulated in this demo).'
          : ' Your contacts are being sent an SMS that it was a false alarm (simulated in this demo).')}
      </p>

      {/* Stats */}
      <div className="flex gap-6 mb-8">
        <div className="text-center">
          <p className="text-2xl font-bold font-mono text-ink">
            {formatDuration(durationSecs)}
          </p>
          <p className="text-xs text-ink-600 mt-0.5">Duration</p>
        </div>
        <div className="w-px bg-overlay/[0.06]" aria-hidden="true" />
        <div className="text-center">
          <p className="text-2xl font-bold font-mono" style={{ color: TEAL }}>
            {contactCount}
          </p>
          <p className="text-xs text-ink-600 mt-0.5">Contacts texted</p>
        </div>
      </div>

      {/* Dismiss */}
      <button
        onClick={onDismiss}
        className="w-full max-w-xs h-12 rounded-2xl font-semibold text-sm
          bg-overlay/[0.05] border border-line/10 text-ink-300
          hover:bg-overlay/[0.08] hover:border-line/20 transition-all
          focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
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
        <svg width="112" height="112" className="absolute inset-0 -rotate-90 pointer-events-none" aria-hidden="true">
          <circle cx="56" cy="56" r="44" fill="none"
            stroke={withAlpha(cssColor('overlay'), 0.06)} strokeWidth="5"/>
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
            bg-danger-600/10 border-2 border-danger-600/30 transition-all
            hover:bg-danger-600/15 hover:border-danger-600/50
            focus:outline-none focus-visible:ring-2 focus-visible:ring-danger-500
            active:scale-95 select-none cursor-pointer"
          style={{ touchAction: 'none' }}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke={RED} strokeWidth="2.5"
            strokeLinecap="round" strokeLinejoin="round" className="w-8 h-8 mb-1" aria-hidden="true">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
            <line x1="12" y1="9" x2="12" y2="13"/>
            <line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
          <span className="text-xs font-bold text-danger-label tracking-wide">SOS</span>
        </button>
      </div>

      <p className="text-xs text-ink-600 text-center">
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
  const errorKind     = useSosErrorKind();
  const resumed       = useSosResumed();
  const online        = useOnline();
  const geoPermission = useGeoPermission();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const authChecked   = useAuthStore((s) => s.authChecked);
  const triggeredAt   = useSosTriggeredAt();
  const durationSecs  = useSosDuration();
  const isActive      = useSosIsActive();
  const isTerminal    = useSosIsTerminal();

  const triggerSos    = useSosStore((s) => s.triggerSos);
  const resolveAlert  = useSosStore((s) => s.resolveAlert);
  const cancelAlert   = useSosStore((s) => s.cancelAlert);
  const resetSos      = useSosStore((s) => s.resetSos);
  const resumeActive  = useSosStore((s) => s.resumeActive);
  const clearError    = useSosStore((s) => s.clearError);

  const fitBounds     = useMapStore((s) => s.fitBounds);
  const panTo         = useMapStore((s) => s.panTo);

  useHideMapControls();   // the zoom buttons would cover "Call 112" and "I'm safe now"

  // ── Local UI state ────────────────────────────────────────────────────────
  const [showFakeCall, setShowFakeCall] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);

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
      panTo({ lat: lastPos.lat, lng: lastPos.lng }, DETAIL_ZOOM);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Fit trail on terminal state ───────────────────────────────────────────
  useEffect(() => {
    if (isTerminal && trail.length > 1) {
      fitBounds(trail.map((p) => ({ lat: p.lat, lng: p.lng })), 60);
    }
  }, [isTerminal, trail, fitBounds]);

  // ── Resume an alert that is already open on the server ───────────────────
  useEffect(() => {
    if (isAuthenticated) void resumeActive();
  }, [isAuthenticated, resumeActive]);

  // ── Countdown after the hold ─────────────────────────────────────────────
  const sendNow = useCallback(async () => {
    setCountdown(null);
    await triggerSos('button');
  }, [triggerSos]);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) { void sendNow(); return; }
    const t = setTimeout(() => setCountdown((c) => (c === null ? null : c - 1)), 1000);
    return () => clearTimeout(t);
  }, [countdown, sendNow]);

  // ── Handlers ─────────────────────────────────────────────────────────────
  const handleTrigger = useCallback(() => {
    setCountdown(5);
  }, []);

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
          contactCount={alertResults(contacts).filter((c) => c.status === 'sent').length}
          onDismiss={handleDismiss}
        />
      )}

      {/* ── Main SOS UI ─────────────────────────────────────────────────── */}
      {!isTerminal && !showFakeCall && (
        <div
          className="pointer-events-auto absolute inset-0 flex flex-col bg-canvas/90 z-20"
          style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 64px)' }}
        >
          {/*
            Back never ends an alert. While one is live it opens the dashboard
            without a page load, so location updates go on and the banner and the
            SOS button lead back here. In the countdown it is the same as Cancel.
            None while sending: leaving then would hide a failed send.
          */}
          {status !== 'triggering' && (
            <div className="flex items-center gap-3 px-4 py-2.5 border-b border-line/[0.06]">
              {isActive ? <BackButton href="/dashboard" />
                : countdown !== null ? <BackButton onClick={() => setCountdown(null)} />
                : <BackButton />}
              <h1 className="text-base font-semibold text-ink">Emergency SOS</h1>
            </div>
          )}

          {/* Status bar */}
          {status !== 'idle' && status !== 'error' && (
            <StatusBar
              status={status}
              socketStatus={socketStatus}
              durationSecs={durationSecs}
            />
          )}

          {/* Offline banner */}
          {!online && (
            <div className="mx-4 mt-3 px-4 py-3 rounded-xl bg-danger-panel border border-danger-500/40" role="alert" data-testid="sos-offline">
              <p className="text-sm text-danger-300 leading-snug">
                {isActive
                  ? 'You are offline. Location updates will resume when the connection is back. Call 112 if you need help now.'
                  : 'You are offline — an SOS cannot be sent. Call 112.'}
              </p>
            </div>
          )}

          {/* Resumed banner */}
          {resumed && isActive && (
            <div className="mx-4 mt-3 px-4 py-2.5 rounded-xl bg-accent-500/10 border border-accent-500/30" role="status" data-testid="sos-resumed">
              <p className="text-xs text-accent-200">
                Your SOS from {triggeredAt ? new Date(triggeredAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'earlier'} is still active — resumed it.
              </p>
            </div>
          )}

          {/* Error banner (live alert problems; trigger errors have their own panel) */}
          {errorMessage && status !== 'error' && (
            <div
              className="flex items-start gap-3 mx-4 mt-3 px-4 py-3 rounded-xl
                bg-warn-500/10 border border-warn-500/20"
              role="alert"
              aria-live="assertive"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke={AMBER} strokeWidth="2"
                strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true">
                <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
                <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
              </svg>
              <p className="text-sm text-warn-400 leading-snug">{errorMessage}</p>
            </div>
          )}

          {/* Main content area — flex-1 to fill available space */}
          <div className="flex-1 overflow-y-auto">

            {/* ── IDLE: hold-button trigger ─────────────────────────────── */}
            {status === 'idle' && countdown === null && (
              <div className="flex flex-col h-full">
                <NoContactsNotice />
                {geoPermission === 'denied' && (
                  <div className="relative z-10 mx-4 mt-3 px-4 py-3 rounded-xl bg-danger-panel border border-danger-500/40" role="alert" data-testid="sos-geo-denied">
                    <p className="text-sm text-danger-300 leading-snug">
                      Location permission is blocked. SOS needs your location — allow it for this site in your browser settings. You can still call 112.
                    </p>
                  </div>
                )}
                <div className="flex-1 flex items-center justify-center">
                  {authChecked && !isAuthenticated ? (
                    <div className="flex flex-col items-center gap-3 py-8 text-center px-6" data-testid="sos-login-required">
                      <p className="text-sm text-ink-400">Log in to send SOS alerts to your contacts.</p>
                      <a href="/login?returnTo=%2Fsos" className="h-11 px-6 rounded-xl text-sm font-semibold flex items-center bg-accent-600 text-on-accent">Log in</a>
                    </div>
                  ) : (
                    <HoldButton onTrigger={handleTrigger} />
                  )}
                </div>
                <div className="mx-4 mb-3"><Call112Button /></div>

                {/* Info box */}
                <div className="mx-4 mb-4 p-4 rounded-2xl bg-overlay/[0.03] border border-line/[0.06]">
                  <h2 className="text-sm font-semibold text-ink mb-2">What happens when you trigger SOS?</h2>
                  <ul className="space-y-1.5" role="list">
                    {[
                      'Your contacts get an SMS with a map link to where your alert was sent. In this demo, SMS is simulated.',
                      'The nearest police station is shown here, and its name and distance are included in the message to your contacts.',
                      'SafePune does not alert the police: call 112 for emergency services.',
                      'Your phone keeps sending your location to SafePune until you end the alert. Your contacts don’t see these updates.',
                    ].map((item) => (
                      <li key={item} className="flex items-start gap-2 text-xs leading-relaxed text-ink-400">
                        <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-accent-500 flex-shrink-0" aria-hidden="true"/>
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}

            {/* ── COUNTDOWN ─────────────────────────────────────────────── */}
            {status === 'idle' && countdown !== null && (
              <Countdown seconds={countdown} onCancel={() => setCountdown(null)} onSendNow={() => void sendNow()} />
            )}

            {/* ── ERROR: trigger failed ─────────────────────────────────── */}
            {status === 'error' && (
              <TriggerErrorPanel kind={errorKind} message={errorMessage} onRetry={clearError} />
            )}

            {/* ── TRIGGERING: spinner ───────────────────────────────────── */}
            {status === 'triggering' && (
              <div className="flex flex-col items-center justify-center flex-1 py-12 gap-4">
                <div className="relative">
                  <div className="w-20 h-20 rounded-full bg-danger-500/10 border border-danger-500/20
                    flex items-center justify-center">
                    <svg className="w-8 h-8 text-danger-400 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3"
                        strokeDasharray="31.4" strokeDashoffset="10" strokeLinecap="round"/>
                    </svg>
                  </div>
                </div>
                <div className="text-center">
                  <p className="text-base font-semibold text-ink">Sending emergency alert…</p>
                  <p className="text-sm text-ink-500 mt-1">Getting your location and notifying your contacts</p>
                </div>
              </div>
            )}

            {/* ── ACTIVE / RESOLVING ────────────────────────────────────── */}
            {(status === 'active' || status === 'resolving') && (
              <div className="flex flex-col">
                {/* Location info */}
                <div className="px-4 py-3 border-b border-line/[0.04] flex items-center justify-between">
                  <AccuracyRing accuracyMeters={lastPos?.accuracyMeters ?? null} />
                  {lastPos && (
                    <p className="text-[10px] font-mono text-ink-700">
                      {lastPos.lat.toFixed(5)}, {lastPos.lng.toFixed(5)}
                    </p>
                  )}
                </div>

                {/* Trail point count + live ping status */}
                <div className="px-4 py-2 border-b border-line/[0.04] flex items-center justify-between">
                  <p className="text-[10px] font-mono text-ink-500">
                    {trail.length} location point{trail.length !== 1 ? 's' : ''} recorded
                  </p>
                  <LiveStatus />
                </div>

                {/* Contacts + police */}
                <ContactsPanel />
                <PoliceCard />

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
                      Your alert is still active. If you need help now, call 112.
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* ── ACTION BUTTONS ───────────────────────────────────────────── */}
          {isActive && (
            <div className="px-4 py-4 border-t border-line/[0.06] flex flex-col gap-3">
              <Call112Button compact />

              {/* Fake call button */}
              <button
                onClick={() => setShowFakeCall(true)}
                className="w-full h-10 rounded-xl text-sm font-medium
                  bg-overlay/[0.04] border border-line/[0.08] text-ink-400
                  hover:bg-overlay/[0.07] hover:text-ink-300 transition-all
                  flex items-center justify-center gap-2
                  focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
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
                    border focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-500
                    ${confirmCancel
                      ? 'bg-track border-ink-500 text-on-accent'
                      : 'bg-overlay/[0.04] border-line/10 text-ink-500 hover:border-line/20'}`}
                >
                  {confirmCancel ? 'Confirm cancel' : 'Cancel'}
                </button>

                {/* Mark safe — primary */}
                <button
                  onClick={handleResolve}
                  aria-label="Mark yourself as safe and resolve the alert"
                  className="flex-2 flex-grow-[2] h-11 rounded-xl text-sm font-semibold
                    flex items-center justify-center gap-2 text-on-accent transition-all
                    focus:outline-none focus-visible:ring-2 focus-visible:ring-ok-400"
                  style={{
                    background: 'var(--safe-button)',
                    boxShadow:  `0 4px 16px ${withAlpha(TEAL, 0.188)}`,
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

          {/* The alert was not sent (outside Pune, no location, offline): a clear way out */}
          {status === 'error' && (
            <div className="px-4 py-4 border-t border-line/[0.06]">
              <BackButton href="/dashboard" label="Back to map" variant="wide" />
            </div>
          )}
        </div>
      )}
    </>
  );
}