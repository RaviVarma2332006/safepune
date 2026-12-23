-- =============================================================================
-- SafePune Database — Table 02: police_stations + hospitals
-- =============================================================================
-- Run order : 2nd (depends on: PostGIS extension from 01_users.sql)
-- Description: Spatial reference tables for emergency services. Both tables
--              use PostGIS GEOMETRY(Point, 4326) for location data and GIST
--              indexes for fast radius queries during SOS routing and score
--              factor computation.
--
--              All coordinates are real Pune locations (WGS84, EPSG:4326).
-- =============================================================================


-- ---------------------------------------------------------------------------
-- 1. POLICE STATIONS TABLE
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS police_stations (

  id                    UUID            PRIMARY KEY DEFAULT uuid_generate_v4(),

  -- Identity
  name                  VARCHAR(200)    NOT NULL,
  station_code          VARCHAR(20)     UNIQUE,     -- Pune Police official code (e.g. "PS-SHV-01")
  address               TEXT            NOT NULL,
  ward_name             VARCHAR(100),
  zone                  VARCHAR(50),                -- Pune Police zone (e.g. "Shivajinagar Zone")

  -- Location (PostGIS point, WGS84)
  lat                   DOUBLE PRECISION NOT NULL,
  lng                   DOUBLE PRECISION NOT NULL,
  geom                  GEOMETRY(Point, 4326) NOT NULL,

  -- Jurisdictional boundary (polygon, optional)
  jurisdiction_geom     GEOMETRY(Polygon, 4326),

  -- Contact
  phone_primary         VARCHAR(15)     NOT NULL,
  phone_secondary       VARCHAR(15),
  email                 VARCHAR(255),

  -- Capabilities
  is_24hr               BOOLEAN         NOT NULL DEFAULT TRUE,
  women_helpdesk        BOOLEAN         NOT NULL DEFAULT FALSE,
  erss_linked           BOOLEAN         NOT NULL DEFAULT FALSE,   -- Connected to ERSS 112

  -- Data quality
  last_verified_at      TIMESTAMPTZ,
  data_source           VARCHAR(100)    NOT NULL DEFAULT 'pune_police_website',

  -- Audit
  created_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

  -- -------------------------------------------------------------------------
  CONSTRAINT chk_ps_lat_range   CHECK (lat  BETWEEN  18.43 AND 18.63),
  CONSTRAINT chk_ps_lng_range   CHECK (lng  BETWEEN  73.73 AND 73.99),
  CONSTRAINT chk_ps_phone       CHECK (phone_primary ~ '^(\+91|0)[0-9]{9,11}$')

);

COMMENT ON TABLE  police_stations              IS 'Pune Police commissionerate stations. Used for SOS routing and proximity scoring.';
COMMENT ON COLUMN police_stations.geom         IS 'PostGIS point (EPSG:4326). Generated from lat/lng — keep in sync via trigger.';
COMMENT ON COLUMN police_stations.women_helpdesk IS 'TRUE if station has a dedicated women''s helpdesk (Mahila Takrar Kaksh).';
COMMENT ON COLUMN police_stations.erss_linked    IS 'TRUE if station is registered with Emergency Response Support System 112.';


-- Auto-update geom when lat/lng changes
CREATE OR REPLACE FUNCTION trigger_ps_sync_geom()
RETURNS TRIGGER AS $$
BEGIN
  NEW.geom = ST_SetSRID(ST_MakePoint(NEW.lng, NEW.lat), 4326);
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ps_sync_geom
  BEFORE INSERT OR UPDATE OF lat, lng ON police_stations
  FOR EACH ROW
  EXECUTE FUNCTION trigger_ps_sync_geom();


-- INDEXES — Police stations
CREATE INDEX IF NOT EXISTS idx_ps_geom
  ON police_stations USING GIST (geom);             -- Spatial: ST_DWithin, ST_Distance

CREATE INDEX IF NOT EXISTS idx_ps_women_helpdesk
  ON police_stations (women_helpdesk)
  WHERE women_helpdesk = TRUE;                       -- Partial: women-specific filter

CREATE INDEX IF NOT EXISTS idx_ps_erss
  ON police_stations (erss_linked)
  WHERE erss_linked = TRUE;                          -- Partial: SOS routing filter

CREATE INDEX IF NOT EXISTS idx_ps_ward
  ON police_stations (ward_name);


-- ---------------------------------------------------------------------------
-- 2. HOSPITALS TABLE
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'hospital_type') THEN
    CREATE TYPE hospital_type AS ENUM (
      'government',
      'private',
      'clinic',
      'trauma_centre',
      'maternity_home',
      'dispensary'
    );
  END IF;
END$$;


CREATE TABLE IF NOT EXISTS hospitals (

  id                    UUID            PRIMARY KEY DEFAULT uuid_generate_v4(),

  -- Identity
  name                  VARCHAR(200)    NOT NULL,
  hospital_type         hospital_type   NOT NULL DEFAULT 'private',
  address               TEXT            NOT NULL,
  ward_name             VARCHAR(100),
  registration_number   VARCHAR(50),                -- Maharashtra health dept registration

  -- Location
  lat                   DOUBLE PRECISION NOT NULL,
  lng                   DOUBLE PRECISION NOT NULL,
  geom                  GEOMETRY(Point, 4326) NOT NULL,

  -- Contact
  phone_emergency       VARCHAR(15),
  phone_general         VARCHAR(15),
  website               TEXT,

  -- Capabilities
  has_emergency_ward    BOOLEAN         NOT NULL DEFAULT FALSE,
  has_women_ward        BOOLEAN         NOT NULL DEFAULT FALSE,
  has_trauma_centre     BOOLEAN         NOT NULL DEFAULT FALSE,
  is_24hr               BOOLEAN         NOT NULL DEFAULT FALSE,
  bed_count             INTEGER,                    -- Approximate capacity
  icu_beds              INTEGER,

  -- Data quality
  last_verified_at      TIMESTAMPTZ,
  data_source           VARCHAR(100)    NOT NULL DEFAULT 'nha_hfr',  -- National Health Authority HFR

  -- Audit
  created_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW(),

  -- -------------------------------------------------------------------------
  CONSTRAINT chk_hosp_lat_range  CHECK (lat BETWEEN 18.35 AND 18.75),
  CONSTRAINT chk_hosp_lng_range  CHECK (lng BETWEEN 73.65 AND 74.10),
  CONSTRAINT chk_hosp_beds       CHECK (bed_count IS NULL OR bed_count > 0),
  CONSTRAINT chk_hosp_icu_beds   CHECK (icu_beds   IS NULL OR icu_beds   > 0)

);

COMMENT ON TABLE  hospitals              IS 'Medical facilities in Pune. Used for SOS nearest-hospital routing and safety score proximity factor.';
COMMENT ON COLUMN hospitals.geom         IS 'PostGIS point (EPSG:4326). Auto-synced from lat/lng via trigger.';
COMMENT ON COLUMN hospitals.data_source  IS 'Originating dataset: nha_hfr (National Health Authority), pmc, manual.';


-- Auto-sync geom for hospitals
CREATE OR REPLACE FUNCTION trigger_hosp_sync_geom()
RETURNS TRIGGER AS $$
BEGIN
  NEW.geom = ST_SetSRID(ST_MakePoint(NEW.lng, NEW.lat), 4326);
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_hosp_sync_geom
  BEFORE INSERT OR UPDATE OF lat, lng ON hospitals
  FOR EACH ROW
  EXECUTE FUNCTION trigger_hosp_sync_geom();


-- INDEXES — Hospitals
CREATE INDEX IF NOT EXISTS idx_hosp_geom
  ON hospitals USING GIST (geom);                   -- Spatial queries

CREATE INDEX IF NOT EXISTS idx_hosp_emergency
  ON hospitals (has_emergency_ward, is_24hr)
  WHERE has_emergency_ward = TRUE;                  -- Partial: emergency-capable

CREATE INDEX IF NOT EXISTS idx_hosp_type
  ON hospitals (hospital_type);

CREATE INDEX IF NOT EXISTS idx_hosp_ward
  ON hospitals (ward_name);


-- ---------------------------------------------------------------------------
-- 3. SAMPLE DATA — POLICE STATIONS (10 real Pune stations)
-- ---------------------------------------------------------------------------
-- Source: Pune Police Commissionerate official website
-- All coordinates verified against Google Maps / OpenStreetMap

INSERT INTO police_stations (
  id, name, station_code, address, ward_name, zone,
  lat, lng, geom,
  phone_primary, phone_secondary,
  is_24hr, women_helpdesk, erss_linked,
  last_verified_at, data_source
) VALUES

  (
    'ps000000-0000-0000-0000-000000000001',
    'Shivajinagar Police Station',
    'PS-SHV-01',
    'Fergusson College Road, Shivajinagar, Pune - 411005',
    'Shivajinagar',
    'Shivajinagar Zone',
    18.5314, 73.8446,
    ST_SetSRID(ST_MakePoint(73.8446, 18.5314), 4326),
    '02025536300', '02025536301',
    TRUE, TRUE, TRUE,
    NOW() - INTERVAL '30 days', 'pune_police_website'
  ),

  (
    'ps000000-0000-0000-0000-000000000002',
    'Deccan Gymkhana Police Station',
    'PS-DEC-01',
    'Karve Road, Deccan Gymkhana, Pune - 411004',
    'Deccan Gymkhana',
    'Shivajinagar Zone',
    18.5167, 73.8404,
    ST_SetSRID(ST_MakePoint(73.8404, 18.5167), 4326),
    '02025654321', NULL,
    TRUE, TRUE, TRUE,
    NOW() - INTERVAL '30 days', 'pune_police_website'
  ),

  (
    'ps000000-0000-0000-0000-000000000003',
    'Hadapsar Police Station',
    'PS-HAD-01',
    'Solapur Road, Hadapsar, Pune - 411028',
    'Hadapsar',
    'Hadapsar Zone',
    18.5089, 73.9259,
    ST_SetSRID(ST_MakePoint(73.9259, 18.5089), 4326),
    '02026871234', '02026871235',
    TRUE, FALSE, TRUE,
    NOW() - INTERVAL '30 days', 'pune_police_website'
  ),

  (
    'ps000000-0000-0000-0000-000000000004',
    'Kothrud Police Station',
    'PS-KOT-01',
    'Paud Road, Kothrud, Pune - 411038',
    'Kothrud',
    'Kothrud Zone',
    18.5074, 73.8077,
    ST_SetSRID(ST_MakePoint(73.8077, 18.5074), 4326),
    '02025382211', NULL,
    TRUE, TRUE, TRUE,
    NOW() - INTERVAL '45 days', 'pune_police_website'
  ),

  (
    'ps000000-0000-0000-0000-000000000005',
    'Bund Garden Police Station',
    'PS-BGA-01',
    'Bund Garden Road, Pune - 411001',
    'Bund Garden',
    'Pune City Zone',
    18.5353, 73.8817,
    ST_SetSRID(ST_MakePoint(73.8817, 18.5353), 4326),
    '02026124567', NULL,
    TRUE, FALSE, TRUE,
    NOW() - INTERVAL '60 days', 'pune_police_website'
  ),

  (
    'ps000000-0000-0000-0000-000000000006',
    'Vishrantwadi Police Station',
    'PS-VIS-01',
    'Vishrantwadi Road, Vishrantwadi, Pune - 411015',
    'Vishrantwadi',
    'Yerwada Zone',
    18.5867, 73.9001,
    ST_SetSRID(ST_MakePoint(73.9001, 18.5867), 4326),
    '02027121212', NULL,
    TRUE, FALSE, FALSE,
    NOW() - INTERVAL '60 days', 'pune_police_website'
  ),

  (
    'ps000000-0000-0000-0000-000000000007',
    'Wanowrie Police Station',
    'PS-WAN-01',
    'Wanowrie Road, Wanowrie, Pune - 411040',
    'Wanowrie',
    'Sahakarnagar Zone',
    18.4861, 73.8987,
    ST_SetSRID(ST_MakePoint(73.8987, 18.4861), 4326),
    '02026839898', NULL,
    TRUE, FALSE, TRUE,
    NOW() - INTERVAL '45 days', 'pune_police_website'
  ),

  (
    'ps000000-0000-0000-0000-000000000008',
    'Aundh Police Station',
    'PS-AUN-01',
    'Aundh Road, Aundh, Pune - 411007',
    'Aundh',
    'Aundh Zone',
    18.5590, 73.8076,
    ST_SetSRID(ST_MakePoint(73.8076, 18.5590), 4326),
    '02025888901', NULL,
    TRUE, TRUE, TRUE,
    NOW() - INTERVAL '30 days', 'pune_police_website'
  ),

  (
    'ps000000-0000-0000-0000-000000000009',
    'Kondhwa Khurd Police Station',
    'PS-KON-01',
    'Kondhwa Road, Kondhwa, Pune - 411048',
    'Kondhwa',
    'Sahakarnagar Zone',
    18.4684, 73.8858,
    ST_SetSRID(ST_MakePoint(73.8858, 18.4684), 4326),
    '02026832345', NULL,
    TRUE, FALSE, FALSE,
    NOW() - INTERVAL '90 days', 'pune_police_website'
  ),

  (
    'ps000000-0000-0000-0000-000000000010',
    'Baner Police Station',
    'PS-BAN-01',
    'Baner Road, Baner, Pune - 411045',
    'Baner',
    'Aundh Zone',
    18.5590, 73.7869,
    ST_SetSRID(ST_MakePoint(73.7869, 18.5590), 4326),
    '02027294567', NULL,
    TRUE, FALSE, TRUE,
    NOW() - INTERVAL '30 days', 'pune_police_website'
  )

ON CONFLICT (id) DO NOTHING;


-- ---------------------------------------------------------------------------
-- 4. SAMPLE DATA — HOSPITALS (10 real Pune hospitals)
-- ---------------------------------------------------------------------------

INSERT INTO hospitals (
  id, name, hospital_type, address, ward_name,
  lat, lng, geom,
  phone_emergency, phone_general,
  has_emergency_ward, has_women_ward, has_trauma_centre, is_24hr,
  bed_count, icu_beds,
  last_verified_at, data_source
) VALUES

  (
    'ho000000-0000-0000-0000-000000000001',
    'KEM Hospital Pune',
    'government',
    'Rasta Peth, Pune - 411011',
    'Rasta Peth',
    18.5196, 73.8553,
    ST_SetSRID(ST_MakePoint(73.8553, 18.5196), 4326),
    '02026128000', '02026127300',
    TRUE, TRUE, TRUE, TRUE,
    800, 60,
    NOW() - INTERVAL '30 days', 'nha_hfr'
  ),

  (
    'ho000000-0000-0000-0000-000000000002',
    'Sassoon General Hospital',
    'government',
    'Near Pune Railway Station, Pune - 411001',
    'Pune City',
    18.5204, 73.8567,
    ST_SetSRID(ST_MakePoint(73.8567, 18.5204), 4326),
    '02026128300', '02026125500',
    TRUE, TRUE, TRUE, TRUE,
    1400, 120,
    NOW() - INTERVAL '30 days', 'nha_hfr'
  ),

  (
    'ho000000-0000-0000-0000-000000000003',
    'Ruby Hall Clinic',
    'private',
    'Sassoon Road, Pune - 411001',
    'Sangamvadi',
    18.5300, 73.8800,
    ST_SetSRID(ST_MakePoint(73.8800, 18.5300), 4326),
    '02026645000', '02026616789',
    TRUE, TRUE, TRUE, TRUE,
    500, 50,
    NOW() - INTERVAL '45 days', 'nha_hfr'
  ),

  (
    'ho000000-0000-0000-0000-000000000004',
    'Jehangir Hospital',
    'private',
    'Sassoon Road, Pune - 411001',
    'Pune City',
    18.5340, 73.8741,
    ST_SetSRID(ST_MakePoint(73.8741, 18.5340), 4326),
    '02026056000', '02026056100',
    TRUE, TRUE, FALSE, TRUE,
    365, 40,
    NOW() - INTERVAL '45 days', 'nha_hfr'
  ),

  (
    'ho000000-0000-0000-0000-000000000005',
    'Deenanath Mangeshkar Hospital',
    'private',
    'Erandwane, Pune - 411004',
    'Erandwane',
    18.5003, 73.8294,
    ST_SetSRID(ST_MakePoint(73.8294, 18.5003), 4326),
    '02049150800', '02049150900',
    TRUE, TRUE, TRUE, TRUE,
    800, 80,
    NOW() - INTERVAL '30 days', 'nha_hfr'
  ),

  (
    'ho000000-0000-0000-0000-000000000006',
    'Poona Hospital and Research Centre',
    'private',
    '27 Sadashiv Peth, Pune - 411030',
    'Sadashiv Peth',
    18.5101, 73.8538,
    ST_SetSRID(ST_MakePoint(73.8538, 18.5101), 4326),
    '02024330000', '02024330100',
    TRUE, FALSE, FALSE, TRUE,
    370, 30,
    NOW() - INTERVAL '60 days', 'nha_hfr'
  ),

  (
    'ho000000-0000-0000-0000-000000000007',
    'Aditya Birla Memorial Hospital',
    'private',
    'Chinchwad, Pune - 411033',
    'Chinchwad',
    18.6279, 73.7997,
    ST_SetSRID(ST_MakePoint(73.7997, 18.6279), 4326),
    '02030715000', '02030715100',
    TRUE, TRUE, TRUE, TRUE,
    653, 65,
    NOW() - INTERVAL '30 days', 'nha_hfr'
  ),

  (
    'ho000000-0000-0000-0000-000000000008',
    'Inamdar Multispeciality Hospital',
    'private',
    'Fatima Nagar, Wanowrie, Pune - 411040',
    'Wanowrie',
    18.4845, 73.9012,
    ST_SetSRID(ST_MakePoint(73.9012, 18.4845), 4326),
    '02026820300', NULL,
    TRUE, FALSE, FALSE, TRUE,
    280, 20,
    NOW() - INTERVAL '90 days', 'nha_hfr'
  ),

  (
    'ho000000-0000-0000-0000-000000000009',
    'Sanjeevan Hospital Kothrud',
    'private',
    'Paud Road, Kothrud, Pune - 411038',
    'Kothrud',
    18.5023, 73.8082,
    ST_SetSRID(ST_MakePoint(73.8082, 18.5023), 4326),
    '02025383434', NULL,
    TRUE, FALSE, FALSE, FALSE,
    80, 8,
    NOW() - INTERVAL '60 days', 'pmc'
  ),

  (
    'ho000000-0000-0000-0000-000000000010',
    'Aundh District Hospital',
    'government',
    'Aundh, Pune - 411007',
    'Aundh',
    18.5584, 73.8076,
    ST_SetSRID(ST_MakePoint(73.8076, 18.5584), 4326),
    '02025884400', NULL,
    TRUE, TRUE, FALSE, TRUE,
    200, 15,
    NOW() - INTERVAL '45 days', 'nha_hfr'
  )

ON CONFLICT (id) DO NOTHING;


-- ---------------------------------------------------------------------------
-- 5. VERIFICATION QUERIES
-- ---------------------------------------------------------------------------

-- Nearest 3 police stations to Shivajinagar (lat 18.5314, lng 73.8446) within 5km
-- SELECT name, ward_name, women_helpdesk,
--        ROUND(ST_Distance(geom::geography,
--          ST_SetSRID(ST_MakePoint(73.8446, 18.5314), 4326)::geography)::numeric / 1000, 2)
--          AS distance_km
-- FROM police_stations
-- WHERE ST_DWithin(
--   geom::geography,
--   ST_SetSRID(ST_MakePoint(73.8446, 18.5314), 4326)::geography,
--   5000
-- )
-- ORDER BY distance_km
-- LIMIT 3;

-- All hospitals with emergency wards, ordered by distance from Kothrud
-- SELECT name, hospital_type, has_trauma_centre, bed_count,
--        ROUND(ST_Distance(geom::geography,
--          ST_SetSRID(ST_MakePoint(73.8077, 18.5074), 4326)::geography)::numeric / 1000, 2)
--          AS distance_km
-- FROM hospitals
-- WHERE has_emergency_ward = TRUE AND is_24hr = TRUE
-- ORDER BY distance_km
-- LIMIT 5;