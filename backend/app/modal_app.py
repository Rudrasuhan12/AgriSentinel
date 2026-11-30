"""
AgriSentinel - Serverless Cloud GPU Photogrammetry Worker (Modal.com)

Deploys the full PyCOLMAP (CUDA 12) + Open3D photogrammetry pipeline as an
on-demand serverless function on an NVIDIA T4/A10G GPU in the cloud.

Architecture:
1. Lightweight CPU Webhook Endpoint:
   - Validates X-Webhook-Secret header.
   - Non-blocking: immediately spawns the background GPU worker function.
   - Returns HTTP 202 Accepted in <100ms.
2. Dedicated GPU Reconstruction Function:
   - Allocates NVIDIA T4 (16GB VRAM) with CUDA 12.
   - Connects to Neon PostgreSQL, downloads images from Cloud Storage (S3 / Cloudflare R2).
   - Runs native PyCOLMAP CUDA Dense MVS (undistort, patch_match_stereo, stereo_fusion) + Open3D Poisson meshing.
   - Uploads scaled meshes and artifacts to S3/R2 and updates Neon DB.
   - Scales to 0 when idle ($0.00/month idle cost).
"""

from __future__ import annotations
import os
import uuid
import asyncio
from typing import Dict, Any

from fastapi import Request
from fastapi.responses import JSONResponse
import modal


# 1. Define Container Image with CUDA 12 runtimes and PyCOLMAP CUDA
image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install(
        "libgl1",
        "libglib2.0-0",
        "libgomp1",
        "git",
        "curl",
        "ca-certificates"
    )
    .pip_install(
        "numpy<2.0.0",
        "scipy",
        "opencv-python-headless",
        "open3d",
        "pycolmap-cuda12>=4.2.1",
        "sqlalchemy[asyncio]",
        "asyncpg",
        "pydantic",
        "pydantic-settings",
        "boto3",
        "pillow",
        "greenlet",
        "httpx",
        "fastapi[standard]"
    )
    .env({
        "COLMAP_MAX_IMAGE_SIZE": "2000",
        "COLMAP_CACHE_SIZE_GB": "12",
        "PYTHONUNBUFFERED": "1"
    })
    .add_local_python_source("app")
)

app = modal.App("agrisentinel-photogrammetry")


# 2. Serverless GPU Function Definition
@app.function(
    image=image,
    gpu="T4",               # NVIDIA T4 16GB (or "A10G" for 2x faster reconstruction)
    timeout=1800,           # 30 minutes maximum execution time
    scaledown_window=60,    # Keep warm for 60s in case consecutive jobs arrive
    secrets=[
        modal.Secret.from_name("agrisentinel-secrets")  # Holds DATABASE_URL, S3/R2 credentials, MODAL_WEBHOOK_SECRET
    ]
)
async def run_serverless_reconstruction(reconstruction_id_str: str) -> Dict[str, Any]:
    """
    Executes genuine photogrammetric reconstruction inside the serverless GPU container.
    Connects to Neon PostgreSQL, downloads images from storage, runs native PyCOLMAP CUDA,
    uploads GLB/PLY meshes, and marks status COMPLETED.
    """
    import logging
    logging.basicConfig(level=logging.INFO)
    logger = logging.getLogger("agrisentinel.modal")

    logger.info(f"[MODAL GPU] Starting cloud reconstruction for job {reconstruction_id_str}...")
    recon_uuid = uuid.UUID(reconstruction_id_str)

    # Import worker logic inside container
    from app.worker import process_reconstruction_job
    success = await process_reconstruction_job(recon_uuid)

    return {
        "reconstruction_id": reconstruction_id_str,
        "success": success,
        "worker": "modal-nvidia-t4"
    }


# 3. Non-Blocking HTTP Webhook Endpoint (CPU) with X-Webhook-Secret Authentication
@app.function(
    image=image,
    secrets=[modal.Secret.from_name("agrisentinel-secrets")]
)
@modal.fastapi_endpoint(method="POST")
async def reconstruct_webhook(payload: Dict[str, Any], request: Request) -> JSONResponse:
    """
    Receives webhook from Render FastAPI backend:
    1. Validates X-Webhook-Secret header.
    2. Non-blocking: spawns run_serverless_reconstruction on GPU.
    3. Returns HTTP 202 Accepted immediately.
    """
    expected_secret = os.getenv("MODAL_WEBHOOK_SECRET", "")
    if expected_secret:
        client_secret = request.headers.get("x-webhook-secret", "")
        if client_secret != expected_secret:
            return JSONResponse(
                status_code=401,
                content={"error": "Unauthorized: Invalid or missing X-Webhook-Secret header"}
            )

    recon_id = payload.get("reconstruction_id")
    if not recon_id:
        return JSONResponse(
            status_code=400,
            content={"error": "reconstruction_id is required"}
        )

    # Spawn GPU execution asynchronously on Modal cloud
    run_serverless_reconstruction.spawn(recon_id)

    return JSONResponse(
        status_code=202,
        content={
            "status": "QUEUED_ON_MODAL_GPU",
            "reconstruction_id": recon_id,
            "message": "Serverless NVIDIA T4 GPU container spun up. Processing started."
        }
    )


# 4. Local CLI test entrypoint: modal run backend/app/modal_app.py --recon-id <uuid>
@app.local_entrypoint()
def main(recon_id: str):
    print(f"Triggering serverless reconstruction for {recon_id}...")
    result = run_serverless_reconstruction.remote(recon_id)
    print(f"Serverless reconstruction completed: {result}")
