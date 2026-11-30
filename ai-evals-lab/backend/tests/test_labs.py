from __future__ import annotations

from tests.conftest import drain, start_run


def test_unit_tests_versus_evaluation(client):
    wrong = client.post("/api/lab/unit-vs-eval", json={"variant": "valid_but_wrong"}).json()
    assert wrong["unit_tests"][0]["passed"] is True
    assert wrong["evaluation"]["passed"] is False
    paraphrased = client.post("/api/lab/unit-vs-eval", json={"variant": "paraphrased"}).json()
    assert paraphrased["unit_tests"][1]["passed"] is False
    assert paraphrased["evaluation"]["passed"] is True
    assert client.post("/api/lab/unit-vs-eval", json={"variant": "nope"}).status_code == 422


def test_playground_try_derives_expectations(client):
    result = client.post("/api/lab/try", json={"input": "Find me a hotel in Paris, close to the Eiffel Tower, under $200 per night.", "failure_mode": "hallucination"}).json()
    assert result["expectations_derived"] is True
    assert result["case"]["max_price"] == 200
    failing = {o["evaluator_id"] for o in result["outcomes"] if o["passed"] is False}
    assert "grounded_ids" in failing


def test_rag_lab_separates_retrieval_and_generation(client):
    healthy = client.post("/api/lab/rag", json={"case_id": "rag-01"}).json()
    assert healthy["diagnosis"]["stage"] == "healthy"
    assert any(d["relevant"] for d in healthy["stages"]["retrieval"]["documents"])
    miss = client.post("/api/lab/rag", json={"case_id": "rag-01", "failure_mode": "retrieval_miss"}).json()
    assert miss["diagnosis"]["stage"] == "retrieval"
    assert next(o for o in miss["retrieval_outcomes"] if o["evaluator_id"] == "recall_at_k")["score"] == 0
    unfaithful = client.post("/api/lab/rag", json={"case_id": "rag-01", "failure_mode": "unfaithful_generation"}).json()
    assert unfaithful["diagnosis"]["stage"] == "generation"
    assert next(o for o in unfaithful["retrieval_outcomes"] if o["evaluator_id"] == "recall_at_k")["score"] == 1
    assert any(not c["supported"] for c in unfaithful["stages"]["generation"]["claims"])


def test_agent_lab_correct_answer_wrong_path(client):
    clean = client.post("/api/lab/agent", json={"case_id": "agent-01"}).json()
    assert clean["passed"] is True and clean["final"]["hotel_id"] == "H-101"
    assert [s["tool"] for s in clean["steps"]][0] == "SearchHotels"
    detour = client.post("/api/lab/agent", json={"case_id": "agent-01", "failure_mode": "wrong_path"}).json()
    assert detour["verdicts"]["final_answer_only"] is True
    assert detour["verdicts"]["full_trajectory"] is False
    failing = {o["evaluator_id"] for o in detour["trajectory_outcomes"] if o["passed"] is False}
    assert {"argument_correctness", "unnecessary_calls"} <= failing
    skipped = client.post("/api/lab/agent", json={"case_id": "agent-02", "failure_mode": "skipped_tool"}).json()
    assert skipped["final"]["hotel_id"] != "H-102"


def test_agent_run_with_trajectory_suite(client):
    run = start_run(client, dataset_id="ds-travel-agent", evaluator_config_id="ec-agent-trajectory", failure_mode="wrong_path")
    naive = start_run(client, dataset_id="ds-travel-agent", evaluator_config_id="ec-agent-final-only", failure_mode="wrong_path")
    drain(client)
    full = client.get(f"/api/runs/{run['id']}").json()["metrics"]["pass_rate"]
    final_only = client.get(f"/api/runs/{naive['id']}").json()["metrics"]["pass_rate"]
    assert final_only > full


def test_judge_lab_calibration_and_consistency(client):
    single = client.post("/api/lab/judge", json={"case_id": "reco-01", "system_version_id": "travel-v1"}).json()
    assert single["judge"]["raw_output"].startswith("{")
    assert single["judge"]["prompt_version"] == "judge-v1"
    strict = client.post("/api/lab/judge/calibration", json={}).json()
    assert strict["metrics"]["fp"] == 0 and strict["metrics"]["fn"] == 0
    biased = client.post("/api/lab/judge/calibration", json={"judge": {"bias_profile": "verbosity"}}).json()
    assert biased["metrics"]["fp"] >= 3
    assert all(i["answer_length"] > 200 for i in biased["items"] if i["outcome"] == "FP")
    noisy = client.post("/api/lab/judge/consistency", json={"case_id": "reco-01", "system_version_id": "travel-v2", "samples": 12, "temperature": 0.8}).json()
    assert noisy["stats"]["stdev"] > 0
    stable = client.post("/api/lab/judge/consistency", json={"case_id": "reco-01", "samples": 4, "temperature": 0}).json()
    assert stable["stats"]["stdev"] == 0


def test_metrics_lab(client):
    result = client.post("/api/lab/metrics", json={"tp": 2, "fp": 1, "fn": 8, "tn": 89}).json()
    assert result["accuracy"] == 0.91 and result["recall"] == 0.2
    assert result["notes"]
    items = client.post("/api/lab/metrics", json={"items": [{"predicted": True, "actual": True}, {"predicted": False, "actual": True}]}).json()
    assert items["recall"] == 0.5


def test_presets_and_catalog(client):
    presets = client.get("/api/lab/presets").json()
    assert {"hallucination", "constraint", "tool"} <= {p["id"] for p in presets["failure_modes"]}
    catalog = client.get("/api/catalog").json()
    assert any(h["data_issues"] for h in catalog["hotels"])
    assert len(catalog["documents"]) >= 20
