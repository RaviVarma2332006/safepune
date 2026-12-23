/**
 * SafePune — LocationAutocomplete
 * ==================================
 * FILE: apps/web/components/forms/LocationAutocomplete.tsx
 *
 * A reusable location search input backed by the Google Places Autocomplete
 * API, restricted to the Pune city bounding box. Used by the route planner
 * (origin/destination), the search page, and the report page's location field.
 *
 * DESIGN DECISIONS:
 *
 *   Places API loaded via the shared loader — uses loadGoogleMaps() from
 *   lib/googleMaps.js so the script is only fetched once across the whole
 *   app, regardless of how many LocationAutocomplete instances are mounted.
 *
 *   AutocompleteService (not the <Autocomplete> widget) — Google's legacy
 *   widget injects its own unstyled dropdown into the DOM that cannot be
 *   restyled with Tailwind. This component uses the lower-level
 *   AutocompleteService + PlacesService API and renders its own dropdown,
 *   giving full control over the civic-dark visual style.
 *
 *   Debounced predictions — input changes are debounced 300ms before
 *   calling the Places API, reducing API costs and avoiding a flickering
 *   dropdown while the user is still typing.
 *
 *   Pune bounding box bias — predictions are biased (not strictly
 *   restricted) to the Pune city limits via locationBias, so a search for
 *   a landmark just outside the strict boundary still surfaces results,
 *   while results are heavily weighted toward Pune.
 *
 *   Keyboard navigation — Up/Down arrows move the highlighted suggestion,
 *   Enter selects it, Escape closes the dropdown. Matches native combobox
 *   ARIA patterns for accessibility.
 *
 *   Resolved place details — once a prediction is selected, a second call
 *   to PlacesService.getDetails() resolves the lat/lng, which most
 *   predictions do not include directly.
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
import { loadGoogleMaps, PUNE_CENTER, PUNE_BOUNDS } from '@/lib/googleMaps';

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

interface Prediction {
  placeId:          string;
  mainText:         string;
  secondaryText:    string;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — DEBOUNCE HOOK (local, to avoid a separate import)
// ─────────────────────────────────────────────────────────────────────────────

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);

  return debounced;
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
  const [predictions,   setPredictions]   = useState<Prediction[]>([]);
  const [isOpen,        setIsOpen]        = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const [isLoading,     setIsLoading]     = useState(false);
  const [isResolving,   setIsResolving]   = useState(false);
  const [googleReady,   setGoogleReady]   = useState(false);

  const inputRef           = useRef<HTMLInputElement>(null);
  const containerRef       = useRef<HTMLDivElement>(null);
  const autocompleteSvcRef = useRef<google.maps.places.AutocompleteService | null>(null);
  const placesSvcRef       = useRef<google.maps.places.PlacesService | null>(null);
  const sessionTokenRef    = useRef<google.maps.places.AutocompleteSessionToken | null>(null);

  const debouncedValue = useDebouncedValue(value, 300);

  // ── Load Google Maps + Places library once ────────────────────────────────
  useEffect(() => {
    let cancelled = false;

    loadGoogleMaps()
      .then((g) => {
        if (cancelled) return;
        autocompleteSvcRef.current = new g.maps.places.AutocompleteService();
        // PlacesService requires a DOM node or map — a detached div works fine
        // for getDetails() calls, which is all we use it for.
        placesSvcRef.current = new g.maps.places.PlacesService(
          document.createElement('div'),
        );
        sessionTokenRef.current = new g.maps.places.AutocompleteSessionToken();
        setGoogleReady(true);
      })
      .catch((err) => {
        console.error('[LocationAutocomplete] Failed to load Google Maps:', err);
      });

    return () => { cancelled = true; };
  }, []);

  // ── Fetch predictions when the debounced value changes ───────────────────
  useEffect(() => {
    if (!googleReady || !autocompleteSvcRef.current) return;

    const query = debouncedValue.trim();

    if (query.length < 2) {
      setPredictions([]);
      setIsOpen(false);
      return;
    }

    setIsLoading(true);

    autocompleteSvcRef.current.getPlacePredictions(
      {
        input:         query,
        sessionToken:  sessionTokenRef.current ?? undefined,
        locationBias: {
          // Bias toward the Pune bounding box rather than strictly
          // restricting — lets edge-of-city landmarks still appear.
          north: PUNE_BOUNDS.north,
          south: PUNE_BOUNDS.south,
          east:  PUNE_BOUNDS.east,
          west:  PUNE_BOUNDS.west,
        } as google.maps.LatLngBoundsLiteral,
        componentRestrictions: { country: 'in' },
      },
      (results, status) => {
        setIsLoading(false);

        if (status !== google.maps.places.PlacesServiceStatus.OK || !results) {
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
        setIsOpen(mapped.length > 0);
        setHighlightedIdx(-1);
      },
    );
  }, [debouncedValue, googleReady]);

  // ── Resolve full place details (lat/lng) on selection ─────────────────────
  const resolveAndSelect = useCallback((prediction: Prediction) => {
    if (!placesSvcRef.current) return;

    setIsResolving(true);
    setIsOpen(false);

    placesSvcRef.current.getDetails(
      {
        placeId:      prediction.placeId,
        sessionToken: sessionTokenRef.current ?? undefined,
        fields:       ['geometry', 'name', 'formatted_address'],
      },
      (place, status) => {
        setIsResolving(false);

        if (
          status !== google.maps.places.PlacesServiceStatus.OK ||
          !place?.geometry?.location
        ) {
          console.warn('[LocationAutocomplete] Failed to resolve place details');
          return;
        }

        const resolved: ResolvedPlace = {
          placeId: prediction.placeId,
          name:    place.name ?? prediction.mainText,
          address: place.formatted_address ?? prediction.secondaryText,
          lat:     place.geometry.location.lat(),
          lng:     place.geometry.location.lng(),
        };

        // Update the input text to the resolved name
        onChange(resolved.name);
        onSelect?.(resolved);

        // Start a fresh session token for the next search (Google billing
        // requirement — one token per autocomplete "session")
        if (typeof google !== 'undefined') {
          sessionTokenRef.current = new google.maps.places.AutocompleteSessionToken();
        }
      },
    );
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
          className="block text-[10px] font-medium text-gray-600
            uppercase tracking-widest mb-1.5"
        >
          {label}
        </label>
      )}

      {/* Input row */}
      <div
        className={`flex items-center gap-2 h-11 rounded-xl
          bg-[#161B25] border transition-all px-3
          ${isOpen
            ? 'border-violet-500/60 ring-1 ring-violet-500/30'
            : 'border-white/10 focus-within:border-violet-500/60 focus-within:ring-1 focus-within:ring-violet-500/30'}
          ${disabled ? 'opacity-50' : ''}`}
      >
        <span className="text-gray-600 flex-shrink-0" aria-hidden="true">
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
          onFocus={() => predictions.length > 0 && setIsOpen(true)}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          autoComplete="off"
          className="flex-1 bg-transparent text-sm text-gray-100
            placeholder:text-gray-600 outline-none disabled:cursor-not-allowed"
        />

        {/* Loading spinner */}
        {(isLoading || isResolving) && (
          <svg className="w-3.5 h-3.5 animate-spin text-violet-400 flex-shrink-0"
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
            onClick={() => { onChange(''); setPredictions([]); setIsOpen(false); }}
            aria-label="Clear search"
            className="text-gray-600 hover:text-gray-400 transition-colors flex-shrink-0"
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
          className="absolute left-0 right-0 top-full mt-1.5 z-50
            bg-[#161B25] border border-white/10 rounded-xl shadow-2xl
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
                hover:bg-white/[0.04] transition-colors border-b border-white/[0.04]
                focus:outline-none focus-visible:bg-white/[0.06]"
            >
              <span className="w-7 h-7 rounded-lg bg-violet-600/15 border border-violet-500/30
                flex items-center justify-center flex-shrink-0" aria-hidden="true">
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
                id={`${id}-option-${i}`}
                type="button"
                role="option"
                aria-selected={highlightedIdx === i}
                onClick={() => resolveAndSelect(p)}
                onMouseEnter={() => setHighlightedIdx(i)}
                className={`w-full flex items-start gap-3 px-3 py-2.5 text-left
                  transition-colors focus:outline-none
                  ${highlightedIdx === i ? 'bg-white/[0.06]' : 'hover:bg-white/[0.04]'}`}
              >
                <span className="w-7 h-7 rounded-lg bg-white/[0.04] border border-white/[0.08]
                  flex items-center justify-center flex-shrink-0 mt-0.5" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="#6B7280"
                    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                    className="w-3.5 h-3.5">
                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/>
                    <circle cx="12" cy="10" r="3"/>
                  </svg>
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-gray-200 truncate">{p.mainText}</p>
                  {p.secondaryText && (
                    <p className="text-xs text-gray-600 truncate">{p.secondaryText}</p>
                  )}
                </div>
              </button>
            </li>
          ))}

          {/* No results */}
          {predictions.length === 0 && !isLoading && (
            <li className="px-3 py-4 text-center">
              <p className="text-xs text-gray-600">No locations found</p>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
