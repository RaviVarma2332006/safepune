/**
 * SafePune — Spinner
 * ====================
 * FILE: apps/web/components/ui/Spinner.tsx
 *
 * A lightweight SVG loading spinner used throughout SafePune for button
 * loading states, Suspense fallbacks, async data fetches, and full-page
 * loading screens.
 *
 * DESIGN:
 *   A single rotating arc (not a full dashed circle) — quieter and more
 *   modern than the classic "pizza slice" spinner. Uses `currentColor` so
 *   it inherits text colour from its parent by default, making it trivial
 *   to drop into a button (`text-white`) or a muted context (`text-gray-500`)
 *   without extra props. An explicit `color` prop is available to override.
 *
 * SIZES:
 *   xs  — 12px  (inline with small text, badges)
 *   sm  — 16px  (default — button loading states)
 *   md  — 24px  (card / section loading states)
 *   lg  — 40px  (page-level loading states)
 *   xl  — 56px  (full-screen loading splash)
 *   Custom numeric size also accepted via the `size` prop.
 *
 * VARIANTS:
 *   'arc'    — Single rotating arc (default — matches all prior usages
 *              in auth.controller, dashboard, sos pages, etc.)
 *   'dots'   — Three pulsing dots, used for "typing" / "thinking" contexts
 *   'ring'   — Full ring with a brighter rotating highlight segment —
 *              heavier visual weight, used for full-page splash screens
 *
 * ACCESSIBILITY:
 *   - role="status" with aria-live="polite" so screen readers announce
 *     loading state changes without interrupting other content
 *   - A visually-hidden label via aria-label (default: "Loading")
 *   - Respects prefers-reduced-motion by falling back to a static
 *     (non-rotating) icon with a subtle opacity pulse instead
 *
 * USAGE:
 *   import Spinner, { SpinnerOverlay, ButtonSpinner } from '@/components/ui/Spinner';
 *
 *   // Inline, inherits colour from parent
 *   <Spinner />
 *
 *   // Explicit size + colour
 *   <Spinner size="lg" color="#9B8FFF" />
 *
 *   // Inside a button (auto-sized, auto-spaced)
 *   <button disabled={loading}>
 *     {loading && <ButtonSpinner />}
 *     Submit
 *   </button>
 *
 *   // Full-page overlay
 *   {isLoading && <SpinnerOverlay label="Loading your safety map…" />}
 *
 *   // Dots variant for chat-like loading
 *   <Spinner variant="dots" size="sm" />
 */

'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { cn } from '@/lib/utils';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type SpinnerSize    = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | number;
export type SpinnerVariant = 'arc' | 'dots' | 'ring';

interface SpinnerProps {
  /** Visual size. Default: 'sm'. Accepts a preset name or a numeric pixel value. */
  size?:       SpinnerSize;
  /** Spinner style. Default: 'arc'. */
  variant?:    SpinnerVariant;
  /**
   * Explicit colour override. Default: 'currentColor' (inherits from
   * the parent element's text colour).
   */
  color?:      string;
  /** Stroke width for 'arc' and 'ring' variants, in pixels. Auto-scales with size if omitted. */
  strokeWidth?: number;
  /** Accessible label announced to screen readers. Default: 'Loading'. */
  label?:      string;
  /** Additional classes on the wrapper element. */
  className?:  string;
  /** Animation speed in milliseconds for one full rotation. Default: 800. */
  speedMs?:    number;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — SIZE PRESETS
// ─────────────────────────────────────────────────────────────────────────────

const SIZE_PRESETS: Record<Exclude<SpinnerSize, number>, number> = {
  xs: 12,
  sm: 16,
  md: 24,
  lg: 40,
  xl: 56,
};

function resolveSize(size: SpinnerSize): number {
  return typeof size === 'number' ? size : SIZE_PRESETS[size];
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — REDUCED MOTION HOOK
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Returns true if the user has requested reduced motion at the OS level.
 * Re-evaluates if the preference changes while the component is mounted
 * (e.g. user toggles the setting in a different window).
 */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);

    const handler = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  return reduced;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — ARC VARIANT
// ─────────────────────────────────────────────────────────────────────────────

function ArcSpinner({
  px,
  sw,
  color,
  speedMs,
  reduced,
}: {
  px:      number;
  sw:      number;
  color:   string;
  speedMs: number;
  reduced: boolean;
}) {
  const r    = (px - sw) / 2;
  const cx   = px / 2;
  const circ = 2 * Math.PI * r;
  // The visible arc covers ~30% of the circle — the rest is transparent,
  // giving the classic "loading arc" look rather than a full ring.
  const arcLength = circ * 0.28;
  const gapLength = circ - arcLength;

  const style: CSSProperties = reduced
    ? { opacity: 0.6 }
    : { animation: `safepune-spin ${speedMs}ms linear infinite` };

  return (
    <svg
      width={px}
      height={px}
      viewBox={`0 0 ${px} ${px}`}
      fill="none"
      style={style}
      aria-hidden="true"
    >
      <circle
        cx={cx} cy={cx} r={r}
        stroke={color}
        strokeWidth={sw}
        strokeLinecap="round"
        strokeDasharray={`${arcLength} ${gapLength}`}
        opacity={0.95}
      />
    </svg>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — RING VARIANT (track + rotating highlight segment)
// ─────────────────────────────────────────────────────────────────────────────

function RingSpinner({
  px,
  sw,
  color,
  speedMs,
  reduced,
}: {
  px:      number;
  sw:      number;
  color:   string;
  speedMs: number;
  reduced: boolean;
}) {
  const r    = (px - sw) / 2;
  const cx   = px / 2;
  const circ = 2 * Math.PI * r;
  const arcLength = circ * 0.2;
  const gapLength = circ - arcLength;

  const rotateStyle: CSSProperties = reduced
    ? { opacity: 0.8 }
    : { animation: `safepune-spin ${speedMs}ms linear infinite` };

  return (
    <svg
      width={px}
      height={px}
      viewBox={`0 0 ${px} ${px}`}
      fill="none"
      aria-hidden="true"
    >
      {/* Static dim track — full circle at low opacity */}
      <circle
        cx={cx} cy={cx} r={r}
        stroke={color}
        strokeWidth={sw}
        opacity={0.15}
      />
      {/* Rotating bright segment */}
      <circle
        cx={cx} cy={cx} r={r}
        stroke={color}
        strokeWidth={sw}
        strokeLinecap="round"
        strokeDasharray={`${arcLength} ${gapLength}`}
        style={rotateStyle}
      />
    </svg>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — DOTS VARIANT
// ─────────────────────────────────────────────────────────────────────────────

function DotsSpinner({
  px,
  color,
  reduced,
}: {
  px:      number;
  color:   string;
  reduced: boolean;
}) {
  const dotSize = Math.max(2, Math.round(px / 5));
  const gap     = Math.max(1, Math.round(px / 8));

  return (
    <div
      className="inline-flex items-center"
      style={{ gap, height: px }}
      aria-hidden="true"
    >
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className={cn('rounded-full', reduced ? undefined : 'safepune-dot-bounce')}
          style={{
            width:           dotSize,
            height:          dotSize,
            backgroundColor: color,
            opacity:         reduced ? 0.5 : undefined,
            animationDelay:  reduced ? undefined : `${i * 0.15}s`,
          }}
        />
      ))}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — KEYFRAMES (injected once)
// ─────────────────────────────────────────────────────────────────────────────

let keyframesInjected = false;

function injectKeyframes() {
  if (keyframesInjected || typeof document === 'undefined') return;
  keyframesInjected = true;

  const style = document.createElement('style');
  style.dataset.safepuneSpinner = 'true';
  style.textContent = `
    @keyframes safepune-spin {
      from { transform: rotate(0deg); }
      to   { transform: rotate(360deg); }
    }
    @keyframes safepune-dot-bounce {
      0%, 80%, 100% { transform: scale(0.6); opacity: 0.4; }
      40%           { transform: scale(1);   opacity: 1;   }
    }
    .safepune-dot-bounce {
      animation: safepune-dot-bounce 1.1s ease-in-out infinite;
    }
  `;
  document.head.appendChild(style);
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — MAIN COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function Spinner({
  size        = 'sm',
  variant     = 'arc',
  color       = 'currentColor',
  strokeWidth,
  label       = 'Loading',
  className,
  speedMs     = 800,
}: SpinnerProps) {
  const px      = resolveSize(size);
  const sw      = strokeWidth ?? Math.max(1.5, Math.round(px * 0.13));
  const reduced = useReducedMotion();

  useEffect(() => { injectKeyframes(); }, []);

  return (
    <span
      role="status"
      aria-live="polite"
      aria-label={label}
      className={cn('inline-flex items-center justify-center flex-shrink-0', className)}
      style={{ width: variant === 'dots' ? undefined : px, height: px }}
    >
      {variant === 'arc' && (
        <ArcSpinner px={px} sw={sw} color={color} speedMs={speedMs} reduced={reduced} />
      )}
      {variant === 'ring' && (
        <RingSpinner px={px} sw={sw} color={color} speedMs={speedMs} reduced={reduced} />
      )}
      {variant === 'dots' && (
        <DotsSpinner px={px} color={color} reduced={reduced} />
      )}

      {/* Visually hidden text for screen readers that don't honour aria-label on role=status well */}
      <span className="sr-only">{label}…</span>
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — BUTTON SPINNER (pre-sized, pre-spaced for inline button use)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A Spinner pre-configured for the common "inside a button" pattern —
 * 14px arc with a right margin, inheriting the button's text colour.
 * Matches the spinner markup that was previously duplicated inline across
 * PrimaryButton, OtpStep, HoldButton, ModalButton, and the dashboard's
 * search/submit buttons.
 *
 * @example
 * <button disabled={loading} className="flex items-center justify-center gap-2">
 *   {loading && <ButtonSpinner />}
 *   {loading ? 'Submitting…' : 'Submit'}
 * </button>
 */
export function ButtonSpinner({
  size  = 14,
  color = 'currentColor',
  className,
}: {
  size?:      number;
  color?:     string;
  className?: string;
}) {
  return (
    <Spinner
      size={size}
      color={color}
      label="Loading"
      className={cn('opacity-90', className)}
    />
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 10 — FULL-SCREEN OVERLAY
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A full-screen (or full-container, if `fixed={false}`) loading overlay
 * with a centred spinner and optional label. Matches the visual language
 * of AuthLoadingSkeleton in (auth)/layout.tsx but as a lighter-weight,
 * reusable component for any async operation that should block interaction.
 *
 * @example
 * // Blocks the whole viewport
 * {isSubmittingSos && <SpinnerOverlay label="Sending emergency alert…" />}
 *
 * // Blocks only its relative-positioned parent container
 * <div className="relative h-64">
 *   {isLoading && <SpinnerOverlay fixed={false} />}
 *   <MapContent />
 * </div>
 */
export function SpinnerOverlay({
  label,
  fixed      = true,
  size       = 'lg',
  variant    = 'ring',
  color      = '#9B8FFF',
  transparent = false,
  className,
}: {
  label?:       string;
  /** If true, covers the full viewport. If false, covers the relative parent. Default: true. */
  fixed?:       boolean;
  size?:        SpinnerSize;
  variant?:     SpinnerVariant;
  color?:       string;
  /** Use a lighter backdrop suitable for overlaying on top of existing content. */
  transparent?: boolean;
  className?:   string;
}) {
  return (
    <div
      className={cn(
        fixed ? 'fixed inset-0' : 'absolute inset-0',
        'z-50 flex flex-col items-center justify-center gap-4',
        transparent
          ? 'bg-[#0E1117]/70 backdrop-blur-sm'
          : 'bg-[#0E1117]',
        className,
      )}
    >
      <Spinner size={size} variant={variant} color={color} label={label ?? 'Loading'} />
      {label && (
        <p className="text-xs text-gray-500 font-mono tracking-wide text-center px-6">
          {label}
        </p>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 11 — INLINE SECTION LOADER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A compact horizontal loading row for use inside cards, list sections,
 * and React Query loading states where a full overlay would be excessive.
 *
 * @example
 * {isFetching && <SectionLoader label="Updating safety score…" />}
 */
export function SectionLoader({
  label      = 'Loading…',
  size       = 'sm',
  className,
}: {
  label?:     string;
  size?:      SpinnerSize;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-center gap-2 py-4',
        className,
      )}
    >
      <Spinner size={size} color="#9B8FFF" label={label} />
      <span className="text-sm text-gray-500">{label}</span>
    </div>
  );
}