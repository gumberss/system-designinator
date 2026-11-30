from __future__ import annotations

from sqlalchemy import func, select

from evals_lab.db.models import Job, Run, RunCaseResult
from evals_lab.services import runs as run_service
from tests.conftest import drain, start_run


def test_migrations_seed_and_health(client):
    health = client.get("/api/health").json()
    assert health["status"] == "ok"
    assert health["database"]["dialect"] == "sqlite"
    assert health["providers"]["simulated"] is True
    assert {s["id"] for s in client.get("/api/systems").json()} >= {"travel-v1", "travel-v2", "travel-v3", "travel-openai"}
    assert len(client.get("/api/datasets").json()) == 4
    assert len(client.get("/api/evaluator-configs").json()) == 6
    evaluator_ids = {e["id"] for e in client.get("/api/evaluators").json()}
    assert {"budget", "grounded_ids", "llm_judge", "recall_at_k", "faithfulness", "argument_correctness"} <= evaluator_ids
    assert all("def " in e["source"] for e in client.get("/api/evaluators").json())


def test_seeding_is_idempotent(client):
    container = client.container
    container.initialize()
    assert len(client.get("/api/datasets").json()) == 4


def test_run_lifecycle_snapshot_and_metrics(client):
    run = start_run(client)
    assert run["status"] == "queued"
    assert run["progress"] == {"completed": 0, "total": 12}
    assert drain(client) == 1
    detail = client.get(f"/api/runs/{run['id']}").json()
    assert detail["status"] == "completed"
    assert detail["metrics"]["pass_rate"] == 1.0
    assert len(detail["results"]) == 12
    snapshot = detail["snapshot"]
    assert snapshot["dataset"]["version"] == 1 and len(snapshot["dataset"]["cases"]) == 12
    assert "{request}" in snapshot["system"]["prompt_template"] and snapshot["system"]["model"] == "sim-small"
    assert snapshot["evaluator_config"]["version"] == 1
    first = detail["results"][0]
    assert first["trace"]["spans"] and first["usage"]["latency_kind"] == "modeled"
    assert first["outcomes"] and all("explanation" in o for o in first["outcomes"])


def test_snapshot_is_immutable_after_dataset_changes(client):
    run = start_run(client)
    drain(client)
    dataset = client.get("/api/datasets/ds-travel-reco").json()
    cases = dataset["version"]["cases"][:3]
    assert client.post("/api/datasets/ds-travel-reco/versions", json={"cases": cases, "change_note": "trim"}).status_code == 201
    detail = client.get(f"/api/runs/{run['id']}").json()
    assert detail["snapshot"]["dataset"]["version"] == 1
    assert len(detail["snapshot"]["dataset"]["cases"]) == 12


def test_idempotent_run_creation(client):
    first = client.post("/api/runs", json={"system_version_id": "travel-v3", "dataset_id": "ds-travel-reco", "evaluator_config_id": "ec-reco-deterministic"},
                        headers={"Idempotency-Key": "ci-build-42"})
    second = client.post("/api/runs", json={"system_version_id": "travel-v3", "dataset_id": "ds-travel-reco", "evaluator_config_id": "ec-reco-deterministic"},
                         headers={"Idempotency-Key": "ci-build-42"})
    assert first.status_code == 202 and second.status_code == 200
    assert second.headers["Idempotent-Replay"] == "true"
    assert first.json()["id"] == second.json()["id"]
    conflict = client.post("/api/runs", json={"system_version_id": "travel-v1", "dataset_id": "ds-travel-reco", "evaluator_config_id": "ec-reco-deterministic"},
                           headers={"Idempotency-Key": "ci-build-42"})
    assert conflict.status_code == 409
    with client.container.db.session() as session:
        assert session.scalar(select(func.count()).select_from(Run)) == 1
        assert session.scalar(select(func.count()).select_from(Job)) == 1


def test_reexecution_never_duplicates_results(client):
    run = start_run(client)
    container = client.container
    # Simulate a crash after two cases: execute partially, then let the worker resume.
    with container.db.session() as session:
        snapshot = session.get(Run, run["id"]).snapshot
    from evals_lab.services.execution import execute_case

    for position, case in enumerate(snapshot["dataset"]["cases"][:2]):
        execution = execute_case("recommendation", snapshot["system"], case, "none", snapshot["evaluator_config"]["evaluators"], None, container.runtime)
        assert run_service._store_result(container.db, run["id"], position, case["id"], execution)
        assert not run_service._store_result(container.db, run["id"], position, case["id"], execution)
    drain(client)
    run_service.process_run(container.db, container.runtime, run["id"])
    with container.db.session() as session:
        assert session.scalar(select(func.count()).select_from(RunCaseResult).where(RunCaseResult.run_id == run["id"])) == 12
    assert client.get(f"/api/runs/{run['id']}").json()["status"] == "completed"


def test_transient_errors_are_retried_and_recorded(client):
    run = start_run(client, failure_mode="flaky_provider")
    drain(client)
    detail = client.get(f"/api/runs/{run['id']}").json()
    assert detail["status"] == "completed_with_errors"
    assert detail["metrics"]["retries"] > 0
    errored = [r for r in detail["results"] if r["status"] == "error"]
    retried = [r for r in detail["results"] if r["status"] == "completed" and r["attempts"] > 1]
    assert errored and retried
    assert "after retries" in errored[0]["error"]
    retry = client.post(f"/api/runs/{run['id']}/retry")
    assert retry.status_code == 202 and retry.json()["status"] == "queued"
    drain(client)
    again = client.get(f"/api/runs/{run['id']}").json()
    assert len(again["results"]) == 12
    actions = {e["action"] for e in client.get(f"/api/audit?entity_id={run['id']}").json()}
    assert {"run.requested", "run.started", "case.retried", "run.completed_with_errors", "run.retried"} <= actions


def test_job_failures_back_off_then_mark_run_failed(client):
    container = client.container

    def broken(_payload):
        raise RuntimeError("database unavailable")

    container.worker.handlers["evaluation_run"] = broken
    run = start_run(client)
    container.settings.retry_base_seconds = 0.0
    for _ in range(container.settings.job_max_attempts):
        container.worker.run_until_idle()
    detail = client.get(f"/api/runs/{run['id']}").json()
    assert detail["status"] == "failed"
    assert "database unavailable" in detail["error"]
    with container.db.session() as session:
        job = session.scalars(select(Job)).one()
        assert job.status == "dead" and job.attempts == container.settings.job_max_attempts


def test_cancel_queued_run(client):
    run = start_run(client)
    cancelled = client.post(f"/api/runs/{run['id']}/cancel").json()
    assert cancelled["status"] == "cancelled"
    assert drain(client) == 0
    assert client.post(f"/api/runs/{run['id']}/cancel").status_code == 409


def test_validation_errors(client):
    bad_failure = client.post("/api/runs", json={"system_version_id": "travel-v3", "dataset_id": "ds-travel-reco", "evaluator_config_id": "ec-reco-deterministic",
                                                 "failure_mode": "retrieval_miss"})
    assert bad_failure.status_code == 422 and "not available" in bad_failure.json()["error"]["message"]
    mismatch = client.post("/api/runs", json={"system_version_id": "travel-v3", "dataset_id": "ds-travel-rag", "evaluator_config_id": "ec-reco-deterministic"})
    assert mismatch.status_code == 422
    unconfigured = client.post("/api/runs", json={"system_version_id": "travel-openai", "dataset_id": "ds-travel-reco", "evaluator_config_id": "ec-reco-deterministic"})
    assert unconfigured.status_code == 422 and "not configured" in unconfigured.json()["error"]["message"]
    assert client.get("/api/runs/run_missing").status_code == 404


def test_regression_reveals_fixes_and_regressions(client):
    started = client.post("/api/regression", json={"dataset_id": "ds-travel-reco", "evaluator_config_id": "ec-reco-deterministic",
                                                   "baseline_system_version_id": "travel-v1", "candidate_system_version_id": "travel-v2"})
    assert started.status_code == 202
    comparison_id = started.json()["comparison_id"]
    assert client.get(f"/api/comparisons/{comparison_id}").json()["status"] == "pending"
    drain(client)
    comparison = client.get(f"/api/comparisons/{comparison_id}").json()
    assert comparison["status"] == "ready"
    assert comparison["verdict"] == "mixed"
    assert comparison["counts"]["regressed"] == 2
    assert comparison["counts"]["fixed"] >= 5
    regressed = {c["case_id"] for c in comparison["cases"] if c["change"] == "regressed"}
    assert regressed == {"reco-05", "reco-06"}
    amenities = next(e for e in comparison["evaluator_deltas"] if e["evaluator_id"] == "amenities")
    assert amenities["regressions"] == 2
    assert comparison["performance"]["cost_usd"]["candidate"] > comparison["performance"]["cost_usd"]["baseline"]
    assert "Do not ship" in comparison["recommendation"]


def test_judge_suite_runs_inside_experiments(client):
    run = start_run(client, evaluator_config_id="ec-reco-full", system_version_id="travel-v1")
    drain(client)
    detail = client.get(f"/api/runs/{run['id']}").json()
    judge = next(o for o in detail["results"][0]["outcomes"] if o["evaluator_id"] == "llm_judge")
    assert judge["details"]["judge"]["prompt"][0]["role"] == "system"
    assert set(judge["details"]["judge"]["scores"]) == {"relevance", "factual_accuracy", "faithfulness", "completeness", "instruction_following"}
    assert detail["metrics"]["judge_agreement"]["total"] == 12
