from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from evals_lab.config import Settings
from evals_lab.main import create_app
from evals_lab.services.container import Container


def make_settings(tmp_path: Path, **overrides: object) -> Settings:
    values = {
        "database_url": f"sqlite:///{(tmp_path / 'test.db').as_posix()}",
        "inline_worker": False,
        "retry_base_seconds": 0.0,
        "frontend_dist": str(tmp_path / "no-frontend"),
        "log_json": False,
        "log_level": "WARNING",
        "openai_api_key": None,
        "azure_openai_endpoint": None,
        "azure_openai_api_key": None,
        "ollama_base_url": None,
    }
    values.update(overrides)
    return Settings(**values)  # type: ignore[arg-type]


@pytest.fixture()
def container(tmp_path: Path) -> Iterator[Container]:
    instance = Container(make_settings(tmp_path))
    yield instance


@pytest.fixture()
def client(container: Container) -> Iterator[TestClient]:
    app = create_app(container.settings, container, configure_logs=False)
    with TestClient(app) as test_client:
        test_client.container = container  # type: ignore[attr-defined]
        yield test_client


def drain(client: TestClient) -> int:
    return client.container.worker.run_until_idle()  # type: ignore[attr-defined]


def start_run(client: TestClient, key: str | None = None, **overrides: object) -> dict:
    body = {"system_version_id": "travel-v3", "dataset_id": "ds-travel-reco", "evaluator_config_id": "ec-reco-deterministic", "failure_mode": "none"}
    body.update(overrides)
    headers = {"Idempotency-Key": key} if key else {}
    response = client.post("/api/runs", json=body, headers=headers)
    assert response.status_code in (200, 202), response.text
    return response.json()
