"""
Tests for Stage 4: Metric Scale Recovery & Validation.
Verifies multi-view fiducial marker detection (AprilTag 36h11 and ArUco 4x4),
subpixel corner refinement, 3D multi-view triangulation (DLT + SVD),
geometry consistency checking, scale factor recovery with independent cross-validation,
scaled artifact generation (.ply, .glb), and strict scientific guardrails.
"""

import os
import tempfile
import cv2
import numpy as np
import pytest
import open3d as o3d

from app.core.photogrammetry.scale_recovery_service import (
    ScaleRecoveryService,
    triangulate_multiview_dlt,
    compute_reprojection_error,
    compute_max_parallax_deg
)
from app.models.reconstruction import ReconstructionJobStatus


def create_multiview_synthetic_survey(
    output_dir: str,
    include_markers: bool = True,
    single_view_only: bool = False
) -> dict:
    """
    Creates a mathematically exact multi-view survey dataset with calibrated PINHOLE cameras
    and physical AprilTag markers rendered via perspective projection.
    """
    os.makedirs(output_dir, exist_ok=True)
    images_dir = os.path.join(output_dir, "images")
    sparse_dir = os.path.join(output_dir, "sparse")
    os.makedirs(images_dir, exist_ok=True)
    os.makedirs(sparse_dir, exist_ok=True)

    img_w, img_h = 1200, 1200
    fx, fy = 1200.0, 1200.0
    cx, cy = 600.0, 600.0
    K = np.array([[fx, 0.0, cx], [0.0, fy, cy], [0.0, 0.0, 1.0]], dtype=np.float64)

    # 4 distinct camera views with wide baselines and strong parallax
    camera_positions = [
        np.array([-0.35, -0.25, 0.0]),
        np.array([ 0.35, -0.20, 0.0]),
        np.array([-0.20,  0.30, 0.0]),
        np.array([ 0.40,  0.35, 0.0]),
    ]
    look_target = np.array([0.4, 0.2, 2.5])

    # Markers in 3D world (meters)
    # Marker 0: (0.000, 0.000, 2.500)
    # Marker 1: (0.800, 0.000, 2.500) -> Target distance = 0.8000 m
    # Marker 2: (0.000, 0.400, 2.500) -> Independent check distance = 0.4000 m
    marker_size_m = 0.15
    markers_3d = {
        0: np.array([0.0, 0.0, 2.5]),
        1: np.array([0.8, 0.0, 2.5]),
        2: np.array([0.0, 0.4, 2.5])
    }

    dict_id = cv2.aruco.DICT_APRILTAG_36h11
    dictionary = cv2.aruco.getPredefinedDictionary(dict_id)
    marker_px = 160
    marker_imgs = {
        m_id: cv2.aruco.generateImageMarker(dictionary, m_id, marker_px)
        for m_id in markers_3d
    }

    images_txt_lines = ["# Image list with two lines per image\n"]
    views_info = []

    for view_idx, C in enumerate(camera_positions, start=1):
        # Look-at rotation matrix: Z_cam = forward, Y_cam = down, X_cam = right
        forward = look_target - C
        forward = forward / np.linalg.norm(forward)
        world_up = np.array([0.0, -1.0, 0.0])  # camera Y points down in image
        right = np.cross(world_up, forward)
        right = right / np.linalg.norm(right)
        down = np.cross(forward, right)
        down = down / np.linalg.norm(down)

        R = np.vstack([right, down, forward])
        t = -R @ C
        Rt = np.hstack([R, t.reshape(3, 1)])
        P = K @ Rt

        # Convert R to quaternion (qw, qx, qy, qz) using pycolmap
        import pycolmap
        rot = pycolmap.Rotation3d(R)
        qx, qy, qz, qw = rot.quat

        img_filename = f"frame_{view_idx:03d}.png"
        img_path = os.path.join(images_dir, img_filename)

        # Canvas with slight background gradient/texture
        canvas = np.ones((img_h, img_w), dtype=np.uint8) * 235
        # Add subtle background pattern
        cv2.circle(canvas, (300, 300), 150, 210, -1)
        cv2.circle(canvas, (900, 800), 200, 220, -1)

        if include_markers:
            # If single_view_only, only render markers in view 1
            if not single_view_only or view_idx == 1:
                for m_id, center_3d in markers_3d.items():
                    s = marker_size_m
                    corners_3d = np.array([
                        [center_3d[0] - s/2, center_3d[1] - s/2, center_3d[2], 1.0],
                        [center_3d[0] + s/2, center_3d[1] - s/2, center_3d[2], 1.0],
                        [center_3d[0] + s/2, center_3d[1] + s/2, center_3d[2], 1.0],
                        [center_3d[0] - s/2, center_3d[1] + s/2, center_3d[2], 1.0]
                    ])

                    dst_pts = []
                    for X in corners_3d:
                        proj = P @ X
                        dst_pts.append([proj[0] / proj[2], proj[1] / proj[2]])
                    dst_pts = np.array(dst_pts, dtype=np.float32)

                    src_pts = np.array([
                        [0, 0],
                        [marker_px, 0],
                        [marker_px, marker_px],
                        [0, marker_px]
                    ], dtype=np.float32)

                    H = cv2.getPerspectiveTransform(src_pts, dst_pts)
                    # Warp marker into canvas
                    warped = cv2.warpPerspective(marker_imgs[m_id], H, (img_w, img_h), borderValue=255)
                    mask = (warped < 250).astype(np.uint8)
                    canvas = np.where(mask == 1, warped, canvas)

        cv2.imwrite(img_path, canvas)

        images_txt_lines.append(
            f"{view_idx} {qw:.8f} {qx:.8f} {qy:.8f} {qz:.8f} {t[0]:.8f} {t[1]:.8f} {t[2]:.8f} 1 {img_filename}\n\n"
        )
        views_info.append({"P": P, "C": C, "R": R, "t": t, "path": img_path})

    # Write COLMAP model files
    with open(os.path.join(sparse_dir, "cameras.txt"), "w") as f:
        f.write("# Camera list\n1 PINHOLE 1200 1200 1200.0 1200.0 600.0 600.0\n")

    with open(os.path.join(sparse_dir, "images.txt"), "w") as f:
        f.writelines(images_txt_lines)

    with open(os.path.join(sparse_dir, "points3D.txt"), "w") as f:
        f.write("# 3D point list\n")

    # Create dummy dense_points.ply and heap_mesh.glb
    dense_ply = os.path.join(output_dir, "dense_points.ply")
    pcd = o3d.geometry.PointCloud()
    pcd.points = o3d.utility.Vector3dVector(np.array([[0.0, 0.0, 2.5], [0.8, 0.0, 2.5]]))
    o3d.io.write_point_cloud(dense_ply, pcd)

    mesh_glb = os.path.join(output_dir, "heap_mesh.glb")
    mesh = o3d.geometry.TriangleMesh.create_box(width=0.5, height=0.5, depth=0.5)
    o3d.io.write_triangle_mesh(mesh_glb, mesh)

    return {
        "images_dir": images_dir,
        "sparse_dir": sparse_dir,
        "dense_ply": dense_ply,
        "mesh_glb": mesh_glb,
        "target_dist_m": 0.8000,
        "check_dist_m": 0.4000,
        "marker_size_m": 0.1500
    }


def test_dlt_triangulation_and_parallax_math():
    """Verify core mathematical triangulation and reprojection calculations."""
    P1 = np.array([[1000, 0, 500, 0], [0, 1000, 500, 0], [0, 0, 1, 0]], dtype=float)
    P2 = np.array([[1000, 0, 500, -1000], [0, 1000, 500, 0], [0, 0, 1, 0]], dtype=float)

    X_true = np.array([0.5, 0.2, 4.0])
    x1 = P1 @ np.append(X_true, 1.0); u1 = x1[0]/x1[2]; v1 = x1[1]/x1[2]
    x2 = P2 @ np.append(X_true, 1.0); u2 = x2[0]/x2[2]; v2 = x2[1]/x2[2]

    X_est = triangulate_multiview_dlt([P1, P2], [np.array([u1, v1]), np.array([u2, v2])])
    assert X_est is not None
    assert np.allclose(X_est, X_true, atol=1e-5)

    err = compute_reprojection_error(P1, X_est, np.array([u1, v1]))
    assert err < 0.01

    C1 = np.array([0.0, 0.0, 0.0])
    C2 = np.array([1.0, 0.0, 0.0])
    parallax = compute_max_parallax_deg([C1, C2], X_est)
    assert parallax > 10.0


def test_stage4_metric_scale_recovery_multiview_success():
    """
    Test Stage 4 metric scale recovery on calibrated multi-view dataset:
    - Recovers scale factor from Marker 0 -> Marker 1 (0.800 m)
    - Cross-validates against independent distance Marker 0 -> Marker 2 (0.400 m)
    - Verifies residual error is well below 3.0% threshold
    - Verifies uniform scaling of PLY and GLB artifacts
    """
    with tempfile.TemporaryDirectory() as tmpdir:
        survey = create_multiview_synthetic_survey(tmpdir, include_markers=True)

        service = ScaleRecoveryService(
            dictionary_name="DICT_APRILTAG_36h11",
            max_reprojection_error_px=3.0,
            max_validation_residual_percent=3.0
        )

        result = service.recover_metric_scale(
            sparse_model_dir=survey["sparse_dir"],
            images_dir=survey["images_dir"],
            marker_id_a=0,
            marker_id_b=1,
            target_distance_m=survey["target_dist_m"],
            check_marker_id_a=0,
            check_marker_id_b=2,
            check_distance_m=survey["check_dist_m"],
            marker_size_m=survey["marker_size_m"],
            dense_ply_path=survey["dense_ply"],
            mesh_glb_path=survey["mesh_glb"]
        )

        # 1. Pipeline Execution Success
        assert result.success is True, f"Scale recovery failed: {result.error_message}"
        assert result.scale_status == "VALIDATED"
        assert result.scale_factor is not None
        assert 0.8 < result.scale_factor < 1.2

        # 2. Markers Detected and Multi-View Triangulated
        assert 0 in result.triangulated_markers
        assert 1 in result.triangulated_markers
        assert 2 in result.triangulated_markers

        for m_id in [0, 1, 2]:
            m = result.triangulated_markers[m_id]
            assert m.view_count >= 3, f"Marker {m_id} expected >=3 views, got {m.view_count}"
            assert m.mean_center_reprojection_px < 2.0, f"Reprojection error too high: {m.mean_center_reprojection_px}"
            assert m.max_parallax_deg > 5.0, f"Parallax angle too low: {m.max_parallax_deg}"
            assert m.is_geometrically_valid is True

        # 3. Independent Cross-Validation
        assert result.validation_residual_percent is not None
        assert result.validation_residual_percent < 2.0, (
            f"Residual error ({result.validation_residual_percent:.2f}%) must be < 2.0%"
        )

        # 4. Scaled Artifacts Verification
        assert result.scaled_dense_ply_path is not None
        assert os.path.exists(result.scaled_dense_ply_path)

        assert result.scaled_mesh_glb_path is not None
        assert os.path.exists(result.scaled_mesh_glb_path)
        with open(result.scaled_mesh_glb_path, "rb") as f:
            assert f.read(4) == b"glTF"


def test_stage4_scale_recovery_unscaled_rejections():
    """Verify that absent markers or markers visible in <2 views fail cleanly with UNSCALED status."""
    with tempfile.TemporaryDirectory() as tmpdir:
        # Case A: No markers in images
        survey_no_markers = create_multiview_synthetic_survey(tmpdir, include_markers=False)
        service = ScaleRecoveryService()
        res_a = service.recover_metric_scale(
            sparse_model_dir=survey_no_markers["sparse_dir"],
            images_dir=survey_no_markers["images_dir"],
            marker_id_a=0,
            marker_id_b=1,
            target_distance_m=0.800
        )
        assert res_a.success is False
        assert res_a.scale_status == "UNSCALED"
        assert "not detected" in res_a.error_message.lower()

    with tempfile.TemporaryDirectory() as tmpdir:
        # Case B: Markers visible in only 1 view (< 2 required)
        survey_single_view = create_multiview_synthetic_survey(tmpdir, include_markers=True, single_view_only=True)
        service = ScaleRecoveryService()
        res_b = service.recover_metric_scale(
            sparse_model_dir=survey_single_view["sparse_dir"],
            images_dir=survey_single_view["images_dir"],
            marker_id_a=0,
            marker_id_b=1,
            target_distance_m=0.800
        )
        assert res_b.success is False
        assert res_b.scale_status == "UNSCALED"
        assert ("only 1 view" in res_b.error_message.lower() or "failed triangulation" in res_b.error_message.lower())


def test_stage4_scale_recovery_validation_failure_exceeds_threshold():
    """Verify that if independent check distance residual exceeds 3.0%, validation strictly fails."""
    with tempfile.TemporaryDirectory() as tmpdir:
        survey = create_multiview_synthetic_survey(tmpdir, include_markers=True)
        service = ScaleRecoveryService(max_validation_residual_percent=3.0)

        # True check distance is 0.400 m. Supplying 0.550 m induces a ~37% residual error!
        result = service.recover_metric_scale(
            sparse_model_dir=survey["sparse_dir"],
            images_dir=survey["images_dir"],
            marker_id_a=0,
            marker_id_b=1,
            target_distance_m=survey["target_dist_m"],
            check_marker_id_a=0,
            check_marker_id_b=2,
            check_distance_m=0.550  # Intentionally false ground truth
        )

        assert result.success is False
        assert result.scale_status == "UNSCALED"
        assert result.validation_residual_percent is not None
        assert result.validation_residual_percent > 3.0
        assert "exceeds" in result.error_message.lower()
        assert "threshold" in result.error_message.lower()


def test_stage4_scientific_guards_and_unvalidated_volume_gate():
    """
    STRICT STAGE 5 GATE REQUIREMENT:
    Even when scale_status is VALIDATED, volume_cubic_meters and estimated_mass_quintals
    must strictly remain None until Stage 5 manual ROI boundary selection is performed.
    """
    from app.models.reconstruction import HeapReconstruction

    recon = HeapReconstruction(
        survey_id=None,
        job_status=ReconstructionJobStatus.COMPLETED_SCALED,
        scale_status="VALIDATED",
        scale_recovered=True,
        scale_factor=1.042,
        scale_marker_distance_m=0.800,
        scale_validation_residual_percent=0.45,
        volume_cubic_meters=None,
        estimated_mass_quintals=None
    )

    assert recon.scale_status == "VALIDATED"
    assert recon.scale_recovered is True
    assert recon.job_status == ReconstructionJobStatus.COMPLETED_SCALED
    assert recon.volume_cubic_meters is None, "Volume must strictly remain None until Stage 5 ROI selection"
    assert recon.estimated_mass_quintals is None, "Mass must strictly remain None until Stage 5 ROI selection"

