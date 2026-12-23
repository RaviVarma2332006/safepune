/**
 * SafePune — ScoreRing
 * ======================
 * FILE: apps/web/components/ui/ScoreRing.tsx
 *
 * Animated SVG ring that displays a 0–100 safety score. The ring fills
 * clockwise from the 12 o'clock position, coloured by safety category.
 *
 * This is the STANDALONE, REUSABLE version — extracted from the inline
 * implementations previously scattered across:
 *   - app/(auth)/dashboard/page.tsx  (BottomSheet hero)
 *   - app/(auth)/location/[id]/page.tsx  (Detail page hero)
 *   - app/page.tsx  (Home page hero widget)
 *
 * All three should import from here to keep the visual consistent.
 *
 * ANIMATION MODES:
 *
 *   'mount'    — Ring fills from 0 to the target score when the component
 *                first mounts. Suitable for detail pages and modals where
 *                the score is the hero element. The number also counts up.
 *
 *   'update'   — Ring transitions smoothly between the old score and the new
 *                score when the `score` prop changes. Both the ring arc and
 *                the displayed number animate. Suitable for live dashboards.
 *
 *   'none'     — No animation. Ring renders at the final value immediately.
 *                Suitable for lists, search results, and reduced-motion users.
 *
 * GLOW:
 *   An optional radial glow behind the ring that matches the score colour.
 *   Adds visual depth on dark backgrounds. Disabled by default because it
 *   is too heavy for dense list contexts; enable for hero placements.
 *
 * PULSE RING:
 *   An optional outer pulse ring that animates like a radar ping.
 *   Used on the SOS page to indicate live tracking.
 *
 * SIZES:
 *   Numeric prop in pixels. Common presets are exported as constants
 *   (SCORE_RING_SIZE) for consistency across usages.
 *
 * ACCESSIBILITY:
 *   - role="img" with aria-label describing the score and category
 *   - The score number inside the ring is aria-hidden (the img role
 *     covers it via aria-label)
 *   - Respects prefers-reduced-motion via the `animate` prop override
 *     and the global CSS rule in globals.css
 *
 * USAGE:
 *   import ScoreRing, { SCORE_RING_SIZE } from '@/components/ui/ScoreRing';
 *
 *   // Hero placement — mount animation + glow
 *   <ScoreRing score={84} size={SCORE_RING_SIZE.hero} animate="mount" glow />
 *
 *   // Bottom sheet — medium, update animation
 *   <ScoreRing score={score} size={SCORE_RING_SIZE.sheet} animate="update" />
 *
 *   // List row — small, no animation
 *   <ScoreRing score={74} size={SCORE_RING_SIZE.list} animate="none" />
 *
 *   // SOS live tracking — pulse ring
 *   <ScoreRing score={activeScore} size={SCORE_RING_SIZE.sheet} pulse />
 */

'use client';

import {
  useState,
  useEffect,
  useRef,
  useCallback,
  type CSSProperties,
} from 'react';
import { cn } from '@/lib/utils';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — SIZE PRESETS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Standard ScoreRing sizes used across SafePune.
 * Import these constants instead of hardcoding pixel values so all
 * ScoreRing usages stay visually consistent.
 */
export const SCORE_RING_SIZE = {
  /** 28px — ultra-compact, score number hidden, dot only */
  dot:    28,
  /** 40px — compact list row */
  tiny:   40,
  /** 56px — search result card */
  small:  56,
  /** 72px — bottom sheet peek state */
  list:   72,
  /** 96px — bottom sheet expanded / route card */
  sheet:  96,
  /** 120px — detail page secondary header */
  detail: 120,
  /** 160px — detail page hero (location/[id]) */
  hero:   160,
  /** 200px — home page cycling widget */
  home:   200,
} as const;

export type ScoreRingPreset = keyof typeof SCORE_RING_SIZE;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — DESIGN TOKENS
// ─────────────────────────────────────────────────────────────────────────────

/** SafePune safety tier colours */
const COLORS = {
  verySafe: '#7ECBA1',
  safe:     '#7ECBA1',
  moderate: '#F4A642',
  highRisk: '#E05C5C',
  empty:    'rgba(255,255,255,0.06)',
} as const;

/** Glow colours per tier (used by the radial glow layer) */
const GLOW_COLORS = {
  verySafe: 'rgba(126,203,161,0.20)',
  safe:     'rgba(126,203,161,0.20)',
  moderate: 'rgba(244,166,66,0.20)',
  highRisk: 'rgba(224,92,92,0.20)',
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function getScoreColor(score: number): string {
  if (score >= 61) return COLORS.safe;
  if (score >= 31) return COLORS.moderate;
  return COLORS.highRisk;
}

function getGlowColor(score: number): string {
  if (score >= 61) return GLOW_COLORS.safe;
  if (score >= 31) return GLOW_COLORS.moderate;
  return GLOW_COLORS.highRisk;
}

function getScoreCategory(score: number): string {
  if (score >= 81) return 'Very Safe';
  if (score >= 61) return 'Safe';
  if (score >= 31) return 'Moderate Risk';
  return 'High Risk';
}

/**
 * Returns true if the browser / OS has requested reduced motion.
 * Used to skip animations even if `animate` is not 'none'.
 */
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — ANIMATED NUMBER (count-up)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Animates a number from `from` to `to` over `durationMs` milliseconds
 * using a cubic-ease-out curve. Returns the current display value.
 */
function useAnimatedNumber(
  target:      number,
  durationMs:  number,
  animate:     boolean,
): number {
  const [displayed, setDisplayed] = useState(animate ? 0 : target);
  const rafRef     = useRef<number | null>(null);
  const startRef   = useRef<number | null>(null);
  const fromRef    = useRef(animate ? 0 : target);

  const tick = useCallback((timestamp: number) => {
    if (startRef.current === null) startRef.current = timestamp;

    const elapsed  = timestamp - startRef.current;
    const progress = Math.min(elapsed / durationMs, 1);
    // Cubic ease-out
    const eased    = 1 - Math.pow(1 - progress, 3);
    const current  = fromRef.current + (target - fromRef.current) * eased;

    setDisplayed(Math.round(current));

    if (progress < 1) {
      rafRef.current = requestAnimationFrame(tick);
    } else {
      fromRef.current = target;
    }
  }, [target, durationMs]);

  useEffect(() => {
    if (!animate || prefersReducedMotion()) {
      setDisplayed(target);
      fromRef.current = target;
      return;
    }

    startRef.current = null;

    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [target, animate, tick]);

  return displayed;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type AnimationMode = 'mount' | 'update' | 'none';

/** Which elements to show inside the ring */
export type RingContent =
  | 'score'       // Just the number (default)
  | 'score-label' // Number + category label below
  | 'label'       // Only the category label text
  | 'none';       // Empty — ring only, no inner content

interface ScoreRingProps {
  /** Safety score 0–100. */
  score:         number;
  /** Ring diameter in pixels. Default: 96. Use SCORE_RING_SIZE presets. */
  size?:         number;
  /** Ring stroke width in pixels. Default: auto-scales with size. */
  strokeWidth?:  number;
  /** Animation mode. Default: 'mount'. */
  animate?:      AnimationMode;
  /** Animation duration in ms. Default: 1300. */
  duration?:     number;
  /**
   * Delay before animation starts in ms. Default: 100.
   * Useful when the ScoreRing mounts inside an animated container —
   * adds a brief pause so the ring animation is visible after its
   * parent finishes entering.
   */
  delay?:        number;
  /** Show a radial glow behind the ring. Default: false. */
  glow?:         boolean;
  /** Show an outer pulse ring. Default: false. */
  pulse?:        boolean;
  /** What to render in the centre of the ring. Default: 'score'. */
  content?:      RingContent;
  /**
   * Show a "/ 100" suffix below the score number. Default: true
   * when content includes score and size >= 56.
   */
  showOutOf?:    boolean;
  /** Additional classes on the outer wrapper div. */
  className?:    string;
  /** Override the track (background ring) colour. */
  trackColor?:   string;
  /**
   * Callback fired once the mount animation completes.
   * Useful for sequencing follow-on animations.
   */
  onAnimated?:   () => void;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function ScoreRing({
  score,
  size         = SCORE_RING_SIZE.sheet,
  strokeWidth,
  animate      = 'mount',
  duration     = 1300,
  delay        = 100,
  glow         = false,
  pulse        = false,
  content      = 'score',
  showOutOf,
  className,
  trackColor,
  onAnimated,
}: ScoreRingProps) {

  // ── Derived geometry ───────────────────────────────────────────────────────
  const sw       = strokeWidth ?? Math.max(4, Math.round(size * 0.065));
  const r        = (size - sw * 2) / 2;
  const cx       = size / 2;
  const cy       = size / 2;
  const circ     = 2 * Math.PI * r;

  // ── Animation state ────────────────────────────────────────────────────────
  const shouldAnimate = animate !== 'none' && !prefersReducedMotion();

  // Whether we are still in the initial delay window
  const [delayDone, setDelayDone] = useState(delay === 0 || !shouldAnimate);

  useEffect(() => {
    if (delay === 0 || !shouldAnimate) return;
    const t = setTimeout(() => setDelayDone(true), delay);
    return () => clearTimeout(t);
  }, [delay, shouldAnimate]);

  // The displayed score (animated count-up)
  const displayedScore = useAnimatedNumber(
    score,
    duration,
    shouldAnimate && delayDone,
  );

  // The ring arc offset (CSS transition on stroke-dashoffset handles this)
  const [ringScore, setRingScore] = useState(
    shouldAnimate ? 0 : score,
  );

  useEffect(() => {
    if (!shouldAnimate) { setRingScore(score); return; }
    if (!delayDone) return;
    setRingScore(score);
  }, [score, shouldAnimate, delayDone]);

  // Notify parent when animation completes
  useEffect(() => {
    if (!shouldAnimate || !onAnimated) return;
    const t = setTimeout(onAnimated, delay + duration + 100);
    return () => clearTimeout(t);
  }, [shouldAnimate, delay, duration, onAnimated]);

  // ── Derived style values ───────────────────────────────────────────────────
  const color    = getScoreColor(displayedScore);
  const glowClr  = getGlowColor(displayedScore);
  const category = getScoreCategory(displayedScore);
  const offset   = circ - (ringScore / 100) * circ;
  const track    = trackColor ?? COLORS.empty;

  // Font sizes scale with the ring
  const scoreFontSize    = Math.round(size * 0.22);
  const labelFontSize    = Math.max(9, Math.round(size * 0.09));
  const outOfFontSize    = Math.max(8, Math.round(size * 0.08));
  const categoryFontSize = Math.max(9, Math.round(size * 0.1));

  // "/ 100" suffix: show when content includes score and ring is large enough
  const showOutOfResolved =
    showOutOf !== undefined
      ? showOutOf
      : (content === 'score' || content === 'score-label') && size >= 56;

  // Hide inner content when ring is too small to be legible
  const showInner = size >= 28 && content !== 'none';
  const showScore = showInner && (content === 'score' || content === 'score-label');
  const showLabel = showInner && (content === 'score-label' || content === 'label');

  // ── CSS transition string (applied to the SVG circle) ─────────────────────
  const ringTransition: CSSProperties = shouldAnimate
    ? {
        transition: `stroke-dashoffset ${duration}ms cubic-bezier(0.4,0,0.2,1) ${delay}ms,
                     stroke 400ms ease ${delay}ms`,
      }
    : {};

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <div
      className={cn('relative flex-shrink-0', className)}
      style={{ width: size, height: size }}
      role="img"
      aria-label={`Safety score ${Math.round(displayedScore)} out of 100 — ${category}`}
    >

      {/* ── Glow layer (behind the SVG) ───────────────────────────────── */}
      {glow && (
        <div
          className="absolute inset-0 rounded-full pointer-events-none"
          style={{
            background: `radial-gradient(circle at center, ${glowClr} 0%, transparent 70%)`,
            transition: 'background 400ms ease',
          }}
          aria-hidden="true"
        />
      )}

      {/* ── Pulse ring (outermost, behind the track) ─────────────────── */}
      {pulse && (
        <div
          className="absolute rounded-full pointer-events-none animate-ping opacity-30"
          style={{
            inset:       -sw,
            borderRadius: '50%',
            border:       `${Math.max(1, sw * 0.4)}px solid ${color}`,
          }}
          aria-hidden="true"
        />
      )}

      {/* ── SVG Ring ──────────────────────────────────────────────────── */}
      {/*
        rotate(-90deg) so the arc starts at 12 o'clock rather than 3 o'clock
        (SVG default). We rotate the whole SVG rather than manipulating the
        start angle of the arc, because rotating is simpler and doesn't
        affect text rendering (the text is rendered separately as HTML below).
      */}
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        fill="none"
        style={{ transform: 'rotate(-90deg)' }}
        aria-hidden="true"
      >
        {/* Track (background ring) */}
        <circle
          cx={cx} cy={cy} r={r}
          stroke={track}
          strokeWidth={sw}
        />

        {/* Score arc */}
        <circle
          cx={cx} cy={cy} r={r}
          stroke={color}
          strokeWidth={sw}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          style={ringTransition}
        />
      </svg>

      {/* ── Centre content ────────────────────────────────────────────── */}
      {showInner && (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center"
          aria-hidden="true"
        >

          {/* Score number */}
          {showScore && (
            <div className="flex items-end leading-none">
              <span
                className="font-mono font-bold tabular-nums"
                style={{ fontSize: scoreFontSize, color, lineHeight: 1 }}
              >
                {Math.round(displayedScore)}
              </span>

              {/* "/ 100" suffix */}
              {showOutOfResolved && (
                <span
                  className="font-mono"
                  style={{
                    fontSize:   outOfFontSize,
                    color:      'rgba(107,114,128,0.8)',
                    lineHeight: 1,
                    marginBottom: scoreFontSize * 0.06,
                    marginLeft:   scoreFontSize * 0.05,
                  }}
                >
                  / 100
                </span>
              )}
            </div>
          )}

          {/* Category label */}
          {showLabel && (
            <span
              className="font-medium text-center leading-tight mt-1"
              style={{
                fontSize:   content === 'label' ? categoryFontSize * 1.1 : labelFontSize,
                color:      content === 'label' ? color : 'rgba(107,114,128,0.8)',
                maxWidth:   size * 0.72,
              }}
            >
              {category}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — MINI VARIANT (fast-path for list rows)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A lightweight non-animated score ring for dense list contexts (search
 * results, ward rankings, route cards). Skips all animation logic for
 * better performance when many instances are rendered simultaneously.
 *
 * @example
 * // In a search results list with 20+ items:
 * {results.map(r => <MiniScoreRing key={r.locationId} score={r.score} />)}
 */
export function MiniScoreRing({
  score,
  size      = SCORE_RING_SIZE.list,
  className,
}: {
  score:      number;
  size?:      number;
  className?: string;
}) {
  const sw    = Math.max(3, Math.round(size * 0.065));
  const r     = (size - sw * 2) / 2;
  const circ  = 2 * Math.PI * r;
  const offset = circ - (score / 100) * circ;
  const color  = getScoreColor(score);

  return (
    <div
      className={cn('relative flex-shrink-0', className)}
      style={{ width: size, height: size }}
      role="img"
      aria-label={`${Math.round(score)} / 100 — ${getScoreCategory(score)}`}
    >
      <svg
        width={size} height={size}
        viewBox={`0 0 ${size} ${size}`}
        fill="none"
        style={{ transform: 'rotate(-90deg)' }}
        aria-hidden="true"
      >
        <circle cx={size/2} cy={size/2} r={r}
          stroke={COLORS.empty} strokeWidth={sw}/>
        <circle cx={size/2} cy={size/2} r={r}
          stroke={color} strokeWidth={sw}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}/>
      </svg>
      {size >= 40 && (
        <div
          className="absolute inset-0 flex items-center justify-center"
          aria-hidden="true"
        >
          <span
            className="font-mono font-bold tabular-nums"
            style={{ fontSize: Math.round(size * 0.24), color, lineHeight: 1 }}
          >
            {Math.round(score)}
          </span>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — SCORE RING WITH LABEL (common composition)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * ScoreRing + category badge + optional advice text, stacked vertically.
 * Pre-composes the most common "detail page hero" layout so individual
 * pages don't need to repeat the flex layout.
 *
 * @example
 * <ScoreRingHero score={84} advice="This area is well lit and frequently patrolled." />
 */
export function ScoreRingHero({
  score,
  advice,
  size      = SCORE_RING_SIZE.hero,
  animate   = 'mount',
  className,
}: {
  score:      number;
  advice?:    string;
  size?:      number;
  animate?:   AnimationMode;
  className?: string;
}) {
  const color    = getScoreColor(score);
  const category = getScoreCategory(score);

  return (
    <div
      className={cn('flex flex-col items-center gap-4', className)}
    >
      <ScoreRing
        score={score}
        size={size}
        animate={animate}
        glow
        content="score"
      />

      {/* Category badge */}
      <span
        className="inline-block text-sm font-semibold px-4 py-1.5 rounded-full border"
        style={{
          color,
          borderColor: `${color}40`,
          background:  `${color}12`,
        }}
      >
        {category}
      </span>

      {/* Advice text */}
      {advice && (
        <p className="text-sm text-gray-500 text-center leading-relaxed max-w-xs">
          {advice}
        </p>
      )}
    </div>
  );
}