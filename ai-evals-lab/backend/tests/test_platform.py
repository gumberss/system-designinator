from __future__ import annotations

from tests.conftest import drain, start_run


def test_dataset_versioning_diff_and_quality(client):
    created = client.post("/api/datasets", json={"name": "My dataset", "task_type": "recommendation", "cases": [
        {"input": "Find a hotel in Paris under $150.", "expected_city": "Paris", "max_price": 150, "expected_hotel_ids": ["H-102"], "category": "budget", "tags": ["budget"]},
    ]})
    assert created.status_code == 201
    dataset = created.json()
    assert dataset["current_version"] == 1 and dataset["version"]["cases"][0]["id"] == "case-01"
    cases = dataset["version"]["cases"] + [
        {"id": "neg-1", "input": "Hotel in Rome under $100.", "polarity": "negative", "expect_no_results": True, "category": "out-of-scope", "tags": ["negative"]},
        {"id": "dist-1", "input": "Near the Louvre in Paris.", "expected_city": "Paris", "landmark": "Louvre Museum", "max_distance_km": 1,
         "expected_hotel_ids": ["H-107"], "category": "distance", "tags": ["distance"]},
    ]
    updated = client.post(f"/api/datasets/{dataset['id']}/versions", json={"cases": cases, "change_note": "Add negative + distance"}).json()
    assert updated["current_version"] == 2 and len(updated["versions"]) == 2
    diff = client.get(f"/api/datasets/{dataset['id']}/diff?from=1&to=2").json()
    assert {c["id"] for c in diff["added"]} == {"neg-1", "dist-1"}
    assert client.get(f"/api/datasets/{dataset['id']}?version=1").json()["version"]["case_count"] == 1
    duplicate = client.post(f"/api/datasets/{dataset['id']}/versions", json={"cases": cases})
    assert duplicate.status_code == 422
    bad = client.get("/api/datasets/ds-bad-example/quality").json()
    good = client.get("/api/datasets/ds-travel-reco/quality").json()
    assert bad["grade"] == "weak" and good["score"] >= 80
    assert {c["id"] for c in bad["checks"] if c["status"] == "fail"} >= {"negatives", "duplicates", "measurable"}
    assert client.post("/api/datasets", json={"name": "x", "task_type": "nope", "cases": []}).status_code == 422
    assert client.post("/api/datasets", json={"name": "x", "task_type": "recommendation", "cases": [{"input": ""}]}).status_code == 422


def test_evaluator_config_versioning(client):
    config = client.post("/api/evaluator-configs", json={"name": "Budget only", "task_type": "recommendation", "evaluators": [{"evaluator_id": "budget"}]}).json()
    assert config["current_version"] == 1 and config["current"]["judge"] == {}
    v2 = client.post(f"/api/evaluator-configs/{config['id']}/versions", json={
        "evaluators": [{"evaluator_id": "budget"}, {"evaluator_id": "llm_judge"}], "judge": {"threshold": 0.8, "bias_profile": "leniency"}, "change_note": "Add judge"}).json()
    assert v2["current_version"] == 2 and v2["current"]["judge"]["threshold"] == 0.8
    assert client.post("/api/evaluator-configs", json={"name": "x", "task_type": "rag_qa", "evaluators": [{"evaluator_id": "budget"}]}).status_code == 422
    assert client.post("/api/evaluator-configs", json={"name": "x", "task_type": "recommendation", "evaluators": [{"evaluator_id": "missing"}]}).status_code == 422
    run = start_run(client, evaluator_config_id=config["id"], evaluator_config_version=1)
    drain(client)
    assert client.get(f"/api/runs/{run['id']}").json()["snapshot"]["evaluator_config"]["version"] == 1


def test_custom_system_version(client):
    created = client.post("/api/systems", json={"name": "My prompt", "prompt_template": "Be helpful. {request} {candidates} {schema}", "provider": "simulated",
                                                "model": "sim-large", "behavior": {"upsell_premium": True}})
    assert created.status_code == 201 and created.json()["available"] is True
    assert client.post("/api/systems", json={"name": "x", "prompt_template": "no placeholder", "provider": "simulated"}).status_code == 422
    assert client.post("/api/systems", json={"name": "x", "prompt_template": "{request}", "provider": "unknown"}).status_code == 422


def test_production_monitoring_alerts_and_promotion(client):
    simulated = client.post("/api/production/simulate", json={"count": 200, "hours": 24, "scenario": "hallucination_spike", "sample_rate": 0.6, "seed": 7})
    assert simulated.status_code == 201
    overview = client.get("/api/production/overview?hours=24").json()
    assert overview["totals"]["requests"] == 200
    assert overview["trend"] and overview["versions"]
    assert "hallucinations" in {a["id"] for a in overview["alerts"]}
    assert [s["stage"] for s in overview["pipeline"]] == ["traffic", "sampled", "judged", "flagged", "promoted"]
    hallucinated = client.get("/api/production/traces?filter=hallucinated").json()
    assert hallucinated
    trace = client.get(f"/api/production/traces/{hallucinated[0]['id']}").json()
    assert trace["online_eval"] and trace["derived_expectations"]["input"]
    assert client.post(f"/api/production/traces/{trace['id']}/feedback", json={"feedback": "down", "comment": "Fake hotel"}).json()["feedback"] == "down"
    promoted = client.post(f"/api/production/traces/{trace['id']}/promote", json={"dataset_id": "ds-travel-reco"})
    assert promoted.status_code == 201
    assert promoted.json()["dataset"]["current_version"] == 2
    assert "production-trace" in promoted.json()["case"]["tags"]
    assert client.post(f"/api/production/traces/{trace['id']}/promote", json={}).status_code == 422
    bad_deploy = client.post("/api/production/simulate", json={"count": 80, "scenario": "bad_deploy", "seed": 3}).json()
    assert bad_deploy["count"] == 80
    versions = {v["system_version_id"] for v in client.get("/api/production/overview").json()["versions"]}
    assert {"travel-v1", "travel-v3"} <= versions
    assert client.delete("/api/production/traces").json()["deleted"] == 280


def test_learning_path_unlocks_with_evidence(client):
    modules = client.get("/api/learning/modules").json()
    assert modules["modules"][0]["status"] == "available" and modules["modules"][1]["status"] == "locked"
    detail = client.get("/api/learning/modules/what-are-evals").json()
    assert "answer" not in detail["quiz"][0]
    assert client.post("/api/learning/modules/evaluation-datasets/check", json={"answers": {}}).status_code == 409
    early = client.post("/api/learning/modules/what-are-evals/check", json={"answers": {"q1": 1, "q2": 1}}).json()
    assert early["passed"] is False and not all(r["met"] for r in early["requirements"])
    client.post("/api/lab/unit-vs-eval", json={"variant": "valid_but_wrong"})
    client.post("/api/lab/unit-vs-eval", json={"variant": "paraphrased"})
    wrong_quiz = client.post("/api/learning/modules/what-are-evals/check", json={"answers": {"q1": 0, "q2": 1}}).json()
    assert wrong_quiz["passed"] is False and wrong_quiz["quiz"][0]["explanation"]
    done = client.post("/api/learning/modules/what-are-evals/check", json={"answers": {"q1": 1, "q2": 1}}).json()
    assert done["passed"] is True
    modules = client.get("/api/learning/modules").json()
    assert modules["modules"][0]["status"] == "completed" and modules["modules"][1]["status"] == "available"
    assert modules["next"] == "evaluation-datasets"
    assert len(client.get("/api/concepts").json()) >= 20
    client.post("/api/learning/reset")
    assert client.get("/api/learning/modules").json()["completed"] == 0


def test_learning_checks_use_real_runs(client):
    run = start_run(client, failure_mode="constraint")
    clean = start_run(client)
    drain(client)
    module = client.get("/api/learning/modules/deterministic-evaluators").json()
    statuses = {r["id"]: r["met"] for r in module["requirements"]}
    assert statuses == {"clean_deterministic_run": True, "caught_constraint_failure": True}
    assert run["id"] != clean["id"]


def test_spa_fallback_does_not_hide_api_404(tmp_path):
    from fastapi.testclient import TestClient

    from evals_lab.main import create_app
    from evals_lab.services.container import Container
    from tests.conftest import make_settings

    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>lab</html>")
    settings = make_settings(tmp_path, frontend_dist=str(dist))
    with TestClient(create_app(settings, Container(settings), configure_logs=False)) as client:
        assert client.get("/experiments/run_x").text == "<html>lab</html>"
        assert client.get("/api/nope").status_code == 404
        assert client.get("/api/health").json()["status"] == "ok"
