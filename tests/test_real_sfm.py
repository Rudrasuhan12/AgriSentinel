"""
Tests for Stage 2: Real Sparse Structure-from-Motion (SfM) using PyCOLMAP.
Verifies camera intrinsics parsing, fallback to Sony IMX519 priors, real pycolmap pipeline execution,
clean error handling on unalignable images, and absence of synthetic geometry.
"""

import os
import tempfile
import pytest
import numpy as np
from PIL import Image

from typing import Any
import pycolmap  # type: ignore
from app.models.reconstruction import ReconstructionJobStatus
from app.core.photogrammetry.real_photogrammetry_engine import (
    parse_camera_intrinsics_prior,
    RealSparsePhotogrammetryService,
    IMX519_NATIVE_WIDTH,
    IMX519_NATIVE_HEIGHT,
    IMX519_NATIVE_FOCAL_LENGTH_PX,
)


def test_parse_camera_intrinsics_prior_imx519_fallback():
    """Verify that images without EXIF fall back to calibrated Sony IMX519 priors scaled to resolution."""
    with tempfile.TemporaryDirectory() as tmpdir:
        # 1. Native IMX519 resolution image (4656 x 3496)
        img_native_path = os.path.join(tmpdir, "native.jpg")
        img_native = Image.new("RGB", (IMX519_NATIVE_WIDTH, IMX519_NATIVE_HEIGHT), color=(120, 150, 100))
        img_native.save(img_native_path)

        prior_native = parse_camera_intrinsics_prior(img_native_path, camera_model="RADIAL")
        assert prior_native.camera_model == "RADIAL"
        assert prior_native.width == IMX519_NATIVE_WIDTH
        assert prior_native.height == IMX519_NATIVE_HEIGHT
        assert pytest.approx(prior_native.focal_length_px, rel=1e-3) == IMX519_NATIVE_FOCAL_LENGTH_PX
        assert prior_native.cx == IMX519_NATIVE_WIDTH / 2.0
        assert prior_native.cy == IMX519_NATIVE_HEIGHT / 2.0
        assert prior_native.source == "IMX519_DEFAULT_PRIOR"
        assert not prior_native.is_exif_derived

        # 2. Scaled resolution image (1024 x 768)
        img_scaled_path = os.path.join(tmpdir, "scaled.jpg")
        img_scaled = Image.new("RGB", (1024, 768), color=(100, 120, 140))
        img_scaled.save(img_scaled_path)

        prior_scaled = parse_camera_intrinsics_prior(img_scaled_path, camera_model="SIMPLE_RADIAL")
        assert prior_scaled.camera_model == "SIMPLE_RADIAL"
        assert prior_scaled.width == 1024
        assert prior_scaled.height == 768
        expected_focal = IMX519_NATIVE_FOCAL_LENGTH_PX * (1024.0 / 4656.0)
        assert pytest.approx(prior_scaled.focal_length_px, rel=1e-3) == expected_focal
        assert prior_scaled.cx == 512.0
        assert prior_scaled.cy == 384.0
        params_str = prior_scaled.to_params_string()
        assert params_str.startswith(f"{expected_focal:.6f},512.000000,384.000000")


def test_parse_camera_intrinsics_prior_with_exif():
    """Verify that EXIF 35mm film equivalent focal length tag is parsed when available."""
    with tempfile.TemporaryDirectory() as tmpdir:
        img_path = os.path.join(tmpdir, "with_exif.jpg")
        img = Image.new("RGB", (1920, 1080), color=(80, 90, 100))

        # Attach EXIF tag 41989 (FocalLengthIn35mmFilm = 28 mm)
        exif = img.getexif()
        exif[41989] = 28
        img.save(img_path, exif=exif)

        prior = parse_camera_intrinsics_prior(img_path)
        assert prior.is_exif_derived is True
        assert prior.source == "EXIF_35MM_EQUIVALENT"
        expected_focal_px = 28.0 * (1920.0 / 36.0)
        assert pytest.approx(prior.focal_length_px, rel=1e-3) == expected_focal_px


def test_real_sparse_sfm_failure_single_image():
    """Verify that providing < 2 images immediately fails cleanly without faking points."""
    with tempfile.TemporaryDirectory() as tmpdir:
        img_path = os.path.join(tmpdir, "single.jpg")
        img = Image.new("RGB", (640, 480), color=(50, 50, 50))
        img.save(img_path)

        service = RealSparsePhotogrammetryService()
        out_dir = os.path.join(tmpdir, "output")
        result = service.run_sparse_sfm([img_path], out_dir)

        assert result.success is False
        assert result.job_status == ReconstructionJobStatus.FAILED
        assert result.aligned_images_count == 0
        assert result.sparse_points_count == 0
        assert result.point_cloud_ply_path is None
        assert result.error_message is not None
        assert "at least 2" in (result.error_message or "")


def test_real_sparse_sfm_failure_unalignable_images():
    """Verify that featureless blank images fail cleanly without fabricating geometry or volume."""
    with tempfile.TemporaryDirectory() as tmpdir:
        img1_path = os.path.join(tmpdir, "blank1.png")
        img2_path = os.path.join(tmpdir, "blank2.png")
        # Pure featureless solid blank images
        Image.new("RGB", (400, 400), color=(0, 0, 0)).save(img1_path)
        Image.new("RGB", (400, 400), color=(255, 255, 255)).save(img2_path)

        service = RealSparsePhotogrammetryService()
        out_dir = os.path.join(tmpdir, "output")
        result = service.run_sparse_sfm([img1_path, img2_path], out_dir)

        assert result.success is False
        assert result.job_status == ReconstructionJobStatus.FAILED
        assert result.aligned_images_count == 0
        assert result.sparse_points_count == 0
        assert result.reprojection_error_px is None
        assert result.point_cloud_ply_path is None
        assert result.error_message is not None


def test_real_sparse_sfm_multiview_success():
    """
    Verify genuine multi-view Structure-from-Motion execution using PyCOLMAP.
    Asserts real camera alignment, refined camera calibration, real tie points,
    mean reprojection error calculation, camera pose recovery, and valid PLY export.
    """
    with tempfile.TemporaryDirectory() as tmpdir:
        # Generate genuine synthetic multi-view dataset with ground-truth perspective cameras
        sdo = pycolmap.SyntheticDatasetOptions()
        sdo.num_frames_per_rig = 5
        sdo.num_points3D = 200
        gt_recon = pycolmap.synthesize_dataset(sdo)

        img_dir = os.path.join(tmpdir, "survey_dataset")
        os.makedirs(img_dir, exist_ok=True)
        sio = pycolmap.SyntheticImageOptions()
        pycolmap.synthesize_images(sio, gt_recon, img_dir)

        image_files = [os.path.join(img_dir, f) for f in os.listdir(img_dir) if f.endswith(".png")]
        assert len(image_files) >= 5, f"Expected at least 5 synthesized images, got {len(image_files)}"

        service = RealSparsePhotogrammetryService()
        out_dir = os.path.join(tmpdir, "reconstruction_output")
        result = service.run_sparse_sfm(
            image_paths=image_files,
            output_dir=out_dir,
            matching_mode="exhaustive",
            camera_model="SIMPLE_RADIAL"
        )

        # 1. Pipeline Execution Status
        assert result.success is True, f"Reconstruction failed: {result.error_message}"
        assert result.job_status == ReconstructionJobStatus.SPARSE_RECONSTRUCTION

        # 2. Genuine Alignment & Sparse Tie Points
        assert result.aligned_images_count >= 5
        assert result.total_images_count == len(image_files)
        assert result.sparse_points_count > 50  # Must be real 3D tie points

        # 3. Bundle-adjusted Mean Reprojection Error (Sub-pixel accuracy)
        assert result.reprojection_error_px is not None
        assert 0.0 < result.reprojection_error_px < 2.5, f"Reprojection error out of bounds: {result.reprojection_error_px}"

        # 4. Refined Camera Intrinsics
        assert result.camera_model == "SIMPLE_RADIAL"
        assert result.calibrated_focal_length_px is not None
        assert result.calibrated_focal_length_px > 0
        assert len(result.calibrated_params) >= 3

        # 5. Camera Poses & Centers
        assert len(result.camera_poses) == result.aligned_images_count
        for name, pose in result.camera_poses.items():
            assert len(pose.qvec) == 4
            assert len(pose.tvec) == 3
            assert len(pose.projection_center) == 3
            # Quaternion norm should be approximately 1.0
            q_norm = np.linalg.norm(pose.qvec)
            assert pytest.approx(q_norm, rel=1e-2) == 1.0

        # 6. Exported PLY File Verification
        assert result.point_cloud_ply_path is not None
        assert os.path.exists(result.point_cloud_ply_path)
        assert os.path.getsize(result.point_cloud_ply_path) > 100

        # Check PLY content has vertices
        with open(result.point_cloud_ply_path, "rb") as f:
            header_sample = f.read(200).decode("ascii", errors="ignore")
            assert "element vertex" in header_sample
