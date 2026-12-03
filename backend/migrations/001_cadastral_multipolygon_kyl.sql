-- Migration: 001_cadastral_multipolygon_kyl.sql
-- Ensures PostGIS extension, KYL-Odisha cadastral fields (state, owner_name, kisam),
-- MULTIPOLYGON SRID 4326 geometry column, and GIST spatial index.

CREATE EXTENSION IF NOT EXISTS postgis;

ALTER TABLE cadastral_parcels
    ADD COLUMN IF NOT EXISTS state VARCHAR(100) DEFAULT 'Odisha',
    ADD COLUMN IF NOT EXISTS owner_name VARCHAR(200),
    ADD COLUMN IF NOT EXISTS kisam VARCHAR(100),
    ADD COLUMN IF NOT EXISTS crop_variety VARCHAR(150);

ALTER TABLE cadastral_parcels
    ALTER COLUMN geom TYPE geometry(MultiPolygon, 4326)
    USING ST_Multi(geom);

CREATE INDEX IF NOT EXISTS idx_cadastral_parcels_geom
    ON cadastral_parcels USING GIST (geom);
