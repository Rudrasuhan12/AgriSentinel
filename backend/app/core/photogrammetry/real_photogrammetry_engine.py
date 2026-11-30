"""
AgriSentinel - Real Photogrammetry Engine (Sparse SfM Core)
Stage 2 Implementation: Genuine Structure-from-Motion using PyCOLMAP.

Guaranteed scientific principles:
- Zero synthetic geometry or random point generation (no np.random.RandomState).
- Camera intrinsics parsed from EXIF when available, falling back to Sony IMX519 priors.
- Refined camera intrinsics and distortion parameters extracted from pycolmap bundle adjustment.
- Real 3D tie points, camera poses, and reprojection error extracted from pycolmap.Reconstruction.
- Strict failure handling: fails cleanly when image registration fails without fabricating points or volumes.
"""

from __future__ import annotations

import os
import shutil
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional, List, Dict, Tuple, Any

from PIL import Image, ExifTags

pycolmap: Any = None
try:
    import pycolmap  # type: ignore
except (ImportError, RuntimeError, Exception):
    pycolmap = None

from app.models.reconstruction import ReconstructionJobStatus

logger = logging.getLogger("agrisentinel.photogrammetry.sfm")


# Sony IMX519 Physical Camera Sensor Specifications
# 16 Megapixel sensor (4656 x 3496 native)
# Pixel pitch: 1.22 micrometers (0.00122 mm)
# Physical sensor dimensions: 5.68032 mm x 4.26512 mm
# Nominal focal length: 4.38 mm
IMX519_NATIVE_WIDTH: int = 4656
IMX519_NATIVE_HEIGHT: int = 3496
IMX519_PIXEL_PITCH_MM: float = 0.00122
IMX519_SENSOR_WIDTH_MM: float = IMX519_NATIVE_WIDTH * IMX519_PIXEL_PITCH_MM  # ~5.68032 mm
IMX519_SENSOR_HEIGHT_MM: float = IMX519_NATIVE_HEIGHT * IMX519_PIXEL_PITCH_MM  # ~4.26512 mm
IMX519_NOMINAL_FOCAL_LENGTH_MM: float = 4.38
IMX519_NATIVE_FOCAL_LENGTH_PX: float = IMX519_NOMINAL_FOCAL_LENGTH_MM / IMX519_PIXEL_PITCH_MM  # ~3590.1639 px


@dataclass
class CameraIntrinsicsPrior:
    """Initial camera intrinsics prior before Structure-from-Motion bundle adjustment."""
    camera_model: str  # e.g., "RADIAL", "SIMPLE_RADIAL", "PINHOLE"
    width: int
    height: int
    focal_length_px: float
    cx: float
    cy: float
    k1: float = 0.0
    k2: float = 0.0
    source: str = "IMX519_PRIOR"
    is_exif_derived: bool = False

    def to_params_string(self) -> str:
        """Returns comma-separated camera parameter string for pycolmap.ImageReaderOptions."""
        if self.camera_model == "SIMPLE_RADIAL":
            return f"{self.focal_length_px:.6f},{self.cx:.6f},{self.cy:.6f},{self.k1:.6f}"
        elif self.camera_model == "RADIAL":
            return f"{self.focal_length_px:.6f},{self.cx:.6f},{self.cy:.6f},{self.k1:.6f},{self.k2:.6f}"
        elif self.camera_model == "PINHOLE":
            return f"{self.focal_length_px:.6f},{self.focal_length_px:.6f},{self.cx:.6f},{self.cy:.6f}"
        elif self.camera_model == "OPENCV":
            return f"{self.focal_length_px:.6f},{self.focal_length_px:.6f},{self.cx:.6f},{self.cy:.6f},{self.k1:.6f},{self.k2:.6f},0.0,0.0"
        return f"{self.focal_length_px:.6f},{self.cx:.6f},{self.cy:.6f},{self.k1:.6f}"


@dataclass
class CameraPose:
    """Estimated exterior orientation (R, t) and projection center for a registered camera."""
    image_id: int
    image_name: str
    qvec: List[float]  # [qw, qx, qy, qz] rotation quaternion
    tvec: List[float]  # [tx, ty, tz] translation vector
    projection_center: List[float]  # [cx, cy, cz] camera center in world coordinate system


@dataclass
class RefinedCameraCalibration:
    """Camera intrinsics and lens distortion refined through bundle adjustment."""
    camera_id: int
    model_name: str
    width: int
    height: int
    calibrated_focal_length_px: float
    principal_point: Tuple[float, float]
    params: List[float]


@dataclass
class SparseReconstructionResult:
    """Complete result of sparse Structure-from-Motion execution."""
    success: bool
    job_status: ReconstructionJobStatus
    aligned_images_count: int
    total_images_count: int
    sparse_points_count: int
    reprojection_error_px: Optional[float] = None
    camera_model: Optional[str] = None
    calibrated_focal_length_px: Optional[float] = None
    calibrated_params: List[float] = field(default_factory=list)
    point_cloud_ply_path: Optional[str] = None
    camera_poses: Dict[str, CameraPose] = field(default_factory=dict)
    reconstruction_dir: Optional[str] = None
    error_message: Optional[str] = None
    prior_used: Optional[CameraIntrinsicsPrior] = None


def parse_camera_intrinsics_prior(
    image_path: str,
    camera_model: str = "RADIAL"
) -> CameraIntrinsicsPrior:
    """
    Parses camera intrinsics from EXIF metadata when available, or applies calibrated
    Sony IMX519 priors scaled to the actual image resolution.
    """
    if not os.path.exists(image_path):
        raise FileNotFoundError(f"Survey image not found: {image_path}")

    with Image.open(image_path) as img:
        width, height = img.size
        exif_data = img.getexif()

    cx = width / 2.0
    cy = height / 2.0
    focal_length_px: Optional[float] = None
    source: str = "IMX519_PRIOR"
    is_exif: bool = False

    if exif_data:
        # Check tag 41989: FocalLengthIn35mmFilm
        focal_35mm = exif_data.get(41989)
        if focal_35mm and float(focal_35mm) > 0:
            focal_length_px = float(focal_35mm) * (max(width, height) / 36.0)
            source = "EXIF_35MM_EQUIVALENT"
            is_exif = True
        else:
            # Check tag 37386: FocalLength in mm
            focal_mm = exif_data.get(37386)
            if focal_mm:
                try:
                    focal_val_mm = float(focal_mm[0]) / float(focal_mm[1]) if isinstance(focal_mm, tuple) else float(focal_mm)
                    if focal_val_mm > 0:
                        # Check focal plane resolution tags
                        x_res = exif_data.get(41486)
                        res_unit = exif_data.get(41488) or 2  # 2: inches, 3: cm
                        if x_res:
                            x_res_val = float(x_res[0]) / float(x_res[1]) if isinstance(x_res, tuple) else float(x_res)
                            scale_factor = 25.4 if res_unit == 2 else 10.0 if res_unit == 3 else 1.0
                            focal_length_px = focal_val_mm * (x_res_val / scale_factor)
                            source = "EXIF_FOCAL_PLANE_RES"
                            is_exif = True
                        else:
                            # Estimate using sensor width for IMX519
                            focal_length_px = (focal_val_mm / IMX519_SENSOR_WIDTH_MM) * width
                            source = "EXIF_FOCAL_MM_IMX519_SENSOR"
                            is_exif = True
                except Exception as exc:
                    logger.debug("Failed parsing EXIF FocalLength: %s", exc)

    if focal_length_px is None or focal_length_px <= 0:
        # Fall back to Sony IMX519 calibrated initial prior
        # Scaled proportionally to image width
        scale_ratio = width / float(IMX519_NATIVE_WIDTH)
        focal_length_px = IMX519_NATIVE_FOCAL_LENGTH_PX * scale_ratio
        source = "IMX519_DEFAULT_PRIOR"
        is_exif = False

    return CameraIntrinsicsPrior(
        camera_model=camera_model,
        width=width,
        height=height,
        focal_length_px=focal_length_px,
        cx=cx,
        cy=cy,
        k1=0.0,
        k2=0.0,
        source=source,
        is_exif_derived=is_exif
    )


class RealSparsePhotogrammetryService:
    """
    Genuine Sparse Structure-from-Motion (SfM) Service using PyCOLMAP.
    Executes real SIFT feature extraction, spatial/exhaustive matching, and incremental triangulation.
    """

    def __init__(self, workspace_root: Optional[str] = None):
        self.workspace_root = workspace_root or os.path.join("uploads", "reconstructions")

    def run_sparse_sfm(
        self,
        image_paths: List[str],
        output_dir: str,
        matching_mode: str = "exhaustive",
        max_features: int = 4000,
        camera_model: str = "RADIAL"
    ) -> SparseReconstructionResult:
        """
        Runs genuine sparse Structure-from-Motion on the provided survey images.

        Args:
            image_paths: List of file paths to the drone survey photographs.
            output_dir: Destination directory for SfM database, sparse models, and PLY.
            matching_mode: 'exhaustive' or 'sequential'.
            max_features: Maximum SIFT features per image (default 4000).
            camera_model: PyCOLMAP camera model ('RADIAL', 'SIMPLE_RADIAL', 'PINHOLE').

        Returns:
            SparseReconstructionResult containing genuine camera poses, refined calibration,
            sparse tie point count, mean reprojection error, and exported PLY path.
        """
        if pycolmap is None:
            return SparseReconstructionResult(
                success=False,
                job_status=ReconstructionJobStatus.FAILED,
                aligned_images_count=0,
                total_images_count=len(image_paths),
                sparse_points_count=0,
                error_message="PyCOLMAP is not installed in the python environment."
            )

        total_images = len(image_paths)
        if total_images < 2:
            return SparseReconstructionResult(
                success=False,
                job_status=ReconstructionJobStatus.FAILED,
                aligned_images_count=0,
                total_images_count=total_images,
                sparse_points_count=0,
                error_message="Sparse SfM requires at least 2 multi-view survey images to reconstruct camera geometry."
            )

        # Validate that all files exist and are readable
        for p in image_paths:
            if not os.path.exists(p):
                return SparseReconstructionResult(
                    success=False,
                    job_status=ReconstructionJobStatus.FAILED,
                    aligned_images_count=0,
                    total_images_count=total_images,
                    sparse_points_count=0,
                    error_message=f"Survey image file not found: {p}"
                )

        os.makedirs(output_dir, exist_ok=True)
        images_dir = os.path.join(output_dir, "input_images")
        sparse_dir = os.path.join(output_dir, "sparse")
        db_path = os.path.join(output_dir, "colmap.db")

        os.makedirs(images_dir, exist_ok=True)
        os.makedirs(sparse_dir, exist_ok=True)

        # Copy images into isolated input directory to ensure pycolmap only processes target images
        image_name_map: Dict[str, str] = {}
        for idx, src_path in enumerate(image_paths):
            ext = os.path.splitext(src_path)[1]
            base_name = f"image_{idx:04d}{ext}"
            dst_path = os.path.join(images_dir, base_name)
            if not os.path.exists(dst_path):
                shutil.copy2(src_path, dst_path)
            image_name_map[base_name] = src_path

        # Parse camera intrinsics prior from first image
        prior = parse_camera_intrinsics_prior(image_paths[0], camera_model=camera_model)
        logger.info(
            "Extracted camera intrinsics prior: %s (%dx%d), f=%.2f px, source=%s",
            prior.camera_model, prior.width, prior.height, prior.focal_length_px, prior.source
        )

        try:
            # 1. Feature Extraction
            reader_options = pycolmap.ImageReaderOptions()
            reader_options.camera_model = prior.camera_model
            reader_options.camera_params = prior.to_params_string()

            extraction_options = pycolmap.FeatureExtractionOptions()
            extraction_options.sift.max_num_features = max_features
            extraction_options.max_image_size = 2000
            cpu_threads = min(4, os.cpu_count() or 4)
            extraction_options.num_threads = cpu_threads

            logger.info("Starting PyCOLMAP feature extraction on %d images (threads=%d)...", total_images, cpu_threads)
            pycolmap.extract_features(
                database_path=db_path,
                image_path=images_dir,
                camera_mode=pycolmap.CameraMode.SINGLE,
                reader_options=reader_options,
                extraction_options=extraction_options
            )

            # 2. Feature Matching
            matching_options = pycolmap.FeatureMatchingOptions()
            matching_options.num_threads = cpu_threads
            logger.info("Starting PyCOLMAP feature matching (mode: %s, threads=%d)...", matching_mode, cpu_threads)
            if matching_mode == "sequential":
                pycolmap.match_sequential(database_path=db_path, matching_options=matching_options)
            else:
                pycolmap.match_exhaustive(database_path=db_path, matching_options=matching_options)

            # 3. Incremental Mapping (Structure-from-Motion)
            pipeline_options = pycolmap.IncrementalPipelineOptions()
            pipeline_options.num_threads = cpu_threads
            logger.info("Running PyCOLMAP incremental mapping (threads=%d)...", cpu_threads)
            reconstructions = pycolmap.incremental_mapping(
                database_path=db_path,
                image_path=images_dir,
                output_path=sparse_dir,
                options=pipeline_options
            )

            if not reconstructions or len(reconstructions) == 0:
                return SparseReconstructionResult(
                    success=False,
                    job_status=ReconstructionJobStatus.FAILED,
                    aligned_images_count=0,
                    total_images_count=total_images,
                    sparse_points_count=0,
                    error_message="Sparse SfM failed: No valid 3D reconstruction could be formed. Insufficient visual overlap or matching tie points.",
                    prior_used=prior
                )

            # Select primary reconstruction model (largest registered image and point count)
            best_rec = max(
                reconstructions.values(),
                key=lambda r: (r.num_reg_images(), r.num_points3D())
            )

            aligned_count = best_rec.num_reg_images()
            sparse_points_count = best_rec.num_points3D()

            if aligned_count < 2 or sparse_points_count == 0:
                return SparseReconstructionResult(
                    success=False,
                    job_status=ReconstructionJobStatus.FAILED,
                    aligned_images_count=aligned_count,
                    total_images_count=total_images,
                    sparse_points_count=sparse_points_count,
                    error_message=f"Insufficient camera registration: Only {aligned_count}/{total_images} images registered ({sparse_points_count} points). Minimum 2 required.",
                    prior_used=prior
                )

            # 4. Extract Refined Camera Calibration from Bundle Adjustment
            calibrated_focal: Optional[float] = None
            calibrated_params: List[float] = []
            refined_model: str = prior.camera_model
            if best_rec.num_cameras() > 0:
                first_cam = next(iter(best_rec.cameras.values()))
                refined_model = first_cam.model_name
                calibrated_params = [float(p) for p in first_cam.params]
                if hasattr(first_cam, "mean_focal_length"):
                    mfl = first_cam.mean_focal_length
                    calibrated_focal = float(mfl() if callable(mfl) else mfl)
                elif len(calibrated_params) > 0:
                    calibrated_focal = calibrated_params[0]

            # 5. Extract Camera Poses (R, t) and Projection Centers
            camera_poses: Dict[str, CameraPose] = {}
            for img_id, img_obj in best_rec.images.items():
                orig_filename = image_name_map.get(img_obj.name, img_obj.name)
                cfw_attr = img_obj.cam_from_world
                cam_from_world = cfw_attr() if callable(cfw_attr) else cfw_attr
                qvec = [float(x) for x in cam_from_world.rotation.quat]
                tvec = [float(x) for x in cam_from_world.translation]
                
                pc_attr = img_obj.projection_center
                proj_center = pc_attr() if callable(pc_attr) else pc_attr
                center = [float(x) for x in proj_center]

                camera_poses[orig_filename] = CameraPose(
                    image_id=img_id,
                    image_name=orig_filename,
                    qvec=qvec,
                    tvec=tvec,
                    projection_center=center
                )

            # 6. Export Real Sparse Point Cloud to PLY
            ply_output_path = os.path.join(output_dir, "sparse_points.ply")
            best_rec.export_PLY(ply_output_path)

            mean_reprojection_error = float(best_rec.compute_mean_reprojection_error())

            logger.info(
                "Sparse SfM completed successfully: %d/%d images aligned, %d 3D points, mean reprojection error: %.4f px",
                aligned_count, total_images, sparse_points_count, mean_reprojection_error
            )

            return SparseReconstructionResult(
                success=True,
                job_status=ReconstructionJobStatus.SPARSE_RECONSTRUCTION,
                aligned_images_count=aligned_count,
                total_images_count=total_images,
                sparse_points_count=sparse_points_count,
                reprojection_error_px=mean_reprojection_error,
                camera_model=refined_model,
                calibrated_focal_length_px=calibrated_focal,
                calibrated_params=calibrated_params,
                point_cloud_ply_path=ply_output_path,
                camera_poses=camera_poses,
                reconstruction_dir=sparse_dir,
                error_message=None,
                prior_used=prior
            )

        except Exception as exc:
            logger.exception("Error executing PyCOLMAP sparse reconstruction: %s", exc)
            return SparseReconstructionResult(
                success=False,
                job_status=ReconstructionJobStatus.FAILED,
                aligned_images_count=0,
                total_images_count=total_images,
                sparse_points_count=0,
                error_message=f"PyCOLMAP SfM execution error: {str(exc)}",
                prior_used=prior
            )
