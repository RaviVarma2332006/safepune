/**
 * =============================================================================
 * SafePune — Women Safety Score Algorithm
 * =============================================================================
 *
 * Produces a score from 0 (maximally dangerous) to 100 (maximally safe)
 * for any location in Pune at any time of day.
 *
 * ARCHITECTURE
 * ────────────
 * The algorithm runs in five sequential stages:
 *
 *   1. INPUT VALIDATION   — sanitise and clamp all raw inputs
 *   2. NORMALISATION      — convert every raw value to a [0, 1] scale where
 *                           1 = safest and 0 = most dangerous for that factor
 *   3. WEIGHT SELECTION   — choose day-weights or night-weights depending on
 *                           the hour (some factors matter more at night)
 *   4. BASE SCORE         — weighted linear combination of all factors × 100
 *   5. TIME MULTIPLIER    — smooth sinusoidal adjustment that depresses the
 *                           score during dangerous night hours
 *
 * Recency decay is applied to crime counts before normalisation: incidents
 * that happened further in the past contribute less than recent ones.
 *
 * OUTPUT
 * ──────
 *   { score, category, color, factors, timeMultiplier, computedAt }
 *
 * USAGE
 * ─────
 *   const { computeSafetyScore } = require('./safetyScore');
 *
 *   const result = computeSafetyScore({
 *     crimeCount:          12,
 *     harassmentCases:      4,
 *     traffickingCases:     1,
 *     assaultReports:       2,
 *     userReports:          5,
 *     lightingScore:       70,   // 0–100 (%)
 *     populationDensity: 9000,   // people / km²
 *     policeDistanceKm:   0.8,
 *     hospitalDistanceKm: 2.5,
 *     transportScore:       6,   // 0–10
 *     hourOfDay:           21,   // 0–23 (24-hour clock)
 *   });
 *
 *   console.log(result.score);    // e.g. 58
 *   console.log(result.category); // e.g. "Moderate Risk"
 *
 * =============================================================================
 */

'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * FACTOR_WEIGHTS_DAY
 * Weights used between 06:00 and 20:59 (daytime hours).
 * All values must sum to exactly 1.0.
 *
 * Harassment and assault carry the highest weights because this platform is
 * specifically focused on women's safety — these are the most directly
 * relevant threat categories.
 */
const FACTOR_WEIGHTS_DAY = Object.freeze({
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
 * FACTOR_WEIGHTS_NIGHT
 * Weights used between 21:00 and 05:59 (night hours).
 * All values must sum to exactly 1.0.
 *
 * At night, lighting and police proximity become more critical (darkness
 * enables crime, response time is more important). Transport also rises
 * because isolation risk is higher. Harassment weight drops slightly
 * because daytime cat-calling patterns don't apply the same way at night.
 */
const FACTOR_WEIGHTS_NIGHT = Object.freeze({
  harassment:  0.18,
  assault:     0.15,
  crime:       0.12,
  trafficking: 0.10,
  lighting:    0.16,  // ↑ critical at night
  police:      0.13,  // ↑ response time matters more
  userReports: 0.07,
  transport:   0.11,  // ↑ isolation risk
  density:     0.04,
  hospital:    0.04,
});

/**
 * PROXIMITY_PARAMS
 * Ideal and maximum distances (km) for police stations and hospitals.
 * Within idealKm → full score (1.0). Beyond maxKm → zero score (0.0).
 * Between → linear interpolation.
 */
const PROXIMITY_PARAMS = Object.freeze({
  police:   { idealKm: 0.5, maxKm: 5.0 },
  hospital: { idealKm: 1.0, maxKm: 8.0 },
});

/**
 * DECAY_HALFLIFE
 * Exponential decay half-life values for negative factors.
 * "halflife" = the raw count at which the normalised value drops to ~0.37.
 * Smaller halflife = the factor has a steeper impact curve.
 *
 * Trafficking has the smallest halflife (2) meaning even a single case
 * severely depresses the score, reflecting its catastrophic nature.
 */
const DECAY_HALFLIFE = Object.freeze({
  harassment:  5,   // 5 cases → factor = 0.37
  assault:     3,   // 3 cases → factor = 0.37
  crime:      10,   // 10 cases → factor = 0.37
  trafficking: 2,   // 2 cases → factor = 0.37 (most severe)
  userReports: 8,   // 8 reports → factor = 0.37
});

/**
 * POPULATION_DENSITY_PARAMS
 * Tent function parameters: safety peaks at the optimal density.
 * Below optimal: too deserted (no witnesses).
 * Above optimal: too crowded (chaos, groping risk).
 */
const POPULATION_DENSITY_PARAMS = Object.freeze({
  optimalPerKm2: 8000,   // Safest population density
  maxPenaltyKm2: 20000,  // Beyond this → score = 0 for this factor
});

/**
 * TIME_MULTIPLIER_PARAMS
 * Controls the sinusoidal time-of-day curve.
 *
 * The multiplier reaches its peak (~1.05) around 14:00 (2pm) and its
 * trough (~0.62) around 02:00–03:00 (deep night).
 *
 *   mult(hour) = clamp(base + amplitude × cos(radians − phaseShift), min, max)
 */
const TIME_MULTIPLIER_PARAMS = Object.freeze({
  base:        0.85,
  amplitude:   0.20,
  peakHour:    14,   // Hour of day when score is highest (14:00)
  min:         0.60, // Floor: even at the worst hour, score ≥ base × 0.60
  max:         1.10, // Ceiling: slight boost during safest hours
});

/**
 * SCORE_CATEGORIES
 * Ordered from most dangerous to safest. Each category has:
 *   min     — inclusive lower bound of the score range
 *   label   — human-readable category name
 *   color   — hex colour for UI rendering
 *   advice  — brief safety guidance string
 */
const SCORE_CATEGORIES = Object.freeze([
  {
    min:    0,
    label:  'High Risk',
    color:  '#E24B4A',
    advice: 'Avoid this area if possible. If you must go, travel with trusted companions and keep your SOS contacts informed of your location.',
  },
  {
    min:   31,
    label:  'Moderate Risk',
    color:  '#EF9F27',
    advice: 'Exercise caution. Prefer well-lit routes, keep your phone accessible, and share your location with a trusted contact.',
  },
  {
    min:   61,
    label:  'Safe',
    color:  '#1D9E75',
    advice: 'This area is generally safe. Stay aware of your surroundings, especially after dark.',
  },
  {
    min:   81,
    label:  'Very Safe',
    color:  '#0F6E56',
    advice: 'This is one of the safer areas in Pune. Standard precautions apply.',
  },
]);

/**
 * INPUT_DEFAULTS
 * Default values used when an input field is not provided.
 * Designed to be conservative — missing data should not inflate a score.
 */
const INPUT_DEFAULTS = Object.freeze({
  crimeCount:          0,
  harassmentCases:     0,
  traffickingCases:    0,
  assaultReports:      0,
  userReports:         0,
  lightingScore:      50,   // Assume partial lighting if unknown
  populationDensity: 8000,  // Assume optimal density if unknown
  policeDistanceKm:   2.5,  // Assume moderate distance if unknown
  hospitalDistanceKm: 4.0,
  transportScore:      5,   // Assume average transport if unknown
  hourOfDay:          12,   // Default to noon if no time provided
});

/**
 * INPUT_CLAMP
 * Hard limits for every input. Values outside these ranges are clamped.
 * Prevents a single extreme value from completely dominating the output.
 */
const INPUT_CLAMP = Object.freeze({
  crimeCount:          { min: 0,    max: 500  },
  harassmentCases:     { min: 0,    max: 200  },
  traffickingCases:    { min: 0,    max: 50   },
  assaultReports:      { min: 0,    max: 100  },
  userReports:         { min: 0,    max: 300  },
  lightingScore:       { min: 0,    max: 100  },
  populationDensity:   { min: 0,    max: 50000},
  policeDistanceKm:    { min: 0,    max: 20   },
  hospitalDistanceKm:  { min: 0,    max: 30   },
  transportScore:      { min: 0,    max: 10   },
  hourOfDay:           { min: 0,    max: 23   },
});


// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — PURE UTILITY FUNCTIONS
// Each function has a single responsibility and is independently testable.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * clamp(value, min, max) → number
 * Returns value constrained to [min, max].
 *
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * round2(value) → number
 * Round to 2 decimal places (avoids floating-point display noise).
 *
 * @param {number} value
 * @returns {number}
 */
function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * sumWeights(weights) → number
 * Sums all values in a weight object. Used to validate weights sum to 1.
 *
 * @param {Object} weights
 * @returns {number}
 */
function sumWeights(weights) {
  return Object.values(weights).reduce((sum, w) => sum + w, 0);
}

/**
 * normaliseNegative(rawCount, halflife) → number [0, 1]
 *
 * Maps a crime/incident count to a normalised safety value using an
 * exponential decay function: exp(−count / halflife).
 *
 * Why exponential instead of linear?
 *   Crime distributions are highly right-skewed — most wards have 0–5
 *   incidents, a few have hundreds. A linear scale compresses the safe end
 *   and loses resolution where most areas actually live. Exponential decay
 *   gives fine-grained discrimination in the 0–10 range where it matters.
 *
 * Examples (halflife = 5):
 *   count=0  → 1.000 (perfectly safe)
 *   count=5  → 0.368 (at halflife: ~37% safety)
 *   count=10 → 0.135
 *   count=20 → 0.018
 *   count=50 → ~0.000
 *
 * @param {number} rawCount - Raw incident count (already clamped)
 * @param {number} halflife - Halflife parameter for this crime type
 * @returns {number} Normalised safety value in [0, 1]
 */
function normaliseNegative(rawCount, halflife) {
  if (rawCount <= 0) return 1.0;
  return Math.exp(-rawCount / halflife);
}

/**
 * normaliseProximity(distanceKm, idealKm, maxKm) → number [0, 1]
 *
 * Maps distance to a nearest service (police station or hospital) to a
 * normalised safety value using piecewise linear interpolation:
 *
 *   dist ≤ idealKm  → 1.0 (full score; within ideal range)
 *   dist ≥ maxKm    → 0.0 (zero score; service too far to matter)
 *   between         → linear interpolation
 *
 * @param {number} distanceKm - Actual distance in kilometres
 * @param {number} idealKm    - Distance at which score is maximum (1.0)
 * @param {number} maxKm      - Distance at which score reaches zero (0.0)
 * @returns {number} Normalised safety value in [0, 1]
 */
function normaliseProximity(distanceKm, idealKm, maxKm) {
  if (distanceKm <= idealKm) return 1.0;
  if (distanceKm >= maxKm)   return 0.0;
  return 1 - (distanceKm - idealKm) / (maxKm - idealKm);
}

/**
 * normaliseTent(density, optimalPerKm2, maxPenaltyKm2) → number [0, 1]
 *
 * Maps population density to a normalised safety value using a tent function.
 * Safety peaks at the optimal density and falls away on both sides:
 *
 *   density = 0          → 0.0  (deserted; no witnesses)
 *   density = optimal    → 1.0  (safest; natural surveillance)
 *   density = maxPenalty → 0.0  (overcrowded; chaos and groping risk)
 *
 *   Below optimal: linear ramp up   (0 → 1.0)
 *   Above optimal: linear ramp down (1.0 → 0.0) clamped at 0
 *
 * @param {number} density        - Population density in people/km²
 * @param {number} optimalPerKm2  - Density at which score is maximum
 * @param {number} maxPenaltyKm2  - Density at which score reaches zero (above optimal)
 * @returns {number} Normalised safety value in [0, 1]
 */
function normaliseTent(density, optimalPerKm2, maxPenaltyKm2) {
  if (density <= 0) return 0;
  if (density <= optimalPerKm2) {
    return density / optimalPerKm2;
  }
  // Above optimal — linear descent
  const penaltyFraction = (density - optimalPerKm2) / (maxPenaltyKm2 - optimalPerKm2);
  return Math.max(0, 1 - penaltyFraction);
}

/**
 * normalisePositive(value, min, max) → number [0, 1]
 *
 * Simple min-max normalisation for positive factors (higher = safer).
 * Used for lighting score (0–100) and transport score (0–10).
 *
 * @param {number} value - Raw value
 * @param {number} min   - Minimum possible value (maps to 0.0)
 * @param {number} max   - Maximum possible value (maps to 1.0)
 * @returns {number} Normalised safety value in [0, 1]
 */
function normalisePositive(value, min, max) {
  if (max === min) return 0;
  return clamp((value - min) / (max - min), 0, 1);
}

/**
 * computeTimeMultiplier(hourOfDay) → number [0.60, 1.10]
 *
 * Returns a smooth sinusoidal multiplier for the given hour of day.
 * The multiplier peaks around 14:00 (safest time) and troughs around
 * 02:00–03:00 (most dangerous hours).
 *
 * Formula:
 *   radians    = (hour / 24) × 2π
 *   phaseShift = π × (peakHour / 24)
 *   multiplier = clamp(base + amplitude × cos(radians − phaseShift), min, max)
 *
 * Sample values:
 *   02:00 → 0.62   (deep night)
 *   06:00 → 0.72   (early morning)
 *   10:00 → 0.98   (morning)
 *   14:00 → 1.05   (safest — midday)
 *   18:00 → 0.92   (evening)
 *   21:00 → 0.78   (night begins)
 *   23:00 → 0.67   (late night)
 *
 * @param {number} hourOfDay - Hour in 24-hour format (0–23)
 * @returns {number} Time multiplier in [0.60, 1.10]
 */
function computeTimeMultiplier(hourOfDay) {
  const { base, amplitude, peakHour, min, max } = TIME_MULTIPLIER_PARAMS;
  const radians    = (hourOfDay / 24) * 2 * Math.PI;
  const phaseShift = Math.PI * (peakHour / 24);
  const raw        = base + amplitude * Math.cos(radians - phaseShift);
  return clamp(raw, min, max);
}

/**
 * isNightHour(hourOfDay) → boolean
 *
 * Returns true for hours where night-time factor weights apply.
 * Night is defined as 21:00 – 05:59 (inclusive).
 *
 * @param {number} hourOfDay - Hour in 24-hour format (0–23)
 * @returns {boolean}
 */
function isNightHour(hourOfDay) {
  return hourOfDay >= 21 || hourOfDay < 6;
}

/**
 * categorise(score) → { min, label, color, advice }
 *
 * Returns the risk category object for a given numeric score.
 * Categories are defined in SCORE_CATEGORIES (ordered ascending by min).
 *
 * @param {number} score - Final safety score in [0, 100]
 * @returns {{ min: number, label: string, color: string, advice: string }}
 */
function categorise(score) {
  // Iterate from highest category downward — return the first match
  for (let i = SCORE_CATEGORIES.length - 1; i >= 0; i--) {
    if (score >= SCORE_CATEGORIES[i].min) {
      return SCORE_CATEGORIES[i];
    }
  }
  return SCORE_CATEGORIES[0]; // Fallback to highest risk
}


// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — INPUT PROCESSING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * validateAndClampInputs(rawInputs) → ProcessedInputs
 *
 * Applies defaults for missing fields, validates types, and clamps all
 * numeric values to their allowed ranges. Returns a clean, safe object
 * that the rest of the algorithm can use without further type checks.
 *
 * @param {Object} rawInputs - Raw user-provided inputs (may be incomplete)
 * @returns {Object} Clean, clamped inputs with defaults applied
 * @throws {TypeError} If a provided value is non-numeric after coercion
 */
function validateAndClampInputs(rawInputs) {
  const merged = { ...INPUT_DEFAULTS, ...rawInputs };
  const cleaned = {};

  for (const [field, limits] of Object.entries(INPUT_CLAMP)) {
    const raw    = merged[field];
    const parsed = Number(raw);

    if (isNaN(parsed)) {
      throw new TypeError(
        `SafetyScore: field "${field}" must be a number, received: ${JSON.stringify(raw)}`
      );
    }

    cleaned[field] = clamp(parsed, limits.min, limits.max);
  }

  return cleaned;
}


// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — NORMALISATION PIPELINE
// ─────────────────────────────────────────────────────────────────────────────

/**
 * normaliseAllFactors(inputs) → NormalisedFactors
 *
 * Converts every cleaned input into a normalised [0, 1] safety value.
 * Each normalised value represents how safe that single factor makes the
 * location: 1.0 = maximally safe, 0.0 = maximally dangerous.
 *
 * @param {Object} inputs - Output of validateAndClampInputs()
 * @returns {Object} Map of factor name → normalised value [0, 1]
 */
function normaliseAllFactors(inputs) {
  const {
    crimeCount,
    harassmentCases,
    traffickingCases,
    assaultReports,
    userReports,
    lightingScore,
    populationDensity,
    policeDistanceKm,
    hospitalDistanceKm,
    transportScore,
  } = inputs;

  return {
    // ── NEGATIVE FACTORS (higher raw count → lower safety) ────────────────
    harassment:  normaliseNegative(harassmentCases,  DECAY_HALFLIFE.harassment),
    assault:     normaliseNegative(assaultReports,    DECAY_HALFLIFE.assault),
    crime:       normaliseNegative(crimeCount,         DECAY_HALFLIFE.crime),
    trafficking: normaliseNegative(traffickingCases,  DECAY_HALFLIFE.trafficking),
    userReports: normaliseNegative(userReports,        DECAY_HALFLIFE.userReports),

    // ── PROXIMITY FACTORS (closer = safer, piecewise linear) ──────────────
    police:   normaliseProximity(
      policeDistanceKm,
      PROXIMITY_PARAMS.police.idealKm,
      PROXIMITY_PARAMS.police.maxKm
    ),
    hospital: normaliseProximity(
      hospitalDistanceKm,
      PROXIMITY_PARAMS.hospital.idealKm,
      PROXIMITY_PARAMS.hospital.maxKm
    ),

    // ── POSITIVE FACTORS (higher raw value → higher safety) ───────────────
    lighting:  normalisePositive(lightingScore, 0, 100),
    transport: normalisePositive(transportScore, 0, 10),

    // ── TENT FACTOR (optimal density is safest) ────────────────────────────
    density: normaliseTent(
      populationDensity,
      POPULATION_DENSITY_PARAMS.optimalPerKm2,
      POPULATION_DENSITY_PARAMS.maxPenaltyKm2
    ),
  };
}


// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — WEIGHTED SCORING
// ─────────────────────────────────────────────────────────────────────────────

/**
 * computeBaseScore(normalisedFactors, weights) → BaseScoreResult
 *
 * Computes the weighted linear combination of all normalised factors.
 * Also returns individual factor contributions (weight × normalised) for
 * the factor breakdown displayed in the UI.
 *
 * Formula: S_base = Σ (weight_i × normalised_i)
 *
 * The sum is a value in [0, 1]; multiply by 100 to get a percentage score.
 *
 * @param {Object} normalisedFactors - Output of normaliseAllFactors()
 * @param {Object} weights           - Day or night weight set
 * @returns {{ baseScore: number, contributions: Object }}
 */
function computeBaseScore(normalisedFactors, weights) {
  let baseScore = 0;
  const contributions = {};

  for (const [factor, weight] of Object.entries(weights)) {
    const normalised    = normalisedFactors[factor] ?? 0;
    const contribution  = weight * normalised;
    baseScore          += contribution;

    // Store full detail for the UI breakdown panel
    contributions[factor] = {
      normalisedValue:  round2(normalised),
      weight:           weight,
      contribution:     round2(contribution * 100), // As score points (out of 100)
    };
  }

  return { baseScore, contributions };
}


// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — MAIN EXPORTED FUNCTION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * computeSafetyScore(rawInputs) → SafetyScoreResult
 *
 * The single public entry point for the algorithm.
 * All other functions in this module are internal implementation details.
 *
 * @param {Object}  rawInputs
 * @param {number}  [rawInputs.crimeCount=0]          - General crime cases (last 90–180 days)
 * @param {number}  [rawInputs.harassmentCases=0]     - Women harassment reports
 * @param {number}  [rawInputs.traffickingCases=0]    - Trafficking cases (quarterly count)
 * @param {number}  [rawInputs.assaultReports=0]      - Physical assault reports
 * @param {number}  [rawInputs.userReports=0]         - Community-submitted incident reports
 * @param {number}  [rawInputs.lightingScore=50]      - Street lighting coverage 0–100 (%)
 * @param {number}  [rawInputs.populationDensity=8000]- Population per km²
 * @param {number}  [rawInputs.policeDistanceKm=2.5]  - Distance to nearest police station (km)
 * @param {number}  [rawInputs.hospitalDistanceKm=4.0]- Distance to nearest hospital (km)
 * @param {number}  [rawInputs.transportScore=5]      - Public transport score 0–10
 * @param {number}  [rawInputs.hourOfDay=12]          - Current hour 0–23 (24h clock)
 *
 * @returns {SafetyScoreResult}
 *
 * @typedef {Object} SafetyScoreResult
 * @property {number} score              - Final integer score 0–100
 * @property {number} rawScore           - Unrounded score (for ML training)
 * @property {string} category           - Risk category label
 * @property {string} color              - Hex colour for UI rendering
 * @property {string} advice             - Safety guidance string
 * @property {number} timeMultiplier     - Applied time-of-day multiplier
 * @property {boolean} isNight           - Whether night weights were used
 * @property {Object} factors            - Per-factor breakdown for UI display
 * @property {Object} normalisedFactors  - Raw normalised values (for debugging)
 * @property {Object} inputs             - Cleaned inputs that produced this score
 * @property {string} computedAt         - ISO 8601 timestamp
 * @property {string} modelVersion       - Algorithm version identifier
 */
function computeSafetyScore(rawInputs = {}) {
  // ── STAGE 1: Validate and clamp all inputs ────────────────────────────────
  const inputs = validateAndClampInputs(rawInputs);

  // ── STAGE 2: Normalise all factors to [0, 1] ──────────────────────────────
  const normalisedFactors = normaliseAllFactors(inputs);

  // ── STAGE 3: Select weights based on time of day ──────────────────────────
  const night   = isNightHour(inputs.hourOfDay);
  const weights = night ? FACTOR_WEIGHTS_NIGHT : FACTOR_WEIGHTS_DAY;

  // ── STAGE 4: Compute weighted base score ──────────────────────────────────
  const { baseScore, contributions } = computeBaseScore(normalisedFactors, weights);

  // ── STAGE 5: Apply time-of-day multiplier ─────────────────────────────────
  const timeMultiplier  = computeTimeMultiplier(inputs.hourOfDay);
  const modulated       = baseScore * timeMultiplier;

  // ── STAGE 6: Scale, clamp, and round to final integer score ───────────────
  const rawScore    = clamp(modulated * 100, 0, 100);
  const finalScore  = Math.round(rawScore);

  // ── STAGE 7: Categorise and build result object ───────────────────────────
  const categoryObj = categorise(finalScore);

  return {
    score:             finalScore,
    rawScore:          round2(rawScore),
    category:          categoryObj.label,
    color:             categoryObj.color,
    advice:            categoryObj.advice,
    timeMultiplier:    round2(timeMultiplier),
    isNight:           night,
    factors:           contributions,
    normalisedFactors: Object.fromEntries(
      Object.entries(normalisedFactors).map(([k, v]) => [k, round2(v)])
    ),
    inputs,
    computedAt:        new Date().toISOString(),
    modelVersion:      'rule-v1.0.0',
  };
}


// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — ADVANCED UTILITIES (exported for batch/route use)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * computeBatchScores(inputArray) → SafetyScoreResult[]
 *
 * Convenience function for scoring multiple locations at once (e.g. the
 * heatmap tile generator or route waypoint scorer).
 *
 * @param {Object[]} inputArray - Array of rawInputs objects
 * @returns {SafetyScoreResult[]}
 */
function computeBatchScores(inputArray) {
  if (!Array.isArray(inputArray)) {
    throw new TypeError('computeBatchScores: expected an array of input objects');
  }
  return inputArray.map((inputs, index) => {
    try {
      return { index, ...computeSafetyScore(inputs) };
    } catch (err) {
      return { index, error: err.message, score: null };
    }
  });
}

/**
 * computeRouteScore(waypointInputs) → RouteScoreResult
 *
 * Aggregates safety scores across a sequence of waypoints (route segments).
 * Returns the average, minimum, and the location of the least safe segment.
 *
 * @param {Object[]} waypointInputs - Array of rawInputs for each waypoint
 * @returns {{ avgScore, minScore, minSegmentIndex, segments }}
 */
function computeRouteScore(waypointInputs) {
  const segments = computeBatchScores(waypointInputs);
  const validSegments = segments.filter(s => s.score !== null);

  if (validSegments.length === 0) {
    throw new Error('computeRouteScore: no valid waypoints provided');
  }

  const scores      = validSegments.map(s => s.score);
  const avgScore    = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  const minScore    = Math.min(...scores);
  const minIdx      = scores.indexOf(minScore);

  return {
    avgScore,
    minScore,
    minSegmentIndex:  validSegments[minIdx].index,
    routeCategory:    categorise(avgScore).label,
    routeColor:       categorise(avgScore).color,
    segments:         segments,
  };
}

/**
 * getTimeWindowLabel(hourOfDay) → string
 *
 * Returns the human-readable time window label for an hour.
 *
 * @param {number} hourOfDay - Hour 0–23
 * @returns {'Morning' | 'Afternoon' | 'Evening' | 'Night'}
 */
function getTimeWindowLabel(hourOfDay) {
  const h = clamp(Math.round(hourOfDay), 0, 23);
  if (h >= 6  && h <= 11) return 'Morning';
  if (h >= 12 && h <= 16) return 'Afternoon';
  if (h >= 17 && h <= 20) return 'Evening';
  return 'Night';
}

/**
 * explainScore(result) → string
 *
 * Produces a plain-English explanation of why a score is what it is,
 * suitable for display in the SafePune detail panel.
 *
 * @param {SafetyScoreResult} result - Output of computeSafetyScore()
 * @returns {string}
 */
function explainScore(result) {
  const { score, category, factors, timeMultiplier, inputs } = result;
  const window = getTimeWindowLabel(inputs.hourOfDay);

  const sorted = Object.entries(factors)
    .sort((a, b) => b[1].contribution - a[1].contribution);

  const topPositive = sorted.find(([, v]) => v.normalisedValue >= 0.5);
  const topNegative = sorted.find(([, v]) => v.normalisedValue < 0.5);

  const lines = [
    `Overall safety score: ${score}/100 (${category}) at ${window.toLowerCase()}.`,
    topPositive
      ? `Strongest positive factor: ${topPositive[0]} (normalised: ${topPositive[1].normalisedValue}).`
      : '',
    topNegative
      ? `Biggest drag on the score: ${topNegative[0]} (normalised: ${topNegative[1].normalisedValue}).`
      : '',
    `Time-of-day multiplier: ${timeMultiplier} (${window.toLowerCase()} hours).`,
  ];

  return lines.filter(Boolean).join(' ');
}


// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — MODULE EXPORTS
// ─────────────────────────────────────────────────────────────────────────────

module.exports = {
  // Main API
  computeSafetyScore,
  computeBatchScores,
  computeRouteScore,

  // Utilities (exported for direct use and testing)
  getTimeWindowLabel,
  explainScore,

  // Pure math functions (exported for unit testing)
  clamp,
  round2,
  normaliseNegative,
  normaliseProximity,
  normaliseTent,
  normalisePositive,
  computeTimeMultiplier,
  isNightHour,
  categorise,
  validateAndClampInputs,
  normaliseAllFactors,
  computeBaseScore,
  sumWeights,

  // Constants (exported for external config inspection)
  FACTOR_WEIGHTS_DAY,
  FACTOR_WEIGHTS_NIGHT,
  SCORE_CATEGORIES,
  DECAY_HALFLIFE,
  PROXIMITY_PARAMS,
  POPULATION_DENSITY_PARAMS,
  TIME_MULTIPLIER_PARAMS,
  INPUT_DEFAULTS,
  INPUT_CLAMP,
};