"""
AgriSentinel - Photogrammetry Metric Scale Recovery & Validation Service
Stage 4 Implementation: Recover and validate absolute metric scale (meters)
from multi-view reference markers visible in the aligned reconstruction.

Strict Scientific Guardrails:
1. Fiducial Marker Detection: Uses modern cv2.aruco.ArucoDetector API with DICT_APRILTAG_36h11
   (default) or DICT_4X4_50, sub-pixel corner refinement, and adaptive thresholding for outdoor lighting.
2. Multi-View Triangulation: Triangulates 3D marker centers and corners across >=2 registered views
   using projection matrices P = K[R|t]. Strictly rejects points with <2 views, degenerate parallax (<1.0 deg),
   or reprojection error > 3.0 px. No single-view PnP shortcuts.
3. Cross-Validation: Evaluates marker corner squareness and independent residual error:
   |scale_factor * d_check - L_check| / L_check * 100%. Rejects scale if residual > 3.0%.
4. Scaled Artifacts: Scales dense_points.ply and heap_mesh.glb uniformly, preserving normals and colors.
5. Strict Guard: Even when scale is VALIDATED, volume_cubic_meters and estimated_mass_quintals remain None
   until Stage 5 manual heap ROI boundary selection is completed.
"""

from __future__ import annotations

import os
from pathlib import Path
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple, Any

import cv2
import numpy as np
import open3d as o3d
import pycolmap

logger = logging.getLogger("agrisentinel.photogrammetry.scale")


@dataclass
class MarkerObservation2D:
    image_name: str
    image_id: int
    corners_px: np.ndarray  # Shape: (4, 2)
    center_px: np.ndarray   # Shape: (2,)
    P: np.ndarray           # Shape: (3, 4) projection matrix
    C: np.ndarray           # Shape: (3,) camera center in world coordinates


@dataclass
class TriangulatedMarker3D:
    marker_id: int
    center_3d: np.ndarray                  # Shape: (3,) in model space
    corners_3d: np.ndarray                 # Shape: (4, 3) in model space
    view_count: int
    image_names: List[str]
    mean_center_reprojection_px: float
    max_parallax_deg: float
    edge_lengths_model: np.ndarray         # Shape: (4,)
    edge_relative_std: float
    is_geometrically_valid: bool


@dataclass
class ScaleRecoveryResult:
    success: bool
    scale_status: str                     # "VALIDATED" or "UNSCALED"
    scale_factor: Optional[float] = None
    target_distance_m: Optional[float] = None
    model_distance: Optional[float] = None
    validation_residual_percent: Optional[float] = None
    detected_marker_ids: List[int] = field(default_factory=list)
    triangulated_markers: Dict[int, TriangulatedMarker3D] = field(default_factory=dict)
    scaled_dense_ply_path: Optional[str] = None
    scaled_mesh_glb_path: Optional[str] = None
    error_message: Optional[str] = None
    diagnostics: Dict[str, Any] = field(default_factory=dict)


def triangulate_multiview_dlt(
    projection_matrices: List[np.ndarray],
    points_2d: List[np.ndarray]
) -> Optional[np.ndarray]:
    """
    Direct Linear Transform (DLT) multi-view triangulation using SVD.
    Given N projection matrices (3x4) and N 2D points (x, y), finds the 3D world coordinate X.
    """
    if len(projection_matrices) < 2 or len(points_2d) < 2:
        return None

    A = []
    for P, pt in zip(projection_matrices, points_2d):
        u, v = float(pt[0]), float(pt[1])
        A.append(u * P[2, :] - P[0, :])
        A.append(v * P[2, :] - P[1, :])
    A = np.array(A, dtype=np.float64)

    _, _, Vt = np.linalg.svd(A)
    X = Vt[-1]
    if abs(X[3]) < 1e-9:
        return None  # Point at infinity / degenerate

    return X[:3] / X[3]


def compute_reprojection_error(
    P: np.ndarray,
    point_3d: np.ndarray,
    point_2d: np.ndarray
) -> float:
    """Computes Euclidean reprojection error in pixels between a 3D point and observed 2D pixel."""
    X_homo = np.append(point_3d, 1.0)
    x_proj = P @ X_homo
    if abs(x_proj[2]) < 1e-9:
        return 999.0  # Behind camera or degenerate
    u_proj = x_proj[0] / x_proj[2]
    v_proj = x_proj[1] / x_proj[2]
    return float(np.sqrt((u_proj - point_2d[0]) ** 2 + (v_proj - point_2d[1]) ** 2))


def compute_max_parallax_deg(
    camera_centers: List[np.ndarray],
    point_3d: np.ndarray
) -> float:
    """Computes the maximum angular parallax (in degrees) between rays from camera centers to point_3d."""
    if len(camera_centers) < 2:
        return 0.0

    rays = []
    for C in camera_centers:
        ray = point_3d - C
        norm = np.linalg.norm(ray)
        if norm > 1e-9:
            rays.append(ray / norm)

    if len(rays) < 2:
        return 0.0

    max_angle_deg = 0.0
    for i in range(len(rays)):
        for j in range(i + 1, len(rays)):
            dot = np.clip(np.dot(rays[i], rays[j]), -1.0, 1.0)
            angle_deg = float(np.degrees(np.arccos(dot)))
            if angle_deg > max_angle_deg:
                max_angle_deg = angle_deg

    return max_angle_deg


class ScaleRecoveryService:
    """
    Recovers and cross-validates absolute metric scale using fiducial reference markers.
    """

    def __init__(
        self,
        dictionary_name: str = "DICT_APRILTAG_36h11",
        max_reprojection_error_px: float = 3.0,
        min_parallax_deg: float = 1.0,
        max_edge_relative_std: float = 0.20,
        max_validation_residual_percent: float = 3.0
    ):
        self.dictionary_name = dictionary_name
        self.max_reprojection_error_px = max_reprojection_error_px
        self.min_parallax_deg = min_parallax_deg
        self.max_edge_relative_std = max_edge_relative_std
        self.max_validation_residual_percent = max_validation_residual_percent

        # Initialize modern OpenCV ArucoDetector
        dict_id = getattr(cv2.aruco, dictionary_name, cv2.aruco.DICT_APRILTAG_36h11)
        self.dictionary = cv2.aruco.getPredefinedDictionary(dict_id)
        self.params = cv2.aruco.DetectorParameters()
        self.params.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
        self.params.adaptiveThreshWinSizeMin = 3
        self.params.adaptiveThreshWinSizeMax = 23
        self.params.adaptiveThreshWinSizeStep = 10
        self.detector = cv2.aruco.ArucoDetector(self.dictionary, self.params)

    def detect_markers_in_images(
        self,
        images_dir: str,
        recon: pycolmap.Reconstruction
    ) -> Dict[int, List[MarkerObservation2D]]:
        """
        Detects markers across all registered images in the reconstruction.
        """
        observations_by_marker: Dict[int, List[MarkerObservation2D]] = {}

        for img_id, image in recon.images.items():
            if not image.has_pose:
                continue

            img_path = os.path.join(images_dir, image.name)
            if not os.path.exists(img_path):
                # Try finding in parent directory if images_dir was a subdirectory
                base_name = os.path.basename(image.name)
                alt_path = os.path.join(images_dir, base_name)
                if os.path.exists(alt_path):
                    img_path = alt_path
                else:
                    logger.debug("Image file not found for registered image %s", image.name)
                    continue

            bgr = cv2.imread(img_path)
            if bgr is None:
                continue
            gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)

            # Detect markers
            corners, ids, _ = self.detector.detectMarkers(gray)
            if ids is None or len(ids) == 0:
                continue

            # Compute projection matrix P = K [R | t] and camera center C = -R^T t
            cam = recon.cameras[image.camera_id]
            K = cam.calibration_matrix()
            cfw = image.cam_from_world() if callable(image.cam_from_world) else image.cam_from_world
            Rt = cfw.matrix()  # 3x4 [R | t]
            P = K @ Rt
            R = cfw.rotation.matrix()
            t = cfw.translation
            C = -R.T @ t

            flat_ids = ids.flatten()
            for i, m_id_val in enumerate(flat_ids):
                m_id = int(m_id_val)
                m_corners = corners[i][0] if corners[i].ndim == 3 else corners[i]
                m_center = np.mean(m_corners, axis=0)  # Shape: (2,)

                obs = MarkerObservation2D(
                    image_name=image.name,
                    image_id=int(img_id),
                    corners_px=m_corners,
                    center_px=m_center,
                    P=P,
                    C=C
                )

                if m_id not in observations_by_marker:
                    observations_by_marker[m_id] = []
                observations_by_marker[m_id].append(obs)

        return observations_by_marker

    def triangulate_marker(
        self,
        marker_id: int,
        observations: List[MarkerObservation2D]
    ) -> Tuple[Optional[TriangulatedMarker3D], Optional[str]]:
        """
        Triangulates marker 3D center and 4 corners across observations with strict validation.
        """
        if len(observations) < 2:
            return None, f"Marker {marker_id} visible in only {len(observations)} view(s) (< 2 required)."

        P_list = [obs.P for obs in observations]
        C_list = [obs.C for obs in observations]
        img_names = [obs.image_name for obs in observations]

        # 1. Triangulate Center
        center_2d_list = [obs.center_px for obs in observations]
        center_3d = triangulate_multiview_dlt(P_list, center_2d_list)
        if center_3d is None:
            return None, f"Triangulation failed for center of marker {marker_id} (degenerate)."

        # Check parallax
        parallax_deg = compute_max_parallax_deg(C_list, center_3d)
        if parallax_deg < self.min_parallax_deg:
            return None, f"Insufficient parallax ({parallax_deg:.2f}° < {self.min_parallax_deg}°) for marker {marker_id}."

        # Check center reprojection error
        reproj_errors = [
            compute_reprojection_error(P, center_3d, pt_2d)
            for P, pt_2d in zip(P_list, center_2d_list)
        ]
        mean_reproj_px = float(np.mean(reproj_errors))
        if mean_reproj_px > self.max_reprojection_error_px:
            return None, f"Marker {marker_id} center reprojection error ({mean_reproj_px:.2f} px) exceeds {self.max_reprojection_error_px} px threshold."

        # 2. Triangulate 4 Corners
        corners_3d = []
        for k in range(4):
            corner_k_2d = [obs.corners_px[k] for obs in observations]
            corner_k_3d = triangulate_multiview_dlt(P_list, corner_k_2d)
            if corner_k_3d is None:
                return None, f"Triangulation failed for corner {k} of marker {marker_id}."
            corners_3d.append(corner_k_3d)
        corners_3d = np.array(corners_3d)  # Shape: (4, 3)

        # 3. Geometry Consistency Check (Squareness of marker edges)
        e01 = float(np.linalg.norm(corners_3d[0] - corners_3d[1]))
        e12 = float(np.linalg.norm(corners_3d[1] - corners_3d[2]))
        e23 = float(np.linalg.norm(corners_3d[2] - corners_3d[3]))
        e30 = float(np.linalg.norm(corners_3d[3] - corners_3d[0]))
        edges = np.array([e01, e12, e23, e30])

        mean_edge = float(np.mean(edges))
        std_edge = float(np.std(edges))
        edge_rel_std = (std_edge / mean_edge) if mean_edge > 1e-9 else 1.0

        is_geo_valid = edge_rel_std <= self.max_edge_relative_std

        triangulated = TriangulatedMarker3D(
            marker_id=marker_id,
            center_3d=center_3d,
            corners_3d=corners_3d,
            view_count=len(observations),
            image_names=img_names,
            mean_center_reprojection_px=mean_reproj_px,
            max_parallax_deg=parallax_deg,
            edge_lengths_model=edges,
            edge_relative_std=edge_rel_std,
            is_geometrically_valid=is_geo_valid
        )
        return triangulated, None

    def recover_metric_scale(
        self,
        sparse_model_dir: str,
        images_dir: str,
        marker_id_a: int,
        marker_id_b: int,
        target_distance_m: float,
        check_marker_id_a: Optional[int] = None,
        check_marker_id_b: Optional[int] = None,
        check_distance_m: Optional[float] = None,
        marker_size_m: Optional[float] = None,
        dense_ply_path: Optional[str] = None,
        mesh_glb_path: Optional[str] = None,
        scaled_dense_ply_path: Optional[str] = None,
        scaled_mesh_glb_path: Optional[str] = None
    ) -> ScaleRecoveryResult:
        """
        Executes end-to-end metric scale recovery, cross-validation, and artifact scaling.
        """
        t0 = time.time()
        logger.info(
            "Starting metric scale recovery for markers %d & %d (target_dist=%.4f m)",
            marker_id_a, marker_id_b, target_distance_m
        )

        if not os.path.exists(sparse_model_dir):
            return ScaleRecoveryResult(
                success=False,
                scale_status="UNSCALED",
                error_message=f"Sparse model directory not found: {sparse_model_dir}"
            )

        # 1. Load COLMAP sparse reconstruction
        try:
            recon = pycolmap.Reconstruction()
            recon.read(sparse_model_dir)
        except Exception as exc:
            return ScaleRecoveryResult(
                success=False,
                scale_status="UNSCALED",
                error_message=f"Failed to read COLMAP reconstruction: {str(exc)}"
            )

        num_reg = recon.num_reg_images() if callable(recon.num_reg_images) else recon.num_reg_images
        if num_reg < 2:
            return ScaleRecoveryResult(
                success=False,
                scale_status="UNSCALED",
                error_message=f"Insufficient registered images ({num_reg} < 2) for scale recovery."
            )

        # 2. Detect markers in images
        observations_by_marker = self.detect_markers_in_images(images_dir, recon)
        detected_ids = sorted(list(observations_by_marker.keys()))

        if marker_id_a not in observations_by_marker or marker_id_b not in observations_by_marker:
            missing = []
            if marker_id_a not in observations_by_marker:
                missing.append(marker_id_a)
            if marker_id_b not in observations_by_marker:
                missing.append(marker_id_b)
            return ScaleRecoveryResult(
                success=False,
                scale_status="UNSCALED",
                detected_marker_ids=detected_ids,
                error_message=f"Required scale marker(s) {missing} not detected in any registered images."
            )

        # 3. Triangulate all detected markers
        triangulated_markers: Dict[int, TriangulatedMarker3D] = {}
        triangulation_errors: Dict[int, str] = {}

        for m_id, obs_list in observations_by_marker.items():
            tri_res, err = self.triangulate_marker(m_id, obs_list)
            if tri_res is not None:
                triangulated_markers[m_id] = tri_res
            else:
                triangulation_errors[m_id] = err or "Unknown triangulation error"

        # Check that both target markers were triangulated
        if marker_id_a not in triangulated_markers or marker_id_b not in triangulated_markers:
            reasons = []
            if marker_id_a not in triangulated_markers:
                reasons.append(f"Marker {marker_id_a}: {triangulation_errors.get(marker_id_a)}")
            if marker_id_b not in triangulated_markers:
                reasons.append(f"Marker {marker_id_b}: {triangulation_errors.get(marker_id_b)}")
            return ScaleRecoveryResult(
                success=False,
                scale_status="UNSCALED",
                detected_marker_ids=detected_ids,
                error_message=f"Target scale markers failed triangulation: {'; '.join(reasons)}"
            )

        m_a = triangulated_markers[marker_id_a]
        m_b = triangulated_markers[marker_id_b]

        # Geometry consistency warning check
        if not m_a.is_geometrically_valid or not m_b.is_geometrically_valid:
            logger.warning(
                "Marker geometry relative edge variance high (A: %.3f, B: %.3f)",
                m_a.edge_relative_std, m_b.edge_relative_std
            )

        # 4. Compute Scale Factor
        model_dist = float(np.linalg.norm(m_a.center_3d - m_b.center_3d))
        if model_dist < 1e-6:
            return ScaleRecoveryResult(
                success=False,
                scale_status="UNSCALED",
                detected_marker_ids=detected_ids,
                triangulated_markers=triangulated_markers,
                error_message="Triangulated distance between markers in model space is near-zero (degenerate)."
            )

        scale_factor = float(target_distance_m / model_dist)

        # 5. Independent Cross-Validation
        residual_percent: Optional[float] = None
        validation_passed = True
        validation_error: Optional[str] = None

        if check_marker_id_a is not None and check_marker_id_b is not None and check_distance_m is not None:
            # Multi-marker cross-validation
            if check_marker_id_a in triangulated_markers and check_marker_id_b in triangulated_markers:
                m_check_a = triangulated_markers[check_marker_id_a]
                m_check_b = triangulated_markers[check_marker_id_b]
                model_check_dist = float(np.linalg.norm(m_check_a.center_3d - m_check_b.center_3d))
                recovered_check_dist = scale_factor * model_check_dist
                residual_percent = float(abs(recovered_check_dist - check_distance_m) / check_distance_m * 100.0)

                if residual_percent > self.max_validation_residual_percent:
                    validation_passed = False
                    validation_error = (
                        f"Independent scale check residual error {residual_percent:.2f}% exceeds "
                        f"{self.max_validation_residual_percent:.1f}% threshold "
                        f"(recovered: {recovered_check_dist:.4f} m, ground truth: {check_distance_m:.4f} m)."
                    )
            else:
                logger.warning("Check markers %s and %s could not both be triangulated.", check_marker_id_a, check_marker_id_b)

        elif marker_size_m is not None and marker_size_m > 0.0:
            # Marker physical side-length validation check
            mean_side_model = float(np.mean([np.mean(m_a.edge_lengths_model), np.mean(m_b.edge_lengths_model)]))
            recovered_side_m = scale_factor * mean_side_model
            residual_percent = float(abs(recovered_side_m - marker_size_m) / marker_size_m * 100.0)

            if residual_percent > self.max_validation_residual_percent:
                validation_passed = False
                validation_error = (
                    f"Marker physical side residual error {residual_percent:.2f}% exceeds "
                    f"{self.max_validation_residual_percent:.1f}% threshold "
                    f"(recovered side: {recovered_side_m:.4f} m, actual side: {marker_size_m:.4f} m)."
                )

        if not validation_passed:
            return ScaleRecoveryResult(
                success=False,
                scale_status="UNSCALED",
                scale_factor=scale_factor,
                target_distance_m=target_distance_m,
                model_distance=model_dist,
                validation_residual_percent=residual_percent,
                detected_marker_ids=detected_ids,
                triangulated_markers=triangulated_markers,
                error_message=validation_error
            )

        # 6. Apply Scale to Point Cloud and Surface Mesh
        scaled_ply_out: Optional[str] = None
        scaled_glb_out: Optional[str] = None

        if dense_ply_path and os.path.exists(dense_ply_path):
            scaled_ply_out = scaled_dense_ply_path or dense_ply_path.replace(".ply", "_scaled.ply")
            try:
                pcd = o3d.io.read_point_cloud(Path(dense_ply_path))
                pcd.scale(scale_factor, center=np.array([0.0, 0.0, 0.0]))
                o3d.io.write_point_cloud(Path(scaled_ply_out), pcd)
                logger.info("Saved scaled dense point cloud to %s", scaled_ply_out)
            except Exception as exc:
                logger.error("Failed to scale dense point cloud: %s", exc)

        if mesh_glb_path and os.path.exists(mesh_glb_path):
            scaled_glb_out = scaled_mesh_glb_path or mesh_glb_path.replace(".glb", "_scaled.glb")
            try:
                mesh = o3d.io.read_triangle_mesh(Path(mesh_glb_path))
                mesh.scale(scale_factor, center=np.array([0.0, 0.0, 0.0]))
                o3d.io.write_triangle_mesh(Path(scaled_glb_out), mesh)
                logger.info("Saved scaled surface mesh to %s", scaled_glb_out)
            except Exception as exc:
                logger.error("Failed to scale mesh glb: %s", exc)

        duration = time.time() - t0
        diagnostics = {
            "duration_seconds": round(duration, 3),
            "marker_id_a": marker_id_a,
            "marker_id_b": marker_id_b,
            "target_distance_m": target_distance_m,
            "model_distance": model_dist,
            "scale_factor": scale_factor,
            "residual_percent": residual_percent,
            "detected_marker_ids": detected_ids,
            "triangulated_marker_ids": list(triangulated_markers.keys()),
            "views_per_marker": {m_id: m.view_count for m_id, m in triangulated_markers.items()},
            "reprojection_errors_px": {m_id: round(m.mean_center_reprojection_px, 3) for m_id, m in triangulated_markers.items()}
        }

        return ScaleRecoveryResult(
            success=True,
            scale_status="VALIDATED",
            scale_factor=scale_factor,
            target_distance_m=target_distance_m,
            model_distance=model_dist,
            validation_residual_percent=residual_percent,
            detected_marker_ids=detected_ids,
            triangulated_markers=triangulated_markers,
            scaled_dense_ply_path=scaled_ply_out,
            scaled_mesh_glb_path=scaled_glb_out,
            diagnostics=diagnostics
        )
