/**
 * SafePune — HomeSearchBar
 * FILE: apps/web/components/forms/HomeSearchBar.tsx
 *
 * Search bar with suggestions from the SafePune API (GET /maps/search:
 * seeded areas + OpenStreetMap). No Google key needed. Results carry
 * coordinates, so selecting one needs no second lookup.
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

import { usePlaceSearch } from '@/hooks/usePlaceSearch';
import { describeMapsError, type PlaceResult } from '@/lib/maps-api';

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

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
// COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function HomeSearchBar({
  onSelect,
  placeholder = 'Search any location in Pune…',
  showButton  = false,
  className   = '',
}: HomeSearchBarProps) {
  const router = useRouter();

  const [query,          setQuery]          = useState('');
  const [isOpen,         setIsOpen]         = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const [isLocating,     setIsLocating]     = useState(false);
  /** Text put in the box by a pick: don't reopen the list for it. */
  const [picked,         setPicked]         = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef     = useRef<HTMLInputElement>(null);

  const search  = usePlaceSearch(query);
  const results = search.results;

  // Open the list whenever a search is under way or has an answer
  // (but not for the text a pick just put in the box).
  useEffect(() => {
    setIsOpen(search.status !== 'idle' && query !== picked);
    setHighlightedIdx(-1);
  }, [search.status, search.query]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Select → navigate ─────────────────────────────────────────────────────
  const selectPlace = useCallback((p: PlaceResult) => {
    setIsOpen(false);
    setPicked(p.name);
    setQuery(p.name);
    const resolved: ResolvedPlace = {
      placeId: p.placeId, name: p.name, address: p.secondaryText, lat: p.lat, lng: p.lng,
    };
    if (onSelect) onSelect(resolved);
    else router.push(`/dashboard?locationName=${encodeURIComponent(resolved.name)}&lat=${resolved.lat}&lng=${resolved.lng}`);
  }, [router, onSelect]);

  // ── Keyboard navigation ───────────────────────────────────────────────────
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIdx((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightedIdx >= 0 && results[highlightedIdx]) {
        selectPlace(results[highlightedIdx]);
      } else if (query.trim()) {
        router.push(`/search?q=${encodeURIComponent(query.trim())}`);
      }
    } else if (e.key === 'Escape') {
      setIsOpen(false);
      setHighlightedIdx(-1);
    }
  }, [results, highlightedIdx, query, router, selectPlace]);

  // ── Close on outside click ────────────────────────────────────────────────
  useEffect(() => {
    function handler(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  const searching  = search.status === 'searching';
  const hasResults = isOpen && results.length > 0;
  const showEmpty  = isOpen && search.status === 'done' && results.length === 0;
  const showError  = isOpen && search.status === 'error';
  const showPanel  = hasResults || showEmpty || showError || (isOpen && searching);

  return (
    <div ref={containerRef} className={`relative w-full ${className}`}>
      {/* Input row */}
      <div
        className={`flex items-center gap-2 h-12 rounded-2xl
          bg-[#161B25]/95 backdrop-blur-md border px-4 shadow-xl
          transition-all duration-200
          ${showPanel
            ? 'border-violet-500/50 ring-1 ring-violet-500/20 rounded-b-none'
            : 'border-white/10 hover:border-white/20'}`}
      >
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
          onChange={(e: ChangeEvent<HTMLInputElement>) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => { if (search.status !== 'idle') setIsOpen(true); }}
          placeholder={placeholder}
          aria-label="Search a Pune location"
          aria-autocomplete="list"
          aria-expanded={isOpen}
          autoComplete="off"
          className="flex-1 bg-transparent text-sm text-gray-100
            placeholder:text-gray-500 outline-none"
        />

        {(searching || isLocating) ? (
          <svg className="w-4 h-4 flex-shrink-0 text-violet-400 animate-spin"
            viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="10" stroke="currentColor"
              strokeWidth="3" strokeDasharray="31.4"
              strokeDashoffset="10" strokeLinecap="round"/>
          </svg>
        ) : query ? (
          <button
            type="button"
            onClick={() => { setQuery(''); setIsOpen(false); inputRef.current?.focus(); }}
            aria-label="Clear search"
            className="text-gray-600 hover:text-gray-400 transition-colors flex-shrink-0 focus:outline-none"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" className="w-3.5 h-3.5" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        ) : null}

        {showButton && (
          <button
            type="button"
            onClick={() => {
              if (query.trim()) router.push(`/search?q=${encodeURIComponent(query.trim())}`);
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
      {showPanel && (
        <ul
          role="listbox"
          aria-label="Location suggestions"
          aria-busy={searching}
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
                setIsLocating(true);
                setIsOpen(false);
                navigator.geolocation.getCurrentPosition(
                  (pos) => {
                    setIsLocating(false);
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
                  () => setIsLocating(false),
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
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5">
                  <circle cx="12" cy="12" r="3"/>
                  <path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>
                </svg>
              </span>
              <span className="text-sm font-medium text-violet-300">Use current location</span>
            </button>
          </li>

          {searching && results.length === 0 && (
            <li role="none" className="px-4 py-3 text-xs text-gray-500" aria-live="polite">Searching…</li>
          )}

          {results.map((p, i) => (
            <li key={p.placeId} role="none">
              <button
                type="button"
                role="option"
                aria-selected={highlightedIdx === i}
                onClick={() => selectPlace(p)}
                onMouseEnter={() => setHighlightedIdx(i)}
                className={`w-full flex items-start gap-3 px-4 py-3 text-left
                  transition-colors focus:outline-none
                  ${i < results.length - 1 ? 'border-b border-white/[0.04]' : ''}
                  ${highlightedIdx === i ? 'bg-violet-600/08' : 'hover:bg-white/[0.04]'}`}
                style={highlightedIdx === i ? { background: 'rgba(124,92,252,0.08)' } : {}}
              >
                <span className="w-7 h-7 rounded-lg bg-white/[0.04]
                  border border-white/[0.08] flex items-center justify-center
                  flex-shrink-0 mt-0.5" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="#6B7280"
                    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5">
                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/>
                    <circle cx="12" cy="10" r="3"/>
                  </svg>
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-gray-200 truncate">{p.name}</p>
                  {p.secondaryText && (
                    <p className="text-xs text-gray-600 truncate mt-0.5">{p.secondaryText}</p>
                  )}
                </div>
              </button>
            </li>
          ))}

          {showEmpty && (
            <li role="none" className="px-4 py-3 text-xs text-gray-600 text-center">
              No locations found in Pune
            </li>
          )}

          {showError && (
            <li role="none" className="px-4 py-3 text-xs text-red-300/90 text-center" aria-live="assertive">
              {describeMapsError(search.error, 'search')}{' '}
              <button type="button" onClick={search.retry} className="underline text-gray-300">Retry</button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
