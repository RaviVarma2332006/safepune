-- =============================================================================
-- SafePune: Table 3 of 7 — hospitals
-- Description : Emergency medical facilities for proximity scoring and SOS
--               routing. Sourced from NHA Health Facility Registry + PMC data.
-- Run order   : 3 (no foreign key dependencies)
-- PostGIS     : Required
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Enum type
-- -----------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE hospital_type AS ENUM (
    'government',
    'private',
    'clinic',
    'trauma_centre',
    'maternity_home',
    'dispensary'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- -----------------------------------------------------------------------------
-- 2. Main table
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS hospitals (
  id                   UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Identity
  name                 VARCHAR(200)  NOT NULL,
  name_mr              VARCHAR(200),
  hfr_id               VARCHAR(50)   UNIQUE,           -- NHA Health Facility Registry ID
  hospital_type        hospital_type NOT NULL DEFAULT 'private',

  -- Location
  address              TEXT          NOT NULL,
  ward_name            VARCHAR(100),
  ward_number          SMALLINT,
  lat                  DOUBLE PRECISION NOT NULL,
  lng                  DOUBLE PRECISION NOT NULL,
  geom                 GEOMETRY(Point, 4326) NOT NULL,

  -- Contact
  phone_emergency      VARCHAR(15),
  phone_general        VARCHAR(15),
  website              TEXT,

  -- Capabilities (critical for SOS routing decisions)
  has_emergency_ward   BOOLEAN       NOT NULL DEFAULT FALSE,
  has_women_ward       BOOLEAN       NOT NULL DEFAULT FALSE,
  has_trauma_centre    BOOLEAN       NOT NULL DEFAULT FALSE,
  has_blood_bank       BOOLEAN       NOT NULL DEFAULT FALSE,
  is_24hr              BOOLEAN       NOT NULL DEFAULT FALSE,
  is_empanelled_pmc    BOOLEAN       NOT NULL DEFAULT FALSE, -- PMC empanelled hospital

  -- Capacity (approximate)
  bed_count            INTEGER,

  -- Data quality
  last_verified_at     TIMESTAMPTZ,
  data_source          VARCHAR(100)  NOT NULL DEFAULT 'nha_hfr',

  -- Audit
  created_at           TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

  -- Constraints
  CONSTRAINT hosp_lat_range  CHECK (lat  BETWEEN 18.40 AND 18.65),
  CONSTRAINT hosp_lng_range  CHECK (lng  BETWEEN 73.70 AND 74.05),
  CONSTRAINT hosp_beds_positive CHECK (bed_count IS NULL OR bed_count > 0)
);

-- -----------------------------------------------------------------------------
-- 3. updated_at trigger
-- -----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS set_hospitals_updated_at ON hospitals;
CREATE TRIGGER set_hospitals_updated_at
  BEFORE UPDATE ON hospitals
  FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. geom sync trigger
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION sync_hospital_geom()
RETURNS TRIGGER AS $$
BEGIN
  NEW.geom = ST_SetSRID(ST_MakePoint(NEW.lng, NEW.lat), 4326);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sync_hosp_geom ON hospitals;
CREATE TRIGGER sync_hosp_geom
  BEFORE INSERT OR UPDATE OF lat, lng ON hospitals
  FOR EACH ROW EXECUTE FUNCTION sync_hospital_geom();

-- -----------------------------------------------------------------------------
-- 5. Indexes
-- -----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS hospitals_geom_idx
  ON hospitals USING GIST (geom);

-- Emergency ward filter — SOS routing always prefers has_emergency_ward = TRUE
CREATE INDEX IF NOT EXISTS hospitals_emergency_idx
  ON hospitals (has_emergency_ward)
  WHERE has_emergency_ward = TRUE;

-- 24hr filter — night-time SOS routing prefers 24hr facilities
CREATE INDEX IF NOT EXISTS hospitals_24hr_idx
  ON hospitals (is_24hr)
  WHERE is_24hr = TRUE;

-- Type filter — trauma centres get priority in assault/SOS cases
CREATE INDEX IF NOT EXISTS hospitals_type_idx
  ON hospitals (hospital_type);

CREATE INDEX IF NOT EXISTS hospitals_ward_idx
  ON hospitals (ward_name);

-- Compound for scoring engine: "24hr emergency hospitals near location"
CREATE INDEX IF NOT EXISTS hospitals_emergency_24hr_idx
  ON hospitals (has_emergency_ward, is_24hr)
  WHERE has_emergency_ward = TRUE AND is_24hr = TRUE;

-- -----------------------------------------------------------------------------
-- 6. Sample data — 15 major Pune hospitals
-- -----------------------------------------------------------------------------
INSERT INTO hospitals (
  id, name, name_mr, hospital_type,
  address, ward_name, ward_number,
  lat, lng, geom,
  phone_emergency, phone_general,
  has_emergency_ward, has_women_ward, has_trauma_centre,
  has_blood_bank, is_24hr, is_empanelled_pmc,
  bed_count, last_verified_at, data_source
) VALUES

  (
    'h0000001-0001-0001-0001-000000000001',
    'Sassoon General Hospital',
    'ससून सामान्य रुग्णालय',
    'government',
    'Near Pune Railway Station, Pune - 411001',
    'Bund Garden', 5,
    18.5237, 73.8718,
    ST_SetSRID(ST_MakePoint(73.8718, 18.5237), 4326),
    '02026128000', '02026128001',
    TRUE, TRUE, TRUE, TRUE, TRUE, FALSE,
    1800, NOW() - INTERVAL '10 days', 'nha_hfr'
  ),

  (
    'h0000002-0002-0002-0002-000000000002',
    'KEM Hospital',
    'के.ई.एम. रुग्णालय',
    'government',
    'Rasta Peth, Pune - 411011',
    'Rasta Peth', 3,
    18.5162, 73.8576,
    ST_SetSRID(ST_MakePoint(73.8576, 18.5162), 4326),
    '02026128000', '02026128100',
    TRUE, TRUE, FALSE, TRUE, TRUE, FALSE,
    600, NOW() - INTERVAL '30 days', 'nha_hfr'
  ),

  (
    'h0000003-0003-0003-0003-000000000003',
    'Ruby Hall Clinic',
    'रुबी हॉल क्लिनिक',
    'private',
    'Sassoon Road, Pune - 411001',
    'Shivajinagar', 12,
    18.5297, 73.8818,
    ST_SetSRID(ST_MakePoint(73.8818, 18.5297), 4326),
    '02026163391', '02026163000',
    TRUE, TRUE, TRUE, TRUE, TRUE, TRUE,
    500, NOW() - INTERVAL '15 days', 'nha_hfr'
  ),

  (
    'h0000004-0004-0004-0004-000000000004',
    'Jehangir Hospital',
    'जहांगीर रुग्णालय',
    'private',
    '32 Sassoon Road, Pune - 411001',
    'Shivajinagar', 12,
    18.5271, 73.8799,
    ST_SetSRID(ST_MakePoint(73.8799, 18.5271), 4326),
    '02066813000', '02066813100',
    TRUE, TRUE, TRUE, TRUE, TRUE, TRUE,
    350, NOW() - INTERVAL '20 days', 'nha_hfr'
  ),

  (
    'h0000005-0005-0005-0005-000000000005',
    'Deenanath Mangeshkar Hospital',
    'दीनानाथ मंगेशकर रुग्णालय',
    'private',
    'Erandwane, Pune - 411004',
    'Deccan', 15,
    18.5088, 73.8226,
    ST_SetSRID(ST_MakePoint(73.8226, 18.5088), 4326),
    '02030501200', '02030501000',
    TRUE, TRUE, FALSE, TRUE, TRUE, TRUE,
    450, NOW() - INTERVAL '10 days', 'nha_hfr'
  ),

  (
    'h0000006-0006-0006-0006-000000000006',
    'Aditya Birla Memorial Hospital',
    'आदित्य बिर्ला मेमोरियल रुग्णालय',
    'private',
    'Chinchwad, Near Pune - 411033',
    'Wakad', 19,
    18.6482, 73.7887,
    ST_SetSRID(ST_MakePoint(73.7887, 18.6482), 4326),
    '02071717171', '02071717000',
    TRUE, TRUE, TRUE, TRUE, TRUE, FALSE,
    600, NOW() - INTERVAL '25 days', 'nha_hfr'
  ),

  (
    'h0000007-0007-0007-0007-000000000007',
    'Poona Hospital',
    'पूना रुग्णालय',
    'private',
    'Sadashiv Peth, Pune - 411030',
    'Sadashiv Peth', 16,
    18.5126, 73.8477,
    ST_SetSRID(ST_MakePoint(73.8477, 18.5126), 4326),
    '02024330671', '02024330000',
    TRUE, FALSE, FALSE, TRUE, TRUE, TRUE,
    250, NOW() - INTERVAL '45 days', 'nha_hfr'
  ),

  (
    'h0000008-0008-0008-0008-000000000008',
    'Sanjeevan Hospital',
    'संजीवन रुग्णालय',
    'private',
    'Hadapsar, Pune - 411028',
    'Hadapsar', 32,
    18.4989, 73.9353,
    ST_SetSRID(ST_MakePoint(73.9353, 18.4989), 4326),
    '02026875050', '02026875000',
    TRUE, TRUE, FALSE, FALSE, TRUE, TRUE,
    180, NOW() - INTERVAL '60 days', 'nha_hfr'
  ),

  (
    'h0000009-0009-0009-0009-000000000009',
    'Inlaks and Budhrani Hospital',
    'इनलॅक्स आणि बुधराणी रुग्णालय',
    'private',
    'Koregaon Park, Pune - 411001',
    'Koregaon Park', 6,
    18.5426, 73.8907,
    ST_SetSRID(ST_MakePoint(73.8907, 18.5426), 4326),
    '02066044444', '02066044000',
    TRUE, TRUE, FALSE, TRUE, TRUE, TRUE,
    220, NOW() - INTERVAL '20 days', 'nha_hfr'
  ),

  (
    'h0000010-0010-0010-0010-000000000010',
    'Inamdar Multispeciality Hospital',
    'इनामदार मल्टिस्पेशालिटी रुग्णालय',
    'private',
    'Fatima Nagar, Pune - 411013',
    'Hadapsar', 32,
    18.4896, 73.9057,
    ST_SetSRID(ST_MakePoint(73.9057, 18.4896), 4326),
    '02067440000', '02067440100',
    TRUE, TRUE, TRUE, TRUE, TRUE, FALSE,
    300, NOW() - INTERVAL '30 days', 'nha_hfr'
  ),

  (
    'h0000011-0011-0011-0011-000000000011',
    'Lokmanya Hospital',
    'लोकमान्य रुग्णालय',
    'private',
    'Chinchwad, Pune - 411033',
    'Chinchwad', 40,
    18.6285, 73.8017,
    ST_SetSRID(ST_MakePoint(73.8017, 18.6285), 4326),
    '02027476543', '02027476000',
    TRUE, FALSE, FALSE, TRUE, TRUE, FALSE,
    200, NOW() - INTERVAL '90 days', 'manual'
  ),

  (
    'h0000012-0012-0012-0012-000000000012',
    'Yashwantrao Chavan Memorial Hospital',
    'यशवंतराव चव्हाण स्मृती रुग्णालय',
    'government',
    'Pimpri, Pune - 411018',
    'Pimpri', 42,
    18.6256, 73.8006,
    ST_SetSRID(ST_MakePoint(73.8006, 18.6256), 4326),
    '02027742000', NULL,
    TRUE, TRUE, FALSE, TRUE, TRUE, FALSE,
    900, NOW() - INTERVAL '30 days', 'nha_hfr'
  ),

  (
    'h0000013-0013-0013-0013-000000000013',
    'Ratna Memorial Hospital',
    'रत्ना मेमोरियल रुग्णालय',
    'private',
    'Aundh, Pune - 411007',
    'Aundh', 18,
    18.5599, 73.8129,
    ST_SetSRID(ST_MakePoint(73.8129, 18.5599), 4326),
    '02025880260', '02025880000',
    TRUE, TRUE, FALSE, FALSE, TRUE, TRUE,
    120, NOW() - INTERVAL '50 days', 'manual'
  ),

  (
    'h0000014-0014-0014-0014-000000000014',
    'Jupiter Hospital',
    'ज्युपिटर रुग्णालय',
    'private',
    'Baner, Pune - 411045',
    'Baner', 17,
    18.5596, 73.7823,
    ST_SetSRID(ST_MakePoint(73.7823, 18.5596), 4326),
    '02066226622', '02066226600',
    TRUE, TRUE, TRUE, TRUE, TRUE, TRUE,
    275, NOW() - INTERVAL '15 days', 'nha_hfr'
  ),

  (
    'h0000015-0015-0015-0015-000000000015',
    'Bharati Hospital',
    'भारती रुग्णालय',
    'government',
    'Dhankawadi, Pune - 411043',
    'Dhankawadi', 28,
    18.4598, 73.8598,
    ST_SetSRID(ST_MakePoint(73.8598, 18.4598), 4326),
    '02024372490', '02024372000',
    TRUE, TRUE, FALSE, TRUE, TRUE, FALSE,
    700, NOW() - INTERVAL '20 days', 'nha_hfr'
  )

ON CONFLICT (hfr_id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 7. Reference queries
-- -----------------------------------------------------------------------------
-- Nearest 3 emergency hospitals to Koregaon Park:
/*
SELECT name, hospital_type,
  ROUND(ST_Distance(
    geom::geography,
    ST_SetSRID(ST_MakePoint(73.89, 18.54), 4326)::geography
  )::numeric) AS distance_m
FROM hospitals
WHERE has_emergency_ward = TRUE AND is_24hr = TRUE
ORDER BY geom <-> ST_SetSRID(ST_MakePoint(73.89, 18.54), 4326)
LIMIT 3;
*/

-- SELECT COUNT(*) FROM hospitals;                                        -- 15
-- SELECT COUNT(*) FROM hospitals WHERE has_emergency_ward = TRUE;        -- 15
-- SELECT hospital_type, COUNT(*) FROM hospitals GROUP BY hospital_type;  -- govt:4, private:11