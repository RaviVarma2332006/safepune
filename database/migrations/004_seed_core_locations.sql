-- =============================================================================
-- FILE: database/migrations/004_seed_core_locations.sql
-- SafePune — Core reference locations
-- =============================================================================
-- Inserts:
--   10 rows into locations (ids a0000000-0000-0000-0000-0000000000NN)
--
-- Why this is a migration and not a seed:
--   005_create_safety_scores.sql inserts pre-computed scores for exactly these
--   10 location ids (FK safety_scores.location_id -> locations.id), so the rows
--   must exist before 005 runs. Seeds run after all migrations.
--
-- Prerequisites:
--   003_create_locations.sql (locations table, location_type enum,
--                             pune_bounds_check())
--
-- Coordinates:
--   Neighbourhood centroids inside the Pune bounding box (lat 18.43–18.63,
--   lng 73.73–73.99). Where database/seeds/04_crime_sample.sql has a ward
--   centroid, the same point is used so locations and crime data agree.
--   geom is GENERATED from lat/lng by the locations table itself.
-- =============================================================================

INSERT INTO locations (id, name, name_mr, location_type, ward_name, ward_number, lat, lng)
VALUES
    ('a0000000-0000-0000-0000-000000000001', 'Shivajinagar',  'शिवाजीनगर',   'neighbourhood', 'Shivajinagar',  12, 18.5308, 73.8474),
    ('a0000000-0000-0000-0000-000000000002', 'Kothrud',       'कोथरूड',       'neighbourhood', 'Kothrud',       22, 18.5074, 73.8077),
    ('a0000000-0000-0000-0000-000000000003', 'Budhwar Peth',  'बुधवार पेठ',   'neighbourhood', 'Budhwar Peth',   2, 18.5147, 73.8553),
    ('a0000000-0000-0000-0000-000000000004', 'FC Road',       'एफसी रोड',     'landmark',      'Shivajinagar',  12, 18.5236, 73.8412),
    ('a0000000-0000-0000-0000-000000000005', 'Koregaon Park', 'कोरेगाव पार्क', 'neighbourhood', 'Koregaon Park',  6, 18.5426, 73.8907),
    ('a0000000-0000-0000-0000-000000000006', 'Hadapsar',      'हडपसर',        'neighbourhood', 'Hadapsar',      32, 18.5018, 73.9265),
    ('a0000000-0000-0000-0000-000000000007', 'Aundh',         'औंध',          'neighbourhood', 'Aundh',         18, 18.5583, 73.8080),
    ('a0000000-0000-0000-0000-000000000008', 'Baner',         'बाणेर',         'neighbourhood', 'Baner',         NULL, 18.5590, 73.7868),
    ('a0000000-0000-0000-0000-000000000009', 'Ganj Peth',     'गंज पेठ',       'neighbourhood', 'Ganj Peth',     NULL, 18.5040, 73.8650),
    ('a0000000-0000-0000-0000-000000000010', 'Deccan',        'डेक्कन',        'neighbourhood', 'Deccan',        NULL, 18.5167, 73.8414)
ON CONFLICT (id) DO NOTHING;
