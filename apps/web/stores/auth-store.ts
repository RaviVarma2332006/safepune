/**
 * SafePune — Auth Store
 * ======================
 * LOCATION: apps/web/stores/auth-store.ts
 *
 * Zustand store for the authenticated user's session state on the Next.js
 * frontend. This is the client-side view of the session — it does NOT own
 * the tokens (those live in httpOnly cookies, inaccessible to JavaScript)
 * but it does own the user object and the `isAuthenticated` flag that every
 * page, layout, and component reads to decide what to render.
 *
 * WHAT THIS STORE IS:
 *   A fast, synchronous, reactive cache of the user profile. When a component
 *   needs to know "who is logged in" or "what role do they have", it reads
 *   from this store instead of making an API call.
 *
 * WHAT THIS STORE IS NOT:
 *   The source of truth for session validity. The actual tokens are httpOnly
 *   cookies managed by the API. If the server says 401, `api-client.ts`
 *   calls `clearSession()` on this store — the store reacts, it does not
 *   lead.
 *
 * INITIALIZATION:
 *   On every page load with the sp_session marker set, `initializeAuth()` calls GET /api/v1/users/me with
 *   the httpOnly cookie. If it succeeds, the store is populated. If it
 *   fails with 401, the user is unauthenticated. This is the canonical
 *   hydration pattern for cookie-based auth in Next.js App Router — the
 *   store starts empty (SSR-safe) and fills on the first client-side mount.
 *
 * PERSISTENCE:
 *   The user profile is persisted to sessionStorage (not localStorage) via
 *   Zustand's persist middleware. This means:
 *     - The profile survives page refreshes within a tab
 *     - It is cleared when the tab is closed (unlike localStorage)
 *     - A new tab starts unauthenticated and re-hydrates from the server
 *   The cookie is the true session signal; sessionStorage is purely a UX
 *   optimisation to avoid a flash of "loading" state on refresh.
 *
 * USAGE:
 *   import { useAuthStore } from '@/stores/auth-store';
 *
 *   // In a component:
 *   const { user, isAuthenticated, isLoading } = useAuthStore();
 *
 *   // In a server action / event handler:
 *   useAuthStore.getState().setSession(userProfile);
 *   useAuthStore.getState().clearSession();
 */

'use client';

import axios from 'axios';
import { create } from 'zustand';
import { persist, createJSONStorage, type StateStorage } from 'zustand/middleware';
import type { LogoutResponse } from '@/types/api.types';
import { clearSessionHint, hasSessionHint } from '@/lib/auth-session';

/** GET /api/v1/users/me — `data` payload (keys camelCased by api-client). */
interface MeResponse {
  user: AuthUser;
}

/** A persisted profile is only trusted if it has the fields the UI needs. */
function isCompleteProfile(user: AuthUser | null | undefined): user is AuthUser {
  return !!user && typeof user.id === 'string' && typeof user.fullName === 'string' && typeof user.role === 'string';
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPES
// Mirror of the UserProfile interface returned by GET /api/v1/users/me.
// Kept here (rather than importing from a shared types/ file) so this
// store can be imported by api-client.ts without a circular dependency.
// ─────────────────────────────────────────────────────────────────────────────

export type UserRole =
  | 'user'
  | 'verifier'
  | 'ngo_partner'
  | 'city_admin'
  | 'moderator'
  | 'super_admin';

export type PreferredLanguage = 'en' | 'mr' | 'hi';

/**
 * Public user profile — what the API returns for the authenticated user.
 * Matches the `UserProfile` interface in apps/api/src/types/user.types.ts
 * and the output of `UserModel.toProfile()`.
 */
export interface AuthUser {
  id:                string;
  /** E.164; null for an account created by email login. */
  phone:             string | null;
  /** The verified email address (email login / added on the profile), or null. */
  email?:            string | null;
  fullName:          string;
  role:              UserRole;
  preferredLanguage: PreferredLanguage;
  isVerified:        boolean;
  /** GET/PATCH /users/me: whether an email is on file (also true for an older, hash-only one). */
  hasEmail?:         boolean;
  profilePhotoUrl:   string | null;
  createdAt:         string; // ISO 8601 — serialised as string in sessionStorage
  lastActiveAt:      string | null;
}

/**
 * The slice of the auth store that is persisted to sessionStorage.
 * Only the user object and isAuthenticated flag — not loading/error state,
 * which is always re-derived on mount.
 */
interface AuthPersistedState {
  user:            AuthUser | null;
  isAuthenticated: boolean;
}

/**
 * Full store state including transient (non-persisted) fields.
 */
interface AuthState extends AuthPersistedState {
  /**
   * True while `initializeAuth()` is running. Used by layouts to show a
   * skeleton rather than the unauthenticated UI during the hydration gap.
   */
  isLoading: boolean;

  /**
   * True once this page load has an answer about the session (initializeAuth
   * finished, or a login/logout happened). Not persisted. Pages use it to
   * avoid flashing "you're not logged in" before the check completes.
   */
  authChecked: boolean;

  /**
   * The last initialization error, if any. Typically null; set if
   * initializeAuth() fails for a reason other than 401 (network error,
   * server error). Not shown to the user but useful for debugging.
   */
  initError: string | null;
}

interface AuthActions {
  /**
   * Populate the store after a successful login or token refresh.
   * Called by:
   *   - The login page after POST /api/v1/auth/verify-otp
   *   - The Google auth callback after POST /api/v1/auth/google
   *   - initializeAuth() after GET /api/v1/users/me
   */
  setSession: (user: AuthUser) => void;

  /**
   * Clear the store — user is no longer authenticated.
   * Called by:
   *   - The logout handler
   *   - api-client.ts when a token refresh fails (session expired)
   * Does NOT make any API call — the caller is responsible for invalidating
   * the server-side session first.
   */
  clearSession: () => void;

  /**
   * Update specific fields on the stored user without a full re-fetch.
   * Called by the profile page after PATCH /api/v1/users/me succeeds, so
   * the navbar immediately reflects the new display name or photo.
   *
   * @param updates Partial user profile to merge in
   */
  updateUser: (updates: Partial<AuthUser>) => void;

  /**
   * Fetch the current user from the API and populate the store.
   * Must be called once on every page load, from the root client component
   * (typically `app/providers.tsx` or `app/(auth)/layout.tsx`).
   *
   * Idempotent: if `isAuthenticated` is already true and the user object
   * is present, returns early without a network request (the sessionStorage
   * restore already gave us a user). This prevents a double fetch when
   * React renders the provider twice in StrictMode.
   *
   * @param force Set to true to re-fetch even if the store is already
   *              populated — useful after a password change or role update.
   */
  initializeAuth: (force?: boolean) => Promise<void>;

  /**
   * Log out: call the logout API endpoint, clear the store, and load
   * `redirectTo` (default /login). Exported so the logout button, keyboard shortcut handler,
   * and "session expired" toast can all use the same path.
   *
   * @param allDevices If true, revokes all refresh tokens for the user
   * @param redirectTo Page to load afterwards. Always a full page load, so no
   *                   data of the old user stays in memory.
   */
  logout: (allDevices?: boolean, redirectTo?: string) => Promise<void>;
}

type AuthStore = AuthState & AuthActions;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — SAFE SESSIONSTORAGE ADAPTER
// sessionStorage is not available in the Node.js SSR environment that
// Next.js uses to pre-render pages. The adapter below wraps the native
// sessionStorage in a try/catch so Zustand's persist middleware doesn't
// throw during SSR — it just silently skips persistence on the server.
// ─────────────────────────────────────────────────────────────────────────────

const safeSessionStorage: StateStorage = {
  getItem(name: string): string | null {
    try {
      if (typeof window === 'undefined') return null;
      return window.sessionStorage.getItem(name);
    } catch {
      return null;
    }
  },

  setItem(name: string, value: string): void {
    try {
      if (typeof window === 'undefined') return;
      window.sessionStorage.setItem(name, value);
    } catch {
      // sessionStorage may be blocked by browser privacy settings
    }
  },

  removeItem(name: string): void {
    try {
      if (typeof window === 'undefined') return;
      window.sessionStorage.removeItem(name);
    } catch {
      // ignore
    }
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — ROLE HIERARCHY HELPER
// ─────────────────────────────────────────────────────────────────────────────

const ROLE_HIERARCHY: UserRole[] = [
  'user',
  'verifier',
  'ngo_partner',
  'city_admin',
  'moderator',
  'super_admin',
];

/**
 * Check whether `userRole` meets the minimum required role.
 * Mirrors `UserModel.hasRole()` on the backend.
 *
 * @example
 * if (hasMinimumRole(user.role, 'city_admin')) {
 *   // Show admin-only UI
 * }
 */
export function hasMinimumRole(userRole: UserRole, minimumRole: UserRole): boolean {
  return ROLE_HIERARCHY.indexOf(userRole) >= ROLE_HIERARCHY.indexOf(minimumRole);
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — STORE DEFINITION
// ─────────────────────────────────────────────────────────────────────────────

export const useAuthStore = create<AuthStore>()(
  persist(
    (set, get) => ({
      // ── Initial state ──────────────────────────────────────────────────────
      user:            null,
      isAuthenticated: false,
      isLoading:       false,
      authChecked:     false,
      initError:       null,

      // ── setSession ────────────────────────────────────────────────────────
      setSession: (user: AuthUser) => {
        set({
          user,
          isAuthenticated: true,
          isLoading:       false,
          authChecked:     true,
          initError:       null,
        });
      },

      // ── clearSession ──────────────────────────────────────────────────────
      clearSession: () => {
        set({
          user:            null,
          isAuthenticated: false,
          isLoading:       false,
          authChecked:     true,
          initError:       null,
        });
      },

      // ── updateUser ────────────────────────────────────────────────────────
      updateUser: (updates: Partial<AuthUser>) => {
        const current = get().user;
        if (!current) return;

        set({
          user: { ...current, ...updates },
        });
      },

      // ── initializeAuth ────────────────────────────────────────────────────
      initializeAuth: async (force = false) => {
        const { isAuthenticated, user, isLoading } = get();

        // Idempotency: already hydrated with a usable profile and not forced
        if (isAuthenticated && isCompleteProfile(user) && !force) {
          if (!get().authChecked) set({ authChecked: true });
          return;
        }

        // Guard against concurrent calls
        if (isLoading) return;

        // No sp_session marker = never logged in on this browser (or logged
        // out): skip the call that could only answer 401 (a red console error
        // on every public page load for logged-out visitors).
        if (!force && !hasSessionHint()) {
          set({ user: null, isAuthenticated: false, isLoading: false, authChecked: true, initError: null });
          return;
        }

        set({ isLoading: true, initError: null });

        try {
          // Lazy import to avoid the circular dependency at module load time:
          // api-client.ts → auth-store.ts → api-client.ts
          const { apiGet } = await import('@/lib/api-client');

          const { user: profile } = await apiGet<MeResponse>('/users/me');

          if (!isCompleteProfile(profile)) {
            throw new Error('GET /users/me returned an unexpected shape');
          }

          set({
            user:            profile,
            isAuthenticated: true,
            isLoading:       false,
            authChecked:     true,
            initError:       null,
          });
        } catch (err) {
          // 401 means the cookie is missing/expired — not logged in
          // Any other error (network failure, 5xx) leaves the user in the
          // current state and records the error for debugging
          const isUnauthorized = axios.isAxiosError(err) && err.response?.status === 401;

          if (isUnauthorized) {
            // Logged out (no cookie, expired, or refresh failed) — a normal
            // state, not an error screen.
            clearSessionHint();
            set({
              user:            null,
              isAuthenticated: false,
              isLoading:       false,
              authChecked:     true,
              initError:       null,
            });
          } else {
            // Network error or server error — preserve existing auth state
            // (user may still be authenticated, just can't verify right now)
            set({
              isLoading:   false,
              authChecked: true,
              initError: err instanceof Error ? err.message : 'Failed to initialize session',
            });
          }
        }
      },

      // ── logout ────────────────────────────────────────────────────────────
      logout: async (allDevices = false, redirectTo = '/login') => {
        set({ isLoading: true });

        try {
          const { apiPost } = await import('@/lib/api-client');

          // 1. Tell the server to revoke the refresh token.
          //    The server also clears the httpOnly cookies on this response.
          await apiPost<LogoutResponse>('/auth/logout', { allDevices });
        } catch {
          // If the API call fails (network error, already logged out on server),
          // we still proceed with the client-side cleanup — a broken server
          // logout should not trap the user in an authenticated state.
        }

        // 2. Forget the session hint even if the API call failed, so no
        //    refresh is attempted for this browser until the next login.
        clearSessionHint();

        // 3. Clear Zustand state
        set({
          user:            null,
          isAuthenticated: false,
          isLoading:       false,
          authChecked:     true,
          initError:       null,
        });

        // 4. Hard redirect — replaceState so the user can't
        //    navigate "back" into the authenticated app
        if (typeof window !== 'undefined') {
          window.location.replace(redirectTo);
        }
      },
    }),

    // ── Persistence configuration ──────────────────────────────────────────
    {
      name:    'safepune-auth',
      storage: createJSONStorage(() => safeSessionStorage),

      // Only persist the user object and isAuthenticated flag —
      // NOT isLoading or initError (always start fresh on reload)
      partialize: (state): AuthPersistedState => ({
        user:            state.user,
        isAuthenticated: state.isAuthenticated,
      }),

      /**
       * Called on every store rehydration (page load / tab re-focus).
       * Sets isLoading = false in case a previous session left it true
       * (e.g. the tab was closed mid-request).
       */
      onRehydrateStorage: () => (state) => {
        if (state) {
          state.isLoading  = false;
          state.initError  = null;
        }
      },

      /**
       * Storage version — increment this when the AuthUser shape changes
       * in a breaking way. Zustand will automatically clear the stale
       * persisted value and start fresh rather than crashing on the
       * schema mismatch.
       */
      version: 2,

      /**
       * Migration function called when the stored version < current version.
       * Add a case for each version bump.
       */
      migrate: (persisted, version) => {
        if (version < 2) {
          // v1 stored the whole /users/me payload ({ user: {...} }) as the
          // user, so fullName/role were missing. Drop it; initializeAuth
          // refetches the profile.
          return { user: null, isAuthenticated: false };
        }
        return persisted as AuthPersistedState;
      },
    },
  ),
);

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — SELECTOR HOOKS
// Fine-grained selectors prevent unnecessary re-renders: a component that
// only cares about `user.role` won't re-render when `isLoading` changes.
// ─────────────────────────────────────────────────────────────────────────────

/** Returns the authenticated user, or null. */
export const useUser = () => useAuthStore((s) => s.user);

/** Returns true if the user is authenticated. */
export const useIsAuthenticated = () => useAuthStore((s) => s.isAuthenticated);

/** Returns true while the session is being initialized. */
export const useAuthIsLoading = () => useAuthStore((s) => s.isLoading);

/** Returns the user's role, or null if unauthenticated. */
export const useUserRole = () => useAuthStore((s) => s.user?.role ?? null);

/**
 * Returns true if the current user has at least `minimumRole`.
 * Safe to call when unauthenticated — returns false.
 *
 * @example
 * const canModerate = useHasRole('moderator');
 * if (canModerate) { ... }
 */
export function useHasRole(minimumRole: UserRole): boolean {
  return useAuthStore((s) => {
    if (!s.user) return false;
    return hasMinimumRole(s.user.role, minimumRole);
  });
}

/**
 * Returns true if the current user's preferred language is Marathi,
 * so components can conditionally render Devanagari UI labels without
 * importing the full i18n stack.
 */
export const useIsMarathi = () =>
  useAuthStore((s) => s.user?.preferredLanguage === 'mr');

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — IMPERATIVE GETTERS (for use outside React components)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Get the current user outside of a React component (e.g. in an Axios
 * interceptor, a Next.js middleware helper, or a utility function).
 *
 * @example
 * const user = getAuthUser();
 * if (!user) redirect('/login');
 */
export function getAuthUser(): AuthUser | null {
  return useAuthStore.getState().user;
}

/**
 * Get the current authentication status outside of a React component.
 */
export function getIsAuthenticated(): boolean {
  return useAuthStore.getState().isAuthenticated;
}