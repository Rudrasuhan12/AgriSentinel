import json
from typing import List, Any
from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import Field, field_validator


class Settings(BaseSettings):
    # Project Identity
    PROJECT_NAME: str = "AgriSentinel API"
    VERSION: str = "0.1.0"
    ENVIRONMENT: str = "development"

    # Database
    POSTGRES_DB: str = "agrisentinel_db"
    POSTGRES_USER: str = "agrisentinel_user"
    POSTGRES_PASSWORD: str = "agrisentinel_dev_secret_change_me"
    POSTGRES_PORT: int = 5436
    DATABASE_URL: str = Field(
        default="postgresql+asyncpg://agrisentinel_user:agrisentinel_dev_secret_change_me@127.0.0.1:5436/agrisentinel_db"
    )

    # JWT Authentication & Tokens
    JWT_SECRET_KEY: str = "09d25e094faa6ca2556c818166b7a9563b93f7099f6f0f4caa6cf63b88e8d3e7"
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60 * 24 * 7  # 7 days for development/testing
    REFRESH_TOKEN_EXPIRE_DAYS: int = 14

    # Google OAuth 2.0 (Optional in development, required for live Google OAuth popup)
    GOOGLE_CLIENT_ID: str = ""
    GOOGLE_CLIENT_SECRET: str = ""

    # Initial Administrator Bootstrap (Development Only)
    INITIAL_ADMIN_EMAIL: str = "admin@agrisentinel.local"
    INITIAL_ADMIN_MOBILE: str = "9876543210"
    INITIAL_ADMIN_PASSWORD: str = "AdminSecurePass@2026"

    # Server & Networking
    BACKEND_HOST: str = "127.0.0.1"
    BACKEND_PORT: int = 8000
    CORS_ORIGINS: Any = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:3000",
        "https://agri-sentinel-drone.vercel.app"
    ]

    @field_validator("CORS_ORIGINS", mode="after")
    @classmethod
    def assemble_cors_origins(cls, v: Any) -> List[str]:
        if isinstance(v, str):
            val = v.strip()
            if not val or val == "*":
                return ["*"]
            if val.startswith("[") and val.endswith("]"):
                try:
                    parsed = json.loads(val)
                    if isinstance(parsed, list):
                        return [str(item) for item in parsed]
                except Exception:
                    pass
            return [x.strip() for x in val.split(",") if x.strip()]
        elif isinstance(v, (list, tuple)):
            return [str(item) for item in v]
        return ["*"]

    # Uploads & Cloud Storage
    UPLOAD_DIR: str = "uploads"
    STORAGE_BACKEND: str = "local"  # "local" or "s3"
    S3_BUCKET_NAME: str = "agrisentinel-storage"
    S3_ENDPOINT_URL: str = ""       # e.g. Cloudflare R2 endpoint https://<account>.r2.cloudflarestorage.com
    S3_REGION_NAME: str = "auto"
    AWS_ACCESS_KEY_ID: str = ""
    AWS_SECRET_ACCESS_KEY: str = ""
    S3_PUBLIC_BASE_URL: str = ""    # e.g. https://cdn.agrisentinel.com or https://pub-<hash>.r2.dev

    # Photogrammetry Worker Mode: "local" (in-process BackgroundTasks), "queue" (decoupled worker), "modal" (Serverless GPU), "kaggle" (GitHub Actions)
    PHOTOGRAMMETRY_WORKER_MODE: str = "local"
    MODAL_WEBHOOK_URL: str = ""
    MODAL_WEBHOOK_SECRET: str = ""

    # GitHub Actions Cloud GPU Dispatch (Option B automatic launch)
    GITHUB_TOKEN: str = ""
    GITHUB_REPO: str = "Rudrasuhan12/AgriSentinel"
    GITHUB_WORKFLOW_FILE: str = "start-kaggle-gpu-worker.yml"
    GITHUB_BRANCH: str = "main"

    MOCK_OTP_CODE: str = "123456"

    # Photogrammetry & Dense MVS
    COLMAP_BIN_PATH: str = r"C:\Users\rudra\colmap\COLMAP.bat"
    COLMAP_MAX_IMAGE_SIZE: int = 2000
    COLMAP_CACHE_SIZE_GB: int = 8

    # Copernicus Data Space Ecosystem (Sentinel-2 L2A) Integration
    COPERNICUS_CLIENT_ID: str = ""
    COPERNICUS_CLIENT_SECRET: str = ""
    COPERNICUS_AUTH_URL: str = "https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token"
    COPERNICUS_STAC_URL: str = "https://catalogue.dataspace.copernicus.eu/stac"
    COPERNICUS_ODATA_URL: str = "https://catalogue.dataspace.copernicus.eu/odata/v1"
    SENTINEL_HUB_PROCESS_URL: str = "https://sh.dataspace.copernicus.eu/api/v1/process"

    model_config = SettingsConfigDict(
        env_file=("backend/.env", ".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore"
    )


settings = Settings()

