from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_ROOT = Path(__file__).resolve().parents[2]
PROJECT_ROOT = BACKEND_ROOT.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="EVALS_", env_file=".env", extra="ignore")

    database_url: str = f"sqlite:///{(BACKEND_ROOT / 'data' / 'evals.db').as_posix()}"
    auto_migrate: bool = True
    seed_data: bool = True
    inline_worker: bool = True
    worker_poll_seconds: float = 0.5
    job_lease_seconds: int = 120
    job_max_attempts: int = 3
    case_max_attempts: int = 3
    retry_base_seconds: float = 0.2
    frontend_dist: str = str(PROJECT_ROOT / "frontend" / "dist")
    log_level: str = "INFO"
    log_json: bool = True
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    # Real model providers are opt-in; the simulated provider is always available.
    openai_api_key: str | None = None
    openai_base_url: str = "https://api.openai.com/v1"
    openai_model: str = "gpt-4o-mini"
    azure_openai_endpoint: str | None = None
    azure_openai_api_key: str | None = None
    azure_openai_deployment: str | None = None
    azure_openai_api_version: str = "2024-10-21"
    ollama_base_url: str | None = None
    ollama_model: str = "llama3.1"
    provider_timeout_seconds: float = 60.0


@lru_cache
def get_settings() -> Settings:
    return Settings()
