"""
AgriSentinel - Unified Storage Service (Local Filesystem & Cloud S3/R2 Adapter)

Seamlessly bridges local disk storage (for offline development) with production
cloud object storage (AWS S3, Cloudflare R2, MinIO, Supabase S3).
"""

from __future__ import annotations
import os
import shutil
import mimetypes
import logging
from pathlib import Path
from typing import Optional, BinaryIO
from app.config import settings

logger = logging.getLogger("agrisentinel.storage")

_boto3_client = None

def _get_s3_client():
    global _boto3_client
    if _boto3_client is not None:
        return _boto3_client
    try:
        import boto3
        from botocore.config import Config

        _boto3_client = boto3.client(
            "s3",
            region_name=settings.S3_REGION_NAME or "us-east-2",
            aws_access_key_id=settings.AWS_ACCESS_KEY_ID or None,
            aws_secret_access_key=settings.AWS_SECRET_ACCESS_KEY or None,
            endpoint_url=settings.S3_ENDPOINT_URL or None,
            config=Config(signature_version="s3v4", s3={"addressing_style": "path"})
        )
        return _boto3_client
    except Exception as e:
        logger.error(f"Failed to initialize S3 client: {e}")
        return None


class StorageService:
    """Unified storage interface handling local and cloud artifact paths."""

    def __init__(self):
        self.backend = (settings.STORAGE_BACKEND or "local").lower()
        self.local_root = os.path.abspath(
            os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), settings.UPLOAD_DIR)
        )
        os.makedirs(self.local_root, exist_ok=True)

    def upload_file(
        self,
        local_file_path: str,
        remote_key: str,
        content_type: Optional[str] = None
    ) -> str:
        """
        Uploads a file to storage and returns its publicly accessible or API-routed URL.
        - If STORAGE_BACKEND == "s3", uploads to S3/R2 and returns the public CDN/S3 URL.
        - If STORAGE_BACKEND == "local", copies to local uploads/ directory and returns '/uploads/...' URL.
        """
        if not os.path.exists(local_file_path):
            raise FileNotFoundError(f"Source file not found: {local_file_path}")

        # Normalize remote_key (remove leading slashes)
        clean_key = remote_key.lstrip("/\\").replace("\\", "/")

        if self.backend == "s3" and settings.S3_BUCKET_NAME and settings.AWS_ACCESS_KEY_ID:
            s3 = _get_s3_client()
            if not s3:
                raise RuntimeError("S3 client is not configured properly.")

            if not content_type:
                content_type, _ = mimetypes.guess_type(local_file_path)
            extra_args = {"ContentType": content_type} if content_type else {}

            logger.info(f"Uploading {local_file_path} to S3 bucket '{settings.S3_BUCKET_NAME}' key '{clean_key}'...")
            s3.upload_file(
                Filename=local_file_path,
                Bucket=settings.S3_BUCKET_NAME,
                Key=clean_key,
                ExtraArgs=extra_args
            )

            # Build URL
            if settings.S3_PUBLIC_BASE_URL:
                base = settings.S3_PUBLIC_BASE_URL.rstrip("/")
                return f"{base}/{clean_key}"
            elif settings.S3_ENDPOINT_URL:
                return f"{settings.S3_ENDPOINT_URL.rstrip('/')}/{settings.S3_BUCKET_NAME}/{clean_key}"
            else:
                region = settings.S3_REGION_NAME or "us-east-1"
                return f"https://{settings.S3_BUCKET_NAME}.s3.{region}.amazonaws.com/{clean_key}"

        # Default: Local storage
        dest_local_path = os.path.join(self.local_root, clean_key)
        os.makedirs(os.path.dirname(dest_local_path), exist_ok=True)
        if os.path.abspath(local_file_path) != os.path.abspath(dest_local_path):
            shutil.copy2(local_file_path, dest_local_path)

        return f"/uploads/{clean_key}"

    def download_file(self, remote_key: str, destination_local_path: str) -> str:
        """Downloads a file from storage to a local path."""
        clean_key = remote_key.lstrip("/\\").replace("\\", "/")
        os.makedirs(os.path.dirname(destination_local_path), exist_ok=True)

        if self.backend == "s3" and settings.S3_BUCKET_NAME and settings.AWS_ACCESS_KEY_ID:
            s3 = _get_s3_client()
            if not s3:
                raise RuntimeError("S3 client is not configured properly.")
            s3.download_file(
                Bucket=settings.S3_BUCKET_NAME,
                Key=clean_key,
                Filename=destination_local_path
            )
            return destination_local_path

        # Local mode: Copy from local_root
        src_local_path = os.path.join(self.local_root, clean_key)
        if not os.path.exists(src_local_path):
            raise FileNotFoundError(f"Local file '{clean_key}' does not exist in uploads root.")
        if os.path.abspath(src_local_path) != os.path.abspath(destination_local_path):
            shutil.copy2(src_local_path, destination_local_path)
        return destination_local_path

    def get_url(self, remote_key: str) -> str:
        """Returns the URL for a given remote key."""
        clean_key = remote_key.lstrip("/\\").replace("\\", "/")
        if self.backend == "s3" and settings.S3_BUCKET_NAME:
            if settings.S3_PUBLIC_BASE_URL:
                return f"{settings.S3_PUBLIC_BASE_URL.rstrip('/')}/{clean_key}"
            elif settings.S3_ENDPOINT_URL:
                return f"{settings.S3_ENDPOINT_URL.rstrip('/')}/{settings.S3_BUCKET_NAME}/{clean_key}"
            else:
                region = settings.S3_REGION_NAME or "us-east-1"
                return f"https://{settings.S3_BUCKET_NAME}.s3.{region}.amazonaws.com/{clean_key}"
        return f"/uploads/{clean_key}"


storage_service = StorageService()
