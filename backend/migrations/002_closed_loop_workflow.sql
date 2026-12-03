-- Migration: 002_closed_loop_workflow.sql
-- Closed-loop parcel -> notification -> UAV survey -> reconstruction job -> field report schema updates.

ALTER TYPE farmer_notification_type_enum ADD VALUE IF NOT EXISTS 'SCHEDULE_SURVEY';
ALTER TYPE farmer_notification_type_enum ADD VALUE IF NOT EXISTS 'REPORT_READY';

ALTER TYPE flight_status_enum ADD VALUE IF NOT EXISTS 'IMAGES_UPLOADED';
ALTER TYPE flight_status_enum ADD VALUE IF NOT EXISTS 'PROCESSING';
ALTER TYPE flight_status_enum ADD VALUE IF NOT EXISTS 'FAILED';

ALTER TABLE farmer_notifications
    ADD COLUMN IF NOT EXISTS parcel_id UUID REFERENCES farmer_parcels(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS survey_id UUID REFERENCES uav_surveys(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS job_id UUID REFERENCES heap_reconstructions(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS action_url VARCHAR(500);

CREATE INDEX IF NOT EXISTS ix_farmer_notifications_parcel_id ON farmer_notifications(parcel_id);

ALTER TABLE uav_surveys
    ADD COLUMN IF NOT EXISTS job_id UUID;

CREATE INDEX IF NOT EXISTS ix_uav_surveys_job_id ON uav_surveys(job_id);

ALTER TABLE heap_reconstructions
    ADD COLUMN IF NOT EXISTS parcel_id UUID REFERENCES farmer_parcels(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS ix_heap_reconstructions_parcel_id ON heap_reconstructions(parcel_id);

UPDATE heap_reconstructions hr
SET parcel_id = us.parcel_id
FROM uav_surveys us
WHERE hr.survey_id = us.id AND hr.parcel_id IS NULL;

CREATE TABLE IF NOT EXISTS field_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    farmer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    report_code VARCHAR(100) UNIQUE NOT NULL,
    parcel_id UUID NOT NULL REFERENCES farmer_parcels(id) ON DELETE CASCADE,
    survey_id UUID REFERENCES uav_surveys(id) ON DELETE SET NULL,
    job_id UUID UNIQUE REFERENCES heap_reconstructions(id) ON DELETE SET NULL,
    plot_no VARCHAR(100) NOT NULL,
    khata_no VARCHAR(100) NOT NULL,
    location_summary VARCHAR(300) NOT NULL,
    recorded_area_acres DOUBLE PRECISION NOT NULL,
    crop_variety VARCHAR(150) DEFAULT 'Paddy (Swarna MTU)',
    heap_volume_m3 DOUBLE PRECISION NOT NULL,
    estimated_yield_quintals DOUBLE PRECISION NOT NULL,
    scale_residual_pct DOUBLE PRECISION,
    mesh_url TEXT,
    verification_hash VARCHAR(64),
    generated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_field_reports_farmer_id ON field_reports(farmer_id);
CREATE INDEX IF NOT EXISTS ix_field_reports_parcel_id ON field_reports(parcel_id);
CREATE INDEX IF NOT EXISTS ix_field_reports_generated_at ON field_reports(generated_at);
