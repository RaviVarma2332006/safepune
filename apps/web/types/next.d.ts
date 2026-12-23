/**
 * SafePune — Next.js Type Augmentations
 * ========================================
 * FILE: apps/web/types/next.d.ts
 *
 * Extends Next.js's built-in TypeScript types with SafePune-specific
 * shapes so every page, layout, and route handler gets accurate types
 * for params, searchParams, cookies, and custom request/response fields
 * without casting or using `any`.
 *
 * HOW THIS FILE WORKS:
 *   Declaration files (.d.ts) with no top-level imports are treated as
 *   "ambient" modules — their declarations are merged into the global
 *   TypeScript scope automatically as long as this file is included in
 *   the tsconfig.json `include` array (Next.js includes apps/web/types/
 *   by default via `"include": ["next-env.d.ts", "**\/*.ts", "**\/*.tsx"]`).
 *   No explicit import is needed in any page or layout file.
 *
 * SECTIONS:
 *   1.  Page & Layout props (App Router)
 *   2.  Dynamic route param shapes
 *   3.  Search param shapes
 *   4.  API Route Handler augmentations
 *   5.  next-intl locale augmentation
 *   6.  next/headers augmentation
 *   7.  Environment variable types
 *   8.  Global Window extensions
 *   9.  Module declarations (non-typed packages)
 */

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — PAGE & LAYOUT PROPS (App Router)
//
// Next.js 14 App Router passes `params` and `searchParams` as props to
// every page.tsx, layout.tsx, and loading.tsx. These are typed as
// `{ [key: string]: string | string[] | undefined }` in the Next.js
// defaults — too loose for SafePune's routes. We override them below
// with precise shapes per route.
//
// USAGE (in a page file — no import needed):
//   export default function LocationPage({ params }: LocationPageProps) {
//     const id = params.id; // string — not string | string[] | undefined
//   }
// ─────────────────────────────────────────────────────────────────────────────

// ── Root layout ───────────────────────────────────────────────────────────────

/** Props received by apps/web/app/layout.tsx */
interface RootLayoutProps {
  children: React.ReactNode;
}

// ── Auth group layout ─────────────────────────────────────────────────────────

/** Props received by apps/web/app/(auth)/layout.tsx */
interface AuthLayoutProps {
  children: React.ReactNode;
}

// ── Static pages ──────────────────────────────────────────────────────────────

/** Props received by apps/web/app/page.tsx (home page — no params) */
interface HomePageProps {
  searchParams?: {
    ref?: string;
  };
}

/** Props received by apps/web/app/login/page.tsx */
interface LoginPageProps {
  searchParams?: {
    /** URL to redirect to after successful login */
    returnTo?: string;
  };
}

// ── Dashboard page ────────────────────────────────────────────────────────────

/** Props received by apps/web/app/(auth)/dashboard/page.tsx */
interface DashboardPageProps {
  searchParams?: {
    /** Pre-select a location on load (navigated from search) */
    locationId?: string;
  };
}

// ── Location detail page ──────────────────────────────────────────────────────

/** Dynamic params for /location/[id] */
interface LocationParams {
  /** UUID of the location in the SafePune database */
  id: string;
}

/** Props received by apps/web/app/(auth)/location/[id]/page.tsx */
interface LocationDetailPageProps {
  params:       LocationParams;
  searchParams?: {
    /** Time-of-day hour to use for score computation (9 | 14 | 18 | 22) */
    hour?: string;
    /** Referrer tag — 'search' | 'map' | 'share' */
    ref?:  string;
  };
}

// ── Search page ────────────────────────────────────────────────────────────────

/** Props received by apps/web/app/(auth)/search/page.tsx */
interface SearchPageProps {
  searchParams?: {
    /** The search query string */
    q?:           string;
    /** Filter to only safe locations (score ≥ 61) */
    safeOnly?:    string;
    /** Location type filter */
    type?:        string;
  };
}

// ── Routes page ───────────────────────────────────────────────────────────────

/** Props received by apps/web/app/(auth)/routes/page.tsx */
interface RoutesPageProps {
  searchParams?: {
    /** Pre-filled destination, e.g. "18.5236,73.8478" or a place name */
    destination?: string;
    /** Pre-filled origin */
    origin?:      string;
    /** Pre-selected transport mode */
    mode?:        'walking' | 'transit' | 'driving';
  };
}

// ── Heatmap page ──────────────────────────────────────────────────────────────

/** Props received by apps/web/app/(auth)/heatmap/page.tsx */
interface HeatmapPageProps {
  searchParams?: {
    /** Incident type filter */
    type?: string;
    /** Time range in days */
    days?: string;
  };
}

// ── Report page ───────────────────────────────────────────────────────────────

/** Props received by apps/web/app/(auth)/report/page.tsx */
interface ReportPageProps {
  searchParams?: {
    /** Pre-fill the location coordinate */
    lat?:      string;
    lng?:      string;
    /** Pre-fill the location text input */
    location?: string;
    /** Pre-select the incident type */
    type?:     string;
  };
}

// ── SOS page ──────────────────────────────────────────────────────────────────

/** Props received by apps/web/app/(auth)/sos/page.tsx */
interface SosPageProps {
  searchParams?: {
    /** If provided, display the status for this specific alert ID */
    alertId?: string;
  };
}

// ── Profile page ──────────────────────────────────────────────────────────────

/** Props received by apps/web/app/(auth)/profile/page.tsx */
interface ProfilePageProps {
  searchParams?: {
    /** Scroll to a specific section on load */
    section?: 'contacts' | 'security' | 'language' | 'danger';
  };
}

// ── Admin pages ───────────────────────────────────────────────────────────────

/** Props received by apps/web/app/admin/page.tsx */
interface AdminPageProps {
  searchParams?: {
    tab?:  'reports' | 'alerts' | 'users' | 'data';
    page?: string;
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — DYNAMIC ROUTE PARAM SHAPES
//
// Centralised param interfaces for every dynamic segment in the app.
// Referenced in section 1 above and can be imported directly in
// generateMetadata() and generateStaticParams() functions.
// ─────────────────────────────────────────────────────────────────────────────

/** Params for /location/[id] */
interface LocationRouteParams {
  id: string;
}

/** Params for a future /admin/users/[userId] route */
interface UserRouteParams {
  userId: string;
}

/** Params for a future /admin/reports/[reportId] route */
interface ReportRouteParams {
  reportId: string;
}

/** Params for a future /admin/alerts/[alertId] route */
interface AlertRouteParams {
  alertId: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — SEARCH PARAM SHAPES
//
// Union type of all search params that can appear anywhere in the app.
// Used by utility functions that need to operate on searchParams without
// knowing which page they're on.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Any search parameter value in Next.js App Router.
 * In App Router, searchParams values are always strings (not arrays).
 */
type SearchParamValue = string | string[] | undefined;

/**
 * Generic searchParams object as received by App Router pages.
 * Individual page interfaces above narrow this to specific known keys.
 */
type SearchParams = Record<string, SearchParamValue>;

/**
 * Helper to safely extract a single string value from a searchParams entry.
 * App Router can theoretically return string[] for repeated params.
 *
 * @example
 * // In a page component:
 * const q = getSearchParam(searchParams.q); // always string | undefined
 */
declare function getSearchParam(value: SearchParamValue): string | undefined;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — API ROUTE HANDLER AUGMENTATIONS
//
// Next.js Route Handlers receive a NextRequest and return a NextResponse.
// These extensions add SafePune-specific helper types used in
// app/api/auth/callback/route.ts and app/api/auth/logout/route.ts.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The context argument passed to dynamic API Route Handlers.
 * e.g. app/api/users/[id]/route.ts receives { params: { id: string } }
 */
interface RouteHandlerContext<P extends Record<string, string> = Record<string, string>> {
  params: P;
}

/** Route handler context for /api/v1/sos/[id]/* routes */
interface SosRouteContext extends RouteHandlerContext<{ id: string }> {}

/** Route handler context for /api/v1/location/[id] routes */
interface LocationRouteContext extends RouteHandlerContext<{ id: string }> {}

/**
 * Standard JSON body shape expected by POST /api/auth/callback.
 * Defined here (not in api.types.ts) because it is a Next.js Route Handler
 * concern, not a backend API concern.
 */
interface AuthCallbackBody {
  access_token:  string;
  refresh_token: string;
  expires_in?:   number;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — NEXT-INTL LOCALE AUGMENTATION
//
// next-intl requires the Messages type to be declared globally so that
// useTranslations() returns typed keys. This tells TypeScript which
// keys exist in the translation files.
// ─────────────────────────────────────────────────────────────────────────────

// Augment the IntlMessages interface used by next-intl's useTranslations hook.
// The actual values come from apps/web/messages/en.json at runtime.
// TypeScript resolves the shape from the JSON import below.
type Messages = typeof import('./messages/en.json');

// next-intl reads this declaration from the global scope:
declare interface IntlMessages extends Messages {}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — NEXT/HEADERS AUGMENTATION
//
// next/headers exports cookies() and headers() as async functions in
// Next.js 14+. These type augmentations ensure our server-side helpers
// that call these functions get correct return types.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The shape of a cookie returned by next/headers cookies().get(name).
 * Mirrors next/dist/compiled/@edge-runtime/cookies types.
 */
interface NextCookie {
  name:     string;
  value:    string;
  path?:    string;
  domain?:  string;
  maxAge?:  number;
  expires?: Date;
  secure?:  boolean;
  httpOnly?: boolean;
  sameSite?: 'strict' | 'lax' | 'none';
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — ENVIRONMENT VARIABLE TYPES
//
// TypeScript treats process.env values as `string | undefined` by default.
// This block narrows the types for every environment variable SafePune
// uses, so code that reads process.env.NEXT_PUBLIC_* gets a string (not
// string | undefined) where the variable is required.
//
// IMPORTANT: Narrowing here is a TypeScript-only guarantee — the runtime
// value is still `undefined` if the variable is missing from .env.local.
// Required variables should still be validated at startup (done in
// apps/api/src/lib/env.ts on the backend; the frontend validates at build
// time via Next.js's `output: 'standalone'` static analysis).
// ─────────────────────────────────────────────────────────────────────────────

declare namespace NodeJS {
  interface ProcessEnv {
    // ── Required public (browser-safe) ──────────────────────────────────────
    /** SafePune Express API base URL, e.g. http://localhost:4000/api */
    readonly NEXT_PUBLIC_API_URL:           string;

    /** Google Maps JavaScript API key (browser-safe, domain-restricted) */
    readonly NEXT_PUBLIC_GOOGLE_MAPS_KEY:   string;

    /** Google OAuth client ID for Identity Services SDK */
    readonly NEXT_PUBLIC_GOOGLE_CLIENT_ID:  string;

    /** reCAPTCHA v3 site key (browser-safe) */
    readonly NEXT_PUBLIC_RECAPTCHA_SITE_KEY: string;

    // ── Optional public ──────────────────────────────────────────────────────
    /** Sentry DSN for browser-side error tracking (optional) */
    readonly NEXT_PUBLIC_SENTRY_DSN?:       string;

    /** Analytics measurement ID (optional) */
    readonly NEXT_PUBLIC_GA_MEASUREMENT_ID?: string;

    /** Feature flag: 'true' | 'false' — enables push notifications */
    readonly NEXT_PUBLIC_ENABLE_PUSH?:      string;

    // ── Runtime / build (server-only — never exposed to the browser) ─────────
    /** 'development' | 'test' | 'production' */
    readonly NODE_ENV:                      'development' | 'test' | 'production';

    /** Next.js sets this automatically in Vercel deployments */
    readonly VERCEL?:                       string;
    readonly VERCEL_ENV?:                   'development' | 'preview' | 'production';
    readonly VERCEL_URL?:                   string;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — GLOBAL WINDOW EXTENSIONS
//
// Third-party scripts loaded via <Script> in layout.tsx attach objects to
// the window. Declaring them here gives TypeScript type-safe access
// without `(window as any).google` casts throughout the codebase.
// ─────────────────────────────────────────────────────────────────────────────

declare global {
  interface Window {
    /**
     * Google Maps JavaScript API namespace.
     * Present after the Maps JS API script has finished loading.
     * Use `typeof google !== 'undefined'` as a runtime guard before access.
     */
    google: typeof google;

    /**
     * Google Identity Services (GIS) namespace.
     * Present after the https://accounts.google.com/gsi/client script loads.
     * Used by the Google Sign-In button in app/login/page.tsx.
     */
    google: typeof google & {
      accounts?: {
        id?: {
          initialize:         (config: GoogleIdentityConfig) => void;
          prompt:             (momentListener?: (n: PromptMomentNotification) => void) => void;
          renderButton:       (parent: HTMLElement, options: GoogleButtonOptions) => void;
          disableAutoSelect:  () => void;
          storeCredential:    (credential: { id: string; password: string }, callback: () => void) => void;
          cancel:             () => void;
          revoke:             (hint: string, callback: (response: RevokeTokenResponse) => void) => void;
        };
        oauth2?: {
          initTokenClient:    (config: TokenClientConfig) => TokenClient;
          initCodeClient:     (config: CodeClientConfig) => CodeClient;
          hasGrantedAllScopes:(tokenResponse: TokenResponse, firstScope: string, ...restScopes: string[]) => boolean;
        };
      };
    };
  }
}

// ── Google Identity Services types ────────────────────────────────────────────

interface GoogleIdentityConfig {
  client_id:              string;
  callback?:              (response: GoogleCredentialResponse) => void;
  nonce?:                 string;
  auto_select?:           boolean;
  cancel_on_tap_outside?: boolean;
  context?:               'signin' | 'signup' | 'use';
  ux_mode?:               'popup' | 'redirect';
  login_uri?:             string;
}

interface GoogleCredentialResponse {
  /** Raw JWT ID token — passed to POST /api/v1/auth/google */
  credential?:     string;
  select_by?:      string;
  clientId?:       string;
}

interface GoogleButtonOptions {
  type?:            'standard' | 'icon';
  theme?:           'outline' | 'filled_blue' | 'filled_black';
  size?:            'large' | 'medium' | 'small';
  text?:            'signin_with' | 'signup_with' | 'continue_with' | 'signin';
  shape?:           'rectangular' | 'pill' | 'circle' | 'square';
  logo_alignment?:  'left' | 'center';
  width?:           number;
  locale?:          string;
}

interface PromptMomentNotification {
  isDisplayed:            () => boolean;
  isNotDisplayed:         () => boolean;
  getNotDisplayedReason:  () => string;
  isSkippedMoment:        () => boolean;
  getSkippedReason:       () => string;
  isDismissedMoment:      () => boolean;
  getDismissedReason:     () => string;
  getMomentType:          () => string;
}

interface RevokeTokenResponse {
  successful: boolean;
  error?:     string;
}

interface TokenClientConfig {
  client_id:  string;
  scope:      string;
  callback?:  (response: TokenResponse) => void;
}

interface TokenClient {
  requestAccessToken: (overrideConfig?: Partial<TokenClientConfig>) => void;
}

interface TokenResponse {
  access_token: string;
  token_type:   string;
  expires_in:   number;
  scope:        string;
  error?:       string;
}

interface CodeClientConfig {
  client_id:       string;
  scope:           string;
  redirect_uri?:   string;
  callback?:       (response: CodeResponse) => void;
}

interface CodeClient {
  requestCode: () => void;
}

interface CodeResponse {
  code:  string;
  scope: string;
  error?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — MODULE DECLARATIONS
//
// Type stubs for packages that ship without TypeScript definitions or
// where the community @types package has a gap we need to fill.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * lib/googleMaps.js is a plain JavaScript file (not TypeScript) that
 * exports helper functions and constants. This stub gives consumers
 * type-safe imports without requiring the file to be converted to .ts.
 */
declare module '@/lib/googleMaps' {
  import type { MapStyleRule } from '@/types/maps.types';

  /** Load the Google Maps JS API. Returns the global `google` namespace. */
  export function loadGoogleMaps(): Promise<typeof window.google>;

  /** SafePune dark obsidian map style — 17 rules */
  export const SAFEPUNE_MAP_STYLE: MapStyleRule[];

  /** Pune city centre: { lat: 18.5204, lng: 73.8567 } */
  export const PUNE_CENTER: { lat: number; lng: number };

  /** Pune city bounding box */
  export const PUNE_BOUNDS: {
    north: number;
    south: number;
    east:  number;
    west:  number;
  };

  /** Default map zoom level */
  export const DEFAULT_ZOOM: number;

  /** Map a score to its brand hex colour */
  export function scoreToColor(score: number): string;

  /** Map a score to its category label */
  export function scoreToCategory(score: number): string;

  /** Map a score to a translucent glow rgba() string */
  export function scoreToGlowColor(score: number): string;

  /** Generate a SVG data-URI for a score bubble marker */
  export function createScoreMarkerIcon(
    score:    number,
    selected: boolean,
    showText: boolean,
    size:     number,
  ): string;

  /** Generate a SVG data-URI for a police station marker */
  export function createPoliceMarkerIcon(
    size:       number,
    hasBadge:   boolean,
    selected:   boolean,
  ): string;

  /** Generate a SVG data-URI for a hospital marker */
  export function createHospitalMarkerIcon(
    size:       number,
    hasBadge:   boolean,
    selected:   boolean,
  ): string;

  /** SafePune heatmap gradient array */
  export const HEATMAP_GRADIENT: string[];
}

/**
 * ngeohash — small geohash library used by lib/utils.ts.
 * The package has no @types entry.
 */
declare module 'ngeohash' {
  export function encode(lat: number, lng: number, precision?: number): string;
  export function decode(hash: string): { latitude: number; longitude: number };
  export function decode_bbox(hash: string): [number, number, number, number];
  export function neighbors(hash: string): string[];
  export function bboxes(minLat: number, minLng: number, maxLat: number, maxLng: number, precision?: number): string[];
}