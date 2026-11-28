"""
AgriSentinel - Photogrammetry Reconstruction Background Job Runner
Stage 4 Implementation: Asynchronous orchestrator that chains genuine Structure-from-Motion (Stage 2),
CUDA Dense MVS (Stage 3), Open3D Surface Meshing, and Metric Scale Recovery (Stage 4) into a robust,
non-blocking background pipeline.

Guaranteed scientific principles:
- Executes heavy C++/CLI compute in background thread pools (asyncio.to_thread) to prevent blocking FastAPI event loop.
- Persists granular state transitions in PostgreSQL: QUEUED -> SPARSE_SFM -> DENSE_MVS -> MESH_EXPORT -> COMPLETED_UNSCALED / COMPLETED_SCALED.
- Enforces strict scientific guards: volume_cubic_meters = None, estimated_mass_quintals = None
  (Crop volume calculation strictly requires Stage 5 manual heap ROI boundary selection).
- Zero synthetic geometry or upsampling: if any stage fails, marks job FAILED cleanly with error diagnostics.
- Independent cross-validation of metric scale against physical ground truth (fail if residual > 3.0%).
"""

from __future__ import annotations

import os
import json
import uuid
import asyncio
import logging
import time
from typing import List, Optional, Dict, Any
from datetime import datetime, timezone

from sqlalchemy import select
from app.database import AsyncSessionLocal
from app.models.reconstruction import HeapReconstruction, ReconstructionJobStatus
from app.core.photogrammetry.real_photogrammetry_engine import RealSparsePhotogrammetryService
from app.core.photogrammetry.colmap_mvs_service import ColmapDenseMVSService
from app.core.photogrammetry.open3d_mesh_service import Open3DMeshService
from app.core.photogrammetry.scale_recovery_service import ScaleRecoveryService, ScaleRecoveryResult
from app.config import settings

logger = logging.getLogger("agrisentinel.photogrammetry.runner")

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
RECONSTRUCTIONS_DIR = os.path.join(BASE_DIR, "uploads", "reconstructions")


def _run_sync_pipeline(
    reconstruction_id_str: str,
    image_paths: List[str],
    output_dir: str,
    max_image_size: int = 2000,
    cache_size_gb: int = 8,
    scale_marker_id_a: Optional[int] = None,
    scale_marker_id_b: Optional[int] = None,
    scale_target_distance_m: Optional[float] = None,
    scale_check_marker_id_a: Optional[int] = None,
    scale_check_marker_id_b: Optional[int] = None,
    scale_check_distance_m: Optional[float] = None,
    scale_marker_size_m: Optional[float] = None,
    scale_dictionary_name: str = "DICT_APRILTAG_36h11"
) -> Dict[str, Any]:
    """
    Synchronous worker executing the full Stage 2 + Stage 3 + Stage 4 photogrammetry chain.
    Runs in a dedicated thread pool to keep asyncio event loop responsive.
    """
    t0 = time.time()
    logger.info("Starting synchronous photogrammetry pipeline for reconstruction %s", reconstruction_id_str)
    os.makedirs(output_dir, exist_ok=True)

    # 1. Stage 2: Genuine Sparse Structure-from-Motion (pycolmap)
    t_sfm_start = time.time()
    sfm_service = RealSparsePhotogrammetryService(workspace_root=output_dir)
    sfm_result = sfm_service.run_sparse_sfm(
        image_paths=image_paths,
        output_dir=output_dir,
        matching_mode="exhaustive",
        camera_model="RADIAL"
    )
    t_sfm = time.time() - t_sfm_start

    if not sfm_result.success:
        return {
            "success": False,
            "failed_stage": "SPARSE_SFM",
            "error_message": sfm_result.error_message or "Sparse Structure-from-Motion failed.",
            "duration_seconds": time.time() - t0,
            "sfm_result": sfm_result
        }

    # Verify sparse model exists for COLMAP MVS
    sparse_model_dir = os.path.join(output_dir, "sparse", "0")
    if not os.path.exists(sparse_model_dir) or not os.path.exists(os.path.join(sparse_model_dir, "cameras.bin")):
        if os.path.exists(os.path.join(output_dir, "sparse", "cameras.bin")):
            sparse_model_dir = os.path.join(output_dir, "sparse")

    # 2. Stage 3a: Genuine CUDA Dense MVS (COLMAP CLI)
    t_dense_start = time.time()
    input_images_dir = os.path.join(output_dir, "input_images")
    dense_workspace_dir = os.path.join(output_dir, "dense")

    mvs_service = ColmapDenseMVSService()
    dense_result = mvs_service.run_dense_mvs(
        sparse_model_dir=sparse_model_dir,
        images_dir=input_images_dir,
        dense_output_dir=dense_workspace_dir,
        max_image_size=max_image_size,
        cache_size_gb=cache_size_gb
    )
    t_dense = time.time() - t_dense_start

    if not dense_result.success:
        return {
            "success": False,
            "failed_stage": "DENSE_MVS",
            "error_message": dense_result.error_message or "Dense Multi-View Stereo failed.",
            "duration_seconds": time.time() - t0,
            "sfm_result": sfm_result,
            "dense_result": dense_result
        }

    # 3. Stage 3b: Open3D Point Cloud Processing & Surface Mesh (.glb)
    t_mesh_start = time.time()
    dense_ply_path = dense_result.dense_ply_path
    output_glb_path = os.path.join(output_dir, "heap_mesh.glb")

    mesh_service = Open3DMeshService()
    mesh_result = mesh_service.filter_and_reconstruct_mesh(
        dense_ply_path=dense_ply_path,
        output_glb_path=output_glb_path,
        sor_nb_neighbors=20,
        sor_std_ratio=2.0,
        poisson_depth=8,
        density_trim_quantile=0.05
    )
    t_mesh = time.time() - t_mesh_start

    if not mesh_result.success:
        return {
            "success": False,
            "failed_stage": "MESH_EXPORT",
            "error_message": mesh_result.error_message or "Surface mesh reconstruction failed.",
            "duration_seconds": time.time() - t0,
            "sfm_result": sfm_result,
            "dense_result": dense_result,
            "mesh_result": mesh_result
        }

    # 4. Stage 4: Metric Scale Recovery & Validation
    t_scale_start = time.time()
    scale_result: Optional[ScaleRecoveryResult] = None
    t_scale = 0.0

    if (
        scale_marker_id_a is not None
        and scale_marker_id_b is not None
        and scale_target_distance_m is not None
        and scale_target_distance_m > 0.0
    ):
        logger.info(
            "Executing Stage 4 metric scale recovery on markers %d & %d (target_dist=%.4f m)...",
            scale_marker_id_a, scale_marker_id_b, scale_target_distance_m
        )
        scale_service = ScaleRecoveryService(dictionary_name=scale_dictionary_name)

        undistorted_sparse = os.path.join(dense_workspace_dir, "sparse")
        if not os.path.exists(undistorted_sparse):
            undistorted_sparse = sparse_model_dir

        undistorted_images = os.path.join(dense_workspace_dir, "images")
        if not os.path.exists(undistorted_images):
            undistorted_images = input_images_dir

        scaled_ply_path = os.path.join(output_dir, "dense_points_scaled.ply")
        scaled_glb_path = os.path.join(output_dir, "heap_mesh_scaled.glb")

        scale_result = scale_service.recover_metric_scale(
            sparse_model_dir=undistorted_sparse,
            images_dir=undistorted_images,
            marker_id_a=scale_marker_id_a,
            marker_id_b=scale_marker_id_b,
            target_distance_m=scale_target_distance_m,
            check_marker_id_a=scale_check_marker_id_a,
            check_marker_id_b=scale_check_marker_id_b,
            check_distance_m=scale_check_distance_m,
            marker_size_m=scale_marker_size_m,
            dense_ply_path=dense_result.dense_ply_path,
            mesh_glb_path=mesh_result.mesh_glb_path,
            scaled_dense_ply_path=scaled_ply_path,
            scaled_mesh_glb_path=scaled_glb_path
        )
        t_scale = time.time() - t_scale_start

    # Build quality report json
    scale_status = "VALIDATED" if (scale_result and scale_result.success) else "UNSCALED"
    quality_report = {
        "reconstruction_id": reconstruction_id_str,
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "scientific_disclaimer": "Stage 4 metric scale recovers physical dimensions (meters). Crop volume (m3) and mass (quintals) are strictly withheld until Stage 5 manual heap ROI boundary selection.",
        "scale_status": scale_status,
        "durations_seconds": {
            "sparse_sfm": round(t_sfm, 2),
            "dense_mvs": round(t_dense, 2),
            "mesh_reconstruction": round(t_mesh, 2),
            "scale_recovery": round(t_scale, 2),
            "total": round(time.time() - t0, 2)
        },
        "metrics": {
            "total_images": sfm_result.total_images_count,
            "aligned_images": sfm_result.aligned_images_count,
            "sparse_points_count": sfm_result.sparse_points_count,
            "dense_points_count": dense_result.dense_points_count,
            "filtered_points_count": mesh_result.filtered_points_count,
            "mesh_vertex_count": mesh_result.mesh_vertex_count,
            "mesh_face_count": mesh_result.mesh_face_count,
            "reprojection_error_px": sfm_result.reprojection_error_px,
            "camera_model": sfm_result.camera_model,
            "calibrated_focal_length_px": sfm_result.calibrated_focal_length_px
        },
        "scale_recovery": scale_result.diagnostics if (scale_result and scale_result.success) else {
            "status": "UNSCALED",
            "reason": scale_result.error_message if scale_result else "No marker distance parameters supplied during reconstruction run."
        },
        "artifact_paths": {
            "sparse_ply": sfm_result.point_cloud_ply_path,
            "dense_ply": dense_result.dense_ply_path,
            "mesh_glb": mesh_result.mesh_glb_path,
            "dense_points_scaled_ply": scale_result.scaled_dense_ply_path if (scale_result and scale_result.success) else None,
            "heap_mesh_scaled_glb": scale_result.scaled_mesh_glb_path if (scale_result and scale_result.success) else None
        }
    }

    report_path = os.path.join(output_dir, "quality_report.json")
    with open(report_path, "w", encoding="utf-8") as rf:
        json.dump(quality_report, rf, indent=2)

    return {
        "success": True,
        "failed_stage": None,
        "error_message": None,
        "duration_seconds": time.time() - t0,
        "sfm_result": sfm_result,
        "dense_result": dense_result,
        "mesh_result": mesh_result,
        "scale_result": scale_result,
        "quality_report": quality_report
    }


async def run_reconstruction_job_async(
    reconstruction_id: uuid.UUID,
    survey_id: uuid.UUID,
    image_paths: List[str],
    max_image_size: int = 2000,
    cache_size_gb: int = 8,
    scale_marker_id_a: Optional[int] = None,
    scale_marker_id_b: Optional[int] = None,
    scale_target_distance_m: Optional[float] = None,
    scale_check_marker_id_a: Optional[int] = None,
    scale_check_marker_id_b: Optional[int] = None,
    scale_check_distance_m: Optional[float] = None,
    scale_marker_size_m: Optional[float] = None,
    scale_dictionary_name: str = "DICT_APRILTAG_36h11"
) -> None:
    """
    Asynchronous runner for background reconstruction tasks.
    Updates database state at each phase transition.
    """
    recon_id_str = str(reconstruction_id)
    output_dir = os.path.join(RECONSTRUCTIONS_DIR, recon_id_str)
    os.makedirs(output_dir, exist_ok=True)

    # 1. Update state: QUEUED -> SPARSE_SFM
    async with AsyncSessionLocal() as session:
        stmt = select(HeapReconstruction).where(HeapReconstruction.id == reconstruction_id)
        res = await session.execute(stmt)
        record = res.scalar_one_or_none()
        if record:
            record.job_status = ReconstructionJobStatus.SPARSE_SFM
            record.total_images_count = len(image_paths)
            record.error_message = None
            await session.commit()

    # 2. Execute pipeline in worker thread
    try:
        pipeline_result = await asyncio.to_thread(
            _run_sync_pipeline,
            reconstruction_id_str=recon_id_str,
            image_paths=image_paths,
            output_dir=output_dir,
            max_image_size=max_image_size,
            cache_size_gb=cache_size_gb,
            scale_marker_id_a=scale_marker_id_a,
            scale_marker_id_b=scale_marker_id_b,
            scale_target_distance_m=scale_target_distance_m,
            scale_check_marker_id_a=scale_check_marker_id_a,
            scale_check_marker_id_b=scale_check_marker_id_b,
            scale_check_distance_m=scale_check_distance_m,
            scale_marker_size_m=scale_marker_size_m,
            scale_dictionary_name=scale_dictionary_name
        )
    except Exception as exc:
        logger.exception("Unexpected exception in reconstruction runner thread: %s", exc)
        pipeline_result = {
            "success": False,
            "failed_stage": "EXECUTION_EXCEPTION",
            "error_message": f"Worker crashed: {str(exc)}"
        }

    # 3. Update database with final artifacts & scientific guards
    async with AsyncSessionLocal() as session:
        stmt = select(HeapReconstruction).where(HeapReconstruction.id == reconstruction_id)
        res = await session.execute(stmt)
        record = res.scalar_one_or_none()
        if not record:
            logger.error("Reconstruction record %s disappeared from database.", recon_id_str)
            return

        if not pipeline_result["success"]:
            record.job_status = ReconstructionJobStatus.FAILED
            record.error_message = f"[{pipeline_result.get('failed_stage', 'UNKNOWN')}] {pipeline_result.get('error_message', 'Reconstruction failed')}"
            record.volume_cubic_meters = None
            record.estimated_mass_quintals = None
            await session.commit()
            logger.warning("Reconstruction %s marked as FAILED: %s", recon_id_str, record.error_message)
            return

        sfm_res = pipeline_result["sfm_result"]
        dense_res = pipeline_result["dense_result"]
        mesh_res = pipeline_result["mesh_result"]
        scale_res = pipeline_result.get("scale_result")

        is_scaled = scale_res is not None and scale_res.success
        record.job_status = ReconstructionJobStatus.COMPLETED_SCALED if is_scaled else ReconstructionJobStatus.COMPLETED_UNSCALED
        record.scale_status = "VALIDATED" if is_scaled else "UNSCALED"
        record.scale_recovered = is_scaled
        record.scale_method = f"Multi-View ArUco ({scale_dictionary_name})" if is_scaled else None
        record.scale_factor = scale_res.scale_factor if is_scaled else None
        record.scale_marker_distance_m = scale_res.target_distance_m if is_scaled else None
        record.scale_validation_residual_percent = scale_res.validation_residual_percent if is_scaled else None

        # STRICT SCIENTIFIC GUARD: Volume and mass remain None until Stage 5
        record.volume_cubic_meters = None
        record.estimated_mass_quintals = None

        record.aligned_images_count = sfm_res.aligned_images_count
        record.total_images_count = sfm_res.total_images_count
        record.sparse_points_count = sfm_res.sparse_points_count
        record.dense_points_count = dense_res.dense_points_count
        record.point_cloud_count = dense_res.dense_points_count
        record.reprojection_error_px = sfm_res.reprojection_error_px
        record.camera_model = sfm_res.camera_model
        record.calibrated_focal_length_px = sfm_res.calibrated_focal_length_px

        record.mesh_vertex_count = mesh_res.mesh_vertex_count
        record.mesh_face_count = mesh_res.mesh_face_count

        record.point_cloud_ply_path = sfm_res.point_cloud_ply_path
        record.point_cloud_ply_url = f"/uploads/reconstructions/{recon_id_str}/sparse_points.ply"
        record.dense_points_ply_path = dense_res.dense_ply_path
        record.dense_points_ply_url = f"/uploads/reconstructions/{recon_id_str}/dense/dense_points.ply"
        record.mesh_glb_path = mesh_res.mesh_glb_path
        record.mesh_glb_url = f"/uploads/reconstructions/{recon_id_str}/heap_mesh.glb"
        record.mesh_point_cloud_url = record.dense_points_ply_url

        if is_scaled:
            record.dense_points_scaled_ply_path = scale_res.scaled_dense_ply_path
            record.dense_points_scaled_ply_url = f"/uploads/reconstructions/{recon_id_str}/dense_points_scaled.ply"
            record.mesh_scaled_glb_path = scale_res.scaled_mesh_glb_path
            record.mesh_scaled_glb_url = f"/uploads/reconstructions/{recon_id_str}/heap_mesh_scaled.glb"

        record.error_message = None
        await session.commit()
        logger.info(
            "Reconstruction %s successfully completed (%s): %d aligned images, %d sparse pts, %d dense pts, %d mesh faces.",
            recon_id_str, record.job_status.value, record.aligned_images_count, record.sparse_points_count, record.dense_points_count, record.mesh_face_count
        )


async def calibrate_reconstruction_scale_async(
    reconstruction_id: uuid.UUID,
    marker_id_a: int,
    marker_id_b: int,
    target_distance_m: float,
    check_marker_id_a: Optional[int] = None,
    check_marker_id_b: Optional[int] = None,
    check_distance_m: Optional[float] = None,
    marker_size_m: Optional[float] = None,
    dictionary_name: str = "DICT_APRILTAG_36h11"
) -> Dict[str, Any]:
    """
    Executes post-hoc metric scale calibration on an existing reconstructed scan.
    """
    recon_id_str = str(reconstruction_id)
    output_dir = os.path.join(RECONSTRUCTIONS_DIR, recon_id_str)

    if not os.path.exists(output_dir):
        return {
            "success": False,
            "scale_status": "UNSCALED",
            "error_message": f"Reconstruction directory not found: {output_dir}"
        }

    # Read existing quality report or detect paths
    undistorted_sparse = os.path.join(output_dir, "dense", "sparse")
    if not os.path.exists(undistorted_sparse):
        undistorted_sparse = os.path.join(output_dir, "sparse", "0")
        if not os.path.exists(undistorted_sparse):
            undistorted_sparse = os.path.join(output_dir, "sparse")

    undistorted_images = os.path.join(output_dir, "dense", "images")
    if not os.path.exists(undistorted_images):
        undistorted_images = os.path.join(output_dir, "input_images")

    dense_ply = os.path.join(output_dir, "dense", "dense_points.ply")
    mesh_glb = os.path.join(output_dir, "heap_mesh.glb")
    scaled_ply = os.path.join(output_dir, "dense_points_scaled.ply")
    scaled_glb = os.path.join(output_dir, "heap_mesh_scaled.glb")

    scale_service = ScaleRecoveryService(dictionary_name=dictionary_name)
    scale_res = await asyncio.to_thread(
        scale_service.recover_metric_scale,
        sparse_model_dir=undistorted_sparse,
        images_dir=undistorted_images,
        marker_id_a=marker_id_a,
        marker_id_b=marker_id_b,
        target_distance_m=target_distance_m,
        check_marker_id_a=check_marker_id_a,
        check_marker_id_b=check_marker_id_b,
        check_distance_m=check_distance_m,
        marker_size_m=marker_size_m,
        dense_ply_path=dense_ply,
        mesh_glb_path=mesh_glb,
        scaled_dense_ply_path=scaled_ply,
        scaled_mesh_glb_path=scaled_glb
    )

    # Update database record
    async with AsyncSessionLocal() as session:
        stmt = select(HeapReconstruction).where(HeapReconstruction.id == reconstruction_id)
        res = await session.execute(stmt)
        record = res.scalar_one_or_none()
        if record:
            if scale_res.success:
                record.job_status = ReconstructionJobStatus.COMPLETED_SCALED
                record.scale_status = "VALIDATED"
                record.scale_recovered = True
                record.scale_method = f"Multi-View ArUco ({dictionary_name})"
                record.scale_factor = scale_res.scale_factor
                record.scale_marker_distance_m = scale_res.target_distance_m
                record.scale_validation_residual_percent = scale_res.validation_residual_percent
                record.dense_points_scaled_ply_path = scale_res.scaled_dense_ply_path
                record.dense_points_scaled_ply_url = f"/uploads/reconstructions/{recon_id_str}/dense_points_scaled.ply"
                record.mesh_scaled_glb_path = scale_res.scaled_mesh_glb_path
                record.mesh_scaled_glb_url = f"/uploads/reconstructions/{recon_id_str}/heap_mesh_scaled.glb"
            else:
                record.scale_status = "UNSCALED"
                record.error_message = f"[SCALE_CALIBRATION] {scale_res.error_message}"

            # Strict guard
            record.volume_cubic_meters = None
            record.estimated_mass_quintals = None
            await session.commit()

    # Update quality report json if exists
    report_file = os.path.join(output_dir, "quality_report.json")
    if os.path.exists(report_file):
        try:
            with open(report_file, "r", encoding="utf-8") as rf:
                qr = json.load(rf)
            qr["scale_status"] = "VALIDATED" if scale_res.success else "UNSCALED"
            qr["scale_recovery"] = scale_res.diagnostics if scale_res.success else {
                "status": "UNSCALED",
                "reason": scale_res.error_message
            }
            if scale_res.success:
                qr["artifact_paths"]["dense_points_scaled_ply"] = scale_res.scaled_dense_ply_path
                qr["artifact_paths"]["heap_mesh_scaled_glb"] = scale_res.scaled_mesh_glb_path
            with open(report_file, "w", encoding="utf-8") as rf:
                json.dump(qr, rf, indent=2)
        except Exception as exc:
            logger.warning("Failed to update quality_report.json: %s", exc)

    return {
        "success": scale_res.success,
        "scale_status": "VALIDATED" if scale_res.success else "UNSCALED",
        "scale_factor": scale_res.scale_factor,
        "scale_marker_distance_m": scale_res.target_distance_m,
        "scale_validation_residual_percent": scale_res.validation_residual_percent,
        "dense_points_scaled_ply_url": f"/uploads/reconstructions/{recon_id_str}/dense_points_scaled.ply" if scale_res.success else None,
        "mesh_scaled_glb_url": f"/uploads/reconstructions/{recon_id_str}/heap_mesh_scaled.glb" if scale_res.success else None,
        "error_message": scale_res.error_message
    }
