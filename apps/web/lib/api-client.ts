/**
 * SafePune — API Client
 * =======================
 * LOCATION: apps/web/lib/api-client.ts
 *
 * A pre-configured Axios instance that is the single point of contact
 * between the Next.js frontend and the SafePune Express API.
 *
 * WHAT THIS FILE DOES:
 *   1. Creates an Axios instance pointed at NEXT_PUBLIC_API_URL
 *   2. Request interceptor: attaches X-Correlation-ID to every outgoing
 *      request so distributed traces can be assembled from browser console
 *      logs + API CloudWatch logs using the same ID
 *   3. Response interceptor — 401 handling:
 *        a. Calls POST /api/v1/auth/refresh (exactly once per 401, using a
 *           queue to prevent N concurrent requests all individually retrying)
 *        b. Retries the original request transparently if refresh succeeds
 *        c. Calls authStore.logout() and redirects to /login if refresh fails
 *           (expired session, revoked token, or reuse-detected)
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
  AxiosError,
  AxiosInstance,
  AxiosRequestConfig,
  AxiosResponse,
  InternalAxiosRequestConfig,
} from 'axios';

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
function generateCorrelationId(): string {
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
// SECTION 3 — TOKEN REFRESH QUEUE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * In-flight refresh promise. If non-null, a refresh is already in progress
 * and subsequent 401 handlers should await this rather than starting another.
 */
let refreshPromise: Promise<void> | null = null;

/**
 * Attempt to refresh the access token by calling the Next.js API route
 * POST /api/auth/refresh. That route sets a new httpOnly access_token cookie
 * and calls the backend at POST /api/v1/auth/refresh.
 *
 * Using the Next.js API route (same origin, no CORS) rather than calling
 * the Express backend directly ensures the cookie is set on the web app's
 * domain (e.g. safepune.in) rather than the API domain (api.safepune.in).
 *
 * Collapses concurrent calls — if `refreshPromise` is already set, returns
 * the in-flight promise. Sets `refreshPromise` to null on completion (both
 * success and failure) so the next 401 after a successful refresh starts
 * a fresh cycle.
 */
function refreshAccessToken(): Promise<void> {
  if (refreshPromise) return refreshPromise;

  refreshPromise = axios
    .post<ApiResponse<void>>(
      '/api/auth/refresh',          // Next.js API route (same origin)
      {},
      { withCredentials: true },
    )
    .then(() => {
      // The Next.js route set a new access_token cookie — subsequent requests
      // will automatically include it. Nothing to do here.
    })
    .catch((err) => {
      // Propagate so the calling interceptor can redirect to /login
      return Promise.reject(err);
    })
    .finally(() => {
      refreshPromise = null;
    });

  return refreshPromise;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — AXIOS INSTANCE
// ─────────────────────────────────────────────────────────────────────────────

const BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:5000/api';

/**
 * The SafePune Axios instance.
 * All requests go through this — never use the global `axios` directly.
 */
const instance: AxiosInstance = axios.create({
  baseURL:         `${BASE_URL}/v1`,
  timeout:         15_000,           // 15-second global timeout
  withCredentials: true,             // Send + receive httpOnly auth cookies
  headers: {
    'Content-Type': 'application/json',
    'Accept':       'application/json',
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — REQUEST INTERCEPTOR
// Attaches a fresh correlation ID to every outbound request.
// ─────────────────────────────────────────────────────────────────────────────

instance.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    config.headers['X-Correlation-ID'] = generateCorrelationId();
    return config;
  },
  (error) => Promise.reject(error),
);

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — RESPONSE INTERCEPTOR (401 handling + token refresh)
// ─────────────────────────────────────────────────────────────────────────────

instance.interceptors.response.use(
  // ── Success path — pass through unchanged ────────────────────────────────
  (response: AxiosResponse) => response,

  // ── Error path ────────────────────────────────────────────────────────────
  async (error: AxiosError<ApiResponse>) => {
    const originalConfig = error.config as RetryableAxiosRequestConfig | undefined;

    // ── Non-401 errors: rethrow immediately ────────────────────────────────
    if (!error.response || error.response.status !== 401) {
      return Promise.reject(error);
    }

    // ── Guard: if this request was already retried once, don't loop ────────
    if (originalConfig?._retried) {
      // The retry also got a 401 — the session is genuinely dead.
      handleSessionExpired();
      return Promise.reject(error);
    }

    // ── Guard: don't intercept 401s FROM the refresh or login endpoints ────
    // (those 401s are meaningful, not "please refresh your token")
    const url = originalConfig?.url ?? '';
    const isAuthEndpoint =
      url.includes('/auth/refresh') ||
      url.includes('/auth/verify-otp') ||
      url.includes('/auth/google') ||
      url.includes('/auth/request-otp');

    if (isAuthEndpoint) {
      return Promise.reject(error);
    }

    if (!originalConfig) {
      return Promise.reject(error);
    }

    // ── Attempt token refresh (queue collapses concurrent attempts) ─────────
    try {
      await refreshAccessToken();
    } catch {
      // Refresh itself failed (e.g. refresh token expired or reuse detected)
      handleSessionExpired();
      return Promise.reject(error);
    }

    // ── Retry the original request once ────────────────────────────────────
    originalConfig._retried = true;
    return instance(originalConfig);
  },
);

/**
 * Handle a definitively expired or revoked session.
 * Clears Zustand auth state and redirects to /login.
 *
 * Imported lazily (inside the function) to avoid a module-initialisation
 * circular dependency: api-client.ts → auth-store.ts → api-client.ts.
 */
function handleSessionExpired(): void {
  // Dynamic import at call time — no circular dependency at module load
  import('@/stores/auth-store')
    .then(({ useAuthStore }) => {
      useAuthStore.getState().clearSession();
    })
    .catch(() => {
      // Store not available (SSR, test) — redirect is enough
    });

  // Redirect to login, preserving the intended destination for post-login redirect
  if (typeof window !== 'undefined') {
    const returnTo = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.href = `/login?returnTo=${returnTo}`;
  }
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
 * Extract the `fields` map from a 422 validation error, so form libraries
 * (React Hook Form, etc.) can display per-field error messages without
 * parsing the full AxiosError.
 *
 * @param error Any caught error value
 * @returns     Map of field path → error message, or `{}` if not a 422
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