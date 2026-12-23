-- =============================================================================
-- FILE: database/migrations/001_enable_extensions.sql
-- SafePune — PostgreSQL extensions
-- =============================================================================
-- Creates:
--   EXTENSION : postgis    — GEOMETRY/GEOGRAPHY types, ST_* functions, GIST ops
--   EXTENSION : uuid-ossp  — uuid_generate_v4() (used by several seed tables)
--   EXTENSION : pg_trgm    — trigram GIN indexes for fuzzy name search
--
-- Notes:
--   gen_random_uuid() is built into PostgreSQL 13+, so pgcrypto is not needed.
--   The docker image (postgis/postgis:15-3.3) ships PostGIS but NOT TimescaleDB;
--   no migration may depend on TimescaleDB.
--   Every later migration depends on this file.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS pg_trgm;
