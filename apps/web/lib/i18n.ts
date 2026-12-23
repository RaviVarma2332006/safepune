/**
 * SafePune — i18n Configuration
 * ================================
 * FILE: apps/web/lib/i18n.ts
 *
 * Internationalisation setup for the SafePune Next.js frontend.
 * SafePune supports three locales:
 *
 *   en — English   (default, fallback for all missing keys)
 *   mr — Marathi   (primary local language, Devanagari script)
 *   hi — Hindi     (secondary local language, Devanagari script)
 *
 * TECH STACK:
 *   next-intl v3 — wraps the Next.js App Router's built-in i18n support
 *   with a typed translation API, pluralisation, number/date formatting,
 *   and automatic locale detection from the Accept-Language header.
 *
 * ARCHITECTURE:
 *   This file has TWO responsibilities:
 *
 *   1. Server-side routing config — the `routing` export is consumed by
 *      Next.js middleware (middleware.ts) to detect and redirect to the
 *      correct locale prefix before the page renders.
 *
 *   2. Client-side translation hook — `useTranslations` re-exported here
 *      so every component imports from '@/lib/i18n' rather than
 *      'next-intl' directly, giving us a single place to swap the i18n
 *      library in future without touching every consumer.
 *
 * MESSAGE FILE STRUCTURE:
 *   Translation JSON files live at apps/web/messages/{locale}.json.
 *   Keys are dot-namespaced by feature:
 *
 *   {
 *     "nav": {
 *       "map":     "Map",
 *       "routes":  "Routes",
 *       "sos":     "SOS",
 *       "report":  "Report",
 *       "profile": "Profile"
 *     },
 *     "score": {
 *       "verySafe":    "Very Safe",
 *       "safe":        "Safe",
 *       "moderate":    "Moderate Risk",
 *       "highRisk":    "High Risk",
 *       "outOf100":    "/ 100"
 *     },
 *     "sos": { ... },
 *     "auth": { ... },
 *     "report": { ... },
 *     "heatmap": { ... },
 *     "common": { ... }
 *   }
 *
 * USAGE IN COMPONENTS:
 *   import { useTranslations, useLocale, useFormatter } from '@/lib/i18n';
 *
 *   // Inside a Client Component:
 *   function BottomNav() {
 *     const t = useTranslations('nav');
 *     return <span>{t('map')}</span>;
 *   }
 *
 *   // Number formatting (distance, score):
 *   function ScoreRing({ score }: { score: number }) {
 *     const fmt = useFormatter();
 *     return <span>{fmt.number(score, { maximumFractionDigits: 0 })}</span>;
 *   }
 *
 * USAGE IN SERVER COMPONENTS:
 *   import { getTranslations, getLocale } from 'next-intl/server';
 *
 *   export default async function LocationPage() {
 *     const t      = await getTranslations('score');
 *     const locale = await getLocale();
 *     return <h1>{t('verySafe')}</h1>;
 *   }
 *
 * LOCALE DETECTION ORDER (middleware):
 *   1. URL prefix (/mr/dashboard → Marathi)
 *   2. NEXT_LOCALE cookie (set when user manually switches language)
 *   3. Accept-Language HTTP header
 *   4. Default: 'en'
 */

import {
  useTranslations,
  useLocale,
  useFormatter,
  useNow,
  useTimeZone,
  type AbstractIntlMessages,
} from 'next-intl';

// next-intl's defineRouting helper may not be available in all install
// environments. Provide a tiny local shim that preserves typing and
// simply returns the passed configuration.
export function defineRouting<T extends {
  locales: readonly string[];
  defaultLocale: string;
  localePrefix?: 'always' | 'never' | 'as-needed' | string;
}>(cfg: T) {
  return cfg;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — LOCALE CONFIGURATION
// ─────────────────────────────────────────────────────────────────────────────

/** All locales SafePune supports. Order matters — first = default. */
export const LOCALES = ['en', 'mr', 'hi'] as const;
export type Locale   = typeof LOCALES[number];

/** The locale used when no preference can be detected. */
export const DEFAULT_LOCALE: Locale = 'en';

/** Human-readable locale labels — shown in the language switcher UI. */
export const LOCALE_LABELS: Record<Locale, string> = {
  en: 'English',
  mr: 'मराठी',
  hi: 'हिन्दी',
};

/**
 * Native script name for each locale — shown inside a flag/icon chip
 * in the language switcher so users can identify their language even
 * before switching to it.
 */
export const LOCALE_NATIVE: Record<Locale, string> = {
  en: 'EN',
  mr: 'म',
  hi: 'हि',
};

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — ROUTING CONFIGURATION
// Consumed by:
//   - apps/web/middleware.ts (locale detection + redirect)
//   - apps/web/app/[locale]/layout.tsx (if using locale prefix routing)
//
// pathnames maps internal route paths to locale-specific URLs.
// SafePune currently uses the SAME path structure for all locales
// (no locale prefix in the URL, e.g. /dashboard not /en/dashboard).
// This keeps URLs clean and avoids breaking existing links when locale
// preference changes. Locale is stored in a cookie instead.
// ─────────────────────────────────────────────────────────────────────────────

export const routing = defineRouting({
  locales:       LOCALES,
  defaultLocale: DEFAULT_LOCALE,

  /**
   * 'never' means locale prefixes are NOT added to URLs.
   * /dashboard is always /dashboard, not /en/dashboard or /mr/dashboard.
   * Locale is persisted via the NEXT_LOCALE cookie.
   *
   * Change to 'always' if you need locale in the URL for SEO.
   */
  localePrefix: 'never',
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — MESSAGE LOADER
// Used by next-intl's provider to load the correct JSON file at runtime.
// This function is called by apps/web/app/providers.tsx.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Dynamically import the translation messages for a given locale.
 *
 * Messages are code-split by locale — only the active locale's JSON is
 * bundled in the initial page load. The other two are never downloaded
 * unless the user switches language.
 *
 * @param locale One of 'en' | 'mr' | 'hi'
 * @returns      The raw message object for that locale
 *
 * @example
 * // In providers.tsx:
 * const [messages, setMessages] = useState<AbstractIntlMessages | null>(null);
 * useEffect(() => {
 *   loadMessages(userLocale).then(setMessages);
 * }, [userLocale]);
 */
export async function loadMessages(locale: Locale): Promise<AbstractIntlMessages> {
  try {
    const messages = await import(`@/messages/${locale}.json`);
    return messages.default ?? messages;
  } catch {
    // Fallback to English if the locale file is missing
    console.warn(`[i18n] Message file for locale "${locale}" not found — falling back to English`);
    const fallback = await import('@/messages/en.json');
    return fallback.default ?? fallback;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — CLIENT-SIDE HOOK RE-EXPORTS
// All components import from '@/lib/i18n' — never from 'next-intl' directly.
// This gives us a single seam to change the i18n library without touching
// every consumer.
// ─────────────────────────────────────────────────────────────────────────────

export {
  /**
   * The primary translation hook. Call with the namespace you want, then
   * use the returned function to look up keys within that namespace.
   *
   * @example
   * const t = useTranslations('nav');
   * t('map')     // "Map" | "नकाशा" | "नक्शा" depending on locale
   * t('sos')     // "SOS" (same in all locales)
   */
  useTranslations,

  /**
   * Returns the currently active locale string ('en' | 'mr' | 'hi').
   *
   * @example
   * const locale = useLocale();
   * if (locale === 'mr') { // Show Marathi-specific UI }
   */
  useLocale,

  /**
   * Returns a formatter object with locale-aware helpers:
   *   fmt.number(score)             — "84" / "८४" in Marathi numerals
   *   fmt.dateTime(date)            — "10 June 2025" / "१० जून २०२५"
   *   fmt.relativeTime(-60, 'seconds') — "1 minute ago" / "१ मिनिटापूर्वी"
   *
   * @example
   * const fmt = useFormatter();
   * fmt.number(84, { maximumFractionDigits: 0 }) // "84"
   */
  useFormatter,

  /**
   * Returns the current Date (from the server, or client clock).
   * Use for displaying "last updated" timestamps consistently.
   */
  useNow,

  /**
   * Returns the active time zone string (e.g. "Asia/Kolkata").
   * SafePune always uses Asia/Kolkata since Pune is IST.
   */
  useTimeZone,
};

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — LOCALE UTILITIES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Check if a string is a valid SafePune locale.
 *
 * @example
 * isValidLocale('mr')   // true
 * isValidLocale('fr')   // false
 * isValidLocale('')     // false
 */
export function isValidLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

/**
 * Parse a locale from any string, falling back to the default locale if
 * the value is not in the supported list.
 *
 * @example
 * parseLocale('mr')   // 'mr'
 * parseLocale('fr')   // 'en' (fallback)
 * parseLocale(null)   // 'en' (fallback)
 */
export function parseLocale(value: unknown): Locale {
  return isValidLocale(value) ? value : DEFAULT_LOCALE;
}

/**
 * Determine the best locale for a user based on the Accept-Language header
 * string (typically from next/headers or the HTTP request).
 *
 * Iterates through the Accept-Language preferences in order and returns
 * the first one SafePune supports. Falls back to DEFAULT_LOCALE.
 *
 * @param acceptLanguage Raw Accept-Language header, e.g. "mr-IN,mr;q=0.9,en;q=0.8"
 * @returns              The best matching locale SafePune supports
 *
 * @example
 * bestLocaleFromAcceptLanguage('mr-IN,mr;q=0.9,en;q=0.8')  // 'mr'
 * bestLocaleFromAcceptLanguage('fr-FR,fr;q=0.9')            // 'en' (fallback)
 * bestLocaleFromAcceptLanguage('')                           // 'en' (fallback)
 */
export function bestLocaleFromAcceptLanguage(acceptLanguage: string): Locale {
  if (!acceptLanguage) return DEFAULT_LOCALE;

  const candidates = acceptLanguage
    .split(',')
    .map((segment) => {
      const [lang, q] = segment.trim().split(';q=');
      return {
        // Normalise: 'mr-IN' → 'mr', 'en-GB' → 'en'
        lang:     lang.trim().split('-')[0].toLowerCase(),
        priority: q ? parseFloat(q) : 1.0,
      };
    })
    .sort((a, b) => b.priority - a.priority);

  for (const { lang } of candidates) {
    if (isValidLocale(lang)) return lang;
  }

  return DEFAULT_LOCALE;
}

/**
 * Returns the direction ('ltr' or 'rtl') for a locale.
 * All three SafePune locales are left-to-right. This function exists so
 * adding Arabic / Urdu support in future requires only adding a case here
 * rather than searching the codebase for hardcoded 'ltr' strings.
 */
export function localeDirection(_locale: Locale): 'ltr' | 'rtl' {
  return 'ltr'; // English, Marathi, and Hindi are all LTR
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — NUMBER / DATE FORMATTING CONSTANTS
// SafePune-specific formatting conventions, kept here so components don't
// need to hard-code IST or Devanagari numeral preferences.
// ─────────────────────────────────────────────────────────────────────────────

/** IST time zone identifier — used in all date/time displays. */
export const PUNE_TIMEZONE = 'Asia/Kolkata';

/**
 * Intl.NumberFormat options for displaying safety scores.
 * Scores are always integers, never show decimal places.
 */
export const SCORE_FORMAT_OPTIONS: Intl.NumberFormatOptions = {
  maximumFractionDigits: 0,
  minimumFractionDigits: 0,
};

/**
 * Intl.NumberFormat options for distance labels (km).
 * "0.8 km" or "1.2 km" — one decimal place.
 */
export const DISTANCE_FORMAT_OPTIONS: Intl.NumberFormatOptions = {
  maximumFractionDigits: 1,
  minimumFractionDigits: 0,
};

/**
 * Intl.DateTimeFormat options for the "last updated at" label
 * shown in the score detail bottom sheet.
 */
export const SCORE_TIME_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
  hour:     '2-digit',
  minute:   '2-digit',
  timeZone: PUNE_TIMEZONE,
};

/**
 * Intl.DateTimeFormat options for incident report timestamps.
 * e.g. "10 Jun 2025, 09:45 PM IST"
 */
export const INCIDENT_DATETIME_OPTIONS: Intl.DateTimeFormatOptions = {
  day:      'numeric',
  month:    'short',
  year:     'numeric',
  hour:     '2-digit',
  minute:   '2-digit',
  timeZone: PUNE_TIMEZONE,
};