'use client';

/**
 * SafePune — Report an incident
 * FILE: apps/web/app/(auth)/report/page.tsx
 *
 *   - Location: ?lat&lng[&location] from the map, "Use my current location"
 *     (GPS), or the server search (GET /maps/search). The latest selection
 *     wins, and the card, the URL and the request always hold the same point
 *     (lib/report-place.ts). Points without a name: GET /maps/reverse.
 *   - POST /reports with type, severity, description, occurred_at (defaults to
 *     now, never in the future), location_text and the anonymous flag
 *     (on by default).
 *   - Logged out is fine while filling in: the submit's 401 makes the
 *     api-client send the user to /login?returnTo=/report. The form is kept
 *     in sessionStorage so it is still filled in when they come back.
 *   - API validation messages (`error.fields`) are shown next to each field.
 */

import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import axios from 'axios';

import Toggle from '@/components/ui/Toggle';
import { useHideMapControls } from '@/hooks/useHideMapControls';
import { usePlaceSearch, SEARCH_MIN_CHARS } from '@/hooks/usePlaceSearch';
import { getApiErrorMessage, getApiFieldErrors, isApiError } from '@/lib/api-client';
import { describeMapsError, reverseGeocode, type PlaceResult } from '@/lib/maps-api';
import { buildReportPayload } from '@/lib/report-payload';
import {
  coordsText, fallbackName, inPune, makePlace, placeFromParams, placeToQuery, type ChosenPlace,
} from '@/lib/report-place';
import { createReport, REPORT_TYPES, type ReportType } from '@/lib/reports-api';
import { cssColor } from '@/lib/theme';
import { useAuthStore } from '@/stores/auth-store';

const SEVERITY_LABELS: Record<number, string> = {
  1: 'Minor',
  2: 'Low',
  3: 'Moderate',
  4: 'Serious',
  5: 'Critical',
};

const DESC_MAX = 2000;
const DRAFT_KEY = 'safepune_report_draft_v2';
const OUTSIDE_PUNE = 'This place is outside Pune. Reports are for Pune only, so please choose another place.';

/**
 * What the API really returns: GET /reports/recent (public) has no user data,
 * and GET /reports (moderators) has the account id but no name or phone, for
 * anonymous and other reports alike. Keep these texts in step with it.
 */
const ANONYMOUS_TEXT = {
  on:  'Your name and phone number are not shown to the public or to moderators. The report is still linked to your account ID, so moderators can act on abuse.',
  off: 'The report is not marked as anonymous. Your name and phone number are still not shown to the public or to moderators, who see only your account ID.',
} as const;

interface Draft {
  type:      ReportType | '';
  severity:  number;
  desc:      string;
  when:      string;
  anonymous: boolean;
  place:     ChosenPlace | null;
}

/** yyyy-MM-ddTHH:mm in local time, for <input type="datetime-local">. */
function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function readDraft(): Draft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

const fieldClass = `w-full h-11 rounded-xl bg-surface border border-line/10
  px-4 text-sm text-ink-100 placeholder:text-ink-600 outline-none
  focus:border-accent-500/60 focus:ring-1 focus:ring-accent-500/30 transition-all`;

function FieldError({ msg, id }: { msg?: string; id?: string }) {
  if (!msg) return null;
  return <p id={id} className="text-xs text-danger-400 mt-1.5" role="alert">{msg}</p>;
}

function Spinner({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={`${className} animate-spin`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3"
        strokeDasharray="31.4" strokeDashoffset="10" strokeLinecap="round"/>
    </svg>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Location picker
// ─────────────────────────────────────────────────────────────────────────────

function LocationPicker({
  place,
  onChange,
  error,
}: {
  place:    ChosenPlace | null;
  onChange: (p: ChosenPlace | null) => void;
  error?:   string;
}) {
  const [query, setQuery]       = useState('');
  const [open, setOpen]         = useState(false);
  const [locating, setLocating] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const search = usePlaceSearch(open ? query : '');

  // A GPS fix that arrives after another choice was made must not replace it.
  const gpsRequest = useRef(0);
  useEffect(() => {
    if (!place) return;
    gpsRequest.current += 1;
    setLocating(false);
    setGpsError(null);
  }, [place]);

  // "Change" removes the button that had the focus: move it into the picker.
  const gpsButton    = useRef<HTMLButtonElement>(null);
  const focusPicker  = useRef(false);
  useEffect(() => {
    if (place || !focusPicker.current) return;
    focusPicker.current = false;
    gpsButton.current?.focus();
  }, [place]);

  const useGps = () => {
    setGpsError(null);
    if (!('geolocation' in navigator)) {
      setGpsError('Location is not available in this browser.');
      return;
    }
    const request = ++gpsRequest.current;
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (request !== gpsRequest.current) return;
        setLocating(false);
        const here = makePlace(pos.coords.latitude, pos.coords.longitude, null, 'gps');
        if (!here) {
          setGpsError('Your current location is outside Pune. Search for the place instead.');
          return;
        }
        onChange(here);
      },
      (err) => {
        if (request !== gpsRequest.current) return;
        setLocating(false);
        setGpsError(err.code === err.PERMISSION_DENIED
          ? 'Location permission was denied. Search for the place instead.'
          : 'Could not get your location. Search for the place instead.');
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    );
  };

  const pick = (r: PlaceResult) => {
    const found = makePlace(r.lat, r.lng, r.name, 'search');
    if (!found) { setGpsError(OUTSIDE_PUNE); return; }
    onChange(found);
    setQuery('');
    setOpen(false);
  };

  const showList = open && query.trim().length >= SEARCH_MIN_CHARS;

  return (
    <div>
      <label htmlFor="place-search" className="block text-xs font-medium text-ink-500 uppercase tracking-widest mb-2">
        Location <span className="text-danger-label">*</span>
      </label>

      {place && (
        <div className="flex items-start gap-3 p-3 mb-2 rounded-xl bg-accent-600/10 border border-accent-500/30">
          <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('accent-pale')} strokeWidth="2" strokeLinecap="round"
            strokeLinejoin="round" className="w-4 h-4 mt-0.5 flex-shrink-0" aria-hidden="true">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/><circle cx="12" cy="10" r="3"/>
          </svg>
          <div className="flex-1 min-w-0">
            <p className="text-sm text-ink-100 truncate" data-testid="chosen-place">
              {place.name ?? 'Finding the place name…'}
            </p>
            <p className="text-[11px] text-ink-500 mt-0.5">
              <span data-testid="chosen-coords">{coordsText(place)}</span> ·{' '}
              {place.source === 'gps' ? 'your location' : place.source === 'map' ? 'from the map' : 'search'}
            </p>
          </div>
          <button type="button" onClick={() => { focusPicker.current = true; onChange(null); }}
            className="text-xs text-ink-400 hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 rounded">
            Change
          </button>
        </div>
      )}

      {!place && (
        <>
          <button
            ref={gpsButton}
            type="button"
            onClick={useGps}
            disabled={locating}
            className="w-full h-11 mb-2 rounded-xl bg-overlay/[0.04] border border-line/10 text-sm text-ink-200
              flex items-center justify-center gap-2 hover:border-accent-500/40 transition-colors
              focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 disabled:opacity-60"
          >
            {locating ? <Spinner /> : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-4 h-4" aria-hidden="true">
                <circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>
              </svg>
            )}
            {locating ? 'Getting your location…' : 'Use my current location'}
          </button>
          {gpsError && <p className="text-xs text-warn-400 mb-2" role="alert">{gpsError}</p>}

          <div className="relative">
            <input
              id="place-search"
              type="search"
              value={query}
              onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
              onFocus={() => setOpen(true)}
              placeholder="…or search a place, e.g. FC Road"
              autoComplete="off"
              aria-describedby={error ? 'place-error' : undefined}
              className={fieldClass}
            />
            {showList && (
              <ul className="mt-1 rounded-xl bg-surface border border-line/10 overflow-hidden" role="listbox"
                aria-label="Search results" aria-live="polite">
                {search.status === 'searching' && search.results.length === 0 && (
                  <li className="px-4 py-3 text-xs text-ink-500 flex items-center gap-2"><Spinner className="w-3 h-3" /> Searching…</li>
                )}
                {search.status === 'error' && (
                  <li className="px-4 py-3 text-xs text-danger-400 flex items-center justify-between gap-2">
                    <span>{describeMapsError(search.error, 'search')}</span>
                    <button type="button" onClick={search.retry} className="text-accent-300 underline">Retry</button>
                  </li>
                )}
                {search.status === 'done' && search.results.length === 0 && (
                  <li className="px-4 py-3 text-xs text-ink-500">No places found in Pune</li>
                )}
                {search.results.map((r) => (
                  <li key={r.placeId}>
                    <button type="button" role="option" aria-selected={false} onClick={() => pick(r)}
                      className="w-full text-left px-4 py-2.5 hover:bg-overlay/[0.05] focus:bg-overlay/[0.05] outline-none">
                      <span className="block text-sm text-ink-100 truncate">{r.name}</span>
                      {r.secondaryText && <span className="block text-[11px] text-ink-500 truncate">{r.secondaryText}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
      <FieldError id="place-error" msg={error} />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Page
// ─────────────────────────────────────────────────────────────────────────────

function ReportPageContent() {
  const router          = useRouter();
  const searchParams    = useSearchParams();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const authChecked     = useAuthStore((s) => s.authChecked);
  useHideMapControls();

  const [type,      setType]      = useState<ReportType | ''>('');
  const [severity,  setSeverity]  = useState(3);
  const [desc,      setDesc]      = useState('');
  const [when,      setWhen]      = useState(() => toLocalInput(new Date()));
  const [anonymous, setAnonymous] = useState(true);
  const [place,     setPlace]     = useState<ChosenPlace | null>(null);

  const [loading,   setLoading]   = useState(false);
  const [submitted, setSubmitted] = useState<{ id: string; lat: number; lng: number; name: string | null } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // ── Location: one setter keeps the card, the URL and the request in step ──
  const placeRef  = useRef<ChosenPlace | null>(null);
  const lastQuery = useRef<string | null>(null);   // the query string already applied

  const selectPlace = useCallback((p: ChosenPlace | null) => {
    placeRef.current = p;
    setPlace(p);
    setFieldErrors(({ lat: _l, lng: _g, location_text: _t, ...rest }) => rest);
    // Next.js hooks into replaceState only after this page's first effects.
    setTimeout(() => {
      if (placeRef.current !== p || window.location.pathname !== '/report') return;
      const query = placeToQuery(p);
      lastQuery.current = query;
      window.history.replaceState(null, '', query ? `/report?${query}` : '/report');
    }, 0);
  }, []);

  // ── Saved draft (after a login round-trip), and ?lat&lng whenever it changes ──
  const initialised = useRef(false);
  useEffect(() => {
    let draftPlace: ChosenPlace | null = null;
    if (!initialised.current) {
      initialised.current = true;
      const draft = readDraft();
      if (draft) {
        setType(draft.type);
        setSeverity(draft.severity);
        setDesc(draft.desc);
        setWhen(draft.when);
        setAnonymous(draft.anonymous);
        draftPlace = draft.place;
      }
    }

    const query = searchParams.toString();
    if (query === lastQuery.current) return;   // our own update
    lastQuery.current = query;

    // The URL is newer than a draft: its place wins.
    const fromUrl = placeFromParams(searchParams);
    if (fromUrl.kind === 'ok') {
      selectPlace(fromUrl.place);
    } else if (fromUrl.kind === 'outside') {
      placeRef.current = null;
      setPlace(null);
      setFieldErrors((e) => ({ ...e, lat: OUTSIDE_PUNE }));
    } else {
      const keep = placeRef.current ?? draftPlace;
      if (keep) selectPlace(keep);
    }
  }, [searchParams, selectPlace]);

  // ── Name a GPS / map point that came without one ──────────────────────────
  const unnamed = place && !place.name ? place : null;
  useEffect(() => {
    if (!unnamed) return;
    const ctrl = new AbortController();
    reverseGeocode(unnamed.lat, unnamed.lng, ctrl.signal)
      .then((r) => r.name, () => null)
      .then((name) => {
        if (!ctrl.signal.aborted) selectPlace({ ...unnamed, name: name ?? fallbackName(unnamed) });
      });
    return () => ctrl.abort();
  }, [unnamed, selectPlace]);

  const maxWhen = useMemo(() => toLocalInput(new Date()), [loading, submitted]); // refreshed on each submit attempt

  const clientErrors = (): Record<string, string> => {
    const e: Record<string, string> = {};
    if (!type) e.report_type = 'Choose what happened';
    if (!place) e.lat = placeFromParams(searchParams).kind === 'outside' ? OUTSIDE_PUNE : 'Choose where it happened';
    else if (!inPune(place.lat, place.lng)) e.lat = OUTSIDE_PUNE;
    const t = new Date(when).getTime();
    if (!when || Number.isNaN(t)) e.occurred_at = 'Choose when it happened';
    else if (t > Date.now() + 60_000) e.occurred_at = 'The time cannot be in the future';
    return e;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const errs = clientErrors();
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0 || !place || !type) return;

    // Keep the form if the submit turns into a login round-trip.
    const draft: Draft = { type, severity, desc, when, anonymous, place };
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* private mode */ }

    setLoading(true);
    try {
      const { report } = await createReport(buildReportPayload({ type, severity, desc, when, anonymous, place }));
      try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
      setSubmitted({ id: report.id, lat: place.lat, lng: place.lng, name: place.name });
    } catch (err) {
      const status = axios.isAxiosError(err) ? err.response?.status : undefined;
      if (status === 401) {
        // The api-client is redirecting to /login?returnTo=/report; the draft is saved.
        setFormError('Please log in to submit your report. Taking you to the login page…');
      } else if (isApiError(err, 'RATE_LIMITED')) {
        setFormError(getApiErrorMessage(err));
      } else if (isApiError(err, 'OUT_OF_BOUNDS')) {
        setFieldErrors({ lat: OUTSIDE_PUNE });
      } else {
        const fields = getApiFieldErrors(err);
        if (Object.keys(fields).length > 0) {
          setFieldErrors(fields);
          setFormError('Please fix the highlighted fields.');
        } else if (axios.isAxiosError(err) && !err.response) {
          setFormError('Can’t reach SafePune right now. Check your connection and try again.');
        } else {
          setFormError(getApiErrorMessage(err));
        }
      }
    } finally {
      setLoading(false);
    }
  };

  if (submitted) {
    const mapHref = `/dashboard?lat=${submitted.lat}&lng=${submitted.lng}${submitted.name ? `&locationName=${encodeURIComponent(submitted.name)}` : ''}`;
    return (
      <div className="pointer-events-auto absolute inset-0 bg-canvas/95
        flex flex-col items-center justify-center gap-6 p-6" role="status">
        <div className="w-20 h-20 rounded-full bg-ok-500/10 border border-ok-500/20
          flex items-center justify-center">
          <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('good')}
            strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
            className="w-9 h-9" aria-hidden="true">
            <path d="M22 11.08V12a10 10 0 11-5.93-9.14"/>
            <polyline points="22 4 12 14.01 9 11.01"/>
          </svg>
        </div>
        <div className="text-center">
          <h2 className="text-xl font-bold text-ink mb-2">Report submitted</h2>
          <p className="text-sm text-ink-500 leading-relaxed max-w-xs">
            Thank you. Your report helps keep Pune safer. It appears
            in the public feed without your name, and is waiting for review.
          </p>
        </div>
        <Link
          href={mapHref}
          className="px-6 py-3 rounded-2xl bg-accent-600 hover:bg-accent-500
            text-on-accent text-sm font-medium transition-colors
            focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
        >
          Back to the map
        </Link>
      </div>
    );
  }

  return (
    <div className="pointer-events-auto absolute inset-0 bg-canvas
      overflow-y-auto flex flex-col md:px-24"
      style={{ paddingBottom: 'calc(var(--nav-h) + var(--fab-room) + 32px)' }}>

      {/* Header */}
      <div className="flex items-center gap-3 p-4 border-b border-line/[0.06]">
        <button
          onClick={() => router.back()}
          aria-label="Go back"
          className="w-9 h-9 rounded-xl bg-overlay/[0.05] border border-line/10
            flex items-center justify-center text-ink-400
            hover:text-ink transition-colors
            focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-4 h-4" aria-hidden="true">
            <polyline points="15 18 9 12 15 6"/>
          </svg>
        </button>
        <div>
          <h1 className="text-base font-semibold text-ink">Report an incident</h1>
          <p className="text-xs text-ink-500">Reports are anonymous by default</p>
        </div>
      </div>

      {authChecked && !isAuthenticated && (
        <p className="mx-4 mt-4 px-4 py-3 rounded-xl bg-overlay/[0.03] border border-line/[0.06] text-xs text-ink-400">
          You can fill this in now. You’ll be asked to log in when you submit; your report is kept.
        </p>
      )}

      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-6 p-4">

        {/* Incident type */}
        <div>
          <p className="block text-xs font-medium text-ink-500 uppercase tracking-widest mb-3" id="type-label">
            Type of incident <span className="text-danger-label">*</span>
          </p>
          <div className="grid grid-cols-3 gap-2" role="group" aria-labelledby="type-label">
            {REPORT_TYPES.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setType(t.id)}
                aria-pressed={type === t.id}
                className={`flex flex-col items-center gap-1.5 p-3 rounded-2xl
                  border text-xs font-medium transition-all
                  focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500
                  ${type === t.id
                    ? 'bg-accent-600/15 border-accent-500/50 text-accent-300'
                    : 'bg-overlay/[0.03] border-line/10 text-ink-500 hover:border-line/20'}`}
              >
                <span className="text-xl" aria-hidden="true">{t.emoji}</span>
                {t.label}
              </button>
            ))}
          </div>
          <FieldError msg={fieldErrors.report_type} />
        </div>

        {/* Location */}
        <LocationPicker
          place={place}
          onChange={selectPlace}
          error={fieldErrors.lat ?? fieldErrors.lng ?? fieldErrors.location_text}
        />

        {/* When */}
        <div>
          <label htmlFor="occurred-at" className="block text-xs font-medium text-ink-500 uppercase tracking-widest mb-2">
            When did it happen? <span className="text-danger-label">*</span>
          </label>
          <input
            id="occurred-at"
            type="datetime-local"
            value={when}
            max={maxWhen}
            onChange={(e) => setWhen(e.target.value)}
            className={fieldClass}
          />
          <FieldError msg={fieldErrors.occurred_at} />
        </div>

        {/* Severity */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <label htmlFor="severity" className="text-xs font-medium text-ink-500 uppercase tracking-widest">
              Severity
            </label>
            <span className="text-xs font-medium text-accent-400">
              {severity} — {SEVERITY_LABELS[severity]}
            </span>
          </div>
          <input
            id="severity"
            type="range"
            min={1} max={5} step={1}
            value={severity}
            onChange={(e) => setSeverity(Number(e.target.value))}
            aria-valuetext={`${severity} of 5: ${SEVERITY_LABELS[severity]}`}
            className="w-full accent-accent-500"
          />
          <div className="flex justify-between mt-1">
            {[1,2,3,4,5].map((n) => (
              <span key={n} className="text-[10px] text-ink-700">{n}</span>
            ))}
          </div>
          <FieldError msg={fieldErrors.severity} />
        </div>

        {/* Description */}
        <div>
          <label htmlFor="description" className="block text-xs font-medium
            text-ink-500 uppercase tracking-widest mb-2">
            Description
          </label>
          <textarea
            id="description"
            rows={4}
            value={desc}
            onChange={(e) => setDesc(e.target.value.slice(0, DESC_MAX))}
            placeholder="Describe what happened (optional but helpful). Don’t include names or phone numbers."
            maxLength={DESC_MAX}
            className="w-full rounded-xl bg-surface border border-line/10
              px-4 py-3 text-sm text-ink-100 placeholder:text-ink-600 outline-none
              focus:border-accent-500/60 focus:ring-1 focus:ring-accent-500/30
              transition-all resize-none"
          />
          <div className="flex items-start justify-between mt-1">
            <FieldError msg={fieldErrors.description} />
            <p className={`text-[10px] ml-auto ${desc.length > DESC_MAX * 0.9 ? 'text-warn-400' : 'text-ink-600'}`}
              aria-live="polite">
              {desc.length} / {DESC_MAX}
            </p>
          </div>
        </div>

        {/* Anonymous toggle */}
        <div className="flex items-center justify-between gap-4 p-4 rounded-2xl bg-overlay/[0.03] border border-line/[0.06]">
          <div>
            <p className="text-sm font-medium text-ink-300" id="anon-label">Submit anonymously</p>
            <p className="text-xs text-accent-300 mt-0.5">On by default</p>
            <p className="text-xs text-ink-400 mt-1 leading-relaxed" data-testid="anon-text">
              {anonymous ? ANONYMOUS_TEXT.on : ANONYMOUS_TEXT.off}
            </p>
          </div>
          <Toggle checked={anonymous} onChange={setAnonymous} labelledBy="anon-label" statusLabel="Anonymous" />
        </div>

        {formError && (
          <p className="px-4 py-3 rounded-xl bg-danger-500/10 border border-danger-500/20 text-sm text-danger-300" role="alert">
            {formError}
          </p>
        )}

        {/* Submit */}
        <button
          type="submit"
          disabled={loading}
          className={`w-full h-12 rounded-2xl font-semibold text-sm
            flex items-center justify-center gap-2 transition-all
            focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500
            ${(!type || !place)
              ? 'bg-overlay/[0.05] border border-line/10 text-ink-500'
              : loading
              ? 'bg-accent-600/70 text-on-accent/70 cursor-wait'
              : 'bg-accent-600 hover:bg-accent-500 text-on-accent active:scale-[0.98]'}`}
        >
          {loading && <Spinner />}
          {loading ? 'Submitting…' : 'Submit report'}
        </button>

      </form>
    </div>
  );
}

// useSearchParams() requires a Suspense boundary for static prerendering (Next.js 14).
export default function ReportPage() {
  return (
    <Suspense fallback={null}>
      <ReportPageContent />
    </Suspense>
  );
}
