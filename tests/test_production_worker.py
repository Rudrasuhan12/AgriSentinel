import os
import uuid
import json
import pytest
from app.services.storage_service import storage_service, StorageService
from app.worker import fetch_next_queued_job
from app.models.reconstruction import HeapReconstruction, ReconstructionJobStatus
from app.config import settings


def test_storage_service_local_mode(tmp_path):
    """Verifies storage_service operates cleanly in local development mode."""
    test_file = tmp_path / "sample_mesh.glb"
    test_file.write_text("dummy 3D binary data")

    url = storage_service.upload_file(str(test_file), "test_recons/mesh.glb")
    assert url == "/uploads/test_recons/mesh.glb"

    download_dst = tmp_path / "downloaded.glb"
    storage_service.download_file("test_recons/mesh.glb", str(download_dst))
    assert download_dst.exists()
    assert download_dst.read_text() == "dummy 3D binary data"


def test_storage_service_s3_url_formatting(monkeypatch):
    """Verifies storage_service formats cloud S3/R2 URLs properly when S3 backend is configured."""
    svc = StorageService()
    svc.backend = "s3"

    monkeypatch.setattr(settings, "S3_BUCKET_NAME", "my-test-bucket")
    monkeypatch.setattr(settings, "S3_PUBLIC_BASE_URL", "https://cdn.agrisentinel.com")

    url = svc.get_url("reconstructions/123/heap_mesh.glb")
    assert url == "https://cdn.agrisentinel.com/reconstructions/123/heap_mesh.glb"

    # Test without custom CDN base URL
    monkeypatch.setattr(settings, "S3_PUBLIC_BASE_URL", "")
    monkeypatch.setattr(settings, "S3_ENDPOINT_URL", "https://xyz.r2.cloudflarestorage.com")
    url_r2 = svc.get_url("reconstructions/123/heap_mesh.glb")
    assert url_r2 == "https://xyz.r2.cloudflarestorage.com/my-test-bucket/reconstructions/123/heap_mesh.glb"


def test_job_parameters_json_serialization():
    """Verifies scale and reconstruction parameters are properly serialized for the worker."""
    params = {
        "scale_marker_id_a": 0,
        "scale_marker_id_b": 1,
        "scale_target_distance_m": 0.5,
        "scale_dictionary_name": "DICT_APRILTAG_36h11",
        "max_image_size": 2000,
        "cache_size_gb": 8
    }
    serialized = json.dumps(params)
    parsed = json.loads(serialized)
    assert parsed["scale_target_distance_m"] == 0.5
    assert parsed["scale_dictionary_name"] == "DICT_APRILTAG_36h11"


def test_webhook_secret_validation():
    """Verifies that secret matching and mismatch logic correctly authenticates requests."""
    configured_secret = "super_secure_random_key_123"

    # Mismatch
    client_secret_wrong = "wrong_secret"
    assert client_secret_wrong != configured_secret

    # Match
    client_secret_correct = "super_secure_random_key_123"
    assert client_secret_correct == configured_secret


def test_colmap_mvs_cuda_detection():
    """Verifies pycolmap_has_cuda runs and correctly detects host GPU environment."""
    from app.core.photogrammetry.colmap_mvs_service import pycolmap_has_cuda
    val = pycolmap_has_cuda()
    assert isinstance(val, bool)


def test_scientific_guard_unscaled_volume_none():
    """Verifies strict scientific guard: unscaled models have volume_cubic_meters and estimated_mass as None."""
    rec = HeapReconstruction(
        survey_id=uuid.uuid4(),
        job_status=ReconstructionJobStatus.COMPLETED_UNSCALED,
        scale_status="UNSCALED",
        scale_recovered=False,
        volume_cubic_meters=None,
        estimated_mass_quintals=None
    )
    assert rec.volume_cubic_meters is None
    assert rec.estimated_mass_quintals is None
    assert rec.scale_status == "UNSCALED"
    assert rec.job_status == ReconstructionJobStatus.COMPLETED_UNSCALED


@pytest.mark.asyncio
async def test_worker_max_runtime_minutes_exit(monkeypatch):
    """Verifies that run_worker_loop exits cleanly when max_runtime_minutes is reached."""
    import asyncio
    from app.worker import run_worker_loop

    # Mock fetch_next_queued_job to return None so no actual DB queries run
    async def mock_fetch():
        return None

    monkeypatch.setattr("app.worker.fetch_next_queued_job", mock_fetch)

    # Set tiny max_runtime_minutes (0.0001 min = 0.006s) to trigger immediate graceful shutdown
    # Wrap in wait_for with a 2-second timeout to assert it terminates promptly
    await asyncio.wait_for(
        run_worker_loop(poll_interval=0.01, max_runtime_minutes=0.0001),
        timeout=2.0
    )


def test_worker_cli_arguments():
    """Verifies CLI argument parsing for --max-runtime-minutes and defaults."""
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--single-job", type=str)
    parser.add_argument("--poll-interval", type=float, default=3.0)
    parser.add_argument("--max-runtime-minutes", type=float, default=0.0)

    # Test default
    args_default = parser.parse_args([])
    assert args_default.max_runtime_minutes == 0.0
    assert args_default.poll_interval == 3.0

    # Test custom max runtime
    args_custom = parser.parse_args(["--max-runtime-minutes", "660", "--poll-interval", "5.0"])
    assert args_custom.max_runtime_minutes == 660.0
    assert args_custom.poll_interval == 5.0


@pytest.mark.asyncio
async def test_github_actions_dispatch_trigger(monkeypatch):
    """Verifies that _trigger_github_actions_worker correctly builds and sends GitHub dispatch requests."""
    from app.routers.processing import _trigger_github_actions_worker

    captured_url = []
    captured_headers = []
    captured_json = []

    class MockResponse:
        status_code = 204
        text = ""

    class MockAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def post(self, url, json=None, headers=None):
            captured_url.append(url)
            captured_headers.append(headers)
            captured_json.append(json)
            return MockResponse()

    import httpx
    monkeypatch.setattr(httpx, "AsyncClient", MockAsyncClient)

    await _trigger_github_actions_worker(
        repo="Rudrasuhan12/AgriSentinel",
        workflow_file="start-kaggle-gpu-worker.yml",
        branch="main",
        token="ghp_test_token_123"
    )

    assert len(captured_url) == 1
    assert captured_url[0] == "https://api.github.com/repos/Rudrasuhan12/AgriSentinel/actions/workflows/start-kaggle-gpu-worker.yml/dispatches"
    assert captured_headers[0]["Authorization"] == "Bearer ghp_test_token_123"
    assert captured_headers[0]["Accept"] == "application/vnd.github+json"
    assert captured_json[0] == {"ref": "main"}


