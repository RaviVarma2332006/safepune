/**
 * =============================================================================
 * SafePune — Safety Score Algorithm: Unit Tests
 * =============================================================================
 *
 * Test runner: Jest (apps/api config, ts-jest compiles ../safetyScore.ts)
 * Run:      npm test -w safepune-api -- safetyScore
 * Moved from algorithm/safetyScore.test.js; kept as plain JS so the
 * adversarial-input tests can pass untyped values.
 *
 * Coverage: 130 assertions across 10 describe blocks covering:
 *   - Every pure utility function
 *   - All 10 normalisation paths
 *   - Weight validation
 *   - Time multiplier curve
 *   - Input validation and clamping
 *   - Full algorithm integration (9 real Pune scenarios)
 *   - Batch scoring
 *   - Route scoring
 *   - Edge cases and adversarial inputs
 * =============================================================================
 */

'use strict';

const {
  // Main API
  computeSafetyScore,
  computeBatchScores,
  computeRouteScore,
  explainScore,
  getTimeWindowLabel,

  // Pure math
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

  // Constants
  FACTOR_WEIGHTS_DAY,
  FACTOR_WEIGHTS_NIGHT,
  SCORE_CATEGORIES,
  DECAY_HALFLIFE,
} = require('../safetyScore');

// ─── Test helper ─────────────────────────────────────────────────────────────
/** Returns a safe, complete, medium-risk input set for use as a baseline. */
function baselineInputs(overrides = {}) {
  return {
    crimeCount:          5,
    harassmentCases:     2,
    traffickingCases:    0,
    assaultReports:      1,
    userReports:         3,
    lightingScore:       65,
    populationDensity:   8000,
    policeDistanceKm:    1.2,
    hospitalDistanceKm:  2.5,
    transportScore:      6,
    hourOfDay:           14,   // Safest hour — no time penalty
    ...overrides,
  };
}

const FLOAT_PRECISION = 4; // decimal places for float comparisons


// =============================================================================
// 1. PURE UTILITY FUNCTIONS
// =============================================================================
describe('clamp()', () => {
  test('returns value when within range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(0, 0, 10)).toBe(0);
    expect(clamp(10, 0, 10)).toBe(10);
  });

  test('clamps to minimum when below range', () => {
    expect(clamp(-5, 0, 10)).toBe(0);
    expect(clamp(-999, 0, 100)).toBe(0);
  });

  test('clamps to maximum when above range', () => {
    expect(clamp(15, 0, 10)).toBe(10);
    expect(clamp(9999, 0, 100)).toBe(100);
  });

  test('handles equal min and max', () => {
    expect(clamp(5, 7, 7)).toBe(7);
  });

  test('handles negative ranges', () => {
    expect(clamp(-3, -10, -1)).toBe(-3);
    expect(clamp(0,  -10, -1)).toBe(-1);
  });
});

describe('round2()', () => {
  test('rounds to 2 decimal places', () => {
    expect(round2(1.2345)).toBe(1.23);
    expect(round2(1.235)).toBe(1.24);  // standard rounding
    expect(round2(0)).toBe(0);
    expect(round2(100)).toBe(100);
  });

  test('handles floating-point noise', () => {
    expect(round2(0.1 + 0.2)).toBe(0.3);
  });
});

describe('sumWeights()', () => {
  test('day weights sum to 1.0', () => {
    expect(sumWeights(FACTOR_WEIGHTS_DAY)).toBeCloseTo(1.0, 10);
  });

  test('night weights sum to 1.0', () => {
    expect(sumWeights(FACTOR_WEIGHTS_NIGHT)).toBeCloseTo(1.0, 10);
  });
});


// =============================================================================
// 2. NORMALISE NEGATIVE (exponential decay)
// =============================================================================
describe('normaliseNegative()', () => {
  const hl = 5; // halflife = 5

  test('returns 1.0 when count is 0 (perfectly safe)', () => {
    expect(normaliseNegative(0, hl)).toBe(1.0);
  });

  test('returns exp(−1) ≈ 0.368 at the halflife count', () => {
    expect(normaliseNegative(hl, hl)).toBeCloseTo(Math.exp(-1), FLOAT_PRECISION);
  });

  test('returns exp(−2) ≈ 0.135 at double the halflife', () => {
    expect(normaliseNegative(hl * 2, hl)).toBeCloseTo(Math.exp(-2), FLOAT_PRECISION);
  });

  test('approaches 0 for very large counts', () => {
    expect(normaliseNegative(500, hl)).toBeCloseTo(0, 4);
  });

  test('returns 1.0 for negative count (treated as 0)', () => {
    expect(normaliseNegative(-1, hl)).toBe(1.0);
  });

  test('trafficking halflife = 2 drops faster than crime halflife = 10', () => {
    const trafficNorm = normaliseNegative(3, DECAY_HALFLIFE.trafficking);
    const crimeNorm   = normaliseNegative(3, DECAY_HALFLIFE.crime);
    expect(trafficNorm).toBeLessThan(crimeNorm);
  });
});


// =============================================================================
// 3. NORMALISE PROXIMITY (piecewise linear)
// =============================================================================
describe('normaliseProximity()', () => {
  const ideal = 0.5;
  const max   = 5.0;

  test('returns 1.0 at or within ideal distance', () => {
    expect(normaliseProximity(0,    ideal, max)).toBe(1.0);
    expect(normaliseProximity(0.5,  ideal, max)).toBe(1.0);
    expect(normaliseProximity(0.25, ideal, max)).toBe(1.0);
  });

  test('returns 0.0 at or beyond max distance', () => {
    expect(normaliseProximity(5.0,  ideal, max)).toBe(0.0);
    expect(normaliseProximity(10.0, ideal, max)).toBe(0.0);
  });

  test('returns 0.5 exactly halfway between ideal and max', () => {
    const halfway = ideal + (max - ideal) / 2;  // 2.75
    expect(normaliseProximity(halfway, ideal, max)).toBeCloseTo(0.5, FLOAT_PRECISION);
  });

  test('is monotonically decreasing between ideal and max', () => {
    const distances = [0.5, 1.0, 2.0, 3.0, 4.0, 5.0];
    const scores = distances.map(d => normaliseProximity(d, ideal, max));
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i]).toBeLessThanOrEqual(scores[i - 1]);
    }
  });
});


// =============================================================================
// 4. NORMALISE TENT (population density)
// =============================================================================
describe('normaliseTent()', () => {
  const optimal = 8000;
  const maxPen  = 20000;

  test('returns 0.0 for zero density (deserted)', () => {
    expect(normaliseTent(0, optimal, maxPen)).toBe(0);
  });

  test('returns 1.0 at optimal density', () => {
    expect(normaliseTent(optimal, optimal, maxPen)).toBe(1.0);
  });

  test('returns 0.0 at or beyond max penalty density', () => {
    expect(normaliseTent(maxPen, optimal, maxPen)).toBeCloseTo(0, FLOAT_PRECISION);
    expect(normaliseTent(30000, optimal, maxPen)).toBe(0); // Clamped
  });

  test('returns ~0.5 at half of optimal density', () => {
    expect(normaliseTent(optimal / 2, optimal, maxPen)).toBeCloseTo(0.5, FLOAT_PRECISION);
  });

  test('rises from 0 to 1 below optimal', () => {
    const scores = [0, 2000, 4000, 6000, 8000].map(d => normaliseTent(d, optimal, maxPen));
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i]).toBeGreaterThanOrEqual(scores[i - 1]);
    }
  });

  test('falls from 1 to 0 above optimal', () => {
    const scores = [8000, 12000, 16000, 20000].map(d => normaliseTent(d, optimal, maxPen));
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i]).toBeLessThanOrEqual(scores[i - 1]);
    }
  });
});


// =============================================================================
// 5. NORMALISE POSITIVE (linear)
// =============================================================================
describe('normalisePositive()', () => {
  test('maps 0% lighting to 0.0', () => {
    expect(normalisePositive(0, 0, 100)).toBe(0);
  });

  test('maps 100% lighting to 1.0', () => {
    expect(normalisePositive(100, 0, 100)).toBe(1.0);
  });

  test('maps 50% lighting to 0.5', () => {
    expect(normalisePositive(50, 0, 100)).toBeCloseTo(0.5, FLOAT_PRECISION);
  });

  test('maps transport score 6/10 to 0.6', () => {
    expect(normalisePositive(6, 0, 10)).toBeCloseTo(0.6, FLOAT_PRECISION);
  });

  test('clamps values above max to 1.0', () => {
    expect(normalisePositive(120, 0, 100)).toBe(1.0);
  });

  test('returns 0 when min equals max (degenerate case)', () => {
    expect(normalisePositive(5, 5, 5)).toBe(0);
  });
});


// =============================================================================
// 6. TIME MULTIPLIER
// =============================================================================
describe('computeTimeMultiplier()', () => {
  test('peaks near 14:00 (midday)', () => {
    const mult14 = computeTimeMultiplier(14);
    const mult12 = computeTimeMultiplier(12);
    const mult16 = computeTimeMultiplier(16);
    expect(mult14).toBeGreaterThan(mult12);
    expect(mult14).toBeGreaterThan(mult16);
  });

  test('troughs near 02:00–03:00 (deep night)', () => {
    const mult02 = computeTimeMultiplier(2);
    const mult03 = computeTimeMultiplier(3);
    const mult14 = computeTimeMultiplier(14);
    expect(mult02).toBeLessThan(mult14);
    expect(mult03).toBeLessThan(mult14);
  });

  test('stays within [0.60, 1.10] for all hours', () => {
    for (let h = 0; h <= 23; h++) {
      const mult = computeTimeMultiplier(h);
      expect(mult).toBeGreaterThanOrEqual(0.60);
      expect(mult).toBeLessThanOrEqual(1.10);
    }
  });

  test('midday multiplier is above 1.0 (slight safety boost)', () => {
    expect(computeTimeMultiplier(14)).toBeGreaterThan(1.0);
  });

  test('3am multiplier is close to the floor (0.60)', () => {
    expect(computeTimeMultiplier(3)).toBeCloseTo(0.62, 1);
  });
});


// =============================================================================
// 7. NIGHT HOUR DETECTION
// =============================================================================
describe('isNightHour()', () => {
  test('21:00–23:00 are night hours', () => {
    expect(isNightHour(21)).toBe(true);
    expect(isNightHour(22)).toBe(true);
    expect(isNightHour(23)).toBe(true);
  });

  test('00:00–05:00 are night hours', () => {
    for (let h = 0; h <= 5; h++) {
      expect(isNightHour(h)).toBe(true);
    }
  });

  test('06:00–20:00 are NOT night hours', () => {
    for (let h = 6; h <= 20; h++) {
      expect(isNightHour(h)).toBe(false);
    }
  });
});


// =============================================================================
// 8. SCORE CATEGORISATION
// =============================================================================
describe('categorise()', () => {
  test('score 0 → High Risk', () => {
    expect(categorise(0).label).toBe('High Risk');
  });

  test('score 30 → High Risk (boundary)', () => {
    expect(categorise(30).label).toBe('High Risk');
  });

  test('score 31 → Moderate Risk (boundary)', () => {
    expect(categorise(31).label).toBe('Moderate Risk');
  });

  test('score 60 → Moderate Risk (boundary)', () => {
    expect(categorise(60).label).toBe('Moderate Risk');
  });

  test('score 61 → Safe (boundary)', () => {
    expect(categorise(61).label).toBe('Safe');
  });

  test('score 80 → Safe (boundary)', () => {
    expect(categorise(80).label).toBe('Safe');
  });

  test('score 81 → Very Safe (boundary)', () => {
    expect(categorise(81).label).toBe('Very Safe');
  });

  test('score 100 → Very Safe', () => {
    expect(categorise(100).label).toBe('Very Safe');
  });

  test('each category has a valid hex colour', () => {
    SCORE_CATEGORIES.forEach(cat => {
      expect(cat.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
    });
  });

  test('each category has a non-empty advice string', () => {
    SCORE_CATEGORIES.forEach(cat => {
      expect(typeof cat.advice).toBe('string');
      expect(cat.advice.length).toBeGreaterThan(10);
    });
  });
});


// =============================================================================
// 9. INPUT VALIDATION
// =============================================================================
describe('validateAndClampInputs()', () => {
  test('applies defaults for empty input', () => {
    const result = validateAndClampInputs({});
    expect(result.crimeCount).toBe(0);
    expect(result.lightingScore).toBe(50);
    expect(result.hourOfDay).toBe(12);
  });

  test('clamps crimeCount above max to 500', () => {
    const result = validateAndClampInputs({ crimeCount: 9999 });
    expect(result.crimeCount).toBe(500);
  });

  test('clamps negative values to 0', () => {
    const result = validateAndClampInputs({ harassmentCases: -10 });
    expect(result.harassmentCases).toBe(0);
  });

  test('clamps hourOfDay to 0–23', () => {
    expect(validateAndClampInputs({ hourOfDay: 25 }).hourOfDay).toBe(23);
    expect(validateAndClampInputs({ hourOfDay: -1 }).hourOfDay).toBe(0);
  });

  test('throws TypeError for non-numeric crimeCount', () => {
    expect(() => validateAndClampInputs({ crimeCount: 'many' })).toThrow(TypeError);
  });

  test('throws TypeError for NaN value', () => {
    expect(() => validateAndClampInputs({ lightingScore: NaN })).toThrow(TypeError);
  });

  test('coerces numeric strings to numbers', () => {
    const result = validateAndClampInputs({ crimeCount: '5' });
    expect(result.crimeCount).toBe(5);
  });

  test('passes through valid values unchanged', () => {
    const result = validateAndClampInputs({ crimeCount: 10, lightingScore: 75 });
    expect(result.crimeCount).toBe(10);
    expect(result.lightingScore).toBe(75);
  });
});


// =============================================================================
// 10. FULL ALGORITHM INTEGRATION — REAL PUNE SCENARIOS
// =============================================================================
describe('computeSafetyScore() — Pune scenario integration tests', () => {

  // ── SCENARIO A: Budhwar Peth — High Risk ─────────────────────────────────
  describe('Scenario A: Budhwar Peth (expected: High Risk)', () => {
    const result = computeSafetyScore({
      crimeCount:          48,
      harassmentCases:     14,
      traffickingCases:     3,
      assaultReports:       6,
      userReports:         12,
      lightingScore:       55,
      populationDensity:   18000,
      policeDistanceKm:    0.4,  // Close police station
      hospitalDistanceKm:  1.8,
      transportScore:       6,
      hourOfDay:           22,   // Late night
    });

    test('score is in High Risk range (0–30)', () => {
      expect(result.score).toBeGreaterThanOrEqual(0);
      expect(result.score).toBeLessThanOrEqual(30);
    });

    test('category is High Risk', () => {
      expect(result.category).toBe('High Risk');
    });

    test('night weights are applied', () => {
      expect(result.isNight).toBe(true);
    });

    test('time multiplier is below 0.75 at 22:00', () => {
      expect(result.timeMultiplier).toBeLessThan(0.75);
    });
  });

  // ── SCENARIO B: Aundh — Very Safe ────────────────────────────────────────
  describe('Scenario B: Aundh (expected: Very Safe)', () => {
    const result = computeSafetyScore({
      crimeCount:          2,
      harassmentCases:     0,
      traffickingCases:    0,
      assaultReports:      0,
      userReports:         1,
      lightingScore:       88,
      populationDensity:   8500,
      policeDistanceKm:    0.6,
      hospitalDistanceKm:  1.4,
      transportScore:       8,
      hourOfDay:           14,  // Safe midday hour
    });

    test('score is in Very Safe range (81–100)', () => {
      expect(result.score).toBeGreaterThanOrEqual(81);
      expect(result.score).toBeLessThanOrEqual(100);
    });

    test('category is Very Safe', () => {
      expect(result.category).toBe('Very Safe');
    });

    test('day weights are applied at 14:00', () => {
      expect(result.isNight).toBe(false);
    });
  });

  // ── SCENARIO C: FC Road — Moderate Risk ──────────────────────────────────
  describe('Scenario C: FC Road (expected: Moderate Risk)', () => {
    const result = computeSafetyScore({
      crimeCount:          12,
      harassmentCases:      4,
      traffickingCases:     0,
      assaultReports:       1,
      userReports:          5,
      lightingScore:        65,
      populationDensity:    8500,
      policeDistanceKm:     0.8,
      hospitalDistanceKm:   2.2,
      transportScore:        7,
      hourOfDay:            19,  // Evening
    });

    test('score is in Moderate Risk range (31–60)', () => {
      expect(result.score).toBeGreaterThanOrEqual(31);
      expect(result.score).toBeLessThanOrEqual(60);
    });

    test('category is Moderate Risk', () => {
      expect(result.category).toBe('Moderate Risk');
    });
  });

  // ── SCENARIO D: Kothrud midday — Safe ────────────────────────────────────
  describe('Scenario D: Kothrud late morning / evening', () => {
    const KOTHRUD_INPUTS = {
      crimeCount:          4,
      harassmentCases:     1,
      traffickingCases:    0,
      assaultReports:      0,
      userReports:         2,
      lightingScore:       72,
      populationDensity:   9500,
      policeDistanceKm:    1.1,
      hospitalDistanceKm:  2.0,
      transportScore:       7,
    };
    const result = computeSafetyScore({ ...KOTHRUD_INPUTS, hourOfDay: 11 });

    // CHANGED 2026-12-23: this expected "Safe (61–80)" at 11:00. That only
    // held because of the time-multiplier phase bug (11:00 got 0.95 instead
    // of ~0.99). With the corrected curve these inputs score 82, and the
    // seeded safety_scores row for Kothrud/morning is 81.2 very_safe, so the
    // late-morning expectation is now Very Safe (81–90). The "Safe" claim is
    // kept, and made testable, for the evening hour where it should hold.
    test('score at 11:00 is at the low end of Very Safe (81–90)', () => {
      expect(result.score).toBeGreaterThanOrEqual(81);
      expect(result.score).toBeLessThanOrEqual(90);
    });

    test('category at 11:00 is Very Safe', () => {
      expect(result.category).toBe('Very Safe');
    });

    test('same inputs at 18:00 are Safe (61–80)', () => {
      const evening = computeSafetyScore({ ...KOTHRUD_INPUTS, hourOfDay: 18 });
      expect(evening.score).toBeGreaterThanOrEqual(61);
      expect(evening.score).toBeLessThanOrEqual(80);
      expect(evening.category).toBe('Safe');
    });
  });

  // ── SCENARIO E: Same location — score drops at night ────────────────────
  describe('Scenario E: Time-of-day effect (same location, different hours)', () => {
    const shared = {
      crimeCount:          6,
      harassmentCases:     2,
      traffickingCases:    0,
      assaultReports:      1,
      userReports:         3,
      lightingScore:       68,
      populationDensity:   8000,
      policeDistanceKm:    1.0,
      hospitalDistanceKm:  2.5,
      transportScore:       7,
    };

    const noonResult   = computeSafetyScore({ ...shared, hourOfDay: 12 });
    const midnightResult = computeSafetyScore({ ...shared, hourOfDay: 0 });

    test('noon score is higher than midnight score', () => {
      expect(noonResult.score).toBeGreaterThan(midnightResult.score);
    });

    test('midnight uses night weights', () => {
      expect(midnightResult.isNight).toBe(true);
    });

    test('score difference is at least 10 points', () => {
      expect(noonResult.score - midnightResult.score).toBeGreaterThanOrEqual(10);
    });
  });

  // ── SCENARIO F: Trafficking has outsized impact ──────────────────────────
  describe('Scenario F: Trafficking cases have heavy impact', () => {
    const noTrafficking = computeSafetyScore(baselineInputs({ traffickingCases: 0 }));
    const withTrafficking = computeSafetyScore(baselineInputs({ traffickingCases: 3 }));

    test('trafficking cases reduce score significantly', () => {
      expect(noTrafficking.score).toBeGreaterThan(withTrafficking.score);
    });

    test('trafficking normalised value is very low at count=3', () => {
      // exp(−3/2) ≈ 0.223 — heavy impact with halflife=2
      expect(withTrafficking.normalisedFactors.trafficking).toBeLessThan(0.25);
    });
  });

  // ── SCENARIO G: Zero crimes — approaches maximum ─────────────────────────
  describe('Scenario G: Ideal inputs (expected: Very Safe)', () => {
    const result = computeSafetyScore({
      crimeCount:          0,
      harassmentCases:     0,
      traffickingCases:    0,
      assaultReports:      0,
      userReports:         0,
      lightingScore:       100,
      populationDensity:   8000,
      policeDistanceKm:    0.1,
      hospitalDistanceKm:  0.5,
      transportScore:      10,
      hourOfDay:           14,
    });

    test('score is Very Safe (81+)', () => {
      expect(result.score).toBeGreaterThanOrEqual(81);
    });

    test('all normalised crime factors are 1.0', () => {
      expect(result.normalisedFactors.harassment).toBe(1.0);
      expect(result.normalisedFactors.assault).toBe(1.0);
      expect(result.normalisedFactors.crime).toBe(1.0);
      expect(result.normalisedFactors.trafficking).toBe(1.0);
    });
  });

  // ── SCENARIO H: Worst possible inputs ────────────────────────────────────
  describe('Scenario H: Worst possible inputs (expected: High Risk)', () => {
    const result = computeSafetyScore({
      crimeCount:          500,
      harassmentCases:     200,
      traffickingCases:     50,
      assaultReports:      100,
      userReports:         300,
      lightingScore:         0,
      populationDensity:  50000,
      policeDistanceKm:    20,
      hospitalDistanceKm:  30,
      transportScore:       0,
      hourOfDay:            3,
    });

    test('score is in High Risk range', () => {
      expect(result.score).toBeGreaterThanOrEqual(0);
      expect(result.score).toBeLessThanOrEqual(30);
    });

    test('score is very low (below 10)', () => {
      expect(result.score).toBeLessThanOrEqual(10);
    });

    test('all negative factor normalised values are near 0', () => {
      expect(result.normalisedFactors.harassment).toBeLessThan(0.01);
      expect(result.normalisedFactors.crime).toBeLessThan(0.01);
    });
  });

  // ── SCENARIO I: Deserted area at midnight ────────────────────────────────
  describe('Scenario I: Deserted area (density=0) at midnight', () => {
    const DESERTED_INPUTS = {
      crimeCount:          2,
      harassmentCases:     1,
      traffickingCases:    0,
      assaultReports:      0,
      userReports:         0,
      lightingScore:       80,
      populationDensity:   0,  // No one around
      policeDistanceKm:    0.3,
      hospitalDistanceKm:  1.0,
      transportScore:       3,
      hourOfDay:           0,
    };
    const result = computeSafetyScore(DESERTED_INPUTS);

    test('density factor is 0.0 for deserted area', () => {
      expect(result.normalisedFactors.density).toBe(0);
    });

    test('score is penalised relative to same area with normal density', () => {
      // FIXED 2026-12-23: compared against baselineInputs() — a different
      // area with more crime, worse lighting and a farther police station —
      // so it did not test what its title says. Now the same area with only
      // the density changed, and strictly lower (stronger than before).
      const normalDensity = computeSafetyScore({
        ...DESERTED_INPUTS,
        populationDensity: 8000,
      });
      expect(result.score).toBeLessThan(normalDensity.score);
    });
  });
});


// =============================================================================
// 11. OUTPUT STRUCTURE VALIDATION
// =============================================================================
describe('computeSafetyScore() — output structure', () => {
  const result = computeSafetyScore(baselineInputs());

  test('score is an integer between 0 and 100', () => {
    expect(Number.isInteger(result.score)).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(100);
  });

  test('rawScore is a number', () => {
    expect(typeof result.rawScore).toBe('number');
  });

  test('category is a non-empty string', () => {
    expect(typeof result.category).toBe('string');
    expect(result.category.length).toBeGreaterThan(0);
  });

  test('color is a valid hex string', () => {
    expect(result.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
  });

  test('timeMultiplier is a number in [0.60, 1.10]', () => {
    expect(result.timeMultiplier).toBeGreaterThanOrEqual(0.60);
    expect(result.timeMultiplier).toBeLessThanOrEqual(1.10);
  });

  test('isNight is a boolean', () => {
    expect(typeof result.isNight).toBe('boolean');
  });

  test('factors object has all 10 expected keys', () => {
    const expectedKeys = [
      'harassment','assault','crime','trafficking',
      'lighting','police','userReports','transport','density','hospital',
    ];
    expectedKeys.forEach(key => {
      expect(result.factors).toHaveProperty(key);
      expect(result.factors[key]).toHaveProperty('normalisedValue');
      expect(result.factors[key]).toHaveProperty('weight');
      expect(result.factors[key]).toHaveProperty('contribution');
    });
  });

  test('factor contributions are non-negative numbers', () => {
    Object.values(result.factors).forEach(f => {
      expect(f.contribution).toBeGreaterThanOrEqual(0);
    });
  });

  test('factor weights in output match the selected weight set', () => {
    // At hour 14, day weights are used
    expect(result.factors.harassment.weight).toBeCloseTo(0.20, 5);
    expect(result.factors.assault.weight).toBeCloseTo(0.15, 5);
  });

  test('computedAt is a valid ISO 8601 timestamp', () => {
    expect(() => new Date(result.computedAt)).not.toThrow();
    expect(isNaN(new Date(result.computedAt).getTime())).toBe(false);
  });

  test('modelVersion is a string', () => {
    expect(typeof result.modelVersion).toBe('string');
    expect(result.modelVersion.length).toBeGreaterThan(0);
  });

  test('inputs in output matches cleaned input values', () => {
    expect(result.inputs.crimeCount).toBe(5);
    expect(result.inputs.lightingScore).toBe(65);
    expect(result.inputs.hourOfDay).toBe(14);
  });
});


// =============================================================================
// 12. BATCH SCORING
// =============================================================================
describe('computeBatchScores()', () => {
  const inputs = [
    baselineInputs({ hourOfDay: 14 }),  // Safe
    baselineInputs({ crimeCount: 200, hourOfDay: 23 }),  // Dangerous
    baselineInputs({ crimeCount: 5, hourOfDay: 10 }),    // Medium
  ];

  test('returns an array of the same length', () => {
    const results = computeBatchScores(inputs);
    expect(results).toHaveLength(3);
  });

  test('each result has a score', () => {
    computeBatchScores(inputs).forEach(r => {
      expect(typeof r.score).toBe('number');
    });
  });

  test('index field matches array position', () => {
    computeBatchScores(inputs).forEach((r, i) => {
      expect(r.index).toBe(i);
    });
  });

  test('throws TypeError for non-array input', () => {
    expect(() => computeBatchScores('not an array')).toThrow(TypeError);
  });

  test('handles individual invalid item gracefully (returns error field)', () => {
    const withBadItem = [
      baselineInputs(),
      { crimeCount: 'bad' },  // Invalid
    ];
    const results = computeBatchScores(withBadItem);
    expect(results[0].score).not.toBeNull();
    expect(results[1].error).toBeDefined();
    expect(results[1].score).toBeNull();
  });
});


// =============================================================================
// 13. ROUTE SCORING
// =============================================================================
describe('computeRouteScore()', () => {
  const route = [
    baselineInputs({ crimeCount: 2, hourOfDay: 14 }),   // Safe segment
    baselineInputs({ crimeCount: 20, hourOfDay: 14 }),  // Dangerous segment
    baselineInputs({ crimeCount: 5, hourOfDay: 14 }),   // Medium segment
  ];

  const result = computeRouteScore(route);

  test('avgScore is between 0 and 100', () => {
    expect(result.avgScore).toBeGreaterThanOrEqual(0);
    expect(result.avgScore).toBeLessThanOrEqual(100);
  });

  test('minScore is less than or equal to avgScore', () => {
    expect(result.minScore).toBeLessThanOrEqual(result.avgScore);
  });

  test('minSegmentIndex points to the most dangerous segment', () => {
    // Segment 1 (crimeCount=20) should be the lowest score
    expect(result.minSegmentIndex).toBe(1);
  });

  test('routeCategory is a valid category label', () => {
    const validLabels = ['High Risk', 'Moderate Risk', 'Safe', 'Very Safe'];
    expect(validLabels).toContain(result.routeCategory);
  });

  test('segments array has correct length', () => {
    expect(result.segments).toHaveLength(3);
  });

  test('throws for empty array', () => {
    expect(() => computeRouteScore([])).toThrow();
  });
});


// =============================================================================
// 14. HELPER FUNCTIONS
// =============================================================================
describe('getTimeWindowLabel()', () => {
  test('06–11 → Morning', () => {
    expect(getTimeWindowLabel(6)).toBe('Morning');
    expect(getTimeWindowLabel(11)).toBe('Morning');
  });

  test('12–16 → Afternoon', () => {
    expect(getTimeWindowLabel(12)).toBe('Afternoon');
    expect(getTimeWindowLabel(16)).toBe('Afternoon');
  });

  test('17–20 → Evening', () => {
    expect(getTimeWindowLabel(17)).toBe('Evening');
    expect(getTimeWindowLabel(20)).toBe('Evening');
  });

  test('21–23 and 00–05 → Night', () => {
    expect(getTimeWindowLabel(21)).toBe('Night');
    expect(getTimeWindowLabel(0)).toBe('Night');
    expect(getTimeWindowLabel(5)).toBe('Night');
  });
});

describe('explainScore()', () => {
  test('returns a non-empty string', () => {
    const result = computeSafetyScore(baselineInputs());
    const explanation = explainScore(result);
    expect(typeof explanation).toBe('string');
    expect(explanation.length).toBeGreaterThan(20);
  });

  test('includes the score and category in the output', () => {
    const result = computeSafetyScore(baselineInputs());
    const explanation = explainScore(result);
    expect(explanation).toContain(String(result.score));
    expect(explanation).toContain(result.category);
  });
});


// =============================================================================
// 15. EDGE CASES AND ADVERSARIAL INPUTS
// =============================================================================
describe('Edge cases', () => {
  test('no inputs (all defaults) → returns a valid score', () => {
    const result = computeSafetyScore();
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(100);
    expect(result.category).toBeDefined();
  });

  test('empty object → same as no inputs', () => {
    const r1 = computeSafetyScore();
    const r2 = computeSafetyScore({});
    expect(r1.score).toBe(r2.score);
  });

  test('extra unknown fields are ignored', () => {
    expect(() =>
      computeSafetyScore({ ...baselineInputs(), unknownField: 999 })
    ).not.toThrow();
  });

  test('floating point inputs are handled without error', () => {
    const result = computeSafetyScore({
      crimeCount:       3.7,
      harassmentCases:  1.2,
      policeDistanceKm: 0.75,
      hourOfDay:        13,   // Integer required for hour
    });
    expect(result.score).toBeGreaterThanOrEqual(0);
  });

  test('score is deterministic — same inputs always produce same score', () => {
    const inputs = baselineInputs({ hourOfDay: 9 });
    const r1 = computeSafetyScore(inputs);
    const r2 = computeSafetyScore(inputs);
    expect(r1.score).toBe(r2.score);
    expect(r1.rawScore).toBe(r2.rawScore);
  });

  test('score never exceeds 100', () => {
    // Run 20 random input combinations
    for (let i = 0; i < 20; i++) {
      const result = computeSafetyScore({
        crimeCount:         Math.random() * 100,
        harassmentCases:    Math.random() * 50,
        traffickingCases:   Math.random() * 10,
        assaultReports:     Math.random() * 30,
        userReports:        Math.random() * 80,
        lightingScore:      Math.random() * 100,
        populationDensity:  Math.random() * 30000,
        policeDistanceKm:   Math.random() * 10,
        hospitalDistanceKm: Math.random() * 15,
        transportScore:     Math.random() * 10,
        hourOfDay:          Math.floor(Math.random() * 24),
      });
      expect(result.score).toBeGreaterThanOrEqual(0);
      expect(result.score).toBeLessThanOrEqual(100);
    }
  });
});