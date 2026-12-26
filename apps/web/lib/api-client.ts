/**
 * SafePune — API Client
 * =======================
 * LOCATION: apps/web/lib/api-client.ts
 *
 * A pre-configured Axios instance that is the single point of contact
 * between the Next.js frontend and the SafePune Express API.
 *
 * WHAT THIS FILE DOES:
 *   1. Creates an Axios instance pointed at apiBaseUrl() (NEXT_PUBLIC_API_URL, or the
 *      page's own host when it was opened over the LAN)
 *   2. Request interceptor: attaches X-Correlation-ID, and converts plain-object
 *      bodies and query params camelCase → snake_case (lib/case.ts)
 *   3. Response interceptor:
 *        a. Converts the `data` payload snake_case → camelCase (envelope keys
 *           and the `error` object are left as sent)
 *        b. On 401 (non-auth endpoint, session hint present) calls
 *           POST {API_ROOT}/auth/refresh directly — one shared
 *           in-flight promise for all concurrent 401s — and replays the
 *           request once
 *        c. If refresh fails: clears the auth store, and redirects to /login
 *           only from pages that need a session (lib/auth-session.ts)
 *   4. Exports typed helper functions (get, post, patch, del) so callers
 *      never construct AxiosRequestConfig objects directly
 *
 * WHY A QUEUE?
 *   React Query may have N queries in flight simultaneously. If the access
 *   token expires, all N will receive a 401 within milliseconds of each
 *   other. Without a queue, all N would call /refresh, burning N refresh
 *   tokens and triggering the reuse-detection logic in auth.service.ts
 *   (which revokes ALL sessions). The queue collapses them into one refresh
 *   call; the rest await that single promise and then replay with the new
 *   access token embedded in the cookie that /refresh already set.
 *
 * TOKEN TRANSPORT:
 *   The API uses httpOnly cookies for both tokens — no localStorage.
 *   `withCredentials: true` tells Axios to send and receive cookies on
 *   cross-origin requests. No Authorization header is set here because
 *   auth.middleware.ts on the backend reads the cookie first; the header
 *   is available as a manual fallback for non-browser contexts.
 *
 * USAGE:
 *   import { apiClient } from '@/lib/api-client';
 *   const data = await apiClient.get<ScoreResult>('/maps/score', { params: { lat, lng } });
 *
 *   — or via the typed helpers —
 *
 *   import { apiGet } from '@/lib/api-client';
 *   const score = await apiGet<ScoreResult>('/maps/score', { lat, lng });
 */

'use client';

import axios, {
  type AxiosError,
  type AxiosInstance,
  type AxiosRequestConfig,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios';

import { loginUrl } from '@/lib/access';
import { apiBaseUrl } from '@/lib/api-base';
import { camelizeKeys, isConvertible, snakeizeKeys } from '@/lib/case';
import {
  clearSessionHint,
  hasSessionHint,
  isPublicPath,
  markSessionActive,
} from '@/lib/auth-session';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Standard SafePune API response envelope.
 * Every endpoint returns this shape — success or failure.
 *
 * Success: `{ success: true,  data: T }`
 * Failure: `{ success: false, error: { code, message, fields?, correlationId } }`
 */
export interface ApiResponse<T = unknown> {
  success:  boolean;
  data?:    T;
  error?: {
    code:          string;
    message:       string;
    fields?:       Record<string, string>;
    correlationId?: string;
  };
}

/**
 * Shape attached to `error.config` on a retried request so the interceptor
 * knows not to retry the same request a second time (infinite loop guard).
 */
interface RetryableAxiosRequestConfig extends InternalAxiosRequestConfig {
  _retried?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — CORRELATION ID
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Generate a browser-side correlation ID.
 * Uses crypto.randomUUID() when available (all modern browsers), falls back
 * to a manual v4-ish UUID built from Math.random() for environments where
 * the Web Crypto API is not exposed (some server-side Next.js pre-renders).
 */
export function generateCorrelationId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }

  // Fallback — not cryptographically strong, only used for tracing
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — BASE URL + SHARED REFRESH (one in-flight refresh at a time)
// ─────────────────────────────────────────────────────────────────────────────

/** Versioned API root, e.g. http://localhost:5000/api/v1 */
const API_ROOT = `${apiBaseUrl()}/v1`;

/**
 * In-flight refresh promise. Every 401 that arrives while a refresh is
 * running awaits this same promise instead of starting its own — a second
 * refresh with the already-rotated token would trip the API's reuse
 * detection and revoke every session.
 */
let refreshPromise: Promise<void> | null = null;

/**
 * POST {API_ROOT}/auth/refresh directly against the API. The refresh_token
 * cookie (path /api/v1/auth) is sent by the browser because of
 * withCredentials; the response sets fresh access + refresh cookies.
 * Uses bare axios (not `instance`) so this call never re-enters the 401
 * interceptor.
 */
function refreshAccessToken(): Promise<void> {
  if (refreshPromise) return refreshPromise;

  refreshPromise = axios
    .post<ApiResponse<unknown>>(`${API_ROOT}/auth/refresh`, {}, {
      withCredentials: true,
      timeout:         15_000,
      headers:         { 'X-Correlation-ID': generateCorrelationId() },
    })
    .then(() => {
      markSessionActive();
    })
    .catch((err: unknown) => {
      // Another tab rotated the same refresh token a moment earlier (API
      // grace window): its response already set fresh cookies in this
      // browser, so this is a success for us, not a dead session.
      if (axios.isAxiosError(err) && (err.response?.data as ApiResponse | undefined)?.error?.code === 'REFRESH_RACE') {
        markSessionActive();
        return;
      }
      throw err;
    })
    .finally(() => {
      refreshPromise = null;
    });

  return refreshPromise;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — AXIOS INSTANCE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The SafePune Axios instance.
 * All requests go through this — never use the global `axios` directly.
 */
const instance: AxiosInstance = axios.create({
  baseURL:         API_ROOT,
  timeout:         15_000,           // 15-second global timeout
  withCredentials: true,             // Send + receive httpOnly auth cookies on every request
  headers: {
    'Content-Type': 'application/json',
    'Accept':       'application/json',
  },
});

/** Auth endpoints: their 401s are real answers, never "please refresh". */
const AUTH_ENDPOINTS = [
  '/auth/refresh', '/auth/verify-otp', '/auth/google', '/auth/request-otp', '/auth/logout',
  '/auth/verify-email-otp', '/auth/request-email-otp',
];

/** Responses from these issue a fresh session (cookies set by the API). */
const SESSION_ISSUING_ENDPOINTS = ['/auth/verify-otp', '/auth/verify-email-otp', '/auth/google', '/auth/refresh'];

function matchesEndpoint(url: string | undefined, endpoints: string[]): boolean {
  if (!url) return false;
  const path = url.split('?')[0];
  return endpoints.some((e) => path === e || path.endsWith(e));
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — REQUEST INTERCEPTOR
// Correlation ID + camelCase → snake_case for bodies and query params.
// ─────────────────────────────────────────────────────────────────────────────

instance.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    config.headers['X-Correlation-ID'] = generateCorrelationId();

    // Only plain objects / arrays are converted. FormData, Blob, strings,
    // URLSearchParams etc. pass through untouched (isConvertible = false).
    if (isConvertible(config.data))   config.data   = snakeizeKeys(config.data);
    if (isConvertible(config.params)) config.params = snakeizeKeys(config.params);

    return config;
  },
  (error) => Promise.reject(error),
);

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — RESPONSE INTERCEPTOR
// snake_case → camelCase on the `data` payload, session hint, 401 handling.
// ─────────────────────────────────────────────────────────────────────────────

instance.interceptors.response.use(
  // ── Success path ─────────────────────────────────────────────────────────
  (response: AxiosResponse) => {
    const body = response.data as ApiResponse | undefined;

    // Convert only the payload. Envelope keys (success/data/error) and the
    // error object (code, fields) keep their wire names.
    if (body && typeof body === 'object' && 'data' in body && isConvertible(body.data)) {
      body.data = camelizeKeys(body.data);
    }

    if (matchesEndpoint(response.config.url, SESSION_ISSUING_ENDPOINTS)) markSessionActive();
    if (matchesEndpoint(response.config.url, ['/auth/logout']))         clearSessionHint();

    return response;
  },

  // ── Error path ────────────────────────────────────────────────────────────
  async (error: AxiosError<ApiResponse>) => {
    const originalConfig = error.config as RetryableAxiosRequestConfig | undefined;

    // Non-401 errors, and requests we can't replay: rethrow unchanged.
    if (!originalConfig || error.response?.status !== 401) {
      return Promise.reject(error);
    }

    // 401 from an auth endpoint is a real answer (wrong OTP, dead refresh…).
    if (matchesEndpoint(originalConfig.url, AUTH_ENDPOINTS)) {
      return Promise.reject(error);
    }

    // The replay after a successful refresh also got 401: session is dead.
    if (originalConfig._retried) {
      handleSessionExpired();
      return Promise.reject(error);
    }

    // No session hint → the user was never logged in on this browser (or
    // logged out). Don't call /refresh. A read is just "logged out" for the
    // caller; a write (submit a report, add a contact…) needs a session, so
    // send the user to log in and come back.
    if (!hasSessionHint()) {
      if (isWriteRequest(originalConfig)) redirectToLogin();
      return Promise.reject(error);
    }

    try {
      await refreshAccessToken();
    } catch {
      handleSessionExpired();
      return Promise.reject(error);
    }

    // Replay once. The body was already snake-cased and the params too; the
    // request interceptor is idempotent, so running it again is harmless.
    originalConfig._retried = true;
    return instance(originalConfig);
  },
);

/**
 * A session is definitively gone (refresh failed, or the replay was
 * rejected). Clear the store and the hint; navigate to /login only when the
 * current page actually needs a session — never from /login or another
 * public page, so this can't loop.
 *
 * The store is imported lazily to avoid the module-initialisation cycle
 * api-client.ts → auth-store.ts → api-client.ts.
 */
function handleSessionExpired(): void {
  clearSessionHint();

  import('@/stores/auth-store')
    .then(({ useAuthStore }) => {
      useAuthStore.getState().clearSession();
    })
    .catch(() => {
      // Store not available (SSR, test)
    });

  if (typeof window === 'undefined') return;
  if (isPublicPath(window.location.pathname)) return;
  // expired=1 tells middleware.ts not to bounce /login back on a stale cookie.
  redirectToLogin(true);
}

function isWriteRequest(config: AxiosRequestConfig): boolean {
  const method = (config.method ?? 'get').toLowerCase();
  return method !== 'get' && method !== 'head' && method !== 'options';
}

/** Go to /login and come back to the current page afterwards (never loops from /login). */
function redirectToLogin(expired = false): void {
  if (typeof window === 'undefined') return;
  const { pathname, search } = window.location;
  if (pathname === '/login') return;
  window.location.href = loginUrl(pathname + search, expired);
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — TYPED HELPER FUNCTIONS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Typed GET helper. Returns the unwrapped `data` field from the SafePune
 * success envelope so callers never have to write `.data.data`.
 *
 * @param url    Path relative to the API base (e.g. '/maps/score')
 * @param params Optional query parameters object
 * @param config Additional AxiosRequestConfig overrides
 * @returns      `response.data.data` — the typed payload
 *
 * @throws AxiosError (with `.response.data.error` carrying code + message)
 *         if the server returns a non-2xx status
 *
 * @example
 * const score = await apiGet<ScoreResult>('/maps/score', { lat: 18.52, lng: 73.85 });
 */
export async function apiGet<T>(
  url:    string,
  params?: Record<string, unknown>,
  config?: AxiosRequestConfig,
): Promise<T> {
  const response = await instance.get<ApiResponse<T>>(url, { params, ...config });
  return response.data.data as T;
}

/**
 * Typed POST helper.
 *
 * @param url  Path relative to the API base
 * @param body Request body (will be JSON-serialised)
 * @returns    `response.data.data` — the typed payload
 *
 * @example
 * const session = await apiPost<VerifyOtpResponse>('/auth/verify-otp', { phone, otp });
 */
export async function apiPost<T>(
  url:    string,
  body?:  unknown,
  config?: AxiosRequestConfig,
): Promise<T> {
  const response = await instance.post<ApiResponse<T>>(url, body, config);
  return response.data.data as T;
}

/**
 * Typed PATCH helper.
 *
 * @param url  Path relative to the API base
 * @param body Partial update body
 * @returns    `response.data.data` — the typed payload
 *
 * @example
 * const updated = await apiPatch<UserProfile>('/users/me', { full_name: 'Priya' });
 */
export async function apiPatch<T>(
  url:    string,
  body?:  unknown,
  config?: AxiosRequestConfig,
): Promise<T> {
  const response = await instance.patch<ApiResponse<T>>(url, body, config);
  return response.data.data as T;
}

/**
 * Typed DELETE helper.
 * Named `apiDelete` rather than `del` to avoid shadowing the built-in
 * `delete` keyword if this file is ever used in a non-module context.
 *
 * @param url  Path relative to the API base
 * @returns    `response.data.data` — the typed payload (often `undefined`)
 *
 * @example
 * await apiDelete('/users/me/contacts/abc-123');
 */
export async function apiDelete<T = void>(
  url:    string,
  config?: AxiosRequestConfig,
): Promise<T> {
  const response = await instance.delete<ApiResponse<T>>(url, config);
  return response.data.data as T;
}

/**
 * Extract a human-readable error message from an AxiosError.
 * Useful in React Query's `onError` or catch blocks when you want to show
 * a toast rather than console.error the full error object.
 *
 * @param error Any caught error value
 * @returns     The API's `error.message` if available, otherwise a generic
 *              fallback string
 *
 * @example
 * } catch (err) {
 *   toast.error(getApiErrorMessage(err));
 * }
 */
export function getApiErrorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const apiError = (error as AxiosError<ApiResponse>).response?.data?.error;
    if (apiError?.message) return apiError.message;
    if (error.message === 'Network Error') return 'Unable to reach the SafePune server. Check your connection.';
    if (error.code === 'ECONNABORTED') return 'The request timed out. Please try again.';
  }

  if (error instanceof Error) return error.message;

  return 'An unexpected error occurred';
}

/**
 * Extract the `fields` map from a 400 validation error, so form libraries
 * (React Hook Form, etc.) can display per-field error messages without
 * parsing the full AxiosError.
 *
 * @param error Any caught error value
 * @returns     Map of field path → error message (wire/snake_case names), or `{}`
 *
 * @example
 * } catch (err) {
 *   const fieldErrors = getApiFieldErrors(err);
 *   if (fieldErrors.phone) setError('phone', { message: fieldErrors.phone });
 * }
 */
export function getApiFieldErrors(error: unknown): Record<string, string> {
  if (axios.isAxiosError(error)) {
    const fields = (error as AxiosError<ApiResponse>).response?.data?.error?.fields;
    if (fields && typeof fields === 'object') return fields;
  }
  return {};
}

/**
 * Check whether a caught error is a specific SafePune API error code.
 * Allows callers to handle specific business errors (e.g. RATE_LIMITED,
 * OTP_EXPIRED) without string-matching on the message.
 *
 * @example
 * } catch (err) {
 *   if (isApiError(err, 'OTP_EXPIRED')) {
 *     setMessage('Your OTP expired — request a new one');
 *   } else {
 *     toast.error(getApiErrorMessage(err));
 *   }
 * }
 */
export function isApiError(error: unknown, code: string): boolean {
  if (!axios.isAxiosError(error)) return false;
  const apiCode = (error as AxiosError<ApiResponse>).response?.data?.error?.code;
  return apiCode === code;
}

/**
 * Friendly text for the "a code could not be sent" errors, shared by the login
 * page and the profile. By code, because in production the API replaces every
 * 5xx message with a generic one. Null = not one of these errors.
 */
export function getCodeSendError(error: unknown): string | null {
  if (isApiError(error, 'EMAIL_NOT_CONFIGURED')) return "Email codes aren't set up on this server yet.";
  if (isApiError(error, 'EMAIL_FAILED'))    return "We couldn't send the email. Check the address and try again in a minute.";
  if (isApiError(error, 'SMS_FAILED'))      return "We couldn't send the SMS. Please try again in a minute.";
  if (isApiError(error, 'SMS_NOT_ENABLED')) return "SMS isn't enabled in this demo, use email instead.";
  if (isApiError(error, 'NOT_IMPLEMENTED')) return "Sign-in by SMS isn't available yet, use email instead.";
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — NAMED EXPORT
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The SafePune Axios instance. Import `apiClient` when you need direct
 * access to Axios methods (e.g. for multipart/form-data uploads). For
 * standard JSON requests, prefer the typed helpers above.
 *
 * @example
 * // Multipart upload
 * const form = new FormData();
 * form.append('file', file);
 * await apiClient.post('/reports/abc/media', form, {
 *   headers: { 'Content-Type': 'multipart/form-data' },
 * });
 */
export const apiClient = instance;