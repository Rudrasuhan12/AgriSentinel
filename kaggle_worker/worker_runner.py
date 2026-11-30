"""
AgriSentinel - Kaggle Headless Cloud GPU Photogrammetry Worker Runner

Executes inside a Kaggle Notebook / Script session backed by NVIDIA Tesla T4 GPU.
1. Safely loads cloud secrets from Kaggle UserSecretsClient into os.environ.
2. Clones the AgriSentinel repository (using GITHUB_TOKEN if private).
3. Installs dependencies and pycolmap-cuda12.
4. Verifies PyCOLMAP CUDA acceleration is available.
5. Launches backend/app/worker.py with --max-runtime-minutes 660 (11 hours).
"""

from __future__ import annotations
import os
import sys
import shutil
import subprocess
import logging

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] [KAGGLE-RUNNER] %(message)s"
)
logger = logging.getLogger("agrisentinel.kaggle")

# Repository configuration (Injected by GitHub Actions or overridden via environment)
TARGET_REPO = "GITHUB_REPOSITORY_PLACEHOLDER"
BRANCH = "main"

SECRET_KEYS = [
    "DATABASE_URL",
    "S3_BUCKET_NAME",
    "S3_REGION_NAME",
    "S3_ENDPOINT_URL",
    "S3_PUBLIC_BASE_URL",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "GITHUB_TOKEN"
]


def load_secrets():
    """Loads secrets into os.environ without printing secret values."""
    logger.info("Initializing Kaggle secrets...")
    secrets_client = None
    try:
        from kaggle_secrets import UserSecretsClient
        secrets_client = UserSecretsClient()
    except Exception as exc:
        logger.warning("kaggle_secrets module not available or running outside Kaggle: %s", exc)

    loaded_count = 0
    for key in SECRET_KEYS:
        val = ""
        if secrets_client is not None:
            try:
                val = secrets_client.get_secret(key)
            except Exception:
                val = ""
        if not val:
            val = os.environ.get(key, "")

        if val:
            os.environ[key] = val
            loaded_count += 1

    # Ensure storage backend is explicitly configured for cloud S3/R2
    os.environ["STORAGE_BACKEND"] = "s3"
    os.environ["PHOTOGRAMMETRY_WORKER_MODE"] = "queue"

    # Normalize DATABASE_URL for asyncpg if necessary
    db_url = os.environ.get("DATABASE_URL", "")
    if db_url.startswith("postgresql://"):
        os.environ["DATABASE_URL"] = db_url.replace("postgresql://", "postgresql+asyncpg://", 1)

    logger.info("Successfully loaded %d secret configuration keys into environment.", loaded_count)


def run_command_safe(cmd_args: list[str], cwd: str | None = None, sensitive_token: str = "") -> subprocess.CompletedProcess:
    """Executes a command and ensures sensitive tokens are never printed in logs or errors."""
    log_display = " ".join(cmd_args)
    if sensitive_token:
        log_display = log_display.replace(sensitive_token, "[REDACTED_TOKEN]")

    logger.info("Executing: %s", log_display)
    try:
        result = subprocess.run(cmd_args, cwd=cwd, check=True, text=True, capture_output=True)
        if result.stdout:
            sanitized_stdout = result.stdout.replace(sensitive_token, "[REDACTED_TOKEN]") if sensitive_token else result.stdout
            for line in sanitized_stdout.splitlines()[-20:]:
                logger.info("[CMD OUT] %s", line)
        return result
    except subprocess.CalledProcessError as exc:
        sanitized_err = exc.stderr.replace(sensitive_token, "[REDACTED_TOKEN]") if sensitive_token else exc.stderr
        logger.error("Command failed with exit code %d:\n%s", exc.returncode, sanitized_err)
        raise RuntimeError(f"Command '{log_display}' failed with exit code {exc.returncode}") from None


def setup_workspace() -> str:
    """Clones the repository and returns the repo directory path."""
    work_dir = os.path.abspath("/kaggle/working" if os.path.exists("/kaggle/working") else os.getcwd())
    repo_dir = os.path.join(work_dir, "agrisentinel_repo")

    if os.path.exists(repo_dir):
        logger.info("Existing repository found at %s. Cleaning up...", repo_dir)
        shutil.rmtree(repo_dir, ignore_errors=True)

    repo_slug = os.environ.get("GITHUB_REPOSITORY", TARGET_REPO)
    github_token = os.environ.get("GITHUB_TOKEN", "")

    if github_token and repo_slug != "GITHUB_REPOSITORY_PLACEHOLDER":
        clone_url = f"https://x-access-token:{github_token}@github.com/{repo_slug}.git"
    else:
        clone_url = f"https://github.com/{repo_slug}.git"

    logger.info("Cloning repository %s (branch: %s)...", repo_slug, BRANCH)
    run_command_safe(
        ["git", "clone", "--depth", "1", "--branch", BRANCH, clone_url, repo_dir],
        cwd=work_dir,
        sensitive_token=github_token
    )
    return repo_dir


def install_dependencies(repo_dir: str):
    """Installs required Python packages including pycolmap-cuda12."""
    backend_dir = os.path.join(repo_dir, "backend")
    req_file = os.path.join(backend_dir, "requirements.txt")

    logger.info("Installing requirements from %s...", req_file)
    run_command_safe([sys.executable, "-m", "pip", "install", "-q", "-r", req_file], cwd=backend_dir)

    logger.info("Installing pycolmap-cuda12 and verifying CUDA compatibility...")
    run_command_safe([sys.executable, "-m", "pip", "install", "-q", "pycolmap-cuda12>=4.2.1"], cwd=backend_dir)

    # Verify PyCOLMAP CUDA support
    verify_script = (
        "import pycolmap\n"
        "cuda_ok = pycolmap.has_cuda()\n"
        "print(f'PyCOLMAP Version: {pycolmap.__version__} | CUDA Enabled: {cuda_ok}')\n"
        "assert cuda_ok, 'PyCOLMAP installed without CUDA acceleration!'\n"
    )
    run_command_safe([sys.executable, "-c", verify_script], cwd=backend_dir)
    logger.info("PyCOLMAP CUDA 12 verification passed successfully.")


def launch_worker(repo_dir: str):
    """Launches the AgriSentinel worker daemon with max runtime of 660 minutes (11 hours)."""
    backend_dir = os.path.join(repo_dir, "backend")
    logger.info("Launching AgriSentinel worker inside %s...", backend_dir)

    worker_cmd = [
        sys.executable,
        "-m", "app.worker",
        "--poll-interval", "3.0",
        "--max-runtime-minutes", "660"
    ]

    # Run the worker process, streaming output directly to Kaggle notebook stdout
    process = subprocess.Popen(
        worker_cmd,
        cwd=backend_dir,
        env=os.environ
    )
    exit_code = process.wait()
    logger.info("AgriSentinel worker process exited with code %d.", exit_code)
    sys.exit(exit_code)


def main():
    logger.info("=== Starting AgriSentinel Kaggle Cloud GPU Worker ===")
    load_secrets()
    repo_dir = setup_workspace()
    install_dependencies(repo_dir)
    launch_worker(repo_dir)


if __name__ == "__main__":
    main()
