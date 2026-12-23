/**
 * SafePune — Badge
 * ==================
 * FILE: apps/web/components/ui/Badge.tsx
 *
 * A small pill/chip component for displaying categorical labels throughout
 * the SafePune UI. Two primary use cases:
 *
 *   1. SCORE BADGES — automatically derive colour and label from a
 *      numeric safety score (0–100). Used on score markers, search results,
 *      location detail pages, and route cards.
 *
 *   2. EXPLICIT VARIANT BADGES — caller supplies the variant directly for
 *      non-score contexts: status labels (Verified, Pending, Suspended),
 *      role labels (Admin, Moderator), channel labels (SMS, Push), etc.
 *
 * DESIGN:
 *   Matches the civic-dark palette — translucent tinted backgrounds with
 *   a matching border and text colour. No filled/solid backgrounds (those
 *   are too visually heavy for a small chip). The score variants use the
 *   same four teal/amber/red colour tiers as ScoreRing and ScoreBubble.
 *
 * SIZES:
 *   xs  — 10px text, used inside compact map overlays and list rows
 *   sm  — 11px text (default), most common use case
 *   md  — 12px text, used as standalone status labels
 *   lg  — 13px text, used as hero category labels on detail pages
 *
 * USAGE:
 *   // Score badge — derives label + colour from the score
 *   <Badge score={84} />                        // "Very Safe" in teal
 *   <Badge score={52} />                        // "Moderate Risk" in amber
 *   <Badge score={18} />                        // "High Risk" in red
 *
 *   // Explicit variant badge
 *   <Badge variant="verified" />                // "Verified" in teal
 *   <Badge variant="pending" />                 // "Pending" in amber
 *   <Badge variant="high-risk" />               // "High Risk" in red
 *   <Badge variant="role-admin" />              // "Admin" in violet
 *
 *   // Custom label override
 *   <Badge score={74} label="Safe area" />      // "Safe area" in teal
 *   <Badge variant="verified" label="Reviewed"/> // "Reviewed" in teal
 *
 *   // Size and shape variants
 *   <Badge score={84} size="lg" />
 *   <Badge variant="live" size="xs" dot />      // with animated pulse dot
 */

'use client';

import { useMemo } from 'react';
import { cn }      from '@/lib/utils';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * All non-score badge variants.
 * Score-based variants are derived automatically from the `score` prop —
 * they don't need to be listed here, but their names are exported for
 * use in stories and tests.
 */
export type BadgeVariant =
  // ── Score tiers (also auto-derived from `score` prop) ────────────────────
  | 'very-safe'
  | 'safe'
  | 'moderate'
  | 'high-risk'

  // ── Report / moderation status ────────────────────────────────────────────
  | 'pending'
  | 'verified'
  | 'rejected'
  | 'escalated'

  // ── SOS contact notification status ──────────────────────────────────────
  | 'notified'
  | 'unnotified'

  // ── Channel labels ────────────────────────────────────────────────────────
  | 'sms'
  | 'push'
  | 'call'

  // ── User roles ────────────────────────────────────────────────────────────
  | 'role-user'
  | 'role-verifier'
  | 'role-ngo'
  | 'role-admin'
  | 'role-moderator'
  | 'role-super'

  // ── Generic semantic ──────────────────────────────────────────────────────
  | 'success'
  | 'warning'
  | 'danger'
  | 'info'
  | 'neutral'

  // ── Special ───────────────────────────────────────────────────────────────
  | 'live'       // Red with pulse dot — for the live incident ticker
  | 'new'        // Violet — "New" label on newly created items
  | 'beta'       // Violet outlined — feature flag badges
  | 'night'      // Amber — night mode weight indicator on score pages
  | 'anon';      // Grey — anonymous submission indicator

export type BadgeSize = 'xs' | 'sm' | 'md' | 'lg';

interface BadgeProps {
  /**
   * Safety score 0–100. When provided, `variant`, label, and colours are
   * all derived automatically. Can be overridden by also passing `variant`
   * or `label`.
   */
  score?:     number;

  /**
   * Explicit variant. Ignored if `score` is provided (unless you also want
   * to override the auto-derived variant — pass both).
   */
  variant?:   BadgeVariant;

  /**
   * Override the displayed text. If omitted, the label is derived from
   * `score` or `variant`.
   */
  label?:     string;

  /** Visual size. Default: 'sm'. */
  size?:      BadgeSize;

  /**
   * Show a small coloured dot to the left of the label.
   * Automatically added for the 'live' variant.
   */
  dot?:       boolean;

  /**
   * Animate the dot (ping animation).
   * Automatically true for the 'live' variant.
   */
  pulseDot?:  boolean;

  /** Additional Tailwind classes for layout / margin overrides. */
  className?: string;

  /** Accessible label if the badge text alone is insufficient context. */
  ariaLabel?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — VARIANT CONFIGURATION
// ─────────────────────────────────────────────────────────────────────────────

interface VariantStyle {
  label:   string;
  color:   string;  // Text colour (hex)
  bg:      string;  // Background colour (rgba)
  border:  string;  // Border colour (rgba)
  dot?:    string;  // Dot colour (hex) — defaults to `color`
  pulse?:  boolean; // Animate the dot
}

const VARIANT_STYLES: Record<BadgeVariant, VariantStyle> = {
  // ── Score tiers ────────────────────────────────────────────────────────────
  'very-safe':   { label: 'Very Safe',      color: '#7ECBA1', bg: 'rgba(126,203,161,0.12)', border: 'rgba(126,203,161,0.35)' },
  'safe':        { label: 'Safe',           color: '#7ECBA1', bg: 'rgba(126,203,161,0.12)', border: 'rgba(126,203,161,0.35)' },
  'moderate':    { label: 'Moderate Risk',  color: '#F4A642', bg: 'rgba(244,166,66,0.12)',  border: 'rgba(244,166,66,0.35)'  },
  'high-risk':   { label: 'High Risk',      color: '#E05C5C', bg: 'rgba(224,92,92,0.12)',   border: 'rgba(224,92,92,0.35)'   },

  // ── Report / moderation status ─────────────────────────────────────────────
  'pending':     { label: 'Pending',        color: '#F4A642', bg: 'rgba(244,166,66,0.10)',  border: 'rgba(244,166,66,0.30)'  },
  'verified':    { label: 'Verified',       color: '#7ECBA1', bg: 'rgba(126,203,161,0.10)', border: 'rgba(126,203,161,0.30)' },
  'rejected':    { label: 'Rejected',       color: '#E05C5C', bg: 'rgba(224,92,92,0.10)',   border: 'rgba(224,92,92,0.30)'   },
  'escalated':   { label: 'Escalated',      color: '#F4A642', bg: 'rgba(244,166,66,0.10)',  border: 'rgba(244,166,66,0.30)'  },

  // ── SOS contact notification status ───────────────────────────────────────
  'notified':    { label: 'Notified',       color: '#7ECBA1', bg: 'rgba(126,203,161,0.10)', border: 'rgba(126,203,161,0.30)' },
  'unnotified':  { label: 'Pending',        color: '#F4A642', bg: 'rgba(244,166,66,0.10)',  border: 'rgba(244,166,66,0.30)'  },

  // ── Channel labels ─────────────────────────────────────────────────────────
  'sms':         { label: 'SMS',            color: '#9B8FFF', bg: 'rgba(155,143,255,0.10)', border: 'rgba(155,143,255,0.30)' },
  'push':        { label: 'Push',           color: '#9B8FFF', bg: 'rgba(155,143,255,0.10)', border: 'rgba(155,143,255,0.30)' },
  'call':        { label: 'Call',           color: '#7ECBA1', bg: 'rgba(126,203,161,0.10)', border: 'rgba(126,203,161,0.30)' },

  // ── User roles ─────────────────────────────────────────────────────────────
  'role-user':       { label: 'User',        color: '#6B7280', bg: 'rgba(107,114,128,0.10)', border: 'rgba(107,114,128,0.25)' },
  'role-verifier':   { label: 'Verifier',    color: '#9B8FFF', bg: 'rgba(155,143,255,0.10)', border: 'rgba(155,143,255,0.30)' },
  'role-ngo':        { label: 'NGO Partner', color: '#7ECBA1', bg: 'rgba(126,203,161,0.10)', border: 'rgba(126,203,161,0.30)' },
  'role-admin':      { label: 'City Admin',  color: '#F4A642', bg: 'rgba(244,166,66,0.10)',  border: 'rgba(244,166,66,0.30)'  },
  'role-moderator':  { label: 'Moderator',   color: '#E05C5C', bg: 'rgba(224,92,92,0.10)',   border: 'rgba(224,92,92,0.30)'   },
  'role-super':      { label: 'Super Admin', color: '#E05C5C', bg: 'rgba(224,92,92,0.15)',   border: 'rgba(224,92,92,0.40)'   },

  // ── Generic semantic ───────────────────────────────────────────────────────
  'success':     { label: 'Success',        color: '#7ECBA1', bg: 'rgba(126,203,161,0.12)', border: 'rgba(126,203,161,0.35)' },
  'warning':     { label: 'Warning',        color: '#F4A642', bg: 'rgba(244,166,66,0.12)',  border: 'rgba(244,166,66,0.35)'  },
  'danger':      { label: 'Danger',         color: '#E05C5C', bg: 'rgba(224,92,92,0.12)',   border: 'rgba(224,92,92,0.35)'   },
  'info':        { label: 'Info',           color: '#9B8FFF', bg: 'rgba(155,143,255,0.12)', border: 'rgba(155,143,255,0.35)' },
  'neutral':     { label: 'Neutral',        color: '#6B7280', bg: 'rgba(107,114,128,0.10)', border: 'rgba(107,114,128,0.25)' },

  // ── Special ────────────────────────────────────────────────────────────────
  'live':   {
    label: 'LIVE', color: '#E05C5C',
    bg: 'rgba(224,92,92,0.10)', border: 'rgba(224,92,92,0.30)',
    dot: '#E05C5C', pulse: true,
  },
  'new':    { label: 'New',       color: '#9B8FFF', bg: 'rgba(155,143,255,0.12)', border: 'rgba(155,143,255,0.35)' },
  'beta':   { label: 'Beta',      color: '#9B8FFF', bg: 'rgba(155,143,255,0.08)', border: 'rgba(155,143,255,0.30)' },
  'night':  { label: 'Night',     color: '#F4A642', bg: 'rgba(244,166,66,0.10)',  border: 'rgba(244,166,66,0.30)'  },
  'anon':   { label: 'Anonymous', color: '#6B7280', bg: 'rgba(107,114,128,0.08)', border: 'rgba(107,114,128,0.20)' },
};

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — SCORE → VARIANT MAPPING
// ─────────────────────────────────────────────────────────────────────────────

function scoreToVariant(score: number): BadgeVariant {
  if (score >= 81) return 'very-safe';
  if (score >= 61) return 'safe';
  if (score >= 31) return 'moderate';
  return 'high-risk';
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — SIZE CONFIGURATION
// ─────────────────────────────────────────────────────────────────────────────

const SIZE_CLASSES: Record<BadgeSize, string> = {
  xs: 'text-[10px] px-1.5 py-0.5 gap-1',
  sm: 'text-[11px] px-2   py-0.5 gap-1.5',
  md: 'text-xs     px-2.5 py-1   gap-1.5',
  lg: 'text-[13px] px-3   py-1   gap-2',
};

const DOT_SIZE_CLASSES: Record<BadgeSize, string> = {
  xs: 'w-1 h-1',
  sm: 'w-1.5 h-1.5',
  md: 'w-1.5 h-1.5',
  lg: 'w-2 h-2',
};

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — COMPONENT
// ─────────────────────────────────────────────────────────────────────────────

export default function Badge({
  score,
  variant,
  label,
  size      = 'sm',
  dot       = false,
  pulseDot  = false,
  className,
  ariaLabel,
}: BadgeProps) {

  // ── Resolve the active variant ─────────────────────────────────────────────
  const resolvedVariant = useMemo((): BadgeVariant => {
    if (score !== undefined) return scoreToVariant(score);
    return variant ?? 'neutral';
  }, [score, variant]);

  const style = VARIANT_STYLES[resolvedVariant];

  // ── Resolve the displayed label ────────────────────────────────────────────
  const resolvedLabel = label ?? style.label;

  // ── Resolve dot behaviour ──────────────────────────────────────────────────
  const showDot    = dot || resolvedVariant === 'live';
  const animateDot = pulseDot || style.pulse;
  const dotColor   = style.dot ?? style.color;

  // ─────────────────────────────────────────────────────────────────────────
  // RENDER
  // ─────────────────────────────────────────────────────────────────────────

  return (
    <span
      role="status"
      aria-label={ariaLabel ?? resolvedLabel}
      className={cn(
        // Base layout
        'inline-flex items-center rounded-full border',
        'font-medium leading-none flex-shrink-0',
        // Resolve size classes
        SIZE_CLASSES[size],
        // Font variant for 'live' badge
        resolvedVariant === 'live' ? 'font-mono tracking-widest' : undefined,
        className,
      )}
      style={{
        color:           style.color,
        backgroundColor: style.bg,
        borderColor:     style.border,
      }}
    >
      {/* Dot indicator */}
      {showDot && (
        <span
          className="relative flex-shrink-0 flex items-center justify-center"
          aria-hidden="true"
        >
          {animateDot && (
            <span
              className={cn(
                'absolute rounded-full animate-ping opacity-75',
                DOT_SIZE_CLASSES[size],
              )}
              style={{ backgroundColor: dotColor }}
            />
          )}
          <span
            className={cn('rounded-full relative', DOT_SIZE_CLASSES[size])}
            style={{ backgroundColor: dotColor }}
          />
        </span>
      )}

      {resolvedLabel}
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — NAMED EXPORTS & HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Derive the BadgeVariant for a safety score without rendering a Badge.
 * Useful when you need the variant for conditional logic elsewhere.
 *
 * @example
 * const variant = getBadgeVariantForScore(74);  // 'safe'
 * const variant = getBadgeVariantForScore(22);  // 'high-risk'
 */
export { scoreToVariant as getBadgeVariantForScore };

/**
 * Map a UserRole string to its corresponding badge variant.
 *
 * @example
 * const variant = getRoleBadgeVariant('city_admin');  // 'role-admin'
 * const variant = getRoleBadgeVariant('user');        // 'role-user'
 */
export function getRoleBadgeVariant(role: string): BadgeVariant {
  const map: Record<string, BadgeVariant> = {
    user:        'role-user',
    verifier:    'role-verifier',
    ngo_partner: 'role-ngo',
    city_admin:  'role-admin',
    moderator:   'role-moderator',
    super_admin: 'role-super',
  };
  return map[role] ?? 'neutral';
}

/**
 * Map a report status string to its corresponding badge variant.
 *
 * @example
 * const variant = getStatusBadgeVariant('verified');  // 'verified'
 * const variant = getStatusBadgeVariant('pending');   // 'pending'
 */
export function getStatusBadgeVariant(status: string): BadgeVariant {
  const map: Record<string, BadgeVariant> = {
    pending:   'pending',
    verified:  'verified',
    rejected:  'rejected',
    escalated: 'escalated',
  };
  return map[status] ?? 'neutral';
}

/**
 * Map an SOS notification channel to its badge variant.
 *
 * @example
 * const variant = getChannelBadgeVariant('sms');   // 'sms'
 * const variant = getChannelBadgeVariant('push');  // 'push'
 */
export function getChannelBadgeVariant(channel: string): BadgeVariant {
  const map: Record<string, BadgeVariant> = {
    sms:  'sms',
    push: 'push',
    call: 'call',
  };
  return map[channel] ?? 'neutral';
}