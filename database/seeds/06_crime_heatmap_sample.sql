-- =============================================================================
-- SafePune — Seed 06: SYNTHETIC crime sample for the heatmap and live scores
-- =============================================================================
--
--   ███  SYNTHETIC DEMO DATA — NOT REAL CRIME STATISTICS  ███
--
-- Why: the real seed (04_crime_sample.sql) has only 38 geolocated
-- ward-month rows, all from 2023–24. Live scoring looks at the last 6 months
-- within ~1 km, and the heatmap needs a few hundred points, so without this
-- file both would be empty. The UI labels these points "Sample data".
--
-- What: ~30 real Pune areas × 6 crime types × the last 6 calendar months
-- (relative to the day the seed runs). Each row is one ward-month aggregate,
-- the same shape as the real data, placed at a jittered point within ±~550 m
-- of the area's centre.
--
-- Deterministic: no random(). Every count and offset comes from md5() of a
-- fixed key (area|type|month|purpose), so re-running gives identical rows
-- (only the calendar months shift with CURRENT_DATE).
--
-- Marked so it can be found and removed:
--   source           = 'manual'
--   is_estimated     = TRUE
--   is_verified      = FALSE
--   source_reference = 'SYNTHETIC DEMO DATA (seeds/06_crime_heatmap_sample.sql)'
--
--   DELETE FROM crime_records WHERE source_reference LIKE 'SYNTHETIC DEMO DATA%';
--
-- intensity 1 (quiet residential) … 5 (dense old-city / transit hub). The
-- figures are illustrative only and say nothing about any real area.
-- =============================================================================

-- Uniform [0, 1) from a text key, via md5 (stable across runs and machines).
CREATE FUNCTION pg_temp.u01(key TEXT) RETURNS DOUBLE PRECISION
LANGUAGE sql IMMUTABLE AS $$
  SELECT ('x' || substr(md5(key), 1, 8))::bit(32)::bigint / 4294967296.0
$$;

WITH areas(name, lat, lng, intensity) AS (
  VALUES
    -- Old city core
    ('Budhwar Peth',      18.5147, 73.8553, 5),
    ('Kasba Peth',        18.5196, 73.8580, 4),
    ('Shukrawar Peth',    18.5110, 73.8560, 4),
    ('Ganj Peth',         18.5040, 73.8650, 4),
    ('Swargate',          18.5018, 73.8636, 5),
    ('Pune Station',      18.5286, 73.8743, 5),
    ('Camp (MG Road)',    18.5167, 73.8790, 3),
    -- Central / west
    ('Shivajinagar',      18.5308, 73.8474, 3),
    ('FC Road',           18.5236, 73.8412, 2),
    ('JM Road',           18.5196, 73.8470, 2),
    ('Deccan',            18.5167, 73.8414, 2),
    ('Kothrud',           18.5074, 73.8077, 1),
    ('Karve Nagar',       18.4893, 73.8186, 1),
    ('Warje',             18.4835, 73.8030, 2),
    ('Sinhagad Road',     18.4800, 73.8220, 2),
    ('Pashan',            18.5380, 73.7900, 1),
    ('Aundh',             18.5583, 73.8080, 1),
    ('Baner',             18.5590, 73.7868, 1),
    ('Wakad',             18.5975, 73.7700, 2),
    ('Hinjewadi',         18.5913, 73.7389, 2),
    -- East / north-east
    ('Koregaon Park',     18.5426, 73.8907, 2),
    ('Kalyani Nagar',     18.5463, 73.9033, 2),
    ('Yerwada',           18.5530, 73.8820, 4),
    ('Viman Nagar',       18.5679, 73.9143, 2),
    ('Kharadi',           18.5515, 73.9348, 2),
    ('Hadapsar',          18.5018, 73.9265, 3),
    ('Magarpatta',        18.5146, 73.9270, 1),
    ('Wanowrie',          18.4880, 73.9000, 2),
    -- South
    ('Bibwewadi',         18.4718, 73.8607, 2),
    ('Kondhwa',           18.4697, 73.8890, 3),
    ('Katraj',            18.4575, 73.8677, 3),
    ('Dhankawadi',        18.4600, 73.8500, 3)
),
-- Expected cases per area-month at intensity 1, and a severity weight.
types(crime_type, rate, severity) AS (
  VALUES
    ('harassment'::crime_type,  0.35, 1.50),
    ('stalking'::crime_type,    0.15, 1.30),
    ('eve_teasing'::crime_type, 0.20, 1.20),
    ('assault'::crime_type,     0.12, 2.00),
    ('theft'::crime_type,       0.60, 0.80),
    ('robbery'::crime_type,     0.20, 1.20)
),
months(m) AS (SELECT generate_series(0, 5)),
cells AS (
  SELECT
    a.name, a.lat, a.lng, a.intensity,
    t.crime_type, t.rate, t.severity,
    (date_trunc('month', CURRENT_DATE) - make_interval(months => mo.m))::date AS period,
    a.name || '|' || t.crime_type::text || '|' || mo.m AS k
  FROM areas a CROSS JOIN types t CROSS JOIN months mo
)
INSERT INTO crime_records (
  crime_type, year, month, case_count, source, source_reference,
  severity_weight, is_verified, ward_name, lat, lng, is_estimated
)
SELECT
  c.crime_type,
  EXTRACT(YEAR  FROM c.period)::SMALLINT,
  EXTRACT(MONTH FROM c.period)::SMALLINT,
  -- count = intensity × rate × [0.4, 1.6), rounded; rows with 0 are skipped
  ROUND(c.intensity * c.rate * (0.4 + 1.2 * pg_temp.u01(c.k || '|count')))::INT,
  'manual'::crime_data_source,
  'SYNTHETIC DEMO DATA (seeds/06_crime_heatmap_sample.sql)',
  c.severity,
  FALSE,
  c.name,
  ROUND((c.lat + (pg_temp.u01(c.k || '|lat') - 0.5) * 0.010)::NUMERIC, 6)::DOUBLE PRECISION,
  ROUND((c.lng + (pg_temp.u01(c.k || '|lng') - 0.5) * 0.010)::NUMERIC, 6)::DOUBLE PRECISION,
  TRUE
FROM cells c
WHERE ROUND(c.intensity * c.rate * (0.4 + 1.2 * pg_temp.u01(c.k || '|count'))) > 0
ON CONFLICT DO NOTHING;
