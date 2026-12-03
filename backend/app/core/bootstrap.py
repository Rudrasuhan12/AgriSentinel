import asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
from app.database import AsyncSessionLocal, engine, Base
from app.models.user import User, UserRole, AccountStatus
from app.models.farmer_profile import FarmerProfile
from app.models.official_request import OfficialAccessRequest, ApprovalStatus
from app.models.report import FieldReport  # noqa: F401
from app.core.security import hash_password
from app.core.seed_personas import seed_all_personas
from app.core.seed_cadastral_data import init_and_seed_cadastral
from app.config import settings


async def init_db_tables():
    """Create PostGIS extension and all database tables in PostgreSQL if not already present."""
    async with engine.begin() as conn:
        try:
            await conn.execute(text("CREATE EXTENSION IF NOT EXISTS postgis;"))
        except Exception as e:
            print(f"[BOOTSTRAP] Notice on postgis extension verification: {e}")
        await conn.run_sync(Base.metadata.create_all)
        try:
            await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id VARCHAR(255);"))
            await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url VARCHAR(500);"))
        except Exception as e:
            print(f"[BOOTSTRAP] Notice on user columns: {e}")

        # Heap reconstruction real photogrammetry schema migration
        # Ensure new enum values exist
        for new_val in ['SPARSE_SFM', 'DENSE_MVS', 'MESH_EXPORT', 'COMPLETED_UNSCALED', 'COMPLETED_SCALED', 'COMPLETED_VERIFIED']:
            try:
                await conn.execute(text(f"ALTER TYPE reconstruction_job_status_enum ADD VALUE IF NOT EXISTS '{new_val}';"))
            except Exception as e:
                pass

        recon_migrations = [
            "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'reconstruction_job_status_enum') THEN CREATE TYPE reconstruction_job_status_enum AS ENUM ('PENDING', 'QUEUED', 'EXTRACTING_FEATURES', 'SPARSE_SFM', 'SPARSE_RECONSTRUCTION', 'DENSE_MVS', 'DENSE_STEREO', 'MESH_EXPORT', 'COMPLETED_UNSCALED', 'SCALE_CALIBRATION', 'COMPLETED_SCALED', 'COMPUTING_VOLUME', 'COMPLETED_VERIFIED', 'COMPLETED', 'FAILED'); END IF; END $$;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS job_status reconstruction_job_status_enum DEFAULT 'COMPLETED';",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS pipeline_engine VARCHAR(100) DEFAULT 'PyCOLMAP + Open3D';",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS error_message TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS scale_recovered BOOLEAN DEFAULT FALSE;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS scale_status VARCHAR(50) DEFAULT 'UNSCALED';",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS scale_method VARCHAR(100);",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS scale_factor FLOAT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS scale_marker_distance_m FLOAT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS scale_validation_residual_percent FLOAT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS total_images_count INTEGER DEFAULT 0;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS aligned_images_count INTEGER DEFAULT 0;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS sparse_points_count INTEGER DEFAULT 0;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS dense_points_count INTEGER DEFAULT 0;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS mesh_vertex_count INTEGER DEFAULT 0;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS mesh_face_count INTEGER DEFAULT 0;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS reprojection_error_px FLOAT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS camera_model VARCHAR(100);",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS calibrated_focal_length_px FLOAT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS point_cloud_ply_path TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS point_cloud_ply_url TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS dense_points_ply_path TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS dense_points_ply_url TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS mesh_glb_path TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS mesh_glb_url TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS dense_points_scaled_ply_path TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS dense_points_scaled_ply_url TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS mesh_scaled_glb_path TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS mesh_scaled_glb_url TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS roi_polygon_json TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS roi_validated BOOLEAN DEFAULT FALSE;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS bulk_density_calibrated BOOLEAN DEFAULT FALSE;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS footprint_area_sqm FLOAT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS heap_height_max_m FLOAT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS topdown_preview_path TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS topdown_preview_url TEXT;",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS job_parameters_json TEXT;",
            "ALTER TABLE heap_reconstructions ALTER COLUMN volume_cubic_meters DROP NOT NULL;",
            "ALTER TABLE heap_reconstructions ALTER COLUMN estimated_mass_quintals DROP NOT NULL;"
        ]
        for mig_sql in recon_migrations:
            try:
                await conn.execute(text(mig_sql))
            except Exception as e:
                print(f"[BOOTSTRAP] Reconstruction migration notice: {e}")

        # KYL-Odisha Cadastral Parcel MultiPolygon & metadata schema migration
        cadastral_migrations = [
            "ALTER TABLE cadastral_parcels ADD COLUMN IF NOT EXISTS state VARCHAR(100) DEFAULT 'Odisha';",
            "ALTER TABLE cadastral_parcels ADD COLUMN IF NOT EXISTS owner_name VARCHAR(200);",
            "ALTER TABLE cadastral_parcels ADD COLUMN IF NOT EXISTS kisam VARCHAR(100);",
            "ALTER TABLE cadastral_parcels ADD COLUMN IF NOT EXISTS crop_variety VARCHAR(150);",
            "ALTER TABLE cadastral_parcels ALTER COLUMN geom TYPE geometry(MultiPolygon, 4326) USING ST_Multi(geom);",
            "CREATE INDEX IF NOT EXISTS idx_cadastral_parcels_geom ON cadastral_parcels USING GIST (geom);",
        ]
        for cad_sql in cadastral_migrations:
            try:
                await conn.execute(text(cad_sql))
            except Exception as e:
                print(f"[BOOTSTRAP] Cadastral migration notice: {e}")

        # Closed-loop Parcel -> Notification -> Survey -> Job -> FieldReport migrations
        for n_val in ['SCHEDULE_SURVEY', 'REPORT_READY']:
            try:
                await conn.execute(text(f"ALTER TYPE farmer_notification_type_enum ADD VALUE IF NOT EXISTS '{n_val}';"))
            except Exception:
                pass
        for s_val in ['IMAGES_UPLOADED', 'PROCESSING', 'FAILED']:
            try:
                await conn.execute(text(f"ALTER TYPE flight_status_enum ADD VALUE IF NOT EXISTS '{s_val}';"))
            except Exception:
                pass

        closed_loop_migrations = [
            "ALTER TABLE farmer_notifications ADD COLUMN IF NOT EXISTS parcel_id UUID REFERENCES farmer_parcels(id) ON DELETE CASCADE;",
            "ALTER TABLE farmer_notifications ADD COLUMN IF NOT EXISTS survey_id UUID REFERENCES uav_surveys(id) ON DELETE SET NULL;",
            "ALTER TABLE farmer_notifications ADD COLUMN IF NOT EXISTS job_id UUID REFERENCES heap_reconstructions(id) ON DELETE SET NULL;",
            "ALTER TABLE farmer_notifications ADD COLUMN IF NOT EXISTS action_url VARCHAR(500);",
            "CREATE INDEX IF NOT EXISTS ix_farmer_notifications_parcel_id ON farmer_notifications(parcel_id);",
            "ALTER TABLE uav_surveys ADD COLUMN IF NOT EXISTS job_id UUID;",
            "CREATE INDEX IF NOT EXISTS ix_uav_surveys_job_id ON uav_surveys(job_id);",
            "ALTER TABLE heap_reconstructions ADD COLUMN IF NOT EXISTS parcel_id UUID REFERENCES farmer_parcels(id) ON DELETE CASCADE;",
            "CREATE INDEX IF NOT EXISTS ix_heap_reconstructions_parcel_id ON heap_reconstructions(parcel_id);",
            "UPDATE heap_reconstructions hr SET parcel_id = us.parcel_id FROM uav_surveys us WHERE hr.survey_id = us.id AND hr.parcel_id IS NULL;",
        ]
        for cl_sql in closed_loop_migrations:
            try:
                await conn.execute(text(cl_sql))
            except Exception as e:
                print(f"[BOOTSTRAP] Closed-loop migration notice: {e}")


async def bootstrap_initial_admin(db: AsyncSession | None = None) -> bool:
    """Bootstrap initial admin user and demo personas (cadastral parcels remain dynamic)."""
    await seed_all_personas()
    return True


if __name__ == "__main__":
    async def main():
        await init_db_tables()
        await bootstrap_initial_admin()

    asyncio.run(main())
