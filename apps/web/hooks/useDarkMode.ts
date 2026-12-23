/**
 * SafePune — useDarkMode
 * =========================
 * FILE: apps/web/hooks/useDarkMode.ts
 *
 * Detects and tracks the user's OS-level colour scheme preference via the
 * `prefers-color-scheme` media query, with live updates if the preference
 * changes while the app is open (e.g. macOS auto dark mode at sunset, or
 * the user manually flipping their OS theme).
 *
 * WHY SAFEPUNE NEEDS THIS DESPITE BEING DARK-ONLY:
 *   SafePune's UI is permanently dark (the "civic-dark" design language —
 *   charcoal background, teal/amber/red safety colours) and does NOT
 *   currently offer a light theme toggle. This hook exists for THREE
 *   narrower purposes rather than a full theme switcher:
 *
 *   1. GOOGLE MAPS STYLE SELECTION — the Maps JS API itself renders its
 *      own UI chrome (zoom controls if not fully disabled, info window
 *      default styling fallbacks) using the OS preference unless told
 *      otherwise. MapCanvas can use this hook to explicitly force dark
 *      style application regardless of OS preference, while still being
 *      *aware* of what the OS prefers for telemetry/analytics purposes.
 *
 *   2. SYSTEM UI ELEMENTS — the browser's native form control styling
 *      (date pickers, select dropdowns on iOS Safari, etc.), the
 *      `theme-color` meta tag, and PWA splash screen background should
 *      all match the OS preference for consistency with the rest of the
 *      user's device, even though SafePune's own chrome stays dark.
 *
 *   3. FUTURE LIGHT MODE — if SafePune ever ships a light theme (e.g. for
 *      daytime outdoor visibility in bright sunlight, a real accessibility
 *      concern for a safety app used outdoors), this hook is already the
 *      correct foundation — no rework needed, just wire its output into
 *      a theme class on <html>.
 *
 * BEHAVIOUR:
 *   - SSR-safe: returns `null` during server render and the initial client
 *     render (before hydration), then resolves to true/false on mount.
 *     This avoids a hydration mismatch warning, since the server cannot
 *     know the client's OS preference.
 *   - Listens for live changes via the modern `addEventListener('change')`
 *     API on the MediaQueryList, with a fallback to the deprecated
 *     `addListener` for older Safari versions (pre-14).
 *   - Cleans up the listener on unmount.
 *
 * USAGE:
 *   import { useDarkMode, usePrefersDark } from '@/hooks/useDarkMode';
 *
 *   // Full hook — gives you the raw state + loading flag
 *   const { isDark, isLoading } = useDarkMode();
 *
 *   // Convenience hook — just the boolean (null while loading)
 *   const prefersDark = usePrefersDark();
 *   if (prefersDark === null) return null; // not yet resolved
 *
 *   // In MapCanvas, to decide the <meta name="theme-color"> value:
 *   useEffect(() => {
 *     document.querySelector('meta[name="theme-color"]')
 *       ?.setAttribute('content', isDark ? '#0E1117' : '#FFFFFF');
 *   }, [isDark]);
 */

'use client';

import { useState, useEffect, useCallback } from 'react';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

const MEDIA_QUERY = '(prefers-color-scheme: dark)';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

export interface UseDarkModeResult {
  /**
   * True if the OS prefers dark mode, false if it prefers light mode.
   * `null` during SSR and before the first client-side measurement —
   * always check `isLoading` or handle the null case before branching
   * on this value to avoid a hydration mismatch.
   */
  isDark:     boolean | null;
  /**
   * True until the first client-side measurement has completed.
   * Useful for skipping OS-preference-dependent rendering on the very
   * first paint (matches the server-rendered output exactly).
   */
  isLoading:  boolean;
  /**
   * True if the browser supports the matchMedia API at all.
   * False in extremely old browsers or non-browser environments —
   * in that case `isDark` will remain `null` forever and callers
   * should fall back to a sensible default (SafePune defaults to dark).
   */
  isSupported: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — MEDIA QUERY LISTENER COMPATIBILITY SHIM
// Safari < 14 only supports the deprecated addListener/removeListener
// API on MediaQueryList rather than the standard EventTarget methods.
// ─────────────────────────────────────────────────────────────────────────────

type LegacyMediaQueryList = MediaQueryList & {
  addListener?:    (listener: (e: MediaQueryListEvent) => void) => void;
  removeListener?: (listener: (e: MediaQueryListEvent) => void) => void;
};

function addMediaQueryListener(
  mql:      MediaQueryList,
  listener: (e: MediaQueryListEvent) => void,
): () => void {
  const legacy = mql as LegacyMediaQueryList;

  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', listener);
    return () => mql.removeEventListener('change', listener);
  }

  // Fallback for Safari < 14
  if (typeof legacy.addListener === 'function') {
    legacy.addListener(listener);
    return () => legacy.removeListener?.(listener);
  }

  // No-op cleanup if neither API is available
  return () => {};
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — CORE HOOK
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Track the OS-level `prefers-color-scheme` media query.
 *
 * @example
 * const { isDark, isLoading, isSupported } = useDarkMode();
 *
 * if (isLoading) return null; // avoid flash of wrong value pre-hydration
 * console.log(isDark ? 'OS prefers dark' : 'OS prefers light');
 */
export function useDarkMode(): UseDarkModeResult {
  const [isDark,      setIsDark]      = useState<boolean | null>(null);
  const [isLoading,   setIsLoading]   = useState(true);
  const [isSupported, setIsSupported] = useState(true);

  // ── Measure on mount (client-side only) ────────────────────────────────────
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      setIsSupported(false);
      setIsLoading(false);
      return;
    }

    const mql = window.matchMedia(MEDIA_QUERY);

    // Initial measurement
    setIsDark(mql.matches);
    setIsLoading(false);

    // Live updates if the OS preference changes while mounted
    const handleChange = (e: MediaQueryListEvent) => {
      setIsDark(e.matches);
    };

    const cleanup = addMediaQueryListener(mql, handleChange);
    return cleanup;
  }, []);

  return { isDark, isLoading, isSupported };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — CONVENIENCE HOOK
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Returns just the boolean dark-mode preference, or `null` if not yet
 * resolved (SSR / pre-hydration) or unsupported.
 *
 * Prefer this over `useDarkMode()` when you don't need the loading or
 * support-detection flags separately.
 *
 * @example
 * const prefersDark = usePrefersDark();
 * const themeColor  = prefersDark === false ? '#FFFFFF' : '#0E1117'; // default dark
 */
export function usePrefersDark(): boolean | null {
  const { isDark } = useDarkMode();
  return isDark;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — MAP STYLE SELECTOR HELPER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * SafePune always renders the dark "civic-dark" Google Maps style
 * (SAFEPUNE_MAP_STYLE from lib/googleMaps.js) regardless of OS preference —
 * this is an intentional brand decision, not an oversight. This helper
 * exists so MapCanvas can make that decision explicit and well-documented
 * at the call site, while still being able to branch on OS preference for
 * the THREE narrow purposes listed in the file header (theme-color meta
 * tag, native form controls, future light-mode groundwork).
 *
 * @example
 * // In MapCanvas.tsx:
 * const { isDark } = useDarkMode();
 * useEffect(() => {
 *   syncThemeColorMeta(isDark);
 * }, [isDark]);
 */
export function syncThemeColorMeta(prefersDark: boolean | null): void {
  if (typeof document === 'undefined') return;

  // SafePune's own chrome is always dark — but we sync the OS-facing
  // theme-color meta tag (browser UI chrome, PWA splash background)
  // to match the user's actual OS preference for visual consistency
  // with the rest of their device, even while our own UI stays dark.
  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (!metaThemeColor) return;

  // SafePune's permanent dark background — used regardless of OS
  // preference, since the app itself has no light theme yet.
  const SAFEPUNE_DARK_BG = '#0E1117';

  metaThemeColor.setAttribute('content', SAFEPUNE_DARK_BG);

  // `prefersDark` is intentionally unused in the colour decision today —
  // kept as a parameter so this function's signature doesn't need to
  // change when light mode support is eventually added. Suppressing the
  // unused-var lint warning here documents that this is deliberate.
  void prefersDark;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — REDUCED TRANSPARENCY / CONTRAST (bonus accessibility queries)
// Bundled here since these media queries follow the exact same pattern
// as prefers-color-scheme and are useful for SafePune's outdoor-use
// accessibility considerations (high-contrast mode for bright sunlight).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Detects the `prefers-contrast: more` media query — signals the user
 * has requested higher contrast UI, either via OS accessibility settings
 * or (relevant for SafePune) because they're viewing the screen in bright
 * outdoor sunlight on supporting devices/browsers.
 *
 * @example
 * const prefersHighContrast = usePrefersHighContrast();
 * // Could boost score-ring stroke width, increase text weight, etc.
 */
export function usePrefersHighContrast(): boolean | null {
  const [prefersMore, setPrefersMore] = useState<boolean | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    const mql = window.matchMedia('(prefers-contrast: more)');
    setPrefersMore(mql.matches);

    const handleChange = (e: MediaQueryListEvent) => setPrefersMore(e.matches);
    return addMediaQueryListener(mql, handleChange);
  }, []);

  return prefersMore;
}

/**
 * Detects the `prefers-reduced-transparency: reduce` media query.
 * SafePune uses translucent backdrop-blur surfaces extensively (bottom
 * sheet, modals, top bar) — this signals when those should fall back to
 * solid backgrounds for users sensitive to blur/transparency effects.
 *
 * @example
 * const reduceTransparency = usePrefersReducedTransparency();
 * <div className={reduceTransparency ? 'bg-[#161B25]' : 'bg-[#161B25]/95 backdrop-blur-md'}>
 */
export function usePrefersReducedTransparency(): boolean | null {
  const [reduced, setReduced] = useState<boolean | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    const mql = window.matchMedia('(prefers-reduced-transparency: reduce)');
    setReduced(mql.matches);

    const handleChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    return addMediaQueryListener(mql, handleChange);
  }, []);

  return reduced;
}