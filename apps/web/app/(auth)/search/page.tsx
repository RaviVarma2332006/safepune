/**
 * SafePune — Search Page (fully working)
 * FILE: apps/web/app/(auth)/search/page.tsx
 *
 * Full-screen search backed by the SafePune API (GET /maps/search: seeded
 * areas + OpenStreetMap, server-side; no Google key).
 * - Auto-focuses the input on mount
 * - 350 ms debounce, ≥ 2 characters, stale requests aborted (usePlaceSearch)
 * - Each visible result lazily shows its real safety score (GET /scores)
 * - Selecting a result navigates to /dashboard?lat&lng&locationName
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
import { useHideMapControls } from '@/hooks/useHideMapControls';
import { usePlaceSearch } from '@/hooks/usePlaceSearch';
import {
  describeMapsError,
  fetchPointScore,
  type PlaceResult,
  type PointScore,
} from '@/lib/maps-api';
import { cssColor, scoreColor, withAlpha } from '@/lib/theme';

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

/** What a result row / recent search needs. Results already carry coordinates. */
type Prediction = Pick<PlaceResult, 'placeId' | 'name' | 'secondaryText' | 'lat' | 'lng'>;

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

type PlaceScore =
  | { kind: 'score'; score: PointScore }
  | { kind: 'outside' };

/**
 * Real score for a search result, fetched only once the row is visible.
 * Cached per place id (React Query, 10 min).
 */
function usePlaceScore(p: Prediction, visible: boolean) {
  return useQuery({
    queryKey: ['place-score', p.placeId],
    queryFn:  async ({ signal }): Promise<PlaceScore> => {
      const { lat, lng } = p;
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

// ─────────────────────────────────────────────────────────────────────────────
// RECENT SEARCHES (localStorage)
// ─────────────────────────────────────────────────────────────────────────────

// v2 entries carry coordinates. v1 entries held Google place ids with no
// coordinates and can't be resolved without Google, so they are ignored.
const RECENT_KEY = 'safepune_recent_searches_v2';
const MAX_RECENT = 5;

function getRecentSearches(): Prediction[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list)
      ? list.filter((r): r is Prediction =>
          typeof r?.placeId === 'string' && typeof r?.name === 'string' &&
          typeof r?.lat === 'number' && typeof r?.lng === 'number')
      : [];
  } catch { return []; }
}

function saveRecentSearch(full: Prediction) {
  try {
    const p: Prediction = { placeId: full.placeId, name: full.name, secondaryText: full.secondaryText, lat: full.lat, lng: full.lng };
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
        background: withAlpha(color, 0.071),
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
  const q = usePlaceScore(p, seen);
  const result = q.data;
  const score  = result?.kind === 'score' ? result.score : null;

  let category: { text: string; color: string } | null = null;
  if (score) category = { text: score.label, color: scoreColor(score.color) };
  else if (result?.kind === 'outside') category = { text: 'Outside Pune', color: cssColor('ink-500') };
  else if (q.isError) category = { text: 'Score unavailable', color: cssColor('ink-500') };

  return (
    <button
      ref={ref}
      onClick={onSelect}
      onMouseEnter={onHover}
      className={`w-full flex items-center gap-3 px-4 py-3.5
        border-b border-line/[0.04] text-left transition-colors
        ${highlighted ? 'bg-accent-600/08' : 'hover:bg-overlay/[0.03]'}`}
      style={highlighted ? { background: withAlpha(cssColor('brand'), 0.06) } : {}}
    >
      {/* Score badge */}
      {score ? (
        <ScoreBadge score={score.score} color={scoreColor(score.color)} />
      ) : (
        <span className="w-10 h-10 rounded-full bg-overlay/[0.04]
          border border-line/[0.08] flex items-center justify-center
          flex-shrink-0" aria-hidden="true">
          {q.isFetching ? (
            <span className="w-4 h-4 rounded-full border-2 border-accent-500/30 border-t-accent-400 animate-spin" />
          ) : (
            <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('ink-600')}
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
        <p className="text-sm font-medium text-ink-100 truncate">{p.name}</p>
        {p.secondaryText && (
          <p className="text-xs text-ink-500 truncate mt-0.5">{p.secondaryText}</p>
        )}
      </div>

      {/* Category */}
      {category && (
        <span
          className="text-[10px] font-medium px-2 py-0.5 rounded-full flex-shrink-0 border"
          style={{ color: category.color, borderColor: withAlpha(category.color, 0.251), background: withAlpha(category.color, 0.071) }}
        >
          {category.text}
        </span>
      )}

      {/* Arrow */}
      <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('ink-700')}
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
  useHideMapControls();
  const searchParams = useSearchParams();
  const initialQuery = searchParams.get('q') ?? '';

  const [query,          setQuery]          = useState(initialQuery);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const [recentSearches, setRecentSearches] = useState<Prediction[]>([]);
  const [isLocating,     setIsLocating]     = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);

  const search      = usePlaceSearch(query);
  const predictions = search.results;
  const isLoading   = search.status === 'searching';

  // ── Load recent searches ──────────────────────────────────────────────────
  useEffect(() => {
    setRecentSearches(getRecentSearches());
  }, []);

  // ── Auto-focus input ──────────────────────────────────────────────────────
  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 100);
  }, []);

  useEffect(() => { setHighlightedIdx(-1); }, [search.query]);

  // ── Select a result → dashboard (MapClickHandler shows pin + sheet) ───────
  const selectPrediction = useCallback((p: Prediction) => {
    saveRecentSearch(p);
    router.push(`/dashboard?locationName=${encodeURIComponent(p.name)}&lat=${p.lat}&lng=${p.lng}`);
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
  const showRecent   = !showResults && search.status === 'idle' && recentSearches.length > 0;
  const showEmpty    = search.status === 'done' && !showResults;
  const showError    = search.status === 'error';

  return (
    <div
      className="pointer-events-auto absolute inset-0 bg-canvas
        flex flex-col md:px-24"
      style={{ paddingBottom: 'var(--nav-h)' }}
    >
      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className="flex items-center gap-3 px-4 pt-4 pb-3
        border-b border-line/[0.06]">

        {/* Back button */}
        <button
          onClick={() => router.back()}
          aria-label="Go back"
          className="w-9 h-9 rounded-xl bg-overlay/[0.05] border border-line/10
            flex items-center justify-center text-ink-400
            hover:text-ink hover:bg-overlay/10 transition-all flex-shrink-0
            focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="w-4 h-4" aria-hidden="true">
            <polyline points="15 18 9 12 15 6"/>
          </svg>
        </button>

        {/* Search input */}
        <div className="flex-1 flex items-center gap-2 h-10 rounded-xl
          bg-surface border border-line/10
          focus-within:border-accent-500/60 focus-within:ring-1
          focus-within:ring-accent-500/30 transition-all px-3">

          <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('ink-500')}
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
            className="flex-1 bg-transparent text-sm text-ink-100
              placeholder:text-ink-600 outline-none"
          />

          {/* Spinner */}
          {(isLoading || isLocating) && (
            <svg className="w-4 h-4 text-accent-400 animate-spin flex-shrink-0"
              viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="10" stroke="currentColor"
                strokeWidth="3" strokeDasharray="31.4"
                strokeDashoffset="10" strokeLinecap="round"/>
            </svg>
          )}

          {/* Clear */}
          {query && !isLoading && !isLocating && (
            <button
              type="button"
              onClick={() => { setQuery(''); inputRef.current?.focus(); }}
              aria-label="Clear search"
              className="text-ink-600 hover:text-ink-400 transition-colors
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
              setIsLocating(true);
              navigator.geolocation.getCurrentPosition(
                (pos) => {
                  setIsLocating(false);
                  router.push(
                    `/dashboard?lat=${pos.coords.latitude}&lng=${pos.coords.longitude}&locationName=Current+location`
                  );
                },
                () => setIsLocating(false),
                { enableHighAccuracy: true, timeout: 8000 },
              );
            }}
            className="w-full flex items-center gap-3 px-4 py-3.5
              border-b border-line/[0.04]
              hover:bg-overlay/[0.03] transition-colors text-left"
          >
            <span className="w-10 h-10 rounded-full bg-accent-600/15
              border border-accent-500/30 flex items-center justify-center
              flex-shrink-0" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('accent-icon')}
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                className="w-5 h-5">
                <circle cx="12" cy="12" r="3"/>
                <path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>
              </svg>
            </span>
            <div>
              <p className="text-sm font-medium text-accent-300">
                Use current location
              </p>
              <p className="text-xs text-ink-600 mt-0.5">
                Check safety at your GPS position
              </p>
            </div>
          </button>
        )}

        {/* Recent searches */}
        {showRecent && (
          <div>
            <div className="flex items-center justify-between px-4 py-3">
              <span className="text-[10px] font-medium text-ink-600
                uppercase tracking-widest">
                Recent searches
              </span>
              <button
                onClick={() => {
                  clearRecentSearches();
                  setRecentSearches([]);
                }}
                className="text-[10px] text-ink-600 hover:text-ink-400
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
                  border-b border-line/[0.04]
                  hover:bg-overlay/[0.03] transition-colors text-left"
              >
                <span className="w-9 h-9 rounded-lg bg-overlay/[0.04]
                  border border-line/[0.08] flex items-center justify-center
                  flex-shrink-0" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('ink-600')}
                    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                    className="w-4 h-4">
                    <circle cx="12" cy="12" r="10"/>
                    <polyline points="12 6 12 12 16 14"/>
                  </svg>
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-ink-300 truncate">{p.name}</p>
                  {p.secondaryText && (
                    <p className="text-xs text-ink-600 truncate mt-0.5">
                      {p.secondaryText}
                    </p>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}

        {/* Searching… (first answer for this query not in yet) */}
        {isLoading && !showResults && (
          <p className="px-4 py-6 text-center text-xs text-ink-500" role="status">Searching…</p>
        )}

        {/* Error */}
        {showError && (
          <div className="px-6 py-10 text-center" role="alert">
            <p className="text-sm text-danger-300/90 mb-3">{describeMapsError(search.error, 'search')}</p>
            <button
              onClick={search.retry}
              className="h-8 px-4 rounded-lg text-xs font-medium bg-overlay/[0.06] border border-line/10 text-ink-300 hover:border-line/20"
            >
              Try again
            </button>
          </div>
        )}

        {/* Live predictions */}
        {showResults && (
          <div>
            <div className="px-4 py-3">
              <span className="text-[10px] font-medium text-ink-600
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
            <div className="w-14 h-14 rounded-2xl bg-overlay/[0.04]
              border border-line/[0.08] flex items-center justify-center"
              aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('ink-700')}
                strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
                className="w-7 h-7">
                <circle cx="11" cy="11" r="8"/>
                <line x1="21" y1="21" x2="16.65" y2="16.65"/>
              </svg>
            </div>
            <div className="text-center">
              <p className="text-sm font-medium text-ink-400 mb-1">
                No locations found
              </p>
              <p className="text-xs text-ink-600 max-w-xs leading-relaxed">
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
                    bg-overlay/[0.04] border border-line/10 text-ink-500
                    hover:border-line/20 hover:text-ink-300 transition-all"
                >
                  {area}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Initial hint */}
        {search.status === 'idle' && !showRecent && (
          <div className="px-4 py-8 text-center">
            <p className="text-xs text-ink-600 leading-relaxed">
              Search for any neighbourhood, landmark, road,
              or ward in Pune to check its safety score
            </p>
            <div className="flex flex-wrap gap-2 justify-center mt-4">
              {['Kothrud', 'FC Road', 'Koregaon Park', 'Aundh', 'Hadapsar', 'Baner'].map((area) => (
                <button
                  key={area}
                  onClick={() => setQuery(area)}
                  className="px-3 py-1.5 rounded-full text-xs
                    bg-overlay/[0.04] border border-line/10 text-ink-500
                    hover:border-line/20 hover:text-ink-300 transition-all"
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
