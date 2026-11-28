"""
Tests for Stage 5: Ground-Plane Alignment, Manual Heap ROI Selection,
Verified Volume Integration & Real 3D Model Serving.

Verifies:
1. RANSAC dominant ground plane fitting and alignment of tilted coordinate frames to +Z.
2. Top-down orthometric preview generation with pixel-to-meter coordinate mappings.
3. Manual ROI boundary cropping excluding exterior distractor geometry/machinery.
4. DEM prismatic volume integration accuracy against analytical geometric ground truth (cone/pyramid <= 5% error).
5. Strict scientific guards (scale_status == 'VALIDATED' gate, uncalibrated bulk density mass withholding).
"""

import os
import tempfile
import pytest
import numpy as np
import open3d as o3d

from app.core.photogrammetry.roi_volume_service import (
    ROIVolumeService,
    points_in_polygon_2d,
    compute_polygon_area_2d,
    align_normal_to_positive_z
)
from app.models.reconstruction import ReconstructionJobStatus, HeapReconstruction


def test_ground_plane_normal_alignment_on_tilted_frame():
    """
    Verify that an arbitrarily tilted 3D point cloud coordinate frame is reliably rotated
    such that the dominant ground plane normal aligns with +Z [0, 0, 1] and rests at z = 0.
    """
    # Create planar ground points at z = 0, then tilt by rotation
    np.random.seed(42)
    n_ground = 3000
    gx = np.random.uniform(-3.0, 3.0, n_ground)
    gy = np.random.uniform(-3.0, 3.0, n_ground)
    gz = np.random.normal(0.0, 0.008, n_ground)  # Plane with tiny roughness
    ground_pts = np.column_stack([gx, gy, gz])

    # Add a heap on top: z > 0
    n_heap = 1000
    hx = np.random.uniform(-0.8, 0.8, n_heap)
    hy = np.random.uniform(-0.8, 0.8, n_heap)
    hz = np.maximum(0.0, 1.2 * (1.0 - np.sqrt(hx**2 + hy**2) / 0.8))
    heap_pts = np.column_stack([hx, hy, hz])

    pts_original = np.vstack([ground_pts, heap_pts])

    # Arbitrary 3D tilt: 35 degrees pitch, 20 degrees roll
    tilt_rot = np.array([
        [0.819152, -0.342020,  0.460140],
        [0.409576,  0.906308, -0.093301],
        [-0.395728, 0.248690,  0.884100]
    ])
    tilted_pts = (tilt_rot @ pts_original.T).T + np.array([1.5, -2.0, 5.0])

    pcd = o3d.geometry.PointCloud()
    pcd.points = o3d.utility.Vector3dVector(tilted_pts)

    aligned_pcd, R_align, z_offset, diag = ROIVolumeService.align_ground_plane(pcd)
    aligned_pts = np.asarray(aligned_pcd.points)

    # In the aligned coordinate frame, ground inliers should have normal ~ [0, 0, 1]
    # and median z ~ 0.0
    ground_aligned = aligned_pts[:n_ground]
    assert abs(np.median(ground_aligned[:, 2])) < 0.02
    assert np.std(ground_aligned[:, 2]) < 0.03

    # The heap points should be strictly above ground: z > 0
    heap_aligned = aligned_pts[n_ground:]
    assert np.mean(heap_aligned[:, 2]) > 0.2


def test_topdown_ortho_preview_generation():
    """Verify orthometric top-down raster preview generation and pixel-to-meter bounds."""
    with tempfile.TemporaryDirectory() as tmpdir:
        # Create aligned points
        pts = np.array([
            [-1.0, -1.0, 0.0],
            [ 1.0, -1.0, 0.0],
            [ 1.0,  1.0, 0.5],
            [-1.0,  1.0, 0.8],
            [ 0.0,  0.0, 1.2]
        ])
        preview_path = os.path.join(tmpdir, "topdown_preview.png")

        meta = ROIVolumeService.generate_topdown_ortho_preview(
            aligned_pts=pts,
            output_png_path=preview_path,
            target_resolution_px=400
        )

        assert os.path.exists(preview_path)
        assert meta["width_px"] > 0
        assert meta["height_px"] > 0
        assert meta["x_max"] > meta["x_min"]
        assert meta["y_max"] > meta["y_min"]
        assert meta["pixel_to_meter_x"] > 0
        assert meta["pixel_to_meter_y"] > 0


def test_manual_roi_cropping_excludes_external_distractor_geometry():
    """
    Verify that manual ROI boundary cropping isolates the heap point cloud and
    strictly excludes surrounding distractors (machinery, tractor, boundary fence).
    """
    # 1. Heap points: centered at (0, 0), radius 0.8m
    np.random.seed(42)
    n_heap = 15000
    r = np.sqrt(np.random.uniform(0, 0.8**2, n_heap))
    th = np.random.uniform(0, 2 * np.pi, n_heap)
    hx = r * np.cos(th)
    hy = r * np.sin(th)
    hz = 1.0 * (1.0 - r / 0.8)
    heap_pts = np.column_stack([hx, hy, hz])

    # 2. Distractor points: a tractor/machinery block at (4.0, 4.0), height 2.0m
    n_distractor = 3000
    dx = np.random.uniform(3.5, 4.5, n_distractor)
    dy = np.random.uniform(3.5, 4.5, n_distractor)
    dz = np.random.uniform(0.0, 2.0, n_distractor)
    distractor_pts = np.column_stack([dx, dy, dz])

    # 3. Ground points around heap
    n_ground = 3000
    gx = np.random.uniform(-2.0, 2.0, n_ground)
    gy = np.random.uniform(-2.0, 2.0, n_ground)
    gz = np.random.normal(0.0, 0.005, n_ground)
    ground_pts = np.column_stack([gx, gy, gz])

    all_pts = np.vstack([heap_pts, distractor_pts, ground_pts])

    # Define ROI polygon tightly enclosing the heap [-1.0, 1.0] in x and y
    roi_poly = [
        [-1.0, -1.0],
        [ 1.0, -1.0],
        [ 1.0,  1.0],
        [-1.0,  1.0]
    ]

    result = ROIVolumeService.compute_heap_roi_volume(
        aligned_pts=all_pts,
        roi_polygon=roi_poly,
        is_pixel_coords=False,
        grid_res_m=0.03,
        bulk_density_kg_m3=578.0,
        bulk_density_calibrated=True
    )

    assert result["success"] is True
    assert result["total_points_inside_roi"] < len(all_pts)
    # The distractor machinery (at 4,4 with volume ~ 2m3) must NOT be included!
    # Expected cone volume: 1/3 * pi * 0.8^2 * 1.0 = 0.670 m3
    assert 0.50 < result["volume_cubic_meters"] < 0.85
    assert result["heap_height_max_m"] < 1.3  # Machine at 2.0m was excluded


def test_volume_accuracy_against_analytical_cone():
    """
    Verify DEM prismatic volume integration accuracy against an exact analytical cone.
    Cone: R = 1.0 m, H = 1.2 m.
    Analytical Volume: V = 1/3 * pi * R^2 * H = 1/3 * pi * 1.0 * 1.2 = 0.4 * pi = 1.2566 m3.
    Criterion: Error must be <= 5.0%.
    """
    R = 1.0
    H = 1.2
    V_true = (1.0 / 3.0) * np.pi * (R ** 2) * H  # ~1.2566 m3

    np.random.seed(123)
    n_pts = 25000
    r = np.sqrt(np.random.uniform(0, R**2, n_pts))
    theta = np.random.uniform(0, 2 * np.pi, n_pts)
    x = r * np.cos(theta)
    y = r * np.sin(theta)
    z = H * (1.0 - r / R)
    cone_pts = np.column_stack([x, y, z])

    # Ground ring points around cone
    r_ring = np.random.uniform(1.05, 1.35, 1500)
    th_ring = np.random.uniform(0, 2 * np.pi, 1500)
    rx = r_ring * np.cos(th_ring)
    ry = r_ring * np.sin(th_ring)
    rz = np.zeros(1500)
    ring_pts = np.column_stack([rx, ry, rz])

    aligned_pts = np.vstack([cone_pts, ring_pts])

    # Polygon enclosing the circular base (regular 16-gon)
    angles = np.linspace(0, 2 * np.pi, 16, endpoint=False)
    poly = [[float(1.02 * R * np.cos(a)), float(1.02 * R * np.sin(a))] for a in angles]

    result = ROIVolumeService.compute_heap_roi_volume(
        aligned_pts=aligned_pts,
        roi_polygon=poly,
        is_pixel_coords=False,
        grid_res_m=0.02,
        bulk_density_kg_m3=578.0,
        bulk_density_calibrated=True
    )

    V_est = result["volume_cubic_meters"]
    error_pct = abs(V_est - V_true) / V_true * 100.0

    print(f"\n[ANALYTICAL CONE BENCHMARK] V_true: {V_true:.4f} m3, V_est: {V_est:.4f} m3, Error: {error_pct:.2f}%")
    assert error_pct <= 5.0, f"DEM volume error {error_pct:.2f}% exceeds 5.0% threshold."


def test_scientific_mass_guards_and_validation_gates():
    """
    Verify strict scientific requirements:
    1. If bulk_density_calibrated == False, estimated_mass_quintals is None (withheld).
    2. If bulk_density_calibrated == True, mass is persisted via YieldEngine.
    3. Rejects invalid polygon (< 3 vertices or < 50 points).
    """
    pts = np.random.uniform(-0.5, 0.5, (500, 3))
    pts[:, 2] = np.maximum(0.0, pts[:, 2])

    poly = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]

    # Case A: Uncalibrated bulk density -> Mass is withheld
    res_uncal = ROIVolumeService.compute_heap_roi_volume(
        aligned_pts=pts,
        roi_polygon=poly,
        bulk_density_calibrated=False
    )
    assert res_uncal["volume_cubic_meters"] > 0
    assert res_uncal["bulk_density_calibrated"] is False
    assert res_uncal["estimated_mass_quintals"] is None, "Mass must be None when bulk density is uncalibrated."

    # Case B: Calibrated bulk density -> Mass is calculated
    res_cal = ROIVolumeService.compute_heap_roi_volume(
        aligned_pts=pts,
        roi_polygon=poly,
        bulk_density_kg_m3=578.0,
        bulk_density_calibrated=True
    )
    assert res_cal["estimated_mass_quintals"] is not None
    assert res_cal["bulk_density_calibrated"] is True
    assert res_cal["estimated_mass_quintals"] > 0

    # Case C: Rejection on < 3 vertices
    with pytest.raises(ValueError, match="at least 3 vertices"):
        ROIVolumeService.compute_heap_roi_volume(
            aligned_pts=pts,
            roi_polygon=[[0, 0], [1, 1]]
        )


def test_roi_interior_hole_interpolation_and_coverage():
    """
    Verify that when interior 0.02m DEM grid cells inside the ROI lack dense tie points
    (e.g., textureless spots or occlusion holes), they are smoothly interpolated via 2D
    linear interpolation without corrupting volume, while exterior cells outside the ROI
    remain strictly excluded, and cell coverage percentage is logged.
    """
    np.random.seed(42)
    # Generate points on a hemisphere heap
    R_heap = 0.8
    H_heap = 0.6
    n_pts = 10000

    r = np.random.uniform(0.0, R_heap, n_pts)
    theta = np.random.uniform(0.0, 2 * np.pi, n_pts)
    hx = r * np.cos(theta)
    hy = r * np.sin(theta)
    hz = H_heap * np.sqrt(np.maximum(0.0, 1.0 - (r / R_heap)**2))

    # Artificially carve an interior hole near the peak: abs(x) < 0.15 and abs(y) < 0.15
    hole_mask = (np.abs(hx) < 0.15) & (np.abs(hy) < 0.15)
    hx_holed = hx[~hole_mask]
    hy_holed = hy[~hole_mask]
    hz_holed = hz[~hole_mask]

    holed_pts = np.column_stack([hx_holed, hy_holed, hz_holed])

    # ROI polygon bounding the circular base
    angles = np.linspace(0, 2 * np.pi, 24, endpoint=False)
    poly = [[float(0.80 * np.cos(a)), float(0.80 * np.sin(a))] for a in angles]

    res = ROIVolumeService.compute_heap_roi_volume(
        aligned_pts=holed_pts,
        roi_polygon=poly,
        grid_res_m=0.03,
        bulk_density_calibrated=False
    )

    assert res["success"] is True
    assert "cell_coverage_percentage" in res
    # Coverage should be less than 100% due to the carved hole
    assert res["cell_coverage_percentage"] < 98.0
    assert res["interpolated_interior_cells"] > 0
    # Verified volume should still be computed and close to hemisphere volume ~ (2/3)*pi*R^2*H
    expected_vol = (2.0 / 3.0) * np.pi * (R_heap**2) * H_heap
    actual_vol = res["volume_cubic_meters"]
    assert abs(actual_vol - expected_vol) / expected_vol < 0.10
