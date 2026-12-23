/**
 * SafePune — Search Page (fully working)
 * FILE: apps/web/app/(auth)/search/page.tsx
 *
 * Full-screen search with Google Places autocomplete.
 * - Auto-focuses the input on mount
 * - Shows live predictions as user types
 * - Selecting a result navigates to /dashboard with lat/lng
 *   so the map pans to the location and drops a pin
 */

'use client';

import {
  useState,
  useEffect,
  useRef,
  useCallback,
  type KeyboardEvent,
  type ChangeEvent,
  Suspense,
} from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';

import { isApiError } from '@/lib/api-client';
import { fetchPointScore, type PointScore } from '@/lib/maps-api';

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

interface Prediction {
  placeId:       string;
  mainText:      string;
  secondaryText: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

const PUNE_BOUNDS = {
  north: 18.63, south: 18.43,
  east:  73.99, west:  73.73,
};

/**
 * Place id → coordinates. Geocoding API first (CLAUDE.md); if the project
 * has it disabled (REQUEST_DENIED), fall back to a geometry-only Places
 * details lookup — the same legacy Places API this page already uses.
 */
function geocodePlaceId(placeId: string): Promise<{ lat: number; lng: number }> {
  return new Promise((resolve, reject) => {
    new google.maps.Geocoder().geocode({ placeId }, (results, status) => {
      const loc = results?.[0]?.geometry?.location;
      if (status === 'OK' && loc) return resolve({ lat: loc.lat(), lng: loc.lng() });
      if (status !== 'REQUEST_DENIED') return reject(new Error(`Geocoding failed: ${status}`));

      new google.maps.places.PlacesService(document.createElement('div')).getDetails(
        { placeId, fields: ['geometry'] },
        (place, pStatus) => {
          const pl = place?.geometry?.location;
          if (pStatus === google.maps.places.PlacesServiceStatus.OK && pl) resolve({ lat: pl.lat(), lng: pl.lng() });
          else reject(new Error(`Place lookup failed: ${pStatus}`));
        },
      );
    });
  });
}

type PlaceScore =
  | { kind: 'score'; score: PointScore }
  | { kind: 'outside' };

/**
 * Real score for an autocomplete result, fetched only once the row is
 * visible. Cached per place id (React Query, 10 min).
 */
function usePlaceScore(placeId: string, visible: boolean) {
  return useQuery({
    queryKey: ['place-score', placeId],
    queryFn:  async ({ signal }): Promise<PlaceScore> => {
      const { lat, lng } = await geocodePlaceId(placeId);
      try {
        return { kind: 'score', score: await fetchPointScore(lat, lng, signal) };
      } catch (err) {
        if (isApiError(err, 'OUT_OF_BOUNDS')) return { kind: 'outside' };
        throw err;
      }
    },
    enabled:   visible,
    staleTime: 10 * 60_000,
    gcTime:    30 * 60_000,
    retry:     false,
  });
}

/** Becomes true once the element has scrolled into view (and stays true). */
function useSeen<T extends Element>(): [React.RefObject<T>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    const obs = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); obs.disconnect(); } });
    obs.observe(ref.current);
    return () => obs.disconnect();
  }, [seen]);
  return [ref, seen];
}

function useDebounce<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

// Wait for Google Maps to be loaded by MapCanvas
function waitForGoogle(): Promise<typeof window.google> {
  return new Promise((resolve, reject) => {
    if (
      typeof window !== 'undefined' &&
      typeof window.google !== 'undefined' &&
      window.google.maps?.places
    ) {
      resolve(window.google);
      return;
    }
    let attempts = 0;
    const interval = setInterval(() => {
      attempts++;
      if (
        typeof window.google !== 'undefined' &&
        window.google.maps?.places
      ) {
        clearInterval(interval);
        resolve(window.google);
      }
      if (attempts > 150) {
        clearInterval(interval);
        reject(new Error('Google Maps not available'));
      }
    }, 100);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// RECENT SEARCHES (localStorage)
// ─────────────────────────────────────────────────────────────────────────────

const RECENT_KEY = 'safepune_recent_searches';
const MAX_RECENT = 5;

function getRecentSearches(): Prediction[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function saveRecentSearch(p: Prediction) {
  try {
    const existing = getRecentSearches().filter((r) => r.placeId !== p.placeId);
    const updated  = [p, ...existing].slice(0, MAX_RECENT);
    localStorage.setItem(RECENT_KEY, JSON.stringify(updated));
  } catch { /* ignore */ }
}

function clearRecentSearches() {
  try { localStorage.removeItem(RECENT_KEY); } catch { /* ignore */ }
}

// ─────────────────────────────────────────────────────────────────────────────
// MINI SCORE BADGE
// ─────────────────────────────────────────────────────────────────────────────

function ScoreBadge({ score, color }: { score: number; color: string }) {
  return (
    <div
      className="w-10 h-10 rounded-full flex items-center justify-center
        flex-shrink-0 border-2 font-mono font-bold text-xs"
      style={{
        borderColor: color,
        color,
        background: `${color}12`,
      }}
      aria-label={`Safety score ${score}`}
    >
      {score}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// RESULT ROW (lazy real score)
// ─────────────────────────────────────────────────────────────────────────────

function PredictionRow({
  p, highlighted, onSelect, onHover,
}: {
  p: Prediction; highlighted: boolean; onSelect: () => void; onHover: () => void;
}) {
  const [ref, seen] = useSeen<HTMLButtonElement>();
  const q = usePlaceScore(p.placeId, seen);
  const result = q.data;
  const score  = result?.kind === 'score' ? result.score : null;

  let category: { text: string; color: string } | null = null;
  if (score) category = { text: score.label, color: score.color };
  else if (result?.kind === 'outside') category = { text: 'Outside Pune', color: '#6B7280' };
  else if (q.isError) category = { text: 'Score unavailable', color: '#6B7280' };

  return (
    <button
      ref={ref}
      onClick={onSelect}
      onMouseEnter={onHover}
      className={`w-full flex items-center gap-3 px-4 py-3.5
        border-b border-white/[0.04] text-left transition-colors
        ${highlighted ? 'bg-violet-600/08' : 'hover:bg-white/[0.03]'}`}
      style={highlighted ? { background: 'rgba(124,92,252,0.06)' } : {}}
    >
      {/* Score badge */}
      {score ? (
        <ScoreBadge score={score.score} color={score.color} />
      ) : (
        <span className="w-10 h-10 rounded-full bg-white/[0.04]
          border border-white/[0.08] flex items-center justify-center
          flex-shrink-0" aria-hidden="true">
          {q.isFetching ? (
            <span className="w-4 h-4 rounded-full border-2 border-violet-500/30 border-t-violet-400 animate-spin" />
          ) : (
            <svg viewBox="0 0 24 24" fill="none" stroke="#4B5563"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
              className="w-5 h-5">
              <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/>
              <circle cx="12" cy="10" r="3"/>
            </svg>
          )}
        </span>
      )}

      {/* Labels */}
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-gray-100 truncate">{p.mainText}</p>
        {p.secondaryText && (
          <p className="text-xs text-gray-500 truncate mt-0.5">{p.secondaryText}</p>
        )}
      </div>

      {/* Category */}
      {category && (
        <span
          className="text-[10px] font-medium px-2 py-0.5 rounded-full flex-shrink-0 border"
          style={{ color: category.color, borderColor: `${category.color}40`, background: `${category.color}12` }}
        >
          {category.text}
        </span>
      )}

      {/* Arrow */}
      <svg viewBox="0 0 24 24" fill="none" stroke="#374151"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
        className="w-4 h-4 flex-shrink-0" aria-hidden="true">
        <polyline points="9 18 15 12 9 6"/>
      </svg>
    </button>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SEARCH PAGE
// ─────────────────────────────────────────────────────────────────────────────

function SearchPageContent() {
  const router       = useRouter();
  const searchParams = useSearchParams();
  const initialQuery = searchParams.get('q') ?? '';

  const [query,          setQuery]          = useState(initialQuery);
  const [predictions,    setPredictions]    = useState<Prediction[]>([]);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const [isLoading,      setIsLoading]      = useState(false);
  const [isResolving,    setIsResolving]    = useState(false);
  const [googleReady,    setGoogleReady]    = useState(false);
  const [recentSearches, setRecentSearches] = useState<Prediction[]>([]);

  const inputRef     = useRef<HTMLInputElement>(null);
  const acSvcRef     = useRef<google.maps.places.AutocompleteService | null>(null);
  const placesSvcRef = useRef<google.maps.places.PlacesService | null>(null);
  const tokenRef     = useRef<google.maps.places.AutocompleteSessionToken | null>(null);

  const debouncedQuery = useDebounce(query, 280);

  // ── Load recent searches ──────────────────────────────────────────────────
  useEffect(() => {
    setRecentSearches(getRecentSearches());
  }, []);

  // ── Auto-focus input ──────────────────────────────────────────────────────
  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 100);
  }, []);

  // ── Initialize Google Maps Places ─────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    waitForGoogle()
      .then((g) => {
        if (cancelled) return;
        acSvcRef.current     = new g.maps.places.AutocompleteService();
        placesSvcRef.current = new g.maps.places.PlacesService(
          document.createElement('div')
        );
        tokenRef.current = new g.maps.places.AutocompleteSessionToken();
        setGoogleReady(true);

        // If there's an initial query, trigger search immediately
        if (initialQuery.trim().length >= 2) {
          // Will be triggered by debouncedQuery effect below
        }
      })
      .catch((err) => console.warn('[Search] Places unavailable:', err.message));

    return () => { cancelled = true; };
  }, [initialQuery]);

  // ── Fetch predictions ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!googleReady || !acSvcRef.current) return;

    const q = debouncedQuery.trim();
    if (q.length < 2) {
      setPredictions([]);
      return;
    }

    setIsLoading(true);

    acSvcRef.current.getPlacePredictions(
      {
        input:                 q,
        sessionToken:          tokenRef.current ?? undefined,
        locationBias:          PUNE_BOUNDS as google.maps.LatLngBoundsLiteral,
        componentRestrictions: { country: 'in' },
      },
      (results, status) => {
        setIsLoading(false);

        if (
          status !== google.maps.places.PlacesServiceStatus.OK ||
          !results?.length
        ) {
          setPredictions([]);
          return;
        }

        const mapped: Prediction[] = results.map((r) => ({
          placeId:       r.place_id,
          mainText:      r.structured_formatting?.main_text ?? r.description,
          secondaryText: r.structured_formatting?.secondary_text ?? '',
        }));

        setPredictions(mapped);
        setHighlightedIdx(-1);
      },
    );
  }, [debouncedQuery, googleReady]);

  // ── Select a prediction ───────────────────────────────────────────────────
  const selectPrediction = useCallback((p: Prediction) => {
    if (!placesSvcRef.current) return;

    setIsResolving(true);
    saveRecentSearch(p);

    placesSvcRef.current.getDetails(
      {
        placeId:      p.placeId,
        sessionToken: tokenRef.current ?? undefined,
        fields:       ['geometry', 'name', 'formatted_address'],
      },
      (place, status) => {
        setIsResolving(false);

        if (typeof google !== 'undefined') {
          tokenRef.current = new google.maps.places.AutocompleteSessionToken();
        }

        if (
          status !== google.maps.places.PlacesServiceStatus.OK ||
          !place?.geometry?.location
        ) {
          router.push(`/dashboard?locationName=${encodeURIComponent(p.mainText)}`);
          return;
        }

        const lat  = place.geometry.location.lat();
        const lng  = place.geometry.location.lng();
        const name = place.name ?? p.mainText;

        // Navigate to dashboard — MapClickHandler will receive these params
        // and show the pin + bottom sheet
        router.push(
          `/dashboard?locationName=${encodeURIComponent(name)}&lat=${lat}&lng=${lng}`
        );
      },
    );
  }, [router]);

  // ── Keyboard navigation ───────────────────────────────────────────────────
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLInputElement>) => {
    const list = predictions;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIdx((i) => Math.min(i + 1, list.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightedIdx >= 0 && list[highlightedIdx]) {
        selectPrediction(list[highlightedIdx]);
      }
    } else if (e.key === 'Escape') {
      router.back();
    }
  }, [predictions, highlightedIdx, selectPrediction, router]);

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  const showResults  = predictions.length > 0;
  const showRecent   = !showResults && query.length < 2 && recentSearches.length > 0;
  const showEmpty    = !isLoading && !showResults && query.length >= 2;

  return (
    <div
      className="pointer-events-auto absolute inset-0 bg-[#0E1117]
        flex flex-col"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className="flex items-center gap-3 px-4 pt-4 pb-3
        border-b border-white/[0.06]">

        {/* Back button */}
        <button
          onClick={() => router.back()}
          aria-label="Go back"
          className="w-9 h-9 rounded-xl bg-white/[0.05] border border-white/10
            flex items-center justify-center text-gray-400
            hover:text-white hover:bg-white/10 transition-all flex-shrink-0
            focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-4 h-4" aria-hidden="true">
            <polyline points="15 18 9 12 15 6"/>
          </svg>
        </button>

        {/* Search input */}
        <div className="flex-1 flex items-center gap-2 h-10 rounded-xl
          bg-[#161B25] border border-white/10
          focus-within:border-violet-500/60 focus-within:ring-1
          focus-within:ring-violet-500/30 transition-all px-3">

          <svg viewBox="0 0 24 24" fill="none" stroke="#6B7280"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-4 h-4 flex-shrink-0" aria-hidden="true">
            <circle cx="11" cy="11" r="8"/>
            <line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>

          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              setQuery(e.target.value);
              setHighlightedIdx(-1);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Search locations in Pune…"
            aria-label="Search locations"
            autoComplete="off"
            className="flex-1 bg-transparent text-sm text-gray-100
              placeholder:text-gray-600 outline-none"
          />

          {/* Spinner */}
          {(isLoading || isResolving) && (
            <svg className="w-4 h-4 text-violet-400 animate-spin flex-shrink-0"
              viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="10" stroke="currentColor"
                strokeWidth="3" strokeDasharray="31.4"
                strokeDashoffset="10" strokeLinecap="round"/>
            </svg>
          )}

          {/* Clear */}
          {query && !isLoading && !isResolving && (
            <button
              type="button"
              onClick={() => { setQuery(''); setPredictions([]); inputRef.current?.focus(); }}
              aria-label="Clear search"
              className="text-gray-600 hover:text-gray-400 transition-colors
                focus:outline-none flex-shrink-0"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round"
                className="w-3.5 h-3.5" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18"/>
                <line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          )}
        </div>
      </div>

      {/* ── Results ────────────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto">

        {/* Current location shortcut */}
        {query.length < 2 && (
          <button
            onClick={() => {
              if (!navigator.geolocation) return;
              setIsResolving(true);
              navigator.geolocation.getCurrentPosition(
                (pos) => {
                  setIsResolving(false);
                  router.push(
                    `/dashboard?lat=${pos.coords.latitude}&lng=${pos.coords.longitude}&locationName=Current+location`
                  );
                },
                () => setIsResolving(false),
                { enableHighAccuracy: true, timeout: 8000 },
              );
            }}
            className="w-full flex items-center gap-3 px-4 py-3.5
              border-b border-white/[0.04]
              hover:bg-white/[0.03] transition-colors text-left"
          >
            <span className="w-10 h-10 rounded-full bg-violet-600/15
              border border-violet-500/30 flex items-center justify-center
              flex-shrink-0" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="#9B8FFF"
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                className="w-5 h-5">
                <circle cx="12" cy="12" r="3"/>
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>
              </svg>
            </span>
            <div>
              <p className="text-sm font-medium text-violet-300">
                Use current location
              </p>
              <p className="text-xs text-gray-600 mt-0.5">
                Check safety at your GPS position
              </p>
            </div>
          </button>
        )}

        {/* Recent searches */}
        {showRecent && (
          <div>
            <div className="flex items-center justify-between px-4 py-3">
              <span className="text-[10px] font-medium text-gray-600
                uppercase tracking-widest">
                Recent searches
              </span>
              <button
                onClick={() => {
                  clearRecentSearches();
                  setRecentSearches([]);
                }}
                className="text-[10px] text-gray-600 hover:text-gray-400
                  transition-colors focus:outline-none"
              >
                Clear
              </button>
            </div>
            {recentSearches.map((p) => (
              <button
                key={p.placeId}
                onClick={() => selectPrediction(p)}
                className="w-full flex items-center gap-3 px-4 py-3
                  border-b border-white/[0.04]
                  hover:bg-white/[0.03] transition-colors text-left"
              >
                <span className="w-9 h-9 rounded-lg bg-white/[0.04]
                  border border-white/[0.08] flex items-center justify-center
                  flex-shrink-0" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="#4B5563"
                    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                    className="w-4 h-4">
                    <circle cx="12" cy="12" r="10"/>
                    <polyline points="12 6 12 12 16 14"/>
                  </svg>
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-gray-300 truncate">{p.mainText}</p>
                  {p.secondaryText && (
                    <p className="text-xs text-gray-600 truncate mt-0.5">
                      {p.secondaryText}
                    </p>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}

        {/* Live predictions */}
        {showResults && (
          <div>
            <div className="px-4 py-3">
              <span className="text-[10px] font-medium text-gray-600
                uppercase tracking-widest">
                Locations in Pune
              </span>
            </div>
            {predictions.map((p, i) => (
              <PredictionRow
                key={p.placeId}
                p={p}
                highlighted={highlightedIdx === i}
                onSelect={() => selectPrediction(p)}
                onHover={() => setHighlightedIdx(i)}
              />
            ))}
          </div>
        )}

        {/* Empty state */}
        {showEmpty && (
          <div className="flex flex-col items-center justify-center
            gap-4 py-16 px-6">
            <div className="w-14 h-14 rounded-2xl bg-white/[0.04]
              border border-white/[0.08] flex items-center justify-center"
              aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="#374151"
                strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
                className="w-7 h-7">
                <circle cx="11" cy="11" r="8"/>
                <line x1="21" y1="21" x2="16.65" y2="16.65"/>
              </svg>
            </div>
            <div className="text-center">
              <p className="text-sm font-medium text-gray-400 mb-1">
                No locations found
              </p>
              <p className="text-xs text-gray-600 max-w-xs leading-relaxed">
                Try searching for a neighbourhood, landmark, or ward name in Pune
              </p>
            </div>

            {/* Quick suggestions */}
            <div className="flex flex-wrap gap-2 justify-center mt-2">
              {['Kothrud', 'FC Road', 'Koregaon Park', 'Aundh', 'Hadapsar'].map((area) => (
                <button
                  key={area}
                  onClick={() => setQuery(area)}
                  className="px-3 py-1.5 rounded-full text-xs font-medium
                    bg-white/[0.04] border border-white/10 text-gray-500
                    hover:border-white/20 hover:text-gray-300 transition-all"
                >
                  {area}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Initial hint */}
        {query.length < 2 && !showRecent && (
          <div className="px-4 py-8 text-center">
            <p className="text-xs text-gray-600 leading-relaxed">
              Search for any neighbourhood, landmark, road,
              or ward in Pune to check its real-time safety score
            </p>
            <div className="flex flex-wrap gap-2 justify-center mt-4">
              {['Kothrud', 'FC Road', 'Koregaon Park', 'Aundh', 'Hadapsar', 'Baner'].map((area) => (
                <button
                  key={area}
                  onClick={() => setQuery(area)}
                  className="px-3 py-1.5 rounded-full text-xs
                    bg-white/[0.04] border border-white/10 text-gray-500
                    hover:border-white/20 hover:text-gray-300 transition-all"
                >
                  {area}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// useSearchParams() in SearchPageContent requires a Suspense boundary for static prerendering (Next.js 14).
export default function SearchPage() {
  return (
    <Suspense fallback={null}>
      <SearchPageContent />
    </Suspense>
  );
}
