"""
AgriSentinel - Ground-Plane Alignment, Manual Heap ROI Selection & DEM Volume Service
Stage 5 Implementation: Authoritative photogrammetric volume calculation from
ground-aligned scaled 3D point clouds.

Engineering & Scientific Principles:
1. Dominant Ground-Plane Alignment: Uses RANSAC plane segmentation to fit the ground,
   verifies the upward normal (+Z), and aligns point cloud & mesh coordinate space.
2. Orthometric Top-Down Preview: Renders a metric-mapped orthographic preview image (topdown_preview.png)
   persisting exact pixel-to-meter coordinate bounds (x_min, x_max, y_min, y_max, W, H).
3. Manual Heap ROI Boundary: Maps user-drawn polygon vertices from preview space to 3D metric space,
   filtering out surrounding terrain and machinery.
4. Local Ground-Ring Base Plane: Fits a local base plane exclusively on undisturbed ground points
   in a narrow ring immediately outside the ROI polygon, preventing heap mass from tilting the datum.
5. DEM Prismatic Volume Integration: Discretizes the isolated heap above the fitted base plane
   via fine regular 2.5D elevation grid cells (V = sum delta_h * dx * dy).
6. Scientific Mass Guard: Mass (quintals) is only validated when bulk density is experimentally calibrated.
   Otherwise volume is persisted with bulk_density_calibrated = False.
"""

from __future__ import annotations

import os
import json
import logging
import math
import time
from typing import Dict, List, Optional, Tuple, Any

import cv2
import numpy as np
import open3d as o3d
from scipy.interpolate import griddata

from app.services.yield_engine import YieldEngine, DensityProvenance

logger = logging.getLogger("agrisentinel.photogrammetry.roi_volume")


def points_in_polygon_2d(points_xy: np.ndarray, polygon_xy: np.ndarray) -> np.ndarray:
    """
    Fast vectorized 2D point-in-polygon test (ray casting algorithm).
    Returns boolean array of shape (N,) indicating whether each point is inside the polygon.
    """
    x, y = points_xy[:, 0], points_xy[:, 1]
    n = len(polygon_xy)
    inside = np.zeros(len(points_xy), dtype=bool)
    p1x, p1y = polygon_xy[0]

    for i in range(1, n + 1):
        p2x, p2y = polygon_xy[i % n]
        idx = (y > min(p1y, p2y)) & (y <= max(p1y, p2y)) & (x <= max(p1x, p2x))
        if np.any(idx):
            if p1y != p2y:
                xinters = (y[idx] - p1y) * (p2x - p1x) / (p2y - p1y) + p1x
                inside[idx] ^= (x[idx] <= xinters)
        p1x, p1y = p2x, p2y

    return inside


def compute_polygon_area_2d(polygon_xy: np.ndarray) -> float:
    """Computes planar area of a 2D polygon using the Shoelace formula (Green's theorem)."""
    x = polygon_xy[:, 0]
    y = polygon_xy[:, 1]
    return float(0.5 * abs(np.dot(x, np.roll(y, 1)) - np.dot(y, np.roll(x, 1))))


def align_normal_to_positive_z(normal: np.ndarray) -> np.ndarray:
    """
    Computes 3x3 rigid rotation matrix R that rotates a normal vector n to +Z = [0, 0, 1].
    Uses Rodrigues rotation formula with numerical stability guards.
    """
    n = normal / np.linalg.norm(normal)
    z = np.array([0.0, 0.0, 1.0], dtype=np.float64)
    v = np.cross(n, z)
    s = np.linalg.norm(v)
    c = float(np.dot(n, z))

    if s < 1e-8:
        if c > 0.0:
            return np.eye(3, dtype=np.float64)
        else:
            # 180 degree flip around X
            return np.array([[1.0, 0.0, 0.0], [0.0, -1.0, 0.0], [0.0, 0.0, -1.0]], dtype=np.float64)

    vx = np.array([
        [0.0, -v[2], v[1]],
        [v[2], 0.0, -v[0]],
        [-v[1], v[0], 0.0]
    ], dtype=np.float64)

    R = np.eye(3, dtype=np.float64) + vx + (vx @ vx) * ((1.0 - c) / (s ** 2))
    return R


class ROIVolumeService:
    """
    Service for dominant ground-plane alignment, top-down orthometric preview generation,
    and verified DEM volumetric integration.
    """

    @staticmethod
    def align_ground_plane(
        pcd: o3d.geometry.PointCloud,
        distance_threshold: float = 0.04,
        ransac_n: int = 3,
        num_iterations: int = 1500
    ) -> Tuple[o3d.geometry.PointCloud, np.ndarray, float, Dict[str, Any]]:
        """
        Fits dominant ground plane using RANSAC, computes alignment rotation to +Z,
        and translates ground plane to z = 0.
        """
        pts = np.asarray(pcd.points)
        if len(pts) < 100:
            raise ValueError(f"Insufficient points ({len(pts)}) for ground plane alignment.")

        # 1. RANSAC ground plane fitting
        plane_model, inliers = pcd.segment_plane(
            distance_threshold=distance_threshold,
            ransac_n=ransac_n,
            num_iterations=num_iterations
        )
        a, b, c, d = plane_model
        normal = np.array([a, b, c], dtype=np.float64)
        normal = normal / np.linalg.norm(normal)

        # 2. Ensure normal points toward upper hemisphere (+Z dominant)
        # In photogrammetry, most heap points sit on top of the ground plane
        inlier_pts = pts[inliers]
        mean_inlier = np.mean(inlier_pts, axis=0)
        outliers_pts = np.delete(pts, inliers, axis=0)
        
        # Check if majority of outlier points have positive signed distance from plane
        signed_dists = (outliers_pts - mean_inlier) @ normal
        if np.median(signed_dists) < 0:
            normal = -normal
            d = -d

        # 3. Rotation aligning normal to +Z
        R_align = align_normal_to_positive_z(normal)

        # Apply rotation to point cloud
        aligned_pts = (R_align @ pts.T).T

        # 4. Translation so ground plane inliers sit at z = 0
        aligned_inliers = aligned_pts[inliers]
        z_ground_median = float(np.median(aligned_inliers[:, 2]))
        aligned_pts[:, 2] -= z_ground_median

        # Build aligned Open3D PointCloud
        aligned_pcd = o3d.geometry.PointCloud()
        aligned_pcd.points = o3d.utility.Vector3dVector(aligned_pts)
        if pcd.has_colors():
            aligned_pcd.colors = pcd.colors
        if pcd.has_normals():
            aligned_normals = (R_align @ np.asarray(pcd.normals).T).T
            aligned_pcd.normals = o3d.utility.Vector3dVector(aligned_normals)

        diagnostics = {
            "plane_model_raw": [float(a), float(b), float(c), float(d)],
            "plane_normal": normal.tolist(),
            "inlier_count": len(inliers),
            "inlier_ratio": round(len(inliers) / len(pts), 4),
            "z_ground_offset": round(z_ground_median, 4),
            "rotation_matrix": R_align.tolist()
        }
        return aligned_pcd, R_align, z_ground_median, diagnostics

    @staticmethod
    def generate_topdown_ortho_preview(
        aligned_pts: np.ndarray,
        output_png_path: str,
        target_resolution_px: int = 800,
        colors: Optional[np.ndarray] = None
    ) -> Dict[str, Any]:
        """
        Renders a top-down orthographic raster preview (topdown_preview.png) from ground-aligned points.
        Automatically focuses on the heap feature, applies robust bounding box clipping to eliminate
        distant outlier noise, and produces a perfectly square 1:1 orthomosaic.
        Uses photorealistic RGB splatting when point colors are available, or hypsometric elevation coloring.
        Persists exact pixel-to-meter coordinate mappings.
        """
        x = aligned_pts[:, 0]
        y = aligned_pts[:, 1]
        z = aligned_pts[:, 2]

        # 1. Identify heap points above ground plane (Z > 0.12m and Z < 4.0m)
        heap_mask = (z > 0.12) & (z < 4.0)
        if np.sum(heap_mask) >= 100:
            hx_min, hx_max = float(np.percentile(x[heap_mask], 2.0)), float(np.percentile(x[heap_mask], 95.0))
            hy_min, hy_max = float(np.percentile(y[heap_mask], 2.0)), float(np.percentile(y[heap_mask], 95.0))
        else:
            hx_min, hx_max = float(np.percentile(x, 5.0)), float(np.percentile(x, 95.0))
            hy_min, hy_max = float(np.percentile(y, 5.0)), float(np.percentile(y, 95.0))

        # 2. Add generous buffer around the heap so user has surrounding ground to draw boundary
        buf = max(2.0, (hx_max - hx_min) * 0.25, (hy_max - hy_min) * 0.25)
        hx_min -= buf
        hx_max += buf
        hy_min -= buf
        hy_max += buf

        cx = (hx_min + hx_max) / 2.0
        cy = (hy_min + hy_max) / 2.0
        span = float(max(hx_max - hx_min, hy_max - hy_min))

        x_min = cx - span / 2.0
        x_max = cx + span / 2.0
        y_min = cy - span / 2.0
        y_max = cy + span / 2.0

        width_m = span
        height_m = span
        width_px = target_resolution_px
        height_px = target_resolution_px

        # 3. Filter points inside square bounding box
        in_bounds = (x >= x_min) & (x <= x_max) & (y >= y_min) & (y <= y_max)
        if np.sum(in_bounds) > 0:
            bx = x[in_bounds]
            by = y[in_bounds]
            bz = z[in_bounds]
            b_colors = colors[in_bounds] if colors is not None and len(colors) == len(aligned_pts) else None
        else:
            bx, by, bz, b_colors = x, y, z, None

        # Sort points by Z ascending so higher elevations render on top of lower ones
        sort_idx = np.argsort(bz)
        bx, by, bz = bx[sort_idx], by[sort_idx], bz[sort_idx]
        if b_colors is not None:
            b_colors = b_colors[sort_idx]

        px = np.clip(((bx - x_min) / span * (width_px - 1)).astype(int), 0, width_px - 1)
        py = np.clip(((y_max - by) / span * (height_px - 1)).astype(int), 0, height_px - 1)

        if b_colors is not None:
            # Photorealistic RGB Orthomosaic
            if b_colors.dtype != np.uint8:
                b_colors_uint8 = np.clip(b_colors * 255.0, 0, 255).astype(np.uint8)
            else:
                b_colors_uint8 = b_colors

            img_out = np.zeros((height_px, width_px, 3), dtype=np.uint8)
            img_out[:] = [18, 22, 20]  # Clean dark slate field background

            # Splat radius 2
            for i in range(len(bx)):
                c = [int(b_colors_uint8[i, 2]), int(b_colors_uint8[i, 1]), int(b_colors_uint8[i, 0])]
                cv2.circle(img_out, (px[i], py[i]), 2, c, -1)

            # Morphological close to bridge micro-gaps
            kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
            img_out = cv2.morphologyEx(img_out, cv2.MORPH_CLOSE, kernel)
        else:
            # Elevation colormap fallback
            elevation_grid = np.full((height_px, width_px), -999.0, dtype=np.float32)
            for i in range(len(bx)):
                if bz[i] > elevation_grid[py[i], px[i]]:
                    elevation_grid[py[i], px[i]] = bz[i]

            valid_mask = elevation_grid > -990.0
            z_vals = elevation_grid[valid_mask]
            z_min_val = float(np.percentile(z_vals, 2)) if len(z_vals) > 0 else 0.0
            z_max_val = float(np.percentile(z_vals, 98)) if len(z_vals) > 0 else 1.0
            z_span = max(1e-4, z_max_val - z_min_val)

            norm_img = np.zeros((height_px, width_px), dtype=np.uint8)
            norm_img[valid_mask] = np.clip(
                ((elevation_grid[valid_mask] - z_min_val) / z_span * 255.0), 0, 255
            ).astype(np.uint8)

            img_out = cv2.applyColorMap(norm_img, cv2.COLORMAP_VIRIDIS)
            img_out[~valid_mask] = [20, 24, 22]
            kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
            img_out = cv2.morphologyEx(img_out, cv2.MORPH_CLOSE, kernel)

        os.makedirs(os.path.dirname(os.path.abspath(output_png_path)), exist_ok=True)
        cv2.imwrite(output_png_path, img_out)

        return {
            "preview_path": output_png_path,
            "x_min": round(x_min, 4),
            "x_max": round(x_max, 4),
            "y_min": round(y_min, 4),
            "y_max": round(y_max, 4),
            "width_m": round(width_m, 4),
            "height_m": round(height_m, 4),
            "width_px": width_px,
            "height_px": height_px,
            "pixel_to_meter_x": round(width_m / width_px, 6),
            "pixel_to_meter_y": round(height_m / height_px, 6)
        }

    @classmethod
    def compute_heap_roi_volume(
        cls,
        aligned_pts: np.ndarray,
        roi_polygon: List[List[float]],
        preview_bounds: Optional[Dict[str, Any]] = None,
        is_pixel_coords: bool = False,
        grid_res_m: float = 0.02,
        bulk_density_kg_m3: float = 578.0,
        bulk_density_calibrated: bool = False
    ) -> Dict[str, Any]:
        """
        Calculates verified agricultural volume and mass strictly inside the manual ROI polygon
        above the fitted local ground ring base plane.
        """
        if len(roi_polygon) < 3:
            raise ValueError(f"ROI polygon must have at least 3 vertices. Found {len(roi_polygon)}.")

        poly_arr = np.array(roi_polygon, dtype=np.float64)

        # 1. Coordinate mapping: if points are supplied in pixel coordinates, convert to meters
        if is_pixel_coords and preview_bounds is not None:
            x_min = preview_bounds["x_min"]
            x_max = preview_bounds["x_max"]
            y_min = preview_bounds["y_min"]
            y_max = preview_bounds["y_max"]
            w_px = preview_bounds["width_px"]
            h_px = preview_bounds["height_px"]

            poly_m = np.zeros_like(poly_arr)
            poly_m[:, 0] = x_min + (poly_arr[:, 0] / w_px) * (x_max - x_min)
            poly_m[:, 1] = y_max - (poly_arr[:, 1] / h_px) * (y_max - y_min)
            poly_arr = poly_m

        footprint_area_sqm = compute_polygon_area_2d(poly_arr)
        if footprint_area_sqm < 0.01:
            raise ValueError(f"Enclosed ROI polygon area is too small: {footprint_area_sqm:.4f} m2.")

        # 2. Extract points inside ROI polygon
        pts_xy = aligned_pts[:, :2]
        inside_mask = points_in_polygon_2d(pts_xy, poly_arr)
        inside_pts = aligned_pts[inside_mask]

        if len(inside_pts) < 50:
            raise ValueError(f"Enclosed ROI polygon contains insufficient point cloud density ({len(inside_pts)} < 50 points).")

        # 3. Fit Local Ground Ring Base Plane
        # Construct buffer ring (0.05m to 0.40m outside polygon)
        # Compute centroid of polygon
        centroid = np.mean(poly_arr, axis=0)
        vecs_from_center = poly_arr - centroid
        lens = np.linalg.norm(vecs_from_center, axis=1, keepdims=True)
        scale_inner = 1.0 + (0.05 / np.maximum(lens, 0.1))
        scale_outer = 1.0 + (0.35 / np.maximum(lens, 0.1))

        poly_inner = centroid + vecs_from_center * scale_inner
        poly_outer = centroid + vecs_from_center * scale_outer

        mask_outer = points_in_polygon_2d(pts_xy, poly_outer)
        mask_inner = points_in_polygon_2d(pts_xy, poly_inner)
        ring_mask = mask_outer & (~mask_inner)

        ring_pts = aligned_pts[ring_mask]
        # Filter ring ground points (points near ground level, z < 0.20m, to exclude tractors/walls)
        ring_ground_pts = ring_pts[ring_pts[:, 2] < 0.25] if len(ring_pts) > 0 else np.empty((0, 3))

        # Local plane coefficients: z_base(x, y) = A * x + B * y + C
        if len(ring_ground_pts) >= 10:
            A_mat = np.column_stack([
                ring_ground_pts[:, 0],
                ring_ground_pts[:, 1],
                np.ones(len(ring_ground_pts))
            ])
            coeffs, _, _, _ = np.linalg.lstsq(A_mat, ring_ground_pts[:, 2], rcond=None)
            plane_A, plane_B, plane_C = float(coeffs[0]), float(coeffs[1]), float(coeffs[2])
        else:
            # Fall back to horizontal datum plane z = 0
            plane_A, plane_B, plane_C = 0.0, 0.0, 0.0

        # 4. DEM Prismatic Volume Integration
        poly_x_min, poly_x_max = float(np.min(poly_arr[:, 0])), float(np.max(poly_arr[:, 0]))
        poly_y_min, poly_y_max = float(np.min(poly_arr[:, 1])), float(np.max(poly_arr[:, 1]))

        nx = max(1, int(np.ceil((poly_x_max - poly_x_min) / grid_res_m)))
        ny = max(1, int(np.ceil((poly_y_max - poly_y_min) / grid_res_m)))

        dem_max_z = np.full((nx, ny), -999.0, dtype=np.float64)

        xi = np.clip(((inside_pts[:, 0] - poly_x_min) / grid_res_m).astype(int), 0, nx - 1)
        yi = np.clip(((inside_pts[:, 1] - poly_y_min) / grid_res_m).astype(int), 0, ny - 1)

        for k in range(len(inside_pts)):
            pz = float(inside_pts[k, 2])
            if pz > dem_max_z[xi[k], yi[k]]:
                dem_max_z[xi[k], yi[k]] = pz

        # Create 2D coordinates for grid cell centers
        xc = poly_x_min + (np.arange(nx) + 0.5) * grid_res_m
        yc = poly_y_min + (np.arange(ny) + 0.5) * grid_res_m
        XC, YC = np.meshgrid(xc, yc, indexing='ij')

        grid_centers = np.column_stack([XC.ravel(), YC.ravel()])
        inside_cell_mask = points_in_polygon_2d(grid_centers, poly_arr).reshape(nx, ny)

        cell_area = grid_res_m * grid_res_m
        total_volume_m3 = 0.0
        max_height_m = 0.0
        valid_cells_count = 0

        # Identify populated and empty cells inside the ROI polygon
        total_roi_cells = int(np.sum(inside_cell_mask))
        populated_roi_mask = inside_cell_mask & (dem_max_z > -990.0)
        initial_valid_cells = int(np.sum(populated_roi_mask))

        cell_coverage_percentage = (
            round((initial_valid_cells / total_roi_cells) * 100.0, 2)
            if total_roi_cells > 0
            else 100.0
        )

        empty_interior_mask = inside_cell_mask & (dem_max_z <= -990.0)
        empty_interior_count = int(np.sum(empty_interior_mask))

        # Linear interpolation for interior holes inside the ROI polygon
        # (with nearest-neighbor fallback for convex boundary edges within ROI).
        # Exterior cells outside the ROI polygon remain strictly excluded (-999.0).
        if empty_interior_count > 0 and initial_valid_cells >= 3:
            try:
                known_idx = np.where(populated_roi_mask)
                known_pts = np.column_stack([XC[known_idx], YC[known_idx]])
                known_vals = dem_max_z[known_idx]

                empty_idx = np.where(empty_interior_mask)
                empty_pts = np.column_stack([XC[empty_idx], YC[empty_idx]])

                interp_linear = griddata(known_pts, known_vals, empty_pts, method='linear')
                nan_mask = np.isnan(interp_linear)
                if np.any(nan_mask):
                    interp_nearest = griddata(known_pts, known_vals, empty_pts[nan_mask], method='nearest')
                    interp_linear[nan_mask] = interp_nearest

                dem_max_z[empty_idx] = interp_linear
                logger.info(
                    "Interpolated %d interior holes within ROI polygon (Initial coverage: %.1f%%)",
                    empty_interior_count, cell_coverage_percentage
                )
            except Exception as interp_exc:
                logger.warning("Interior hole interpolation warning: %s", interp_exc)

        for i in range(nx):
            for j in range(ny):
                if not inside_cell_mask[i, j]:
                    continue

                z_top = dem_max_z[i, j]
                # If cell has no points, we skip or use local interpolation
                if z_top > -990.0:
                    z_base = plane_A * XC[i, j] + plane_B * YC[i, j] + plane_C
                    delta_h = max(0.0, z_top - z_base)
                    total_volume_m3 += delta_h * cell_area
                    if delta_h > max_height_m:
                        max_height_m = delta_h
                    valid_cells_count += 1

        total_volume_m3 = round(float(total_volume_m3), 4)
        footprint_area_sqm = round(float(footprint_area_sqm), 3)
        max_height_m = round(float(max_height_m), 3)

        # 5. Scientific Mass Guard via YieldEngine
        estimated_mass_quintals: Optional[float] = None
        mass_result: Optional[Dict[str, Any]] = None

        if bulk_density_calibrated:
            provenance = DensityProvenance.EXPERIMENTALLY_CALIBRATED
            calc = YieldEngine.calculate_single_heap_mass(
                volume_m3=total_volume_m3,
                bulk_density_kg_m3=bulk_density_kg_m3,
                provenance=provenance,
                heap_id="reconstructed-heap"
            )
            estimated_mass_quintals = round(calc.mass_quintals, 3)
            mass_result = calc.model_dump() if hasattr(calc, 'model_dump') else calc.dict()

        return {
            "success": True,
            "volume_cubic_meters": total_volume_m3,
            "footprint_area_sqm": footprint_area_sqm,
            "heap_height_max_m": max_height_m,
            "bulk_density_kg_m3": bulk_density_kg_m3,
            "bulk_density_calibrated": bulk_density_calibrated,
            "estimated_mass_quintals": estimated_mass_quintals,
            "mass_diagnostics": mass_result,
            "grid_resolution_m": grid_res_m,
            "cell_coverage_percentage": cell_coverage_percentage,
            "total_roi_cells": total_roi_cells,
            "initial_valid_cells": initial_valid_cells,
            "interpolated_interior_cells": empty_interior_count,
            "valid_cells_integrated": valid_cells_count,
            "total_points_inside_roi": len(inside_pts),
            "ring_ground_points_count": len(ring_ground_pts),
            "fitted_base_plane": {
                "A": round(plane_A, 5),
                "B": round(plane_B, 5),
                "C": round(plane_C, 5)
            },
            "roi_polygon_metric": poly_arr.tolist()
        }
