/**
 * =============================================================================
 * SafePune — Women Safety Score Algorithm
 * =============================================================================
 * Moved from algorithm/safetyScore.js (typed port; behaviour identical except
 * for the three fixes marked FIX below).
 *
 * Produces a score from 0 (maximally dangerous) to 100 (maximally safe)
 * for any location in Pune at any time of day.
 *
 *   1. INPUT VALIDATION   — sanitise and clamp all raw inputs
 *   2. NORMALISATION      — convert every raw value to [0, 1], 1 = safest
 *   3. WEIGHT SELECTION   — day or night weights depending on the hour
 *   4. BASE SCORE         — weighted linear combination of all factors × 100
 *   5. TIME MULTIPLIER    — smooth sinusoidal adjustment by hour of day
 *
 * Recency decay is applied by the caller (scores.service.ts) to crime
 * counts before they are passed in.
 *
 * FIXES (2026-12-23, see the commit message for the test analysis):
 *   - FACTOR_WEIGHTS_NIGHT summed to 1.10, not 1.0, inflating every night
 *     score by ~10 %. Rebalanced to 1.0 keeping the documented intent
 *     (lighting, police and transport weigh more at night).
 *   - computeTimeMultiplier used a phase shift of π·peak/24 instead of
 *     2π·peak/24, so the curve peaked at ~07:00 instead of 14:00.
 *   - TIME_MULTIPLIER_PARAMS base/amplitude (0.85/0.20) did not produce the
 *     documented curve (peak ~1.05, trough ~0.62); now 0.835/0.215.
 * =============================================================================
 */

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 0 — TYPES
// ─────────────────────────────────────────────────────────────────────────────

export type FactorKey =
  | 'harassment' | 'assault' | 'crime' | 'trafficking' | 'lighting'
  | 'police' | 'userReports' | 'transport' | 'density' | 'hospital';

export type FactorWeights = Readonly<Record<FactorKey, number>>;

export interface SafetyScoreInputs {
  crimeCount:         number;
  harassmentCases:    number;
  traffickingCases:   number;
  assaultReports:     number;
  userReports:        number;
  /** 0–100 (% street-lighting coverage) */
  lightingScore:      number;
  /** people per km² */
  populationDensity:  number;
  policeDistanceKm:   number;
  hospitalDistanceKm: number;
  /** 0–10 */
  transportScore:     number;
  /** 0–23 */
  hourOfDay:          number;
}

export interface FactorContribution {
  normalisedValue: number;
  weight:          number;
  /** score points out of 100 */
  contribution:    number;
}

export interface ScoreCategory {
  min:    number;
  label:  'High Risk' | 'Moderate Risk' | 'Safe' | 'Very Safe';
  color:  string;
  advice: string;
}

export interface SafetyScoreResult {
  score:             number;
  rawScore:          number;
  category:          ScoreCategory['label'];
  color:             string;
  advice:            string;
  timeMultiplier:    number;
  isNight:           boolean;
  factors:           Record<FactorKey, FactorContribution>;
  normalisedFactors: Record<FactorKey, number>;
  inputs:            SafetyScoreInputs;
  computedAt:        string;
  modelVersion:      string;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/** Daytime factor weights (06:00–20:59). Sum to 1.0. */
export const FACTOR_WEIGHTS_DAY: FactorWeights = Object.freeze({
  harassment:  0.20,  // Women-specific harassment cases
  assault:     0.15,  // Physical assault and battery reports
  crime:       0.12,  // General crime (theft, robbery, etc.)
  trafficking: 0.10,  // Human trafficking cases (rare but catastrophic)
  lighting:    0.10,  // Street lighting coverage percentage
  police:      0.09,  // Proximity to nearest police station
  userReports: 0.08,  // Recent community-submitted incident reports
  transport:   0.07,  // Public transport availability score
  density:     0.05,  // Population density (moderate is safest)
  hospital:    0.04,  // Proximity to nearest hospital
});

/**
 * Night factor weights (21:00–05:59). Sum to 1.0.
 * FIX: previously summed to 1.10. Lighting, police and transport keep their
 * raised night weights; the other factors were scaled down to compensate.
 */
export const FACTOR_WEIGHTS_NIGHT: FactorWeights = Object.freeze({
  harassment:  0.16,
  assault:     0.13,
  crime:       0.10,
  trafficking: 0.09,
  lighting:    0.16,  // ↑ critical at night
  police:      0.13,  // ↑ response time matters more
  userReports: 0.06,
  transport:   0.10,  // ↑ isolation risk
  density:     0.03,
  hospital:    0.04,
});

/** Within idealKm → 1.0; beyond maxKm → 0.0; linear in between. */
export const PROXIMITY_PARAMS = Object.freeze({
  police:   Object.freeze({ idealKm: 0.5, maxKm: 5.0 }),
  hospital: Object.freeze({ idealKm: 1.0, maxKm: 8.0 }),
});

/** Count at which a negative factor's normalised value drops to ~0.37. */
export const DECAY_HALFLIFE = Object.freeze({
  harassment:  5,
  assault:     3,
  crime:      10,
  trafficking: 2,
  userReports: 8,
});

/** Tent function: safety peaks at the optimal density. */
export const POPULATION_DENSITY_PARAMS = Object.freeze({
  optimalPerKm2: 8000,
  maxPenaltyKm2: 20000,
});

/**
 * mult(hour) = clamp(base + amplitude × cos(2π·(hour − peakHour)/24), min, max)
 * Peak 1.05 at 14:00, trough 0.62 at 02:00.
 * FIX: base/amplitude were 0.85/0.20 (trough 0.65, 22:00 = exactly 0.75),
 * which did not match the documented ~1.05 / ~0.62 curve.
 */
export const TIME_MULTIPLIER_PARAMS = Object.freeze({
  base:      0.835,
  amplitude: 0.215,
  peakHour:  14,
  min:       0.60,
  max:       1.10,
});

/** Ordered from most dangerous to safest. */
export const SCORE_CATEGORIES: readonly ScoreCategory[] = Object.freeze([
  {
    min:    0,
    label:  'High Risk',
    color:  '#E24B4A',
    advice: 'Avoid this area if possible. If you must go, travel with trusted companions and keep your SOS contacts informed of your location.',
  },
  {
    min:    31,
    label:  'Moderate Risk',
    color:  '#EF9F27',
    advice: 'Exercise caution. Prefer well-lit routes, keep your phone accessible, and share your location with a trusted contact.',
  },
  {
    min:    61,
    label:  'Safe',
    color:  '#1D9E75',
    advice: 'This area is generally safe. Stay aware of your surroundings, especially after dark.',
  },
  {
    min:    81,
    label:  'Very Safe',
    color:  '#0F6E56',
    advice: 'This is one of the safer areas in Pune. Standard precautions apply.',
  },
] as const);

/** Defaults for missing inputs — conservative, missing data must not inflate a score. */
export const INPUT_DEFAULTS: Readonly<SafetyScoreInputs> = Object.freeze({
  crimeCount:          0,
  harassmentCases:     0,
  traffickingCases:    0,
  assaultReports:      0,
  userReports:         0,
  lightingScore:      50,
  populationDensity: 8000,
  policeDistanceKm:   2.5,
  hospitalDistanceKm: 4.0,
  transportScore:      5,
  hourOfDay:          12,
});

export const INPUT_CLAMP: Readonly<Record<keyof SafetyScoreInputs, { min: number; max: number }>> = Object.freeze({
  crimeCount:          { min: 0, max: 500 },
  harassmentCases:     { min: 0, max: 200 },
  traffickingCases:    { min: 0, max: 50 },
  assaultReports:      { min: 0, max: 100 },
  userReports:         { min: 0, max: 300 },
  lightingScore:       { min: 0, max: 100 },
  populationDensity:   { min: 0, max: 50000 },
  policeDistanceKm:    { min: 0, max: 20 },
  hospitalDistanceKm:  { min: 0, max: 30 },
  transportScore:      { min: 0, max: 10 },
  hourOfDay:           { min: 0, max: 23 },
});

export const MODEL_VERSION = 'rule-v1.1.0';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — PURE UTILITY FUNCTIONS
// ─────────────────────────────────────────────────────────────────────────────

export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function sumWeights(weights: Readonly<Record<string, number>>): number {
  return Object.values(weights).reduce((sum, w) => sum + w, 0);
}

/** exp(−count / halflife); 1.0 for zero or negative counts. */
export function normaliseNegative(rawCount: number, halflife: number): number {
  if (rawCount <= 0) return 1.0;
  return Math.exp(-rawCount / halflife);
}

export function normaliseProximity(distanceKm: number, idealKm: number, maxKm: number): number {
  if (distanceKm <= idealKm) return 1.0;
  if (distanceKm >= maxKm)   return 0.0;
  return 1 - (distanceKm - idealKm) / (maxKm - idealKm);
}

export function normaliseTent(density: number, optimalPerKm2: number, maxPenaltyKm2: number): number {
  if (density <= 0) return 0;
  if (density <= optimalPerKm2) return density / optimalPerKm2;
  const penaltyFraction = (density - optimalPerKm2) / (maxPenaltyKm2 - optimalPerKm2);
  return Math.max(0, 1 - penaltyFraction);
}

export function normalisePositive(value: number, min: number, max: number): number {
  if (max === min) return 0;
  return clamp((value - min) / (max - min), 0, 1);
}

/** FIX: phase shift is 2π·peakHour/24 (was π·peakHour/24). */
export function computeTimeMultiplier(hourOfDay: number): number {
  const { base, amplitude, peakHour, min, max } = TIME_MULTIPLIER_PARAMS;
  const radians    = (hourOfDay / 24) * 2 * Math.PI;
  const phaseShift = 2 * Math.PI * (peakHour / 24);
  const raw        = base + amplitude * Math.cos(radians - phaseShift);
  return clamp(raw, min, max);
}

export function isNightHour(hourOfDay: number): boolean {
  return hourOfDay >= 21 || hourOfDay < 6;
}

export function categorise(score: number): ScoreCategory {
  for (let i = SCORE_CATEGORIES.length - 1; i >= 0; i--) {
    if (score >= SCORE_CATEGORIES[i].min) return SCORE_CATEGORIES[i];
  }
  return SCORE_CATEGORIES[0];
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — INPUT PROCESSING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Merge with defaults, coerce to number, clamp. Throws TypeError for
 * non-numeric values (callers outside TS may pass anything).
 */
export function validateAndClampInputs(rawInputs: Partial<Record<keyof SafetyScoreInputs, unknown>> = {}): SafetyScoreInputs {
  const merged: Record<string, unknown> = { ...INPUT_DEFAULTS, ...rawInputs };
  const cleaned = {} as SafetyScoreInputs;

  for (const field of Object.keys(INPUT_CLAMP) as (keyof SafetyScoreInputs)[]) {
    const raw    = merged[field];
    const parsed = Number(raw);
    if (Number.isNaN(parsed)) {
      throw new TypeError(
        `SafetyScore: field "${field}" must be a number, received: ${JSON.stringify(raw)}`,
      );
    }
    const limits = INPUT_CLAMP[field];
    cleaned[field] = clamp(parsed, limits.min, limits.max);
  }

  return cleaned;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — NORMALISATION
// ─────────────────────────────────────────────────────────────────────────────

export function normaliseAllFactors(inputs: SafetyScoreInputs): Record<FactorKey, number> {
  return {
    harassment:  normaliseNegative(inputs.harassmentCases,  DECAY_HALFLIFE.harassment),
    assault:     normaliseNegative(inputs.assaultReports,   DECAY_HALFLIFE.assault),
    crime:       normaliseNegative(inputs.crimeCount,       DECAY_HALFLIFE.crime),
    trafficking: normaliseNegative(inputs.traffickingCases, DECAY_HALFLIFE.trafficking),
    userReports: normaliseNegative(inputs.userReports,      DECAY_HALFLIFE.userReports),

    police:   normaliseProximity(inputs.policeDistanceKm,   PROXIMITY_PARAMS.police.idealKm,   PROXIMITY_PARAMS.police.maxKm),
    hospital: normaliseProximity(inputs.hospitalDistanceKm, PROXIMITY_PARAMS.hospital.idealKm, PROXIMITY_PARAMS.hospital.maxKm),

    lighting:  normalisePositive(inputs.lightingScore, 0, 100),
    transport: normalisePositive(inputs.transportScore, 0, 10),

    density: normaliseTent(
      inputs.populationDensity,
      POPULATION_DENSITY_PARAMS.optimalPerKm2,
      POPULATION_DENSITY_PARAMS.maxPenaltyKm2,
    ),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — WEIGHTED SCORING
// ─────────────────────────────────────────────────────────────────────────────

export function computeBaseScore(
  normalisedFactors: Partial<Record<FactorKey, number>>,
  weights: FactorWeights,
): { baseScore: number; contributions: Record<FactorKey, FactorContribution> } {
  let baseScore = 0;
  const contributions = {} as Record<FactorKey, FactorContribution>;

  for (const factor of Object.keys(weights) as FactorKey[]) {
    const weight       = weights[factor];
    const normalised   = normalisedFactors[factor] ?? 0;
    const contribution = weight * normalised;
    baseScore         += contribution;
    contributions[factor] = {
      normalisedValue: round2(normalised),
      weight,
      contribution:    round2(contribution * 100),
    };
  }

  return { baseScore, contributions };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — MAIN FUNCTION
// ─────────────────────────────────────────────────────────────────────────────

export function computeSafetyScore(rawInputs: Partial<Record<keyof SafetyScoreInputs, unknown>> = {}): SafetyScoreResult {
  const inputs            = validateAndClampInputs(rawInputs);
  const normalisedFactors = normaliseAllFactors(inputs);
  const night             = isNightHour(inputs.hourOfDay);
  const weights           = night ? FACTOR_WEIGHTS_NIGHT : FACTOR_WEIGHTS_DAY;

  const { baseScore, contributions } = computeBaseScore(normalisedFactors, weights);

  const timeMultiplier = computeTimeMultiplier(inputs.hourOfDay);
  const rawScore       = clamp(baseScore * timeMultiplier * 100, 0, 100);
  const finalScore     = Math.round(rawScore);
  const categoryObj    = categorise(finalScore);

  const roundedNormalised = {} as Record<FactorKey, number>;
  for (const [k, v] of Object.entries(normalisedFactors) as [FactorKey, number][]) {
    roundedNormalised[k] = round2(v);
  }

  return {
    score:             finalScore,
    rawScore:          round2(rawScore),
    category:          categoryObj.label,
    color:             categoryObj.color,
    advice:            categoryObj.advice,
    timeMultiplier:    round2(timeMultiplier),
    isNight:           night,
    factors:           contributions,
    normalisedFactors: roundedNormalised,
    inputs,
    computedAt:        new Date().toISOString(),
    modelVersion:      MODEL_VERSION,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — BATCH / ROUTE UTILITIES
// ─────────────────────────────────────────────────────────────────────────────

export type BatchScoreEntry =
  | ({ index: number; error?: undefined } & SafetyScoreResult)
  | { index: number; error: string; score: null };

export function computeBatchScores(inputArray: unknown): BatchScoreEntry[] {
  if (!Array.isArray(inputArray)) {
    throw new TypeError('computeBatchScores: expected an array of input objects');
  }
  return inputArray.map((inputs: Partial<Record<keyof SafetyScoreInputs, unknown>>, index): BatchScoreEntry => {
    try {
      return { index, ...computeSafetyScore(inputs) };
    } catch (err) {
      return { index, error: (err as Error).message, score: null };
    }
  });
}

export interface RouteScoreResult {
  avgScore:        number;
  minScore:        number;
  minSegmentIndex: number;
  routeCategory:   ScoreCategory['label'];
  routeColor:      string;
  segments:        BatchScoreEntry[];
}

export function computeRouteScore(waypointInputs: unknown): RouteScoreResult {
  const segments      = computeBatchScores(waypointInputs);
  const validSegments = segments.filter((s): s is Extract<BatchScoreEntry, { score: number }> => s.score !== null);

  if (validSegments.length === 0) {
    throw new Error('computeRouteScore: no valid waypoints provided');
  }

  const scores   = validSegments.map((s) => s.score);
  const avgScore = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  const minScore = Math.min(...scores);
  const minIdx   = scores.indexOf(minScore);

  return {
    avgScore,
    minScore,
    minSegmentIndex: validSegments[minIdx].index,
    routeCategory:   categorise(avgScore).label,
    routeColor:      categorise(avgScore).color,
    segments,
  };
}

export type TimeWindowLabel = 'Morning' | 'Afternoon' | 'Evening' | 'Night';

export function getTimeWindowLabel(hourOfDay: number): TimeWindowLabel {
  const h = clamp(Math.round(hourOfDay), 0, 23);
  if (h >= 6  && h <= 11) return 'Morning';
  if (h >= 12 && h <= 16) return 'Afternoon';
  if (h >= 17 && h <= 20) return 'Evening';
  return 'Night';
}

export function explainScore(result: Pick<SafetyScoreResult, 'score' | 'category' | 'factors' | 'timeMultiplier' | 'inputs'>): string {
  const { score, category, factors, timeMultiplier, inputs } = result;
  const window = getTimeWindowLabel(inputs.hourOfDay);

  const sorted = (Object.entries(factors) as [FactorKey, FactorContribution][])
    .sort((a, b) => b[1].contribution - a[1].contribution);

  const topPositive = sorted.find(([, v]) => v.normalisedValue >= 0.5);
  const topNegative = sorted.find(([, v]) => v.normalisedValue < 0.5);

  const lines = [
    `Overall safety score: ${score}/100 (${category}) at ${window.toLowerCase()}.`,
    topPositive ? `Strongest positive factor: ${topPositive[0]} (normalised: ${topPositive[1].normalisedValue}).` : '',
    topNegative ? `Biggest drag on the score: ${topNegative[0]} (normalised: ${topNegative[1].normalisedValue}).` : '',
    `Time-of-day multiplier: ${timeMultiplier} (${window.toLowerCase()} hours).`,
  ];

  return lines.filter(Boolean).join(' ');
}
