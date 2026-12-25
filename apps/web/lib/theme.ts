/**
 * SafePune — light / dark theme
 * FILE: apps/web/lib/theme.ts
 *
 * Every colour is a token in app/globals.css with a dark and a light value.
 *   - className:            Tailwind names from tailwind.config.js (bg-surface, text-ink-500)
 *   - style / SVG props:    cssColor('surface'), withAlpha(cssColor('brand'), 0.1)
 *   - marker images, map:   hexColor('surface'): these cannot read CSS variables,
 *                           so draw them again when useTheme().theme changes
 *
 * The choice is stored in localStorage. THEME_SCRIPT
 * (lib/theme-script.ts) runs in <head> and sets
 * <html data-theme> before the first paint; this module keeps it up to date.
 */

import { useSyncExternalStore } from 'react';

import { LIGHT_QUERY, THEME_STORAGE_KEY as STORAGE_KEY, type Theme } from './theme-script';

export type { Theme };
export type ThemeChoice = Theme | 'system';

// ── Choice and current theme ────────────────────────────────────────────────

interface ThemeState { choice: ThemeChoice; theme: Theme }

const SERVER_STATE: ThemeState = { choice: 'system', theme: 'dark' };
let state: ThemeState | null = null;
const listeners = new Set<() => void>();

function readChoice(): ThemeChoice {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  } catch {
    return 'system';   // storage blocked
  }
}

function resolve(choice: ThemeChoice): Theme {
  if (choice !== 'system') return choice;
  return window.matchMedia(LIGHT_QUERY).matches ? 'light' : 'dark';
}

function apply(choice: ThemeChoice): void {
  const theme = resolve(choice);
  if (state?.choice === choice && state.theme === theme) return;
  state = { choice, theme };
  document.documentElement.dataset.theme = theme;
  listeners.forEach((notify) => notify());
}

function getState(): ThemeState {
  if (!state) {
    const choice = readChoice();
    state = { choice, theme: resolve(choice) };
  }
  return state;
}

/** One set of browser listeners while any component uses the theme. */
function subscribe(notify: () => void): () => void {
  if (listeners.size === 0) {
    window.matchMedia(LIGHT_QUERY).addEventListener('change', onSystemChange);
    window.addEventListener('storage', onStorage);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (listeners.size > 0) return;
    window.matchMedia(LIGHT_QUERY).removeEventListener('change', onSystemChange);
    window.removeEventListener('storage', onStorage);
  };
}

const onSystemChange = () => apply(getState().choice);
/** Changed in another tab. */
const onStorage = (e: StorageEvent) => { if (e.key === STORAGE_KEY || e.key === null) apply(readChoice()); };

export function setThemeChoice(choice: ThemeChoice): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, choice);
  } catch { /* storage blocked: the choice lasts until the page is reloaded */ }
  apply(choice);
}

export function useTheme(): ThemeState {
  return useSyncExternalStore(subscribe, getState, () => SERVER_STATE);
}

/** The theme on screen now, for code outside React. */
export const currentTheme = (): Theme => getState().theme;

// ── Colours ─────────────────────────────────────────────────────────────────

/** A token as a CSS colour that follows the theme by itself. */
export const cssColor = (token: string): string => `rgb(var(--${token}))`;

/** The same cssColor() with an opacity from 0 to 1. */
export const withAlpha = (color: string, alpha: number): string => color.replace(/\)$/, ` / ${alpha})`);

const resolved = new Map<string, readonly number[]>();

function channels(token: string): readonly number[] {
  const key = `${currentTheme()}:${token}`;
  let rgb = resolved.get(key);
  if (!rgb) {
    rgb = getComputedStyle(document.documentElement).getPropertyValue(`--${token}`).trim().split(/\s+/).map(Number);
    if (rgb.length !== 3 || rgb.some(Number.isNaN)) throw new Error(`Unknown colour token: ${token}`);
    resolved.set(key, rgb);
  }
  return rgb;
}

/** Today's value of a token as #RRGGBB (browser only). */
export const hexColor = (token: string): string =>
  `#${channels(token).map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase()}`;

export const rgbaColor = (token: string, alpha: number): string => `rgba(${channels(token).join(',')},${alpha})`;

/** Score colours as the API sends them (apps/api/src/lib/safetyScore.ts) → token. */
export const SCORE_TOKENS: Readonly<Record<string, string>> = {
  '#0F6E56': 'score-very-safe',
  '#1D9E75': 'score-safe',
  '#EF9F27': 'score-moderate',
  '#E24B4A': 'score-high-risk',
};

export const scoreToken = (apiColor: string): string => SCORE_TOKENS[apiColor.toUpperCase()] ?? 'ink-500';
export const scoreColor = (apiColor: string): string => cssColor(scoreToken(apiColor));

/** The brighter shade of a score colour, for shapes (rings, bars, lines). Other tokens stay as they are. */
export const fillToken = (token: string): string =>
  /^(score-[a-z-]+|site-(teal|amber|red)|good|fair|bad)$/.test(token) ? `${token}-fill` : token;

/** The same for a cssColor(). */
export const fillColor = (color: string): string => color.replace(/--([\w-]+)/, (_, token: string) => `--${fillToken(token)}`);
