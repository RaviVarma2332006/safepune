/**
 * SafePune — HomeSearchBar (with Places Autocomplete)
 * FILE: apps/web/components/forms/HomeSearchBar.tsx
 *
 * Self-contained search bar with Google Places autocomplete.
 * Works on both the home page AND the dashboard top bar.
 * Waits for window.google to be available (loaded by MapCanvas).
 */

'use client';

import {
  useState,
  useEffect,
  useRef,
  useCallback,
  type KeyboardEvent,
  type ChangeEvent,
} from 'react';
import { useRouter } from 'next/navigation';

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

interface Prediction {
  placeId:       string;
  mainText:      string;
  secondaryText: string;
}

export interface ResolvedPlace {
  placeId: string;
  name:    string;
  address: string;
  lat:     number;
  lng:     number;
}

interface HomeSearchBarProps {
  /** Called when a place is selected (optional — default navigates to dashboard) */
  onSelect?:   (place: ResolvedPlace) => void;
  placeholder?: string;
  /** Show the "Check score" button (home page style) */
  showButton?: boolean;
  className?:  string;
}

// ─────────────────────────────────────────────────────────────────────────────
// PUNE BOUNDS BIAS
// ─────────────────────────────────────────────────────────────────────────────

const PUNE_BOUNDS = {
  north: 18.63, south: 18.43,
  east:  73.99, west:  73.73,
};

// ─────────────────────────────────────────────────────────────────────────────
// WAIT FOR GOOGLE MAPS (loaded by MapCanvas — no duplicate script)
// ─────────────────────────────────────────────────────────────────────────────

function waitForGoogle(): Promise<typeof window.google> {
  return new Promise((resolve, reject) => {
    // Already available
    if (typeof window !== 'undefined' &&
        typeof window.google !== 'undefined' &&
        window.google.maps?.places) {
      resolve(window.google);
      return;
    }

    // Poll until available (MapCanvas loads it)
    let attempts = 0;
    const interval = setInterval(() => {
      attempts++;
      if (typeof window.google !== 'undefined' &&
          window.google.maps?.places) {
        clearInterval(interval);
        resolve(window.google);
      }
      if (attempts > 150) { // 15 second timeout
        clearInterval(interval);
        reject(new Error('Google Maps Places API not available'));
      }
    }, 100);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// DEBOUNCE
// ─────────────────────────────────────────────────────────────────────────────

function useDebounce<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

// ─────────────────────────────────────────────────────────────────────────────
// COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function HomeSearchBar({
  onSelect,
  placeholder = 'Search any location in Pune…',
  showButton  = false,
  className   = '',
}: HomeSearchBarProps) {
  const router = useRouter();

  const [query,           setQuery]           = useState('');
  const [predictions,     setPredictions]     = useState<Prediction[]>([]);
  const [isOpen,          setIsOpen]          = useState(false);
  const [highlightedIdx,  setHighlightedIdx]  = useState(-1);
  const [isLoading,       setIsLoading]       = useState(false);
  const [isResolving,     setIsResolving]     = useState(false);
  const [googleReady,     setGoogleReady]     = useState(false);

  const containerRef  = useRef<HTMLDivElement>(null);
  const inputRef      = useRef<HTMLInputElement>(null);
  const acSvcRef      = useRef<google.maps.places.AutocompleteService | null>(null);
  const placesSvcRef  = useRef<google.maps.places.PlacesService | null>(null);
  const tokenRef      = useRef<google.maps.places.AutocompleteSessionToken | null>(null);

  const debouncedQuery = useDebounce(query, 280);

  // ── Wait for Google Maps to load ─────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;

    waitForGoogle()
      .then((g) => {
        if (cancelled) return;
        acSvcRef.current    = new g.maps.places.AutocompleteService();
        placesSvcRef.current = new g.maps.places.PlacesService(
          document.createElement('div')
        );
        tokenRef.current = new g.maps.places.AutocompleteSessionToken();
        setGoogleReady(true);
        console.log('[SearchBar] ✅ Places API ready');
      })
      .catch((err) => {
        console.warn('[SearchBar] Places API unavailable:', err.message);
      });

    return () => { cancelled = true; };
  }, []);

  // ── Fetch predictions ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!googleReady || !acSvcRef.current) return;

    const q = debouncedQuery.trim();
    if (q.length < 2) {
      setPredictions([]);
      setIsOpen(false);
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
          setIsOpen(false);
          return;
        }

        const mapped: Prediction[] = results.map((r) => ({
          placeId:       r.place_id,
          mainText:      r.structured_formatting?.main_text ?? r.description,
          secondaryText: r.structured_formatting?.secondary_text ?? '',
        }));

        setPredictions(mapped);
        setIsOpen(true);
        setHighlightedIdx(-1);
      },
    );
  }, [debouncedQuery, googleReady]);

  // ── Resolve place → navigate ──────────────────────────────────────────────
  const selectPrediction = useCallback((p: Prediction) => {
    if (!placesSvcRef.current) return;

    setIsResolving(true);
    setIsOpen(false);
    setQuery(p.mainText);

    placesSvcRef.current.getDetails(
      {
        placeId:      p.placeId,
        sessionToken: tokenRef.current ?? undefined,
        fields:       ['geometry', 'name', 'formatted_address'],
      },
      (place, status) => {
        setIsResolving(false);

        // Refresh session token
        if (typeof google !== 'undefined') {
          tokenRef.current = new google.maps.places.AutocompleteSessionToken();
        }

        if (
          status !== google.maps.places.PlacesServiceStatus.OK ||
          !place?.geometry?.location
        ) {
          router.push(`/search?q=${encodeURIComponent(p.mainText)}`);
          return;
        }

        const resolved: ResolvedPlace = {
          placeId: p.placeId,
          name:    place.name ?? p.mainText,
          address: place.formatted_address ?? p.secondaryText,
          lat:     place.geometry.location.lat(),
          lng:     place.geometry.location.lng(),
        };

        if (onSelect) {
          onSelect(resolved);
        } else {
          // Default: navigate to dashboard with the location highlighted
          router.push(
            `/dashboard?locationName=${encodeURIComponent(resolved.name)}&lat=${resolved.lat}&lng=${resolved.lng}`
          );
        }
      },
    );
  }, [router, onSelect]);

  // ── Keyboard navigation ───────────────────────────────────────────────────
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIdx((i) => Math.min(i + 1, predictions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightedIdx >= 0 && predictions[highlightedIdx]) {
        selectPrediction(predictions[highlightedIdx]);
      } else if (query.trim()) {
        router.push(`/search?q=${encodeURIComponent(query.trim())}`);
      }
    } else if (e.key === 'Escape') {
      setIsOpen(false);
      setHighlightedIdx(-1);
    }
  }, [predictions, highlightedIdx, query, router, selectPrediction]);

  // ── Close on outside click ────────────────────────────────────────────────
  useEffect(() => {
    function handler(e: MouseEvent) {
      if (containerRef.current &&
          !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  const hasResults = isOpen && predictions.length > 0;

  return (
    <div
      ref={containerRef}
      className={`relative w-full ${className}`}
    >
      {/* Input row */}
      <div
        className={`flex items-center gap-2 h-12 rounded-2xl
          bg-[#161B25]/95 backdrop-blur-md border px-4 shadow-xl
          transition-all duration-200
          ${hasResults
            ? 'border-violet-500/50 ring-1 ring-violet-500/20 rounded-b-none'
            : 'border-white/10 hover:border-white/20'}`}
      >
        {/* Search icon */}
        <svg viewBox="0 0 24 24" fill="none" stroke="#6B7280"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
          className="w-4 h-4 flex-shrink-0" aria-hidden="true">
          <circle cx="11" cy="11" r="8"/>
          <line x1="21" y1="21" x2="16.65" y2="16.65"/>
        </svg>

        {/* Input */}
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e: ChangeEvent<HTMLInputElement>) => {
            setQuery(e.target.value);
            if (e.target.value.length < 2) {
              setPredictions([]);
              setIsOpen(false);
            }
          }}
          onKeyDown={handleKeyDown}
          onFocus={() => { if (predictions.length > 0) setIsOpen(true); }}
          placeholder={placeholder}
          aria-label="Search a Pune location"
          aria-autocomplete="list"
          aria-expanded={isOpen}
          autoComplete="off"
          className="flex-1 bg-transparent text-sm text-gray-100
            placeholder:text-gray-500 outline-none"
        />

        {/* Spinner or clear */}
        {(isLoading || isResolving) ? (
          <svg className="w-4 h-4 flex-shrink-0 text-violet-400 animate-spin"
            viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="10" stroke="currentColor"
              strokeWidth="3" strokeDasharray="31.4"
              strokeDashoffset="10" strokeLinecap="round"/>
          </svg>
        ) : query ? (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setPredictions([]);
              setIsOpen(false);
              inputRef.current?.focus();
            }}
            aria-label="Clear search"
            className="text-gray-600 hover:text-gray-400 transition-colors
              flex-shrink-0 focus:outline-none"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round"
              className="w-3.5 h-3.5" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        ) : null}

        {/* Optional button */}
        {showButton && (
          <button
            type="button"
            onClick={() => {
              if (query.trim()) {
                router.push(`/search?q=${encodeURIComponent(query.trim())}`);
              }
            }}
            className="ml-1 px-4 h-8 rounded-xl bg-violet-600 hover:bg-violet-500
              text-white text-xs font-semibold transition-colors flex-shrink-0
              focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
          >
            Check score
          </button>
        )}
      </div>

      {/* Dropdown */}
      {hasResults && (
        <ul
          role="listbox"
          aria-label="Location suggestions"
          className="absolute left-0 right-0 z-[200]
            bg-[#161B25] border border-violet-500/30 border-t-0
            rounded-b-2xl overflow-hidden shadow-2xl"
        >
          {/* Current location shortcut */}
          <li role="none">
            <button
              type="button"
              role="option"
              aria-selected={false}
              onClick={() => {
                if (!navigator.geolocation) return;
                setIsResolving(true);
                setIsOpen(false);
                navigator.geolocation.getCurrentPosition(
                  (pos) => {
                    setIsResolving(false);
                    const resolved: ResolvedPlace = {
                      placeId: '',
                      name:    'Current location',
                      address: `${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`,
                      lat:     pos.coords.latitude,
                      lng:     pos.coords.longitude,
                    };
                    if (onSelect) onSelect(resolved);
                    else router.push(`/dashboard?lat=${resolved.lat}&lng=${resolved.lng}&locationName=Current+location`);
                  },
                  () => setIsResolving(false),
                  { enableHighAccuracy: true, timeout: 8000 },
                );
              }}
              className="w-full flex items-center gap-3 px-4 py-2.5 text-left
                border-b border-white/[0.04] hover:bg-white/[0.04] transition-colors"
            >
              <span className="w-7 h-7 rounded-lg bg-violet-600/15
                border border-violet-500/30 flex items-center justify-center
                flex-shrink-0" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="#9B8FFF"
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                  className="w-3.5 h-3.5">
                  <circle cx="12" cy="12" r="3"/>
                  <path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>
                </svg>
              </span>
              <span className="text-sm font-medium text-violet-300">
                Use current location
              </span>
            </button>
          </li>

          {/* Predictions */}
          {predictions.map((p, i) => (
            <li key={p.placeId} role="none">
              <button
                type="button"
                role="option"
                aria-selected={highlightedIdx === i}
                onClick={() => selectPrediction(p)}
                onMouseEnter={() => setHighlightedIdx(i)}
                className={`w-full flex items-start gap-3 px-4 py-3 text-left
                  transition-colors focus:outline-none
                  ${i < predictions.length - 1
                    ? 'border-b border-white/[0.04]' : ''}
                  ${highlightedIdx === i
                    ? 'bg-violet-600/08'
                    : 'hover:bg-white/[0.04]'}`}
                style={highlightedIdx === i
                  ? { background: 'rgba(124,92,252,0.08)' } : {}}
              >
                <span className="w-7 h-7 rounded-lg bg-white/[0.04]
                  border border-white/[0.08] flex items-center justify-center
                  flex-shrink-0 mt-0.5" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="#6B7280"
                    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                    className="w-3.5 h-3.5">
                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/>
                    <circle cx="12" cy="10" r="3"/>
                  </svg>
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-gray-200 truncate">{p.mainText}</p>
                  {p.secondaryText && (
                    <p className="text-xs text-gray-600 truncate mt-0.5">
                      {p.secondaryText}
                    </p>
                  )}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* No results message */}
      {isOpen && !isLoading && predictions.length === 0 && query.length >= 2 && (
        <div className="absolute left-0 right-0 z-[200] bg-[#161B25]
          border border-violet-500/30 border-t-0 rounded-b-2xl
          px-4 py-3 shadow-2xl">
          <p className="text-xs text-gray-600 text-center">
            No locations found in Pune
          </p>
        </div>
      )}
    </div>
  );
}