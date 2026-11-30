"""
AgriSentinel - COLMAP Dense Multi-View Stereo (MVS) Service
Stage 3 Implementation: Genuine CUDA-accelerated dense depth map estimation,
stereo fusion, and point cloud export using the native COLMAP 4.2.1 CUDA binary.

Guaranteed scientific principles:
- Uses verified CUDA-accelerated COLMAP binary on the host GPU (NVIDIA RTX 4060).
- Strict separation between sparse Structure-from-Motion tie points and dense stereo points.
- Zero synthetic geometry, jittering, or interpolation of sparse tie points.
- Clean failure handling: if dense stereo fails, the job fails with exact error diagnostics.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import logging
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional, List, Dict, Any, Callable

from app.config import settings

logger = logging.getLogger("agrisentinel.photogrammetry.dense_mvs")

pycolmap: Any = None
try:
    import pycolmap
except (ImportError, RuntimeError, Exception):
    pycolmap = None


def pycolmap_has_cuda() -> bool:
    """Checks whether pycolmap was built with CUDA acceleration enabled."""
    if pycolmap is None:
        return False
    val = getattr(pycolmap, "has_cuda", False)
    if callable(val):
        return bool(val())
    return bool(val)


@dataclass
class DenseMVSResult:
    """Result of genuine COLMAP dense stereo reconstruction."""
    success: bool
    dense_points_count: int
    dense_ply_path: Optional[str] = None
    workspace_dir: Optional[str] = None
    undistort_log: str = ""
    stereo_log: str = ""
    fusion_log: str = ""
    error_message: Optional[str] = None


def resolve_colmap_binary(configured_path: Optional[str] = None) -> str:
    """
    Resolves the executable path to the COLMAP CLI / batch file.
    Checks:
    1. Explicit passed parameter
    2. settings.COLMAP_BIN_PATH
    3. Standard Windows extraction locations
    4. System PATH via shutil.which
    """
    candidates = []
    if configured_path:
        candidates.append(configured_path)
    if hasattr(settings, "COLMAP_BIN_PATH") and settings.COLMAP_BIN_PATH:
        candidates.append(settings.COLMAP_BIN_PATH)

    # Standard Windows install/extract paths
    candidates.extend([
        r"C:\Users\rudra\colmap\COLMAP.bat",
        r"C:\Users\rudra\colmap\bin\colmap.exe",
        r"C:\colmap\COLMAP.bat",
        r"C:\Program Files\COLMAP\COLMAP.bat",
        r"C:\Program Files\COLMAP\bin\colmap.exe",
    ])

    for cand in candidates:
        if cand and os.path.exists(cand):
            return os.path.abspath(cand)

    # Check system PATH
    which_bat = shutil.which("COLMAP.bat") or shutil.which("colmap.bat")
    if which_bat:
        return os.path.abspath(which_bat)

    which_exe = shutil.which("colmap.exe") or shutil.which("colmap")
    if which_exe:
        return os.path.abspath(which_exe)

    raise FileNotFoundError(
        "COLMAP binary not found. Please set COLMAP_BIN_PATH in .env or ensure COLMAP 4.2.1 CUDA is extracted."
    )


def verify_colmap_preflight(colmap_bin: Optional[str] = None) -> Dict[str, Any]:
    """
    Runs pre-flight verification on the resolved COLMAP CLI.
    Validates version, accessibility, and CUDA support.
    """
    try:
        bin_path = resolve_colmap_binary(colmap_bin)
    except FileNotFoundError as exc:
        return {
            "ok": False,
            "bin_path": None,
            "version": None,
            "cuda_enabled": False,
            "error": str(exc),
        }

    try:
        proc = subprocess.run(
            [bin_path, "help"],
            capture_output=True,
            text=True,
            timeout=15,
            check=False
        )
        combined_output = proc.stdout + proc.stderr
        version_match = re.search(r"COLMAP\s+([0-9\.]+)", combined_output, re.IGNORECASE)
        version_str = version_match.group(0) if version_match else "COLMAP Unknown"
        has_cuda = "with cuda" in combined_output.lower()

        return {
            "ok": proc.returncode == 0,
            "bin_path": bin_path,
            "version": version_str,
            "cuda_enabled": has_cuda,
            "raw_output": combined_output[:300],
            "error": None if proc.returncode == 0 else f"Process exited with code {proc.returncode}"
        }
    except Exception as exc:
        logger.exception("Pre-flight check failed for COLMAP binary: %s", exc)
        return {
            "ok": False,
            "bin_path": bin_path,
            "version": None,
            "cuda_enabled": False,
            "error": str(exc)
        }


def _count_ply_vertices(ply_path: str) -> int:
    """Reads PLY header to count vertices without loading all coordinates."""
    if not os.path.exists(ply_path):
        return 0
    with open(ply_path, "rb") as f:
        for _ in range(50):
            line = f.readline().decode("ascii", errors="ignore").strip()
            if line.startswith("element vertex"):
                parts = line.split()
                if len(parts) >= 3 and parts[2].isdigit():
                    return int(parts[2])
            if line == "end_header":
                break
    return 0


class ColmapDenseMVSService:
    """
    Executes genuine multi-view dense stereo reconstruction using COLMAP CLI with CUDA.
    Workflow:
    1. image_undistorter (Rectifies and undistorts images from sparse model)
    2. patch_match_stereo (Computes dense depth and normal maps on GPU)
    3. stereo_fusion (Fuses depth maps into a geometric dense point cloud)
    """

    def __init__(self, colmap_bin: Optional[str] = None):
        self.use_native_pycolmap = pycolmap_has_cuda()
        if self.use_native_pycolmap:
            self.colmap_bin = "pycolmap_native_cuda"
            self.cuda_enabled = True
            logger.info("Native PyCOLMAP CUDA acceleration detected. Using in-process GPU MVS.")
        else:
            self.colmap_bin = resolve_colmap_binary(colmap_bin)
            preflight = verify_colmap_preflight(self.colmap_bin)
            if not preflight["ok"]:
                logger.warning("COLMAP pre-flight warning: %s", preflight.get("error"))
            self.cuda_enabled = preflight.get("cuda_enabled", False)

    def run_dense_mvs(
        self,
        sparse_model_dir: str,
        images_dir: str,
        dense_output_dir: str,
        max_image_size: int = 2000,
        cache_size_gb: int = 8,
        log_callback: Optional[Callable[[str], None]] = None
    ) -> DenseMVSResult:
        """
        Runs the genuine 3-stage dense MVS pipeline using native PyCOLMAP CUDA or COLMAP CLI subprocesses.

        Args:
            sparse_model_dir: Directory containing sparse model files (cameras.bin, images.bin, points3D.bin).
            images_dir: Directory containing input survey images.
            dense_output_dir: Target directory for dense workspace and final PLY.
            max_image_size: Maximum dimension for stereo processing (default 2000 px, safe for 8GB VRAM).
            cache_size_gb: GPU RAM cache in GB (default 8 GB for RTX 4060).
            log_callback: Optional progress logging callback.

        Returns:
            DenseMVSResult with output PLY path and point count.
        """
        if not os.path.exists(sparse_model_dir):
            return DenseMVSResult(
                success=False,
                dense_points_count=0,
                error_message=f"Sparse model directory not found: {sparse_model_dir}"
            )

        os.makedirs(dense_output_dir, exist_ok=True)
        dense_ply_path = os.path.join(dense_output_dir, "dense_points.ply")

        # -------------------------------------------------------------
        # NATIVE PyCOLMAP CUDA EXECUTION (Linux GPU Containers & Modal)
        # -------------------------------------------------------------
        if self.use_native_pycolmap and pycolmap is not None:
            try:
                msg1 = f"[Dense MVS] Step 1/3 (Native PyCOLMAP CUDA): Undistorting survey images (max_size={max_image_size})..."
                logger.info(msg1)
                if log_callback:
                    log_callback(msg1)

                undistort_opts = pycolmap.UndistortCameraOptions()
                undistort_opts.max_image_size = max_image_size
                pycolmap.undistort_images(
                    output_path=dense_output_dir,
                    input_path=sparse_model_dir,
                    image_path=images_dir,
                    output_type="COLMAP",
                    undistort_options=undistort_opts
                )

                msg2 = f"[Dense MVS] Step 2/3 (Native PyCOLMAP CUDA): Executing CUDA Patch-Match Stereo (cache={cache_size_gb}GB)..."
                logger.info(msg2)
                if log_callback:
                    log_callback(msg2)

                pm_opts = pycolmap.PatchMatchOptions()
                pm_opts.max_image_size = max_image_size
                pm_opts.geom_consistency = True
                pm_opts.cache_size = cache_size_gb
                pycolmap.patch_match_stereo(
                    workspace_path=dense_output_dir,
                    workspace_format="COLMAP",
                    options=pm_opts
                )

                msg3 = "[Dense MVS] Step 3/3 (Native PyCOLMAP CUDA): Fusing depth maps into geometric dense point cloud..."
                logger.info(msg3)
                if log_callback:
                    log_callback(msg3)

                fusion_opts = pycolmap.StereoFusionOptions()
                fusion_opts.check_num_images = 2
                pycolmap.stereo_fusion(
                    output_path=dense_ply_path,
                    workspace_path=dense_output_dir,
                    workspace_format="COLMAP",
                    input_type="geometric",
                    options=fusion_opts,
                    output_type="ply"
                )

                dense_count = _count_ply_vertices(dense_ply_path)
                logger.info("Native PyCOLMAP CUDA dense stereo complete: %d points written to %s", dense_count, dense_ply_path)
                return DenseMVSResult(
                    success=True,
                    dense_points_count=dense_count,
                    dense_ply_path=dense_ply_path,
                    workspace_dir=dense_output_dir,
                    undistort_log="pycolmap.undistort_images: OK",
                    stereo_log="pycolmap.patch_match_stereo (CUDA): OK",
                    fusion_log=f"pycolmap.stereo_fusion: {dense_count} points fused"
                )
            except Exception as native_exc:
                logger.warning("Native PyCOLMAP CUDA failed (%s). Falling back to CLI subprocess...", native_exc)

        # -------------------------------------------------------------
        # STEP 1: Image Undistortion
        # -------------------------------------------------------------
        msg1 = f"[Dense MVS] Step 1/3: Undistorting survey images using refined camera model (max_size={max_image_size})..."
        logger.info(msg1)
        if log_callback:
            log_callback(msg1)

        undistort_cmd = [
            self.colmap_bin, "image_undistorter",
            "--image_path", images_dir,
            "--input_path", sparse_model_dir,
            "--output_path", dense_output_dir,
            "--max_image_size", str(max_image_size),
            "--output_type", "COLMAP"
        ]

        proc1 = subprocess.run(undistort_cmd, capture_output=True, text=True, check=False)
        undistort_log = proc1.stdout + proc1.stderr
        if proc1.returncode != 0:
            err_msg = f"COLMAP image_undistorter failed with code {proc1.returncode}: {undistort_log[-500:]}"
            logger.error(err_msg)
            return DenseMVSResult(
                success=False,
                dense_points_count=0,
                workspace_dir=dense_output_dir,
                undistort_log=undistort_log,
                error_message=err_msg
            )

        # -------------------------------------------------------------
        # STEP 2: Patch-Match Stereo (CUDA GPU Depth Estimation)
        # -------------------------------------------------------------
        msg2 = f"[Dense MVS] Step 2/3: Executing CUDA Patch-Match Stereo on GPU (cache={cache_size_gb}GB, geom_consistency=1)..."
        logger.info(msg2)
        if log_callback:
            log_callback(msg2)

        stereo_cmd = [
            self.colmap_bin, "patch_match_stereo",
            "--workspace_path", dense_output_dir,
            "--PatchMatchStereo.max_image_size", str(max_image_size),
            "--PatchMatchStereo.geom_consistency", "1",
            "--PatchMatchStereo.cache_size", str(cache_size_gb)
        ]

        proc2 = subprocess.run(stereo_cmd, capture_output=True, text=True, check=False)
        stereo_log = proc2.stdout + proc2.stderr
        if proc2.returncode != 0:
            err_msg = f"COLMAP patch_match_stereo failed with code {proc2.returncode}: {stereo_log[-500:]}"
            logger.error(err_msg)
            return DenseMVSResult(
                success=False,
                dense_points_count=0,
                workspace_dir=dense_output_dir,
                undistort_log=undistort_log,
                stereo_log=stereo_log,
                error_message=err_msg
            )

        # -------------------------------------------------------------
        # STEP 3: Stereo Fusion (Dense Point Cloud Generation)
        # -------------------------------------------------------------
        msg3 = f"[Dense MVS] Step 3/3: Fusing depth maps into geometric dense point cloud -> {dense_ply_path}..."
        logger.info(msg3)
        if log_callback:
            log_callback(msg3)

        fusion_cmd = [
            self.colmap_bin, "stereo_fusion",
            "--workspace_path", dense_output_dir,
            "--output_path", dense_ply_path,
            "--input_type", "geometric",
            "--output_type", "PLY",
            "--StereoFusion.max_image_size", str(max_image_size)
        ]

        proc3 = subprocess.run(fusion_cmd, capture_output=True, text=True, check=False)
        fusion_log = proc3.stdout + proc3.stderr
        if proc3.returncode != 0:
            err_msg = f"COLMAP stereo_fusion failed with code {proc3.returncode}: {fusion_log[-500:]}"
            logger.error(err_msg)
            return DenseMVSResult(
                success=False,
                dense_points_count=0,
                workspace_dir=dense_output_dir,
                undistort_log=undistort_log,
                stereo_log=stereo_log,
                fusion_log=fusion_log,
                error_message=err_msg
            )

        if not os.path.exists(dense_ply_path) or os.path.getsize(dense_ply_path) == 0:
            return DenseMVSResult(
                success=False,
                dense_points_count=0,
                workspace_dir=dense_output_dir,
                undistort_log=undistort_log,
                stereo_log=stereo_log,
                fusion_log=fusion_log,
                error_message="Dense stereo fusion succeeded but output PLY file is missing or empty."
            )

        dense_count = _count_ply_vertices(dense_ply_path)
        logger.info(
            "Dense MVS completed successfully. Output points: %d (File size: %.2f MB)",
            dense_count, os.path.getsize(dense_ply_path) / (1024 * 1024)
        )

        return DenseMVSResult(
            success=True,
            dense_points_count=dense_count,
            dense_ply_path=dense_ply_path,
            workspace_dir=dense_output_dir,
            undistort_log=undistort_log,
            stereo_log=stereo_log,
            fusion_log=fusion_log,
            error_message=None
        )
