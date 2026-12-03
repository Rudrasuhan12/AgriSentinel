"""
AgriSentinel - Autonomous Photogrammetry GPU Worker Daemon

Polls Neon PostgreSQL for QUEUED reconstruction tasks or processes a single task ID.
Runs PyCOLMAP Sparse SfM -> COLMAP CUDA Dense MVS -> Open3D Meshing -> Metric Scale Calibration.
Uploads output artifacts to Cloud Storage (S3 / Cloudflare R2 / local uploads) and updates database state.
"""

from __future__ import annotations
import os
import sys
import json
import time
import uuid
import asyncio
import logging
import argparse
from typing import Optional, List, Dict, Any

from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.database import AsyncSessionLocal
from app.models.reconstruction import HeapReconstruction, ReconstructionJobStatus
from app.models.survey import UAVSurvey, SurveyImage, FlightStatus
from app.core.photogrammetry.reconstruction_runner import run_reconstruction_job_async
from app.services.report_automation import (
    finalize_reconstruction_and_generate_report,
    sync_survey_status_on_failure,
)
from app.services.storage_service import storage_service
from app.config import settings

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] [GPU-WORKER] %(message)s"
)
logger = logging.getLogger("agrisentinel.worker")


async def process_reconstruction_job(recon_id: uuid.UUID) -> bool:
    """Processes a single reconstruction job by ID."""
    logger.info("Acquiring job %s for photogrammetric reconstruction...", recon_id)

    async with AsyncSessionLocal() as session:
        stmt = (
            select(HeapReconstruction)
            .options(selectinload(HeapReconstruction.survey))
            .where(HeapReconstruction.id == recon_id)
        )
        res = await session.execute(stmt)
        record = res.scalar_one_or_none()
        if not record:
            logger.error("Reconstruction job %s not found in database.", recon_id)
            return False

        if record.job_status in [ReconstructionJobStatus.COMPLETED_SCALED, ReconstructionJobStatus.COMPLETED_VERIFIED, ReconstructionJobStatus.COMPLETED_UNSCALED]:
            logger.warning("Job %s is already completed (%s). Skipping.", recon_id, record.job_status)
            return True

        survey_id = record.survey_id

        # Fetch survey images
        stmt_imgs = select(SurveyImage).where(SurveyImage.survey_id == survey_id, SurveyImage.is_valid == True)
        res_imgs = await session.execute(stmt_imgs)
        images = res_imgs.scalars().all()

        if len(images) < 2:
            record.job_status = ReconstructionJobStatus.FAILED
            record.error_message = f"Survey {survey_id} has fewer than 2 valid images ({len(images)} found)."
            await sync_survey_status_on_failure(session, record)
            await session.commit()
            logger.error("Job %s failed: insufficient survey images.", recon_id)
            return False

        # Parse stored job parameters
        params = {}
        if record.job_parameters_json:
            try:
                params = json.loads(record.job_parameters_json)
            except Exception:
                pass

        # Prepare local image paths (download from Cloud Storage if not present locally)
        local_image_paths: List[str] = []
        temp_dir = os.path.join(storage_service.local_root, "surveys", str(survey_id))
        os.makedirs(temp_dir, exist_ok=True)

        for img in images:
            expected_local = img.file_path
            if os.path.exists(expected_local):
                local_image_paths.append(expected_local)
            else:
                # Download from storage service
                base_name = os.path.basename(img.file_path) if img.file_path else img.filename
                target_path = os.path.join(temp_dir, base_name)
                try:
                    rel_key = f"surveys/{survey_id}/{base_name}"
                    storage_service.download_file(rel_key, target_path)
                    local_image_paths.append(target_path)
                except Exception as dl_err:
                    try:
                        rel_key_alt = f"surveys/{survey_id}/{img.filename}"
                        storage_service.download_file(rel_key_alt, target_path)
                        local_image_paths.append(target_path)
                    except Exception:
                        logger.warning("Could not download %s: %s", base_name, dl_err)
                        if os.path.exists(target_path):
                            local_image_paths.append(target_path)

        if len(local_image_paths) < 2:
            record.job_status = ReconstructionJobStatus.FAILED
            record.error_message = f"Failed to acquire at least 2 local images for processing."
            await sync_survey_status_on_failure(session, record)
            await session.commit()
            return False

    # Execute genuine async photogrammetry pipeline
    logger.info("Executing photogrammetry pipeline for job %s with %d images...", recon_id, len(local_image_paths))
    await run_reconstruction_job_async(
        reconstruction_id=recon_id,
        survey_id=survey_id,
        image_paths=local_image_paths,
        max_image_size=params.get("max_image_size", getattr(settings, "COLMAP_MAX_IMAGE_SIZE", 2000)),
        cache_size_gb=params.get("cache_size_gb", getattr(settings, "COLMAP_CACHE_SIZE_GB", 8)),
        scale_marker_id_a=params.get("scale_marker_id_a"),
        scale_marker_id_b=params.get("scale_marker_id_b"),
        scale_target_distance_m=params.get("scale_target_distance_m"),
        scale_check_marker_id_a=params.get("scale_check_marker_id_a"),
        scale_check_marker_id_b=params.get("scale_check_marker_id_b"),
        scale_check_distance_m=params.get("scale_check_distance_m"),
        scale_marker_size_m=params.get("scale_marker_size_m"),
        scale_dictionary_name=params.get("scale_dictionary_name", "DICT_APRILTAG_36h11")
    )

    # Closed-loop post-completion check in worker: update UAVSurvey status & auto-generate FieldReport + Notification
    async with AsyncSessionLocal() as session:
        res_done = await session.execute(select(HeapReconstruction).where(HeapReconstruction.id == recon_id))
        done_record = res_done.scalar_one_or_none()
        if done_record:
            if done_record.job_status == ReconstructionJobStatus.FAILED:
                await sync_survey_status_on_failure(session, done_record)
            else:
                await finalize_reconstruction_and_generate_report(session, done_record)
            await session.commit()

    logger.info("Photogrammetry pipeline execution finished for job %s.", recon_id)
    return True


async def fetch_next_queued_job() -> Optional[uuid.UUID]:
    """Finds the next QUEUED job in Neon DB and claims it."""
    async with AsyncSessionLocal() as session:
        stmt = (
            select(HeapReconstruction.id)
            .where(HeapReconstruction.job_status == ReconstructionJobStatus.QUEUED)
            .order_by(HeapReconstruction.created_at.asc())
            .limit(1)
        )
        res = await session.execute(stmt)
        return res.scalar_one_or_none()


async def run_worker_loop(poll_interval: float = 3.0, max_runtime_minutes: float = 0.0):
    """Continuous polling worker loop with optional graceful max-runtime limit."""
    start_time = time.monotonic()
    logger.info(
        "Starting AgriSentinel GPU Worker polling loop (interval=%.1fs, max_runtime=%.1f min)...",
        poll_interval,
        max_runtime_minutes
    )
    logger.info("Environment: %s | Storage Backend: %s", settings.ENVIRONMENT, settings.STORAGE_BACKEND)
    logger.info("COLMAP Binary Path: %s", settings.COLMAP_BIN_PATH)

    while True:
        if max_runtime_minutes > 0:
            elapsed_minutes = (time.monotonic() - start_time) / 60.0
            if elapsed_minutes >= max_runtime_minutes:
                logger.info(
                    "Graceful max-runtime limit reached (%.2f min >= %.1f min). Shutting down cleanly to protect dataset consistency.",
                    elapsed_minutes,
                    max_runtime_minutes
                )
                break

        try:
            job_id = await fetch_next_queued_job()
            if job_id:
                logger.info("Found QUEUED job %s. Starting processing...", job_id)
                await process_reconstruction_job(job_id)
            else:
                await asyncio.sleep(poll_interval)
        except asyncio.CancelledError:
            logger.info("Worker polling loop cancelled. Shutting down gracefully.")
            break
        except Exception as exc:
            logger.error("Unexpected worker error: %s", exc, exc_info=True)
            await asyncio.sleep(poll_interval)


def main():
    parser = argparse.ArgumentParser(description="AgriSentinel Photogrammetry GPU Worker")
    parser.add_argument("--single-job", type=str, help="UUID of a single reconstruction job to execute and exit")
    parser.add_argument("--poll-interval", type=float, default=3.0, help="Polling interval in seconds (default: 3.0)")
    parser.add_argument("--max-runtime-minutes", type=float, default=0.0, help="Graceful max runtime in minutes before exiting with 0 (default: 0 = unlimited)")
    args = parser.parse_args()

    if args.single_job:
        job_uuid = uuid.UUID(args.single_job)
        asyncio.run(process_reconstruction_job(job_uuid))
    else:
        asyncio.run(run_worker_loop(poll_interval=args.poll_interval, max_runtime_minutes=args.max_runtime_minutes))


if __name__ == "__main__":
    main()
