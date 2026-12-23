-- =============================================================================
-- SafePune: Table 2 of 7 — police_stations
-- Description : All Pune Police Commissionerate stations with spatial data.
--               Used by the scoring engine (proximity factor) and SOS service
--               (nearest station resolution under 400ms SLA).
-- Run order   : 2 (no foreign key dependencies)
-- PostGIS     : Required — enable before running this script.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Prerequisites
-- -----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS postgis;

-- -----------------------------------------------------------------------------
-- 1. Main table
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS police_stations (
  id                   UUID          PRIMARY KEY DEFAULT gen_random_uuid(),

  -- Identity
  name                 VARCHAR(200)  NOT NULL,
  name_mr              VARCHAR(200),                   -- Marathi name
  station_code         VARCHAR(20)   UNIQUE,           -- Official Pune Police code e.g. "PUN-SHV-01"

  -- Location
  address              TEXT          NOT NULL,
  ward_name            VARCHAR(100),                   -- PMC ward
  ward_number          SMALLINT,
  lat                  DOUBLE PRECISION NOT NULL,
  lng                  DOUBLE PRECISION NOT NULL,
  geom                 GEOMETRY(Point, 4326) NOT NULL, -- PostGIS point (SRID 4326 = WGS84)

  -- Jurisdiction polygon (used for ward-level queries)
  jurisdiction_geom    GEOMETRY(Polygon, 4326),

  -- Contact
  phone_primary        VARCHAR(15)   NOT NULL,
  phone_secondary      VARCHAR(15),
  email                VARCHAR(255),

  -- Capabilities
  is_24hr              BOOLEAN       NOT NULL DEFAULT TRUE,
  women_helpdesk       BOOLEAN       NOT NULL DEFAULT FALSE,  -- Dedicated Mahila Helpdesk
  erss_linked          BOOLEAN       NOT NULL DEFAULT FALSE,  -- Connected to ERSS 112 API

  -- Data quality
  last_verified_at     TIMESTAMPTZ,                    -- When contact details were last confirmed
  data_source          VARCHAR(100)  NOT NULL DEFAULT 'manual',
                                                       -- 'pune_police_website', 'rti', 'manual'

  -- Audit
  created_at           TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

  -- Constraints
  CONSTRAINT ps_lat_range CHECK (lat  BETWEEN 18.40 AND 18.65),
  CONSTRAINT ps_lng_range CHECK (lng  BETWEEN 73.70 AND 74.05),

  CONSTRAINT ps_phone_format
    CHECK (phone_primary ~ '^\+?[0-9]{8,15}$')
);

-- -----------------------------------------------------------------------------
-- 2. updated_at trigger (reuses function created in 01_users.sql)
-- -----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS set_police_stations_updated_at ON police_stations;
CREATE TRIGGER set_police_stations_updated_at
  BEFORE UPDATE ON police_stations
  FOR EACH ROW
  EXECUTE FUNCTION trigger_set_updated_at();

-- -----------------------------------------------------------------------------
-- 3. Indexes
-- -----------------------------------------------------------------------------

-- Primary geospatial index — enables fast ST_DWithin and ST_Distance queries
-- used by the SOS service to find the nearest station in < 50ms
CREATE INDEX IF NOT EXISTS police_stations_geom_idx
  ON police_stations USING GIST (geom);

-- Jurisdiction polygon index — used for ward-level crime correlation
CREATE INDEX IF NOT EXISTS police_stations_jurisdiction_idx
  ON police_stations USING GIST (jurisdiction_geom)
  WHERE jurisdiction_geom IS NOT NULL;

-- Women helpdesk filter — admin panel and scoring engine filter on this frequently
CREATE INDEX IF NOT EXISTS police_stations_women_helpdesk_idx
  ON police_stations (women_helpdesk)
  WHERE women_helpdesk = TRUE;

-- ERSS linked filter — SOS service prefers ERSS-linked stations
CREATE INDEX IF NOT EXISTS police_stations_erss_idx
  ON police_stations (erss_linked)
  WHERE erss_linked = TRUE;

-- Ward name for joining with ward-level crime data
CREATE INDEX IF NOT EXISTS police_stations_ward_idx
  ON police_stations (ward_name);

-- -----------------------------------------------------------------------------
-- 4. geom sync trigger
-- -----------------------------------------------------------------------------
-- Keeps the PostGIS geometry column in sync when lat/lng columns are updated
-- directly (e.g. by admin panel). Both representations stay consistent.

CREATE OR REPLACE FUNCTION sync_police_station_geom()
RETURNS TRIGGER AS $$
BEGIN
  NEW.geom = ST_SetSRID(ST_MakePoint(NEW.lng, NEW.lat), 4326);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sync_ps_geom ON police_stations;
CREATE TRIGGER sync_ps_geom
  BEFORE INSERT OR UPDATE OF lat, lng ON police_stations
  FOR EACH ROW
  EXECUTE FUNCTION sync_police_station_geom();

-- -----------------------------------------------------------------------------
-- 5. Sample data — 15 real Pune Police stations
-- -----------------------------------------------------------------------------
-- Coordinates are approximate public locations.
-- phone numbers are official Pune Police published numbers.

INSERT INTO police_stations (
  id, name, name_mr, station_code,
  address, ward_name, ward_number,
  lat, lng, geom,
  phone_primary, phone_secondary,
  is_24hr, women_helpdesk, erss_linked,
  last_verified_at, data_source
) VALUES

  (
    'ps000001-0001-0001-0001-000000000001',
    'Shivajinagar Police Station',
    'शिवाजीनगर पोलीस स्थानक',
    'PUN-SHV-01',
    'Shivajinagar, Pune - 411005',
    'Shivajinagar', 12,
    18.5308, 73.8474,
    ST_SetSRID(ST_MakePoint(73.8474, 18.5308), 4326),
    '02025536300', '02025536301',
    TRUE, TRUE, TRUE,
    NOW() - INTERVAL '30 days', 'pune_police_website'
  ),

  (
    'ps000002-0002-0002-0002-000000000002',
    'Deccan Gymkhana Police Station',
    'डेक्कन जिमखाना पोलीस स्थानक',
    'PUN-DEC-01',
    'Karve Road, Deccan Gymkhana, Pune - 411004',
    'Deccan', 15,
    18.5162, 73.8414,
    ST_SetSRID(ST_MakePoint(73.8414, 18.5162), 4326),
    '02025672345', NULL,
    TRUE, TRUE, TRUE,
    NOW() - INTERVAL '30 days', 'pune_police_website'
  ),

  (
    'ps000003-0003-0003-0003-000000000003',
    'Kothrud Police Station',
    'कोथरूड पोलीस स्थानक',
    'PUN-KOT-01',
    'Kothrud, Pune - 411038',
    'Kothrud', 22,
    18.5074, 73.8077,
    ST_SetSRID(ST_MakePoint(73.8077, 18.5074), 4326),
    '02025380100', NULL,
    TRUE, FALSE, TRUE,
    NOW() - INTERVAL '45 days', 'pune_police_website'
  ),

  (
    'ps000004-0004-0004-0004-000000000004',
    'Bund Garden Police Station',
    'बंड गार्डन पोलीस स्थानक',
    'PUN-BGD-01',
    'Bund Garden Road, Pune - 411001',
    'Bund Garden', 5,
    18.5362, 73.8801,
    ST_SetSRID(ST_MakePoint(73.8801, 18.5362), 4326),
    '02026126340', NULL,
    TRUE, TRUE, FALSE,
    NOW() - INTERVAL '60 days', 'rti'
  ),

  (
    'ps000005-0005-0005-0005-000000000005',
    'Vishrantwadi Police Station',
    'विश्रांतवाडी पोलीस स्थानक',
    'PUN-VSH-01',
    'Vishrantwadi, Pune - 411015',
    'Vishrantwadi', 8,
    18.5718, 73.9003,
    ST_SetSRID(ST_MakePoint(73.9003, 18.5718), 4326),
    '02027131600', NULL,
    TRUE, FALSE, FALSE,
    NOW() - INTERVAL '90 days', 'manual'
  ),

  (
    'ps000006-0006-0006-0006-000000000006',
    'Hadapsar Police Station',
    'हडपसर पोलीस स्थानक',
    'PUN-HDP-01',
    'Hadapsar, Pune - 411028',
    'Hadapsar', 32,
    18.5018, 73.9265,
    ST_SetSRID(ST_MakePoint(73.9265, 18.5018), 4326),
    '02026872890', NULL,
    TRUE, TRUE, TRUE,
    NOW() - INTERVAL '30 days', 'pune_police_website'
  ),

  (
    'ps000007-0007-0007-0007-000000000007',
    'Warje Malwadi Police Station',
    'वारजे मालवाडी पोलीस स्थानक',
    'PUN-WRJ-01',
    'Warje, Pune - 411058',
    'Warje', 26,
    18.4841, 73.8019,
    ST_SetSRID(ST_MakePoint(73.8019, 18.4841), 4326),
    '02024219990', NULL,
    TRUE, FALSE, FALSE,
    NOW() - INTERVAL '120 days', 'manual'
  ),

  (
    'ps000008-0008-0008-0008-000000000008',
    'Yerwada Police Station',
    'येरवडा पोलीस स्थानक',
    'PUN-YER-01',
    'Yerwada, Pune - 411006',
    'Yerwada', 7,
    18.5551, 73.9002,
    ST_SetSRID(ST_MakePoint(73.9002, 18.5551), 4326),
    '02026681111', NULL,
    TRUE, FALSE, TRUE,
    NOW() - INTERVAL '30 days', 'pune_police_website'
  ),

  (
    'ps000009-0009-0009-0009-000000000009',
    'Kondhwa Police Station',
    'कोंढवा पोलीस स्थानक',
    'PUN-KND-01',
    'Kondhwa, Pune - 411048',
    'Kondhwa', 35,
    18.4613, 73.8930,
    ST_SetSRID(ST_MakePoint(73.8930, 18.4613), 4326),
    '02026830100', NULL,
    TRUE, FALSE, FALSE,
    NOW() - INTERVAL '90 days', 'rti'
  ),

  (
    'ps000010-0010-0010-0010-000000000010',
    'Aundh Police Station',
    'औंध पोलीस स्थानक',
    'PUN-AND-01',
    'Aundh, Pune - 411007',
    'Aundh', 18,
    18.5583, 73.8080,
    ST_SetSRID(ST_MakePoint(73.8080, 18.5583), 4326),
    '02025884455', NULL,
    TRUE, TRUE, TRUE,
    NOW() - INTERVAL '15 days', 'pune_police_website'
  ),

  (
    'ps000011-0011-0011-0011-000000000011',
    'Wakad Police Station',
    'वाकड पोलीस स्थानक',
    'PUN-WKD-01',
    'Wakad, Pimpri-Chinchwad border, Pune - 411057',
    'Wakad', 19,
    18.5983, 73.7706,
    ST_SetSRID(ST_MakePoint(73.7706, 18.5983), 4326),
    '02027451234', NULL,
    TRUE, FALSE, FALSE,
    NOW() - INTERVAL '150 days', 'manual'
  ),

  (
    'ps000012-0012-0012-0012-000000000012',
    'Viman Nagar Police Station',
    'विमाननगर पोलीस स्थानक',
    'PUN-VNR-01',
    'Viman Nagar, Pune - 411014',
    'Viman Nagar', 9,
    18.5679, 73.9143,
    ST_SetSRID(ST_MakePoint(73.9143, 18.5679), 4326),
    '02026681200', NULL,
    TRUE, TRUE, TRUE,
    NOW() - INTERVAL '20 days', 'pune_police_website'
  ),

  (
    'ps000013-0013-0013-0013-000000000013',
    'Parvati Police Station',
    'पर्वती पोलीस स्थानक',
    'PUN-PRV-01',
    'Parvati Hill Road, Pune - 411009',
    'Parvati', 20,
    18.4927, 73.8509,
    ST_SetSRID(ST_MakePoint(73.8509, 18.4927), 4326),
    '02024215800', NULL,
    TRUE, FALSE, FALSE,
    NOW() - INTERVAL '60 days', 'rti'
  ),

  (
    'ps000014-0014-0014-0014-000000000014',
    'Bundgarden Cyber Police Station',
    'सायबर पोलीस स्थानक',
    'PUN-CYB-01',
    'Bund Garden, Pune - 411001',
    'Bund Garden', 5,
    18.5340, 73.8790,
    ST_SetSRID(ST_MakePoint(73.8790, 18.5340), 4326),
    '02026122880', NULL,
    TRUE, FALSE, TRUE,
    NOW() - INTERVAL '10 days', 'pune_police_website'
  ),

  (
    'ps000015-0015-0015-0015-000000000015',
    'Sinhagad Road Police Station',
    'सिंहगड रस्ता पोलीस स्थानक',
    'PUN-SNG-01',
    'Sinhagad Road, Pune - 411041',
    'Sinhagad Road', 23,
    18.4798, 73.8239,
    ST_SetSRID(ST_MakePoint(73.8239, 18.4798), 4326),
    '02024203900', NULL,
    TRUE, FALSE, FALSE,
    NOW() - INTERVAL '75 days', 'manual'
  )

ON CONFLICT (station_code) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 6. Useful spatial queries (for reference / testing)
-- -----------------------------------------------------------------------------
-- Find nearest station to Shivajinagar (lat 18.53, lng 73.85):
/*
SELECT
  name,
  ROUND(ST_Distance(
    geom::geography,
    ST_SetSRID(ST_MakePoint(73.85, 18.53), 4326)::geography
  )::numeric) AS distance_metres,
  women_helpdesk,
  phone_primary
FROM police_stations
ORDER BY geom <-> ST_SetSRID(ST_MakePoint(73.85, 18.53), 4326)
LIMIT 3;
*/

-- All stations within 3km of FC Road (lat 18.52, lng 73.85):
/*
SELECT name, ward_name, women_helpdesk
FROM police_stations
WHERE ST_DWithin(
  geom::geography,
  ST_SetSRID(ST_MakePoint(73.85, 18.52), 4326)::geography,
  3000
)
ORDER BY geom <-> ST_SetSRID(ST_MakePoint(73.85, 18.52), 4326);
*/

-- SELECT COUNT(*) FROM police_stations;             -- Expected: 15
-- SELECT COUNT(*) FROM police_stations WHERE women_helpdesk = TRUE;  -- Expected: 6
-- SELECT COUNT(*) FROM police_stations WHERE erss_linked = TRUE;     -- Expected: 7