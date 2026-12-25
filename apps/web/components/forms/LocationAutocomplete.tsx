/**
 * SafePune — LocationAutocomplete
 * ==================================
 * FILE: apps/web/components/forms/LocationAutocomplete.tsx
 *
 * A reusable location search input backed by the SafePune API
 * (GET /maps/search: seeded areas + OpenStreetMap, server-side; no Google
 * key). Used by the route planner (origin/destination) and the report
 * page's location field.
 *
 *   - 350 ms debounce, minimum 2 characters, stale requests aborted
 *     (hooks/usePlaceSearch.ts).
 *   - Results include coordinates, so a pick resolves immediately.
 *   - Keyboard navigation: Up/Down, Enter selects, Escape closes
 *     (native combobox ARIA pattern).
 *
 * USAGE:
 *   <LocationAutocomplete
 *     id="destination"
 *     label="To"
 *     placeholder="Destination in Pune…"
 *     value={destination}
 *     onChange={setDestination}
 *     onSelect={(place) => console.log(place.lat, place.lng)}
 *   />
 */

'use client';

import {
  useState,
  useEffect,
  useRef,
  useCallback,
  type KeyboardEvent,
} from 'react';

import { usePlaceSearch } from '@/hooks/usePlaceSearch';
import { describeMapsError, type PlaceResult } from '@/lib/maps-api';
import { cssColor } from '@/lib/theme';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

export interface ResolvedPlace {
  placeId: string;
  name:    string;
  address: string;
  lat:     number;
  lng:     number;
}

interface LocationAutocompleteProps {
  id:           string;
  label?:       string;
  placeholder?: string;
  value:        string;
  /** Called on every keystroke — keep parent state in sync with the raw input text. */
  onChange:     (val: string) => void;
  /** Called when the user picks a prediction — gives the resolved lat/lng. */
  onSelect?:    (place: ResolvedPlace) => void;
  /** Icon shown on the left of the input (e.g. origin/destination pin). */
  icon?:        React.ReactNode;
  /** Disables the input (e.g. while a route search is in flight). */
  disabled?:    boolean;
  /** Auto-focuses the input on mount. */
  autoFocus?:   boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function LocationAutocomplete({
  id,
  label,
  placeholder = 'Search a Pune location…',
  value,
  onChange,
  onSelect,
  icon,
  disabled = false,
  autoFocus = false,
}: LocationAutocompleteProps) {
  const [isOpen,         setIsOpen]         = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const [isResolving,    setIsResolving]    = useState(false);
  /** Text put in the box by a pick: don't reopen the list for it. */
  const [picked,         setPicked]         = useState<string | null>(null);

  const inputRef     = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const search      = usePlaceSearch(value);
  const predictions = search.results;
  const isLoading   = search.status === 'searching';

  useEffect(() => {
    // Only while focused: text the parent sets (a resolved name, URL coords) must not pop the list open.
    const focused = typeof document !== 'undefined' && document.activeElement === inputRef.current;
    setIsOpen(search.status !== 'idle' && value !== picked && focused);
    setHighlightedIdx(-1);
  }, [search.status, search.query]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Select a result (it already carries coordinates) ──────────────────────
  const resolveAndSelect = useCallback((p: PlaceResult) => {
    setIsOpen(false);
    setPicked(p.name);
    onChange(p.name);
    onSelect?.({ placeId: p.placeId, name: p.name, address: p.secondaryText, lat: p.lat, lng: p.lng });
  }, [onChange, onSelect]);

  // ── Keyboard navigation ────────────────────────────────────────────────────
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLInputElement>) => {
    if (!isOpen || predictions.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIdx((i) => Math.min(i + 1, predictions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightedIdx >= 0) {
        resolveAndSelect(predictions[highlightedIdx]);
      }
    } else if (e.key === 'Escape') {
      setIsOpen(false);
      setHighlightedIdx(-1);
    }
  }, [isOpen, predictions, highlightedIdx, resolveAndSelect]);

  // ── Close dropdown on outside click ────────────────────────────────────────
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // ── Use current GPS location shortcut ──────────────────────────────────────
  const handleUseCurrentLocation = useCallback(() => {
    if (typeof window === 'undefined' || !navigator.geolocation) return;

    setIsResolving(true);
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
        setPicked('Current location');
        onChange('Current location');
        onSelect?.(resolved);
        setIsOpen(false);
      },
      () => { setIsResolving(false); },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }, [onChange, onSelect]);

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  const listboxId = `${id}-listbox`;

  return (
    <div ref={containerRef} className="relative">
      {label && (
        <label
          htmlFor={id}
          className="block text-[10px] font-medium text-ink-600
            uppercase tracking-widest mb-1.5"
        >
          {label}
        </label>
      )}

      {/* Input row */}
      <div
        className={`flex items-center gap-2 h-11 rounded-xl
          bg-surface border transition-all px-3
          ${isOpen
            ? 'border-accent-500/60 ring-1 ring-accent-500/30'
            : 'border-line/10 focus-within:border-accent-500/60 focus-within:ring-1 focus-within:ring-accent-500/30'}
          ${disabled ? 'opacity-50' : ''}`}
      >
        <span className="text-icon flex-shrink-0" aria-hidden="true">
          {icon ?? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
              className="w-4 h-4">
              <circle cx="11" cy="11" r="8"/>
              <line x1="21" y1="21" x2="16.65" y2="16.65"/>
            </svg>
          )}
        </span>

        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            highlightedIdx >= 0 ? `${id}-option-${highlightedIdx}` : undefined
          }
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => { if (search.status !== 'idle' && value !== picked) setIsOpen(true); }}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          autoComplete="off"
          className="flex-1 bg-transparent text-sm text-ink-100
            placeholder:text-ink-600 outline-none disabled:cursor-not-allowed"
        />

        {/* Loading spinner */}
        {(isLoading || isResolving) && (
          <svg className="w-3.5 h-3.5 animate-spin text-accent-400 flex-shrink-0"
            viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="10" stroke="currentColor"
              strokeWidth="3" strokeDasharray="31.4"
              strokeDashoffset="10" strokeLinecap="round"/>
          </svg>
        )}

        {/* Clear button */}
        {value && !isLoading && !isResolving && (
          <button
            type="button"
            onClick={() => { onChange(''); setIsOpen(false); }}
            aria-label="Clear search"
            className="text-icon hover:text-ink-400 transition-colors flex-shrink-0"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" className="w-3.5 h-3.5" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        )}
      </div>

      {/* Dropdown */}
      {isOpen && (
        <ul
          id={listboxId}
          role="listbox"
          aria-label="Location suggestions"
          aria-busy={isLoading}
          className="absolute left-0 right-0 top-full mt-1.5 z-50
            bg-surface border border-line/10 rounded-xl shadow-2xl
            overflow-hidden max-h-72 overflow-y-auto"
        >
          {/* Current location shortcut */}
          <li role="none">
            <button
              type="button"
              role="option"
              aria-selected={false}
              onClick={handleUseCurrentLocation}
              className="w-full flex items-center gap-3 px-3 py-2.5 text-left
                hover:bg-overlay/[0.04] transition-colors border-b border-line/[0.04]
                focus:outline-none focus-visible:bg-overlay/[0.06]"
            >
              <span className="w-7 h-7 rounded-lg bg-accent-600/15 border border-accent-500/30
                flex items-center justify-center flex-shrink-0" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('accent-icon')}
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                  className="w-3.5 h-3.5">
                  <circle cx="12" cy="12" r="3"/>
                  <path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>
                </svg>
              </span>
              <span className="text-sm font-medium text-accent-300">
                Use current location
              </span>
            </button>
          </li>

          {/* Predictions */}
          {predictions.map((p, i) => (
            <li key={p.placeId} role="none">
              <button
                id={`${id}-option-${i}`}
                type="button"
                role="option"
                aria-selected={highlightedIdx === i}
                onClick={() => resolveAndSelect(p)}
                onMouseEnter={() => setHighlightedIdx(i)}
                className={`w-full flex items-start gap-3 px-3 py-2.5 text-left
                  transition-colors focus:outline-none
                  ${highlightedIdx === i ? 'bg-overlay/[0.06]' : 'hover:bg-overlay/[0.04]'}`}
              >
                <span className="w-7 h-7 rounded-lg bg-overlay/[0.04] border border-line/[0.08]
                  flex items-center justify-center flex-shrink-0 mt-0.5" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke={cssColor('ink-500')}
                    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                    className="w-3.5 h-3.5">
                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/>
                    <circle cx="12" cy="10" r="3"/>
                  </svg>
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-ink-200 truncate">{p.name}</p>
                  {p.secondaryText && (
                    <p className={`text-xs text-ink-600 truncate ${highlightedIdx === i ? 'dark:text-ink-400' : ''}`}>{p.secondaryText}</p>
                  )}
                </div>
              </button>
            </li>
          ))}

          {isLoading && predictions.length === 0 && (
            <li role="none" className="px-3 py-3 text-xs text-ink-500" aria-live="polite">Searching…</li>
          )}

          {/* No results */}
          {search.status === 'done' && predictions.length === 0 && (
            <li role="none" className="px-3 py-4 text-center">
              <p className="text-xs text-ink-600">No locations found in Pune</p>
            </li>
          )}

          {search.status === 'error' && (
            <li role="none" className="px-3 py-3 text-center text-xs text-danger-300/90" aria-live="assertive">
              {describeMapsError(search.error, 'search')}{' '}
              <button type="button" onClick={search.retry} className="underline text-ink-300">Retry</button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
