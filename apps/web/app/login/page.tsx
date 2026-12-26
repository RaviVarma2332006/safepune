/**
 * SafePune — Login Page
 * =======================
 * LOCATION: apps/web/app/login/page.tsx
 *
 * Two-step OTP authentication screen, by phone or by email (Phone / Email
 * tabs on step 1; both use the same OTP step, cooldown and error states).
 *
 * STEP 1 — PHONE ENTRY:
 *   A single +91 prefixed phone input. On submit calls
 *   POST /api/v1/auth/request-otp. A 60-second resend
 *   cooldown is enforced client-side after each successful send.
 *
 *   When the API runs with PHONE_OTP_MODE=demo (GET /auth/login-options), a
 *   note shows the fixed code and the numbers it works for. Other
 *   numbers get SMS_NOT_ENABLED: "use email instead".
 *
 * STEP 1 — EMAIL ENTRY:
 *   An email input (trimmed + lowercased). POST /api/v1/auth/request-email-otp.
 *   The API answers the same whether or not the address has an account.
 *
 * STEP 2 — OTP ENTRY:
 *   Six individual digit boxes. Focus auto-advances on digit
 *   entry and retreats on backspace. Paste of a 6-digit string
 *   fills all boxes at once. On auto-complete (all 6 digits
 *   filled) the form submits automatically without a button tap.
 *   Calls POST /api/v1/auth/verify-otp or /verify-email-otp.
 *
 * ON SUCCESS:
 *   - authStore.setSession(user) populates the Zustand store
 *   - router.replace() navigates to a sanitised ?returnTo or /dashboard
 *   - The JWT httpOnly cookies were set by the API response
 *     (withCredentials: true in Axios)
 *
 * SECONDARY AUTH:
 *   Google Sign-In button is shown on step 1, only when
 *   NEXT_PUBLIC_GOOGLE_CLIENT_ID is set (otherwise no button, no "or" divider).
 *   It calls POST /api/v1/auth/google with the Google ID token.
 *   If the account is not linked (404 GOOGLE_NOT_LINKED) we
 *   surface a contextual error — no silent failure.
 *
 * ACCESSIBILITY:
 *   - All interactive elements have explicit aria-labels
 *   - Error messages are announced via aria-live="assertive"
 *   - Step heading updates are announced via aria-live="polite"
 *   - OTP boxes have inputmode="numeric" so mobile keyboards
 *     show the numeric pad automatically
 *   - Focus is managed programmatically between steps
 */

'use client';

import React, {
  useState,
  useRef,
  useCallback,
  useEffect,
  type FormEvent,
  type KeyboardEvent,
  type ClipboardEvent,
  type ChangeEvent,
  Suspense,
} from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  apiGet,
  apiPost,
  getCodeSendError,
  getApiErrorMessage,
  getApiFieldErrors,
  isApiError,
} from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth-store';
import type { AuthUser } from '@/stores/auth-store';
import type { LoginOptionsResponse, RequestOtpResponse, VerifyOtpResponse } from '@/types/api.types';
import { safeReturnTo } from '@/lib/auth-session';
import { cssColor, withAlpha } from '@/lib/theme';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

const OTP_LENGTH             = 6;
const RESEND_COOLDOWN_S      = 60;
const PHONE_REGEX            = /^[6-9]\d{9}$/; // 10 digits, starts with 6–9
/** Client-side sanity check only; the API (EmailSchema) has the real rules. */
const EMAIL_REGEX            = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const EMAIL_MAX              = 254;
/** Inlined at build time; empty = Google Sign-In not configured. */
const GOOGLE_CLIENT_ID       = (process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? '').trim();

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

type Step = 'phone' | 'otp';
type Channel = 'phone' | 'email';

/** Where the code went: an E.164 phone or a normalised email address. */
interface OtpTarget {
  channel: Channel;
  value:   string;
}

/** Per-channel endpoints and wording shared by the OTP step. */
const CHANNEL = {
  phone: {
    request:  '/auth/request-otp',
    verify:   '/auth/verify-otp',
    body:     (value: string) => ({ phone: value }),
    where:    'SMS',
    lockedAs: 'number',
    change:   'Change number',
  },
  email: {
    request:  '/auth/request-email-otp',
    verify:   '/auth/verify-email-otp',
    body:     (value: string) => ({ email: value }),
    where:    'email',
    lockedAs: 'address',
    change:   'Change email',
  },
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — SMALL SHARED COMPONENTS
// ─────────────────────────────────────────────────────────────────────────────

/** Full-width primary button with loading spinner. */
function PrimaryButton({
  children,
  loading = false,
  disabled = false,
  type = 'submit',
  onClick,
}: {
  children: React.ReactNode;
  loading?: boolean;
  disabled?: boolean;
  type?: 'submit' | 'button';
  onClick?: () => void;
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || loading}
      className={[
        'w-full h-12 rounded-xl font-semibold text-sm tracking-wide',
        'bg-accent-600 text-on-accent',
        'transition-all duration-200',
        'flex items-center justify-center gap-2',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
        loading || disabled
          ? 'opacity-50 cursor-not-allowed'
          : 'hover:bg-accent-500 active:scale-[0.98]',
      ].join(' ')}
    >
      {loading && (
        <svg
          className="w-4 h-4 animate-spin text-on-accent/70"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <circle
            cx="12" cy="12" r="10"
            stroke="currentColor" strokeWidth="3"
            strokeDasharray="31.4" strokeDashoffset="10"
            strokeLinecap="round"
          />
        </svg>
      )}
      {children}
    </button>
  );
}

/** Inline error banner. */
function ErrorBanner({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      aria-live="assertive"
      aria-atomic="true"
      className="flex items-start gap-3 rounded-xl bg-danger-500/10 border border-danger-500/20 px-4 py-3"
    >
      <svg
        viewBox="0 0 24 24" fill="none" stroke={cssColor('bad')}
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
        className="w-4 h-4 flex-shrink-0 mt-0.5"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="10" />
        <line x1="12" y1="8" x2="12" y2="12" />
        <line x1="12" y1="16" x2="12.01" y2="16" />
      </svg>
      <p className="text-sm text-danger-400 leading-snug">{message}</p>
    </div>
  );
}

/** "+919900000006" → "99000 00006", as typed after the +91 prefix. */
function shortPhone(e164: string): string {
  return e164.replace(/^\+91(\d{5})(\d{5})$/, '$1 $2');
}

/** Demo mode only: which code works for which numbers. */
function DemoNote({ code, phones }: { code: string; phones: string[] }) {
  return (
    <p
      data-testid="demo-login-note"
      className="rounded-xl border border-line/10 bg-overlay/[0.04] px-4 py-3 text-xs text-ink-300 leading-relaxed"
    >
      Demo: no SMS is sent. The code is{' '}
      <span className="font-mono font-semibold text-ink-100">{code}</span> for{' '}
      {phones.map((phone, i) => (
        <React.Fragment key={phone}>
          {i > 0 && (i === phones.length - 1 ? ' or ' : ', ')}
          <span className="font-mono whitespace-nowrap">{shortPhone(phone)}</span>
        </React.Fragment>
      ))}
      . With any other number, use email instead.
    </p>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — PHONE STEP
// ─────────────────────────────────────────────────────────────────────────────

interface PhoneStepProps {
  /** Set only when the API runs in demo mode. */
  demoNote:  React.ReactNode;
  onSuccess: (phone: string) => void;
}

function PhoneStep({ demoNote, onSuccess }: PhoneStepProps) {
  const [phone,   setPhone]   = useState('');
  const [error,   setError]   = useState('');
  const [loading, setLoading] = useState(false);
  const inputRef              = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    const cleaned = phone.replace(/\D/g, '');
    if (!PHONE_REGEX.test(cleaned)) {
      setError('Enter a valid 10-digit Indian mobile number starting with 6–9.');
      return;
    }

    setLoading(true);
    try {
      await apiPost<RequestOtpResponse>('/auth/request-otp', { phone: `+91${cleaned}` });
      onSuccess(`+91${cleaned}`);
    } catch (err) {
      if (isApiError(err, 'OTP_COOLDOWN')) {
        // An OTP was sent less than a minute ago and is still valid: go and enter it.
        onSuccess(`+91${cleaned}`);
      } else if (isApiError(err, 'RATE_LIMITED')) {
        setError('Too many OTP requests. Please wait an hour before trying again.');
      } else if (isApiError(err, 'ACCOUNT_SUSPENDED')) {
        setError('This account has been suspended. Contact support if you believe this is an error.');
      } else {
        setError(getCodeSendError(err) ?? getApiErrorMessage(err));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    // Allow only digits; strip all non-numeric characters as typed
    const raw = e.target.value.replace(/\D/g, '').slice(0, 10);
    setPhone(raw);
    if (error) setError('');
  };

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">

      {/* Phone input */}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="phone" className="text-sm font-medium text-ink-400">
          Mobile number
        </label>
        <div className="flex rounded-xl overflow-hidden border border-line/10 bg-surface focus-within:border-accent-500/60 focus-within:ring-1 focus-within:ring-accent-500/30 transition-all">
          {/* +91 prefix */}
          <div className="flex items-center gap-1.5 px-3 border-r border-line/10 bg-overlay/[0.03]">
            <span className="text-base" aria-hidden="true">🇮🇳</span>
            <span className="text-sm text-ink-400 font-mono">+91</span>
          </div>
          <input
            ref={inputRef}
            id="phone"
            name="phone"
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            value={phone}
            onChange={handleChange}
            placeholder="98765 43210"
            aria-label="Indian mobile number (without +91)"
            aria-describedby={error ? 'phone-error' : undefined}
            aria-invalid={!!error}
            className={[
              'flex-1 bg-transparent px-4 py-3.5 text-base text-ink-100',
              'placeholder:text-ink-600 outline-none font-mono tracking-widest',
            ].join(' ')}
          />
        </div>
        {error && (
          <p id="phone-error" className="text-xs text-danger-400 leading-snug" role="alert" aria-live="assertive">
            {error}
          </p>
        )}
      </div>

      <PrimaryButton loading={loading} disabled={phone.replace(/\D/g, '').length < 10}>
        Send OTP
      </PrimaryButton>

      {demoNote ?? (
        <p className="text-xs text-center text-ink-600 leading-relaxed">
          A 6-digit code will be sent to this number via SMS.
          Standard messaging rates may apply.
        </p>
      )}
    </form>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4b — EMAIL STEP
// ─────────────────────────────────────────────────────────────────────────────

function EmailStep({ onSuccess }: { onSuccess: (email: string) => void }) {
  const [email,   setEmail]   = useState('');
  const [error,   setError]   = useState('');
  const [loading, setLoading] = useState(false);
  const inputRef              = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    const cleaned = email.trim().toLowerCase();
    if (cleaned.length > EMAIL_MAX || !EMAIL_REGEX.test(cleaned)) {
      setError('Enter a valid email address, e.g. name@gmail.com.');
      return;
    }

    setLoading(true);
    try {
      await apiPost<RequestOtpResponse>(CHANNEL.email.request, CHANNEL.email.body(cleaned));
      onSuccess(cleaned);
    } catch (err) {
      if (isApiError(err, 'OTP_COOLDOWN')) {
        // A code was sent less than a minute ago and is still valid: go and enter it.
        onSuccess(cleaned);
      } else if (isApiError(err, 'RATE_LIMITED')) {
        setError('Too many codes requested. Please wait an hour before trying again.');
      } else if (isApiError(err, 'VALIDATION_ERROR')) {
        setError(getApiFieldErrors(err).email ?? 'Enter a valid email address.');
      } else {
        setError(getCodeSendError(err) ?? getApiErrorMessage(err));
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="email" className="text-sm font-medium text-ink-400">
          Email address
        </label>
        <input
          ref={inputRef}
          id="email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={EMAIL_MAX}
          value={email}
          onChange={(e) => { setEmail(e.target.value); if (error) setError(''); }}
          placeholder="name@gmail.com"
          aria-describedby={error ? 'email-error' : undefined}
          aria-invalid={!!error}
          className={[
            'rounded-xl border border-line/10 bg-surface px-4 py-3.5 text-base text-ink-100',
            'placeholder:text-ink-600 outline-none transition-all',
            'focus:border-accent-500/60 focus:ring-1 focus:ring-accent-500/30',
          ].join(' ')}
        />
        {error && (
          <p id="email-error" className="text-xs text-danger-400 leading-snug" role="alert" aria-live="assertive">
            {error}
          </p>
        )}
      </div>

      <PrimaryButton loading={loading} disabled={!email.includes('@')}>
        Send code
      </PrimaryButton>

      <p className="text-xs text-center text-ink-600 leading-relaxed">
        A 6-digit code will be sent to this address. Check your spam folder if it
        doesn&apos;t arrive within a minute.
      </p>
    </form>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — OTP STEP
// ─────────────────────────────────────────────────────────────────────────────

interface OtpStepProps {
  target:      OtpTarget;
  /** Phone login in demo mode: shown instead of "check the SMS". */
  demoNote:    React.ReactNode;
  onSuccess:   (user: AuthUser, isNewUser: boolean) => void;
  onChangeTarget: () => void;
}

function OtpStep({ target, demoNote, onSuccess, onChangeTarget }: OtpStepProps) {
  const ch = CHANNEL[target.channel];
  const [digits,    setDigits]    = useState<string[]>(Array(OTP_LENGTH).fill(''));
  const [error,     setError]     = useState('');
  const [loading,   setLoading]   = useState(false);
  const [cooldown,  setCooldown]  = useState(RESEND_COOLDOWN_S);
  const [resending, setResending] = useState(false);
  const inputRefs = useRef<Array<HTMLInputElement | null>>(Array(OTP_LENGTH).fill(null));
  const autoSubmitRef = useRef(false);

  // Focus first box on mount
  useEffect(() => {
    inputRefs.current[0]?.focus();
  }, []);

  // Countdown timer
  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(id);
  }, [cooldown]);

  // Auto-submit when all boxes are filled
  useEffect(() => {
    const full = digits.every((d) => d !== '') && digits.length === OTP_LENGTH;
    if (full && !autoSubmitRef.current && !loading) {
      autoSubmitRef.current = true;
      submitOtp(digits.join(''));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [digits]);

  const submitOtp = async (otp: string) => {
    setError('');
    setLoading(true);
    try {
      const result = await apiPost<VerifyOtpResponse>(ch.verify, {
        ...ch.body(target.value),
        otp,
      });
      onSuccess(result.user, result.isNewUser);
    } catch (err) {
      autoSubmitRef.current = false;
      setDigits(Array(OTP_LENGTH).fill(''));
      inputRefs.current[0]?.focus();

      if (isApiError(err, 'OTP_EXPIRED')) {
        setError('This OTP has expired. Request a new one below.');
      } else if (isApiError(err, 'INVALID_OTP')) {
        setError(demoNote ? 'Incorrect code. Use the demo code shown below.' : `Incorrect code. Check the ${ch.where} and try again.`);
      } else if (isApiError(err, 'TOO_MANY_ATTEMPTS')) {
        setError(`Too many incorrect attempts. This ${ch.lockedAs} is locked for 15 minutes.`);
      } else {
        setError(getCodeSendError(err) ?? getApiErrorMessage(err));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = useCallback((index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      if (digits[index] !== '') {
        // Clear current box
        setDigits((prev) => {
          const next = [...prev];
          next[index] = '';
          return next;
        });
      } else if (index > 0) {
        // Move focus to previous box and clear it
        inputRefs.current[index - 1]?.focus();
        setDigits((prev) => {
          const next = [...prev];
          next[index - 1] = '';
          return next;
        });
      }
      autoSubmitRef.current = false;
    }

    if (e.key === 'ArrowLeft' && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
    if (e.key === 'ArrowRight' && index < OTP_LENGTH - 1) {
      inputRefs.current[index + 1]?.focus();
    }
  }, [digits]);

  const handleChange = useCallback((index: number, e: ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value.replace(/\D/g, '');
    if (!val) return;

    // Accept only the last digit typed (in case a digit was already present)
    const digit = val.slice(-1);
    setDigits((prev) => {
      const next = [...prev];
      next[index] = digit;
      return next;
    });
    setError('');

    // Advance focus
    if (index < OTP_LENGTH - 1) {
      inputRefs.current[index + 1]?.focus();
    }
  }, []);

  const handlePaste = useCallback((e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, OTP_LENGTH);
    if (!pasted) return;

    const next = Array(OTP_LENGTH).fill('');
    pasted.split('').forEach((ch, i) => { next[i] = ch; });
    setDigits(next);
    setError('');

    // Focus the box after the last pasted digit
    const focusIdx = Math.min(pasted.length, OTP_LENGTH - 1);
    inputRefs.current[focusIdx]?.focus();
  }, []);

  const handleResend = async () => {
    if (cooldown > 0 || resending) return;
    setResending(true);
    setError('');
    setDigits(Array(OTP_LENGTH).fill(''));
    autoSubmitRef.current = false;
    try {
      await apiPost<RequestOtpResponse>(ch.request, ch.body(target.value));
      setCooldown(RESEND_COOLDOWN_S);
      inputRefs.current[0]?.focus();
    } catch (err) {
      if (isApiError(err, 'RATE_LIMITED')) {
        setError('Too many codes requested. Please wait an hour before trying again.');
      } else {
        setError(getCodeSendError(err) ?? getApiErrorMessage(err));
      }
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">

      {/* OTP boxes */}
      <div className="flex flex-col gap-3">
        <div
          className="flex gap-2 justify-center"
          role="group"
          aria-label="Enter the 6-digit OTP"
        >
          {digits.map((digit, i) => (
            <input
              key={i}
              ref={(el) => { inputRefs.current[i] = el; }}
              type="text"
              inputMode="numeric"
              pattern="\d*"
              maxLength={2}      /* maxLength 2 so typing a new digit when box is filled */
              value={digit}      /* replaces rather than appends                         */
              autoComplete={i === 0 ? 'one-time-code' : 'off'}
              aria-label={`OTP digit ${i + 1} of ${OTP_LENGTH}`}
              onChange={(e) => handleChange(i, e)}
              onKeyDown={(e) => handleKeyDown(i, e)}
              onPaste={handlePaste}
              onFocus={(e) => e.target.select()}
              disabled={loading}
              className={[
                'w-11 h-14 rounded-xl text-center text-xl font-mono font-semibold',
                'bg-surface border transition-all duration-150 outline-none',
                'focus:border-accent-500 focus:ring-1 focus:ring-accent-500/30',
                digit
                  ? 'border-accent-500/60 text-accent-300'
                  : 'border-line/10 text-ink-300',
                loading ? 'opacity-50 cursor-not-allowed' : '',
              ].join(' ')}
            />
          ))}
        </div>

        {error && (
          <p className="text-xs text-center text-danger-400 leading-snug" role="alert" aria-live="assertive">
            {error}
          </p>
        )}
      </div>

      {demoNote}

      {/* Loading indicator while verifying */}
      {loading && (
        <div className="flex items-center justify-center gap-2 py-1">
          <svg className="w-4 h-4 animate-spin text-accent-400" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3"
              strokeDasharray="31.4" strokeDashoffset="10" strokeLinecap="round"/>
          </svg>
          <span className="text-sm text-ink-500">Verifying…</span>
        </div>
      )}

      {/* Manual submit (in case auto-submit didn't trigger) */}
      {!loading && digits.every((d) => d !== '') && (
        <PrimaryButton
          type="button"
          onClick={() => submitOtp(digits.join(''))}
          loading={loading}
        >
          Verify OTP
        </PrimaryButton>
      )}

      {/* Resend + change phone row */}
      <div className="flex items-center justify-between text-sm">
        <button
          type="button"
          onClick={onChangeTarget}
          className="text-ink-500 hover:text-ink-300 transition-colors"
        >
          {ch.change}
        </button>

        <button
          type="button"
          onClick={handleResend}
          disabled={cooldown > 0 || resending}
          aria-label={cooldown > 0 ? `Resend OTP in ${cooldown} seconds` : 'Resend OTP'}
          className={[
            'font-medium transition-colors',
            cooldown > 0 || resending
              ? 'text-ink-600 cursor-not-allowed'
              : 'text-accent-400 hover:text-accent-300',
          ].join(' ')}
        >
          {resending
            ? 'Sending…'
            : cooldown > 0
            ? `Resend in ${cooldown}s`
            : 'Resend OTP'}
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — GOOGLE OAUTH BUTTON
// ─────────────────────────────────────────────────────────────────────────────

interface GoogleButtonProps {
  onSuccess: (user: AuthUser) => void;
  onError:   (message: string) => void;
}

function GoogleButton({ onSuccess, onError }: GoogleButtonProps) {
  const [loading, setLoading] = useState(false);

  const handleGoogleSignIn = async () => {
    // Google Sign-In using the Identity Services SDK.
    // The SDK must be loaded in app/layout.tsx:
    //   <Script src="https://accounts.google.com/gsi/client" />
    if (typeof window === 'undefined' || !(window as unknown as { google?: { accounts?: { id?: { initialize: (config: unknown) => void; prompt: () => void } } } }).google?.accounts?.id) {
      // Only reachable when a client id is configured (the button is hidden otherwise).
      onError('Google Sign-In could not load. Please sign in with a code instead.');
      return;
    }

    const googleAccounts = (window as unknown as {
      google: {
        accounts: {
          id: {
            initialize: (config: unknown) => void;
            prompt: () => void;
          }
        }
      }
    }).google.accounts.id;

    setLoading(true);

    googleAccounts.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback:  async (response: { credential?: string }) => {
        if (!response.credential) {
          setLoading(false);
          onError('Google Sign-In was cancelled.');
          return;
        }
        try {
          const result = await apiPost<VerifyOtpResponse>('/auth/google', {
            idToken: response.credential,
          });
          onSuccess(result.user);
        } catch (err) {
          if (isApiError(err, 'GOOGLE_NOT_LINKED')) {
            onError(
              'No SafePune account is linked to this Google address. ' +
              'Please sign in with your phone number first, then link Google from your profile settings.'
            );
          } else {
            onError(getApiErrorMessage(err));
          }
        } finally {
          setLoading(false);
        }
      },
    });

    googleAccounts.prompt();
  };

  return (
    <button
      type="button"
      onClick={handleGoogleSignIn}
      disabled={loading}
      className={[
        'w-full h-12 rounded-xl font-medium text-sm',
        'flex items-center justify-center gap-3',
        'bg-overlay/[0.04] border border-line/10 text-ink-300',
        'hover:bg-overlay/[0.07] hover:border-line/20 transition-all duration-200',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
        loading ? 'opacity-50 cursor-not-allowed' : 'active:scale-[0.98]',
      ].join(' ')}
      aria-label="Sign in with Google"
    >
      {loading ? (
        <svg className="w-4 h-4 animate-spin text-ink-500" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3"
            strokeDasharray="31.4" strokeDashoffset="10" strokeLinecap="round"/>
        </svg>
      ) : (
        /* Google G logo (official colours) */
        <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
          <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
          <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
          <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
          <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
        </svg>
      )}
      Continue with Google
    </button>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — PAGE
// ─────────────────────────────────────────────────────────────────────────────

function LoginPageContent() {
  const router       = useRouter();
  const searchParams = useSearchParams();
  const setSession   = useAuthStore((s) => s.setSession);
  const isAuth       = useAuthStore((s) => s.isAuthenticated);

  const [step,         setStep]         = useState<Step>('phone');
  const [channel,      setChannel]      = useState<Channel>('phone');
  const [target,       setTarget]       = useState<OtpTarget>({ channel: 'phone', value: '' });
  const [globalError,  setGlobalError]  = useState('');
  const [options,      setOptions]      = useState<LoginOptionsResponse | null>(null);

  // Demo mode is decided by the API. If this request fails the page simply
  // shows no demo note; signing in works the same.
  useEffect(() => {
    let active = true;
    apiGet<LoginOptionsResponse>('/auth/login-options')
      .then((o) => { if (active) setOptions(o); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  const demoNote = options?.demoOtp && options.demoPhones.length > 0
    ? <DemoNote code={options.demoOtp} phones={options.demoPhones} />
    : null;
  const demoTarget = demoNote !== null && target.channel === 'phone';

  // If already authenticated, skip login
  useEffect(() => {
    if (isAuth) {
      router.replace(safeReturnTo(searchParams.get('returnTo')));
    }
  }, [isAuth, router, searchParams]);

  const handleCodeSent = (sentTo: OtpTarget) => {
    setTarget(sentTo);
    setGlobalError('');
    setStep('otp');
  };

  const handleOtpSuccess = (user: AuthUser, isNewUser: boolean) => {
    setSession(user);
    // There is no /onboarding page yet (docs/api-contract.md D7): new and
    // returning users both go to their intended destination.
    if (isNewUser) console.info('[login] new account created');
    router.replace(safeReturnTo(searchParams.get('returnTo')));
  };

  const handleGoogleSuccess = (user: AuthUser) => {
    setSession(user);
    router.replace(safeReturnTo(searchParams.get('returnTo')));
  };

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div className="min-h-screen bg-canvas flex flex-col">

      {/* Background grid */}
      <div
        className="fixed inset-0 pointer-events-none"
        aria-hidden="true"
        style={{
          backgroundImage: `
            linear-gradient(${withAlpha(cssColor('grid-line'), 0.025)} 1px, transparent 1px),
            linear-gradient(90deg, ${withAlpha(cssColor('grid-line'), 0.025)} 1px, transparent 1px)
          `,
          backgroundSize: '40px 40px',
        }}
      />

      {/* Violet glow at top */}
      <div
        className="fixed top-0 left-1/2 -translate-x-1/2 w-96 h-64 pointer-events-none"
        aria-hidden="true"
        style={{
          background: `radial-gradient(ellipse at top, ${withAlpha(cssColor('brand'), 0.12)} 0%, transparent 70%)`,
        }}
      />

      {/* Main card — centred on desktop, fills screen on mobile */}
      <main className="relative flex-1 flex flex-col items-center justify-center px-5 py-10">
        <div className="w-full max-w-sm flex flex-col gap-8">

          {/* ── Logo + heading ─────────────────────────────────────────── */}
          <header className="flex flex-col items-center gap-4">
            <Link
              href="/"
              className="flex items-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 rounded-lg"
              aria-label="SafePune home"
            >
              <div className="w-10 h-10 rounded-2xl bg-accent-600 flex items-center justify-center shadow-lg shadow-accent-500/30">
                <svg
                  viewBox="0 0 24 24" fill="none" stroke="white"
                  strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                  className="w-5 h-5"
                  aria-hidden="true"
                >
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                </svg>
              </div>
              <span className="text-xl font-bold font-display tracking-tight text-ink">
                Safe<span className="text-accent-400">Pune</span>
              </span>
            </Link>

            {/* Step heading — updated via aria-live so screen readers announce changes */}
            <div aria-live="polite" aria-atomic="true" className="text-center">
              <h1 className="text-2xl font-bold tracking-tight text-ink">
                {step === 'phone' ? 'Welcome back' : 'Enter your OTP'}
              </h1>
              <p className="mt-1.5 text-sm text-ink-500 leading-relaxed">
                {step === 'phone'
                  ? (channel === 'phone' ? 'Sign in with your Indian mobile number' : 'Sign in with your email address')
                  : (
                    <>
                      {demoTarget ? 'Enter the demo code for' : 'We sent a 6-digit code to'}{' '}
                      <span className="text-ink-300 font-mono break-all">{target.value}</span>
                    </>
                  )}
              </p>
            </div>
          </header>

          {/* ── Global error ───────────────────────────────────────────── */}
          {globalError && <ErrorBanner message={globalError} />}

          {/* ── Step content ───────────────────────────────────────────── */}
          <section
            aria-label={step === 'phone' ? (channel === 'phone' ? 'Phone number entry' : 'Email entry') : 'OTP verification'}
            className="flex flex-col gap-5"
          >
            {step === 'phone' ? (
              <>
                {/* Phone / Email tabs */}
                <div role="tablist" aria-label="Sign in with" className="grid grid-cols-2 gap-1 rounded-xl bg-overlay/[0.04] p-1">
                  {(['phone', 'email'] as const).map((c) => (
                    <button
                      key={c}
                      type="button"
                      role="tab"
                      id={`tab-${c}`}
                      aria-selected={channel === c}
                      aria-controls="login-panel"
                      onClick={() => { setChannel(c); setGlobalError(''); }}
                      className={[
                        'h-9 rounded-lg text-sm font-medium transition-colors',
                        'focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500',
                        channel === c ? 'bg-accent-600 text-on-accent' : 'text-ink-400 hover:text-ink-200',
                      ].join(' ')}
                    >
                      {c === 'phone' ? 'Phone' : 'Email'}
                    </button>
                  ))}
                </div>

                <div role="tabpanel" id="login-panel" aria-labelledby={`tab-${channel}`}>
                  {channel === 'phone'
                    ? <PhoneStep demoNote={demoNote} onSuccess={(value) => handleCodeSent({ channel: 'phone', value })} />
                    : <EmailStep onSuccess={(value) => handleCodeSent({ channel: 'email', value })} />}
                </div>

                {GOOGLE_CLIENT_ID && (
                  <>
                    {/* Divider */}
                    <div className="flex items-center gap-3" aria-hidden="true">
                      <div className="flex-1 h-px bg-overlay/[0.06]" />
                      <span className="text-xs text-ink-600 font-medium">or</span>
                      <div className="flex-1 h-px bg-overlay/[0.06]" />
                    </div>

                    {/* Google */}
                    <GoogleButton
                      onSuccess={handleGoogleSuccess}
                      onError={setGlobalError}
                    />
                  </>
                )}
              </>
            ) : (
              <OtpStep
                target={target}
                demoNote={demoTarget ? demoNote : null}
                onSuccess={handleOtpSuccess}
                onChangeTarget={() => {
                  setChannel(target.channel);
                  setStep('phone');
                  setGlobalError('');
                }}
              />
            )}
          </section>

          {/* ── Progress dots ──────────────────────────────────────────── */}
          <div
            className="flex items-center justify-center gap-2"
            role="progressbar"
            aria-valuenow={step === 'phone' ? 1 : 2}
            aria-valuemin={1}
            aria-valuemax={2}
            aria-label={`Step ${step === 'phone' ? 1 : 2} of 2`}
          >
            <div className={`h-1 rounded-full transition-all duration-300 ${step === 'phone' ? 'w-6 bg-accent-500' : 'w-2 bg-dot'}`} />
            <div className={`h-1 rounded-full transition-all duration-300 ${step === 'otp'   ? 'w-6 bg-accent-500' : 'w-2 bg-dot'}`} />
          </div>

          {/* ── Footer links ───────────────────────────────────────────── */}
          <footer className="text-center">
            <p className="text-xs text-ink-600 leading-relaxed">
              By continuing you agree to our{' '}
              <Link href="/terms" className="text-ink-500 hover:text-ink-300 underline underline-offset-2 transition-colors">
                Terms
              </Link>
              . Your details are used only to run SafePune. If you raise an SOS, your location is shared
              with your emergency contacts. See our{' '}
              <Link href="/privacy" className="text-ink-500 hover:text-ink-300 underline underline-offset-2 transition-colors">
                Privacy page
              </Link>
              .
            </p>
          </footer>

        </div>
      </main>
    </div>
  );
}

// useSearchParams() in LoginPageContent requires a Suspense boundary for static prerendering (Next.js 14).
export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginPageContent />
    </Suspense>
  );
}
