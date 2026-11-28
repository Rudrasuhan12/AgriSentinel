"""
Tests for Stage 3: Genuine Dense Multi-View Stereo (MVS), Open3D Processing & GLB Mesh Export.
Verifies COLMAP 4.2.1 CUDA pre-flight, Open3D SOR filtering, Poisson meshing, GLB export,
and end-to-end execution on real multi-view physical camera photographs.
"""

import os
import urllib.request
import tempfile
import pytest
import numpy as np
from PIL import Image

from app.core.photogrammetry.colmap_mvs_service import (
    resolve_colmap_binary,
    verify_colmap_preflight,
    ColmapDenseMVSService
)
from app.core.photogrammetry.open3d_mesh_service import Open3DMeshService
from app.core.photogrammetry.reconstruction_runner import _run_sync_pipeline
from app.models.reconstruction import ReconstructionJobStatus

# Real physical camera benchmark dataset: 11 overlapping photos with real EXIF and masonry/ground texture
SCEAUX_URL_BASE = "https://raw.githubusercontent.com/openMVG/ImageDataset_SceauxCastle/master/images"
SCEAUX_IMAGE_NAMES = [
    f"100_{7100 + i}.JPG" for i in range(11)
]


def ensure_real_multiview_photos(target_dir: str) -> list[str]:
    """Downloads or verifies cached real overlapping multi-view camera photographs."""
    os.makedirs(target_dir, exist_ok=True)
    paths = []
    for name in SCEAUX_IMAGE_NAMES:
        dest_path = os.path.join(target_dir, name)
        if not os.path.exists(dest_path) or os.path.getsize(dest_path) < 10000:
            url = f"{SCEAUX_URL_BASE}/{name}"
            req = urllib.request.Request(url, headers={"User-Agent": "AgriSentinel-Test/1.0"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = resp.read()
                with open(dest_path, "wb") as f:
                    f.write(data)
        paths.append(dest_path)
    return paths


def test_colmap_preflight_and_cuda_check():
    """Verify that COLMAP 4.2.1 CUDA binary is accessible and reports CUDA capability."""
    bin_path = resolve_colmap_binary()
    assert os.path.exists(bin_path), f"COLMAP binary does not exist at {bin_path}"

    preflight = verify_colmap_preflight(bin_path)
    assert preflight["ok"] is True, f"COLMAP preflight failed: {preflight.get('error')}"
    assert "4.2.1" in preflight["version"], f"Expected COLMAP 4.2.1, got: {preflight['version']}"
    assert preflight["cuda_enabled"] is True, "COLMAP binary does not report CUDA support!"


def test_open3d_mesh_service_filtering_and_export():
    """Verify Open3D SOR filtering, Poisson reconstruction, and GLB export."""
    with tempfile.TemporaryDirectory() as tmpdir:
        # Generate a geometric hemisphere point cloud with normals
        n_points = 500
        theta = np.random.uniform(0, 2 * np.pi, n_points)
        phi = np.random.uniform(0, np.pi / 2, n_points)
        r = 1.0
        x = r * np.sin(phi) * np.cos(theta)
        y = r * np.sin(phi) * np.sin(theta)
        z = r * np.cos(phi)

        # Normals point outward
        nx, ny, nz = x / r, y / r, z / r

        # Write test PLY
        test_ply = os.path.join(tmpdir, "test_dense.ply")
        with open(test_ply, "w") as f:
            f.write(f"ply\nformat ascii 1.0\nelement vertex {n_points}\n")
            f.write("property float x\nproperty float y\nproperty float z\n")
            f.write("property float nx\nproperty float ny\nproperty float nz\n")
            f.write("end_header\n")
            for i in range(n_points):
                f.write(f"{x[i]:.4f} {y[i]:.4f} {z[i]:.4f} {nx[i]:.4f} {ny[i]:.4f} {nz[i]:.4f}\n")

        output_glb = os.path.join(tmpdir, "test_mesh.glb")
        mesh_service = Open3DMeshService()
        result = mesh_service.filter_and_reconstruct_mesh(
            dense_ply_path=test_ply,
            output_glb_path=output_glb,
            sor_nb_neighbors=10,
            sor_std_ratio=2.0,
            poisson_depth=6,
            density_trim_quantile=0.05
        )

        assert result.success is True, f"Mesh generation failed: {result.error_message}"
        assert result.raw_points_count == n_points
        assert result.filtered_points_count > 0
        assert result.mesh_vertex_count > 0
        assert result.mesh_face_count > 0
        assert os.path.exists(output_glb)
        assert os.path.getsize(output_glb) > 100

        # Validate GLB header magic ('glTF' = 0x46546C67)
        with open(output_glb, "rb") as gf:
            magic = gf.read(4)
            assert magic == b"glTF", "Output file is not a valid binary glTF 2.0"


def test_stage3_dense_mvs_on_real_multiview_photos():
    """
    End-to-End Stage 3 Verification:
    Executes genuine Structure-from-Motion (PyCOLMAP), CUDA Dense MVS (COLMAP CLI on RTX 4060),
    and Open3D surface reconstruction on 11 real physical camera photographs.
    """
    cache_dir = os.path.join("backend", "uploads", "test_benchmarks", "sceaux_castle")
    real_images = ensure_real_multiview_photos(cache_dir)
    assert len(real_images) == 11, f"Expected 11 real photographs, got {len(real_images)}"

    with tempfile.TemporaryDirectory() as tmpdir:
        output_dir = os.path.join(tmpdir, "reconstruction_test")
        result = _run_sync_pipeline(
            reconstruction_id_str="TEST-STAGE3-REAL",
            image_paths=real_images,
            output_dir=output_dir,
            max_image_size=1200,  # Efficient test resolution
            cache_size_gb=8
        )

        # 1. Pipeline Execution Success
        assert result["success"] is True, f"Stage 3 pipeline failed at {result.get('failed_stage')}: {result.get('error_message')}"

        # 2. Stage 2 Sparse SfM Checks
        sfm_res = result["sfm_result"]
        assert sfm_res.aligned_images_count >= 8, f"Expected >= 8 aligned images, got {sfm_res.aligned_images_count}"
        assert sfm_res.sparse_points_count > 500, f"Expected > 500 sparse points, got {sfm_res.sparse_points_count}"
        assert sfm_res.reprojection_error_px is not None
        assert 0.0 < sfm_res.reprojection_error_px < 2.0

        # 3. Stage 3 Genuine Dense MVS Checks
        dense_res = result["dense_result"]
        assert dense_res.success is True
        assert dense_res.dense_points_count > sfm_res.sparse_points_count, (
            f"Dense count ({dense_res.dense_points_count}) must be significantly larger than sparse count ({sfm_res.sparse_points_count})"
        )
        assert dense_res.dense_ply_path is not None
        assert os.path.exists(dense_res.dense_ply_path)
        assert os.path.getsize(dense_res.dense_ply_path) > 10000

        # 4. Stage 3 Surface Mesh Checks
        mesh_res = result["mesh_result"]
        assert mesh_res.success is True
        assert mesh_res.mesh_vertex_count > 0
        assert mesh_res.mesh_face_count > 0
        assert mesh_res.mesh_glb_path is not None
        assert os.path.exists(mesh_res.mesh_glb_path)
        assert os.path.getsize(mesh_res.mesh_glb_path) > 1000

        # Verify GLB binary header
        with open(mesh_res.mesh_glb_path, "rb") as f:
            assert f.read(4) == b"glTF"

        # 5. Scientific Guards Validation
        quality_report = result["quality_report"]
        assert quality_report["scale_status"] == "UNSCALED"
        assert "strictly withheld" in quality_report["scientific_disclaimer"].lower()

        # Check quality report file exists on disk
        report_file = os.path.join(output_dir, "quality_report.json")
        assert os.path.exists(report_file)


def test_stage3_dense_mvs_failure_handling():
    """Verify that if input images cannot be reconstructed, the pipeline fails cleanly without faking points."""
    with tempfile.TemporaryDirectory() as tmpdir:
        # Create unalignable blank images (valid image headers, but featureless)
        img1 = os.path.join(tmpdir, "img1.png")
        img2 = os.path.join(tmpdir, "img2.png")
        Image.new("RGB", (200, 200), (0, 0, 0)).save(img1)
        Image.new("RGB", (200, 200), (255, 255, 255)).save(img2)

        output_dir = os.path.join(tmpdir, "reconstruction_fail")
        result = _run_sync_pipeline(
            reconstruction_id_str="TEST-FAIL-01",
            image_paths=[img1, img2],
            output_dir=output_dir
        )

        assert result["success"] is False
        assert result["failed_stage"] in ["SPARSE_SFM", "DENSE_MVS"]
        assert result["error_message"] is not None
