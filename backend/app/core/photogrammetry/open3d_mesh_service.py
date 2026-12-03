"""
AgriSentinel - Open3D Point Cloud Processing & Mesh Export Service
Stage 3 Implementation: Statistical Outlier Removal (SOR), normal verification,
bounded Screened Poisson Surface Reconstruction, density trimming, and GLB export.

Guaranteed scientific principles:
- Operates directly on genuine dense MVS point clouds from COLMAP stereo fusion.
- Preserves view-consistent photometric/geometric normals produced by stereo fusion.
- Trims spurious low-density envelope vertices created by Poisson reconstruction.
- Exports a valid, clean glTF 2.0 Binary (.glb) 3D mesh model ready for Three.js viewer.
"""

from __future__ import annotations

import os
from pathlib import Path
import logging
from dataclasses import dataclass
from typing import Optional, Tuple, Dict, Any
import numpy as np

try:
    import open3d as o3d
except ImportError:
    o3d = None

try:
    import trimesh
except ImportError:
    trimesh = None

logger = logging.getLogger("agrisentinel.photogrammetry.open3d_mesh")


@dataclass
class MeshGenerationResult:
    """Result of Open3D point cloud filtering and 3D mesh reconstruction."""
    success: bool
    raw_points_count: int
    filtered_points_count: int
    mesh_vertex_count: int
    mesh_face_count: int
    mesh_glb_path: Optional[str] = None
    error_message: Optional[str] = None


class Open3DMeshService:
    """
    Open3D-based surface reconstruction and mesh processing pipeline.
    Executes SOR filtering, normal verification, Screened Poisson reconstruction,
    outlier vertex trimming, and GLB mesh export.
    """

    def __init__(self):
        if o3d is None:
            logger.warning("Open3D is not installed in the python environment.")

    def filter_and_reconstruct_mesh(
        self,
        dense_ply_path: str,
        output_glb_path: str,
        sor_nb_neighbors: int = 20,
        sor_std_ratio: float = 2.0,
        poisson_depth: int = 9,
        density_trim_quantile: float = 0.14
    ) -> MeshGenerationResult:
        """
        Loads the dense point cloud, applies SOR filtering, reconstructs a surface mesh,
        trims low-density boundary noise, and exports to GLB format.

        Args:
            dense_ply_path: File path to the dense_points.ply output from stereo fusion.
            output_glb_path: Target path for the generated heap_mesh.glb.
            sor_nb_neighbors: Number of neighbors for Statistical Outlier Removal (default 20).
            sor_std_ratio: Standard deviation ratio for SOR (default 2.0).
            poisson_depth: Tree depth for Screened Poisson reconstruction (default 8).
            density_trim_quantile: Quantile of low-density vertices to trim (default 0.05, 5%).

        Returns:
            MeshGenerationResult containing point counts, vertex/face counts, and output path.
        """
        if o3d is None:
            return MeshGenerationResult(
                success=False,
                raw_points_count=0,
                filtered_points_count=0,
                mesh_vertex_count=0,
                mesh_face_count=0,
                error_message="Open3D is not installed in the current environment."
            )

        if not os.path.exists(dense_ply_path):
            return MeshGenerationResult(
                success=False,
                raw_points_count=0,
                filtered_points_count=0,
                mesh_vertex_count=0,
                mesh_face_count=0,
                error_message=f"Dense point cloud file not found: {dense_ply_path}"
            )

        try:
            logger.info("Loading dense point cloud from: %s", dense_ply_path)
            pcd = o3d.io.read_point_cloud(Path(dense_ply_path))
            raw_count = len(pcd.points)

            if raw_count < 10:
                return MeshGenerationResult(
                    success=False,
                    raw_points_count=raw_count,
                    filtered_points_count=0,
                    mesh_vertex_count=0,
                    mesh_face_count=0,
                    error_message=f"Insufficient dense points ({raw_count}) to perform surface reconstruction."
                )

            # 1. Statistical Outlier Removal (SOR)
            logger.info(
                "Applying SOR filter (nb_neighbors=%d, std_ratio=%.1f)...",
                sor_nb_neighbors, sor_std_ratio
            )
            filtered_pcd, ind = pcd.remove_statistical_outlier(
                nb_neighbors=sor_nb_neighbors,
                std_ratio=sor_std_ratio
            )
            filtered_count = len(filtered_pcd.points)
            logger.info("SOR complete: %d raw -> %d filtered points (kept %.1f%%)",
                        raw_count, filtered_count, (filtered_count / raw_count) * 100)

            if filtered_count < 10:
                filtered_pcd = pcd
                filtered_count = raw_count

            # 2. Verify / Estimate Surface Normals
            # Preserve the view-consistent surface normals already computed by COLMAP stereo fusion
            has_normals = filtered_pcd.has_normals() and len(filtered_pcd.normals) == filtered_count
            if not has_normals:
                logger.info("Surface normals missing from PLY, calculating via Open3D KDTree...")
                filtered_pcd.estimate_normals(
                    search_param=o3d.geometry.KDTreeSearchParamHybrid(radius=0.1, max_nn=30)
                )
            else:
                logger.info("Preserving %d view-consistent normals from COLMAP stereo fusion.", len(filtered_pcd.normals))

            # 2b. Align ground plane (+Z up) and convert right-handedly to glTF Y-up: (x, y, z) -> (x, z, -y)
            if filtered_count >= 100:
                try:
                    from app.core.photogrammetry.roi_volume_service import ROIVolumeService
                    aligned_pcd, _, _, _ = ROIVolumeService.align_ground_plane(filtered_pcd)
                    z_up_pts = np.asarray(aligned_pcd.points)
                    y_up_pts = np.column_stack([z_up_pts[:, 0], z_up_pts[:, 2], -z_up_pts[:, 1]])
                    aligned_pcd.points = o3d.utility.Vector3dVector(y_up_pts)
                    if aligned_pcd.has_normals():
                        z_up_n = np.asarray(aligned_pcd.normals)
                        y_up_n = np.column_stack([z_up_n[:, 0], z_up_n[:, 2], -z_up_n[:, 1]])
                        aligned_pcd.normals = o3d.utility.Vector3dVector(y_up_n)
                    filtered_pcd = aligned_pcd
                    logger.info("Aligned point cloud to RANSAC ground datum (Y-up for glTF/Three.js).")
                except Exception as align_exc:
                    logger.warning("Ground alignment skipped in mesh export (non-fatal): %s", align_exc)

            # 3. Screened Poisson Surface Reconstruction
            logger.info("Running Screened Poisson surface reconstruction (depth=%d)...", poisson_depth)
            mesh, densities = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(
                filtered_pcd,
                depth=poisson_depth
            )

            # 4. Trim Low-Density Outlier Vertices & Floating Disconnected Poisson Blobs
            densities_arr = np.asarray(densities)
            if len(densities_arr) > 0 and density_trim_quantile > 0.0:
                density_threshold = np.quantile(densities_arr, density_trim_quantile)
                vertices_to_remove = densities_arr < density_threshold
                mesh.remove_vertices_by_mask(vertices_to_remove)
                logger.info(
                    "Trimmed low-density Poisson vertices (< %.4f threshold, %.1f%% quantile)",
                    density_threshold, density_trim_quantile * 100
                )

            # 5. Clean up mesh topology & strip disconnected floating blobs
            mesh.remove_degenerate_triangles()
            mesh.remove_duplicated_triangles()
            mesh.remove_duplicated_vertices()
            mesh.remove_non_manifold_edges()

            try:
                tri_clusters, cluster_n_tris, _ = mesh.cluster_connected_triangles()
                cluster_n_tris_arr = np.asarray(cluster_n_tris)
                if len(cluster_n_tris_arr) > 1:
                    max_tris = int(cluster_n_tris_arr.max())
                    keep_threshold = max(50, int(max_tris * 0.15))
                    tri_clusters_arr = np.asarray(tri_clusters)
                    remove_tri_mask = cluster_n_tris_arr[tri_clusters_arr] < keep_threshold
                    if np.any(remove_tri_mask):
                        mesh.remove_triangles_by_mask(remove_tri_mask)
                        mesh.remove_unreferenced_vertices()
                        logger.info("Removed floating Poisson islands (< %d faces).", keep_threshold)
            except Exception as cluster_exc:
                logger.debug("Cluster pruning skipped: %s", cluster_exc)

            vertex_count = len(mesh.vertices)
            face_count = len(mesh.triangles)
            logger.info("Mesh topology cleaned: %d vertices, %d faces.", vertex_count, face_count)

            if vertex_count == 0 or face_count == 0:
                return MeshGenerationResult(
                    success=False,
                    raw_points_count=raw_count,
                    filtered_points_count=filtered_count,
                    mesh_vertex_count=0,
                    mesh_face_count=0,
                    error_message="Poisson surface reconstruction produced zero valid mesh faces."
                )

            # 6. Export to standards-compliant glTF 2.0 Binary (.glb)
            os.makedirs(os.path.dirname(os.path.abspath(output_glb_path)), exist_ok=True)
            exported = False

            if trimesh is not None:
                try:
                    verts = np.asarray(mesh.vertices)
                    faces = np.asarray(mesh.triangles)
                    colors = None
                    if mesh.has_vertex_colors():
                        vc = np.clip(np.asarray(mesh.vertex_colors) * 255.0, 0, 255).astype(np.uint8)
                        if vc.shape[1] == 3:
                            alpha = np.full((vc.shape[0], 1), 255, dtype=np.uint8)
                            colors = np.hstack([vc, alpha])
                        else:
                            colors = vc
                    tm = trimesh.Trimesh(vertices=verts, faces=faces, vertex_colors=colors, process=False)
                    tm.export(output_glb_path, file_type="glb")
                    if os.path.exists(output_glb_path) and os.path.getsize(output_glb_path) > 0:
                        exported = True
                        logger.info("Exported GLB mesh using Trimesh: %s", output_glb_path)
                except Exception as tm_exc:
                    logger.debug("Trimesh GLB export notice: %s, trying Open3D fallback...", tm_exc)

            if not exported:
                try:
                    success_o3d = o3d.io.write_triangle_mesh(output_glb_path, mesh)
                    if success_o3d and os.path.exists(output_glb_path) and os.path.getsize(output_glb_path) > 0:
                        exported = True
                        logger.info("Exported GLB mesh using Open3D: %s", output_glb_path)
                except Exception as o3d_exc:
                    logger.debug("Open3D GLB export failed: %s", o3d_exc)

            if not exported or not os.path.exists(output_glb_path):
                return MeshGenerationResult(
                    success=False,
                    raw_points_count=raw_count,
                    filtered_points_count=filtered_count,
                    mesh_vertex_count=vertex_count,
                    mesh_face_count=face_count,
                    error_message="Failed to write output GLB file."
                )

            return MeshGenerationResult(
                success=True,
                raw_points_count=raw_count,
                filtered_points_count=filtered_count,
                mesh_vertex_count=vertex_count,
                mesh_face_count=face_count,
                mesh_glb_path=output_glb_path,
                error_message=None
            )

        except Exception as exc:
            logger.exception("Error during Open3D mesh reconstruction: %s", exc)
            return MeshGenerationResult(
                success=False,
                raw_points_count=0,
                filtered_points_count=0,
                mesh_vertex_count=0,
                mesh_face_count=0,
                error_message=f"Open3D mesh processing error: {str(exc)}"
            )
