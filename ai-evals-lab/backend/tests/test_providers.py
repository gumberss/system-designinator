from __future__ import annotations

import json
import os
from typing import Any

import httpx
import pytest

from evals_lab.config import Settings
from evals_lab.llm.base import ChatMessage, ChatRequest, LLMResponse, ToolSpec, TransientLLMError
from evals_lab.llm.http_providers import OllamaProvider, OpenAICompatibleProvider
from evals_lab.llm.registry import ProviderRegistry
from evals_lab.observability.tracing import TraceRecorder
from evals_lab.services.execution import execute_case
from evals_lab.services.seed_data import RECOMMENDATION_CASES, SYSTEM_VERSIONS
from evals_lab.travel.runtime import Runtime


class FakeResponse:
    def __init__(self, status: int, payload: dict[str, Any]) -> None:
        self.status_code = status
        self._payload = payload
        self.text = json.dumps(payload)

    def json(self) -> dict[str, Any]:
        return self._payload


def test_openai_provider_parses_content_tool_calls_and_usage(monkeypatch):
    captured: dict[str, Any] = {}

    def fake_post(url, headers, json, timeout):  # noqa: A002
        captured.update(url=url, headers=headers, body=json)
        return FakeResponse(200, {"model": "gpt-4o-mini-2024", "usage": {"prompt_tokens": 1000, "completion_tokens": 500},
                                  "choices": [{"message": {"content": "", "tool_calls": [
                                      {"id": "call_1", "type": "function", "function": {"name": "SearchHotels", "arguments": "{\"city\": \"Paris\"}"}}]}}]})

    monkeypatch.setattr(httpx, "post", fake_post)
    provider = OpenAICompatibleProvider("openai", "https://example/v1/chat/completions", {"Authorization": "Bearer k"}, "gpt-4o-mini", 5, True)
    response = provider.chat(ChatRequest([ChatMessage("user", "hi")], tools=[ToolSpec("SearchHotels", "d", {"type": "object"})]))
    assert captured["body"]["model"] == "gpt-4o-mini" and captured["body"]["tools"][0]["function"]["name"] == "SearchHotels"
    assert response.tool_calls[0].arguments == {"city": "Paris"}
    assert response.input_tokens == 1000 and response.output_tokens == 500
    assert response.cost_usd == pytest.approx((1000 * 0.15 + 500 * 0.60) / 1_000_000)


def test_azure_provider_omits_model_and_uses_api_key(monkeypatch):
    captured: dict[str, Any] = {}

    def fake_post(url, headers, json, timeout):  # noqa: A002
        captured.update(url=url, headers=headers, body=json)
        return FakeResponse(200, {"choices": [{"message": {"content": "{}"}}], "usage": {}})

    monkeypatch.setattr(httpx, "post", fake_post)
    registry = ProviderRegistry(Settings(azure_openai_endpoint="https://res.openai.azure.com", azure_openai_api_key="secret", azure_openai_deployment="gpt4o"))
    registry.get("azure_openai").chat(ChatRequest([ChatMessage("user", "hi")], json_mode=True))
    assert "/openai/deployments/gpt4o/chat/completions?api-version=" in captured["url"]
    assert captured["headers"]["api-key"] == "secret" and "model" not in captured["body"]
    assert captured["body"]["response_format"] == {"type": "json_object"}


def test_transient_http_errors_are_retried(monkeypatch):
    calls = {"n": 0}

    def flaky(url, headers, json, timeout):  # noqa: A002
        calls["n"] += 1
        if calls["n"] < 3:
            return FakeResponse(503, {"error": "busy"})
        return FakeResponse(200, {"choices": [{"message": {"content": "ok"}}], "usage": {"prompt_tokens": 1, "completion_tokens": 1}})

    monkeypatch.setattr(httpx, "post", flaky)
    registry = ProviderRegistry(Settings(openai_api_key="k"))
    retries = []
    response = registry.chat_with_retry("openai", ChatRequest([ChatMessage("user", "hi")]), 3, 0.0, lambda attempt, error: retries.append(attempt))
    assert response.text == "ok" and response.attempts == 3 and retries == [1, 2]
    calls["n"] = -10
    with pytest.raises(TransientLLMError):
        registry.chat_with_retry("openai", ChatRequest([ChatMessage("user", "hi")]), 2, 0.0)


def test_ollama_provider(monkeypatch):
    def fake_post(url, headers, json, timeout):  # noqa: A002
        assert url.endswith("/api/chat") and json["stream"] is False and json["format"] == "json"
        return FakeResponse(200, {"message": {"content": "{\"a\": 1}"}, "prompt_eval_count": 10, "eval_count": 4})

    monkeypatch.setattr(httpx, "post", fake_post)
    response = OllamaProvider("http://localhost:11434", "llama3.1", 5).chat(ChatRequest([ChatMessage("user", "hi")], json_mode=True))
    assert response.text == "{\"a\": 1}" and response.input_tokens == 10 and response.cost_usd == 0


def test_unconfigured_providers_are_reported():
    described = {p["name"]: p for p in ProviderRegistry(Settings(openai_api_key=None, ollama_base_url=None, azure_openai_endpoint=None)).describe()}
    assert described["simulated"]["configured"] is True
    assert described["openai"]["configured"] is False and "EVALS_OPENAI_API_KEY" in described["openai"]["notes"]


class FakeLLM:
    """A 'real' provider stand-in that ignores simulators and answers from the prompt, like a live model would."""

    name = "fake"
    default_model = "fake-1"

    def is_configured(self) -> bool:
        return True

    def chat(self, request: ChatRequest, attempt: int = 1) -> LLMResponse:
        prompt = request.messages[-1].content
        assert "Candidate hotels" in prompt and "H-101" in prompt
        answer = {"intent": "hotel_search", "constraints": {"city": "Paris", "max_price": 200},
                  "recommendations": [{"hotel_id": "H-101", "name": "Eiffel Garden Hotel", "city": "Paris", "price_per_night": 185, "rating": 4.7,
                                       "distance_km": 0.38, "amenities": ["wifi"], "reason": "$185, 0.38 km away"}],
                  "caveats": [], "answer": "Eiffel Garden Hotel."}
        return LLMResponse(json.dumps(answer), [], self.name, self.default_model, 900, 120, 812.0, 0.0002)


def test_real_provider_path_end_to_end():
    registry = ProviderRegistry(Settings())
    registry.register(FakeLLM())
    runtime = Runtime(registry, 2, 0)
    system = {**next(s for s in SYSTEM_VERSIONS if s["id"] == "travel-v3"), "provider": "fake", "model": "fake-1"}
    execution = execute_case("recommendation", system, RECOMMENDATION_CASES[0], "none", [{"evaluator_id": "budget"}, {"evaluator_id": "grounded_claims"}], None, runtime)
    assert execution.status == "completed" and execution.passed is True
    assert execution.usage["latency_kind"] == "measured" and execution.usage["tokens"] == 1020
    llm_span = next(s for s in execution.trace["spans"] if s["kind"] == "llm")
    assert llm_span["attributes"]["provider"] == "fake" and "Candidate hotels" in llm_span["attributes"]["prompt"][1]["content"]


def test_trace_recorder_nests_spans():
    tracer = TraceRecorder()
    with tracer.span("parent") as parent:
        with tracer.span("child", kind="tool"):
            pass
    spans = tracer.to_dict()["spans"]
    assert spans[1]["parent_id"] == parent.span_id and spans[1]["kind"] == "tool"


@pytest.mark.postgres
@pytest.mark.skipif(not os.environ.get("EVALS_TEST_POSTGRES_URL"), reason="Set EVALS_TEST_POSTGRES_URL to run against PostgreSQL")
def test_full_flow_on_postgres(tmp_path):
    from sqlalchemy import text

    from evals_lab.db.base import Database
    from evals_lab.services.container import Container
    from tests.conftest import make_settings

    url = os.environ["EVALS_TEST_POSTGRES_URL"]
    database = Database(url)
    with database.engine.begin() as connection:
        connection.execute(text("DROP SCHEMA public CASCADE; CREATE SCHEMA public;"))
    container = Container(make_settings(tmp_path, database_url=url))
    container.initialize()
    from fastapi.testclient import TestClient

    from evals_lab.main import create_app
    from tests.conftest import start_run

    with TestClient(create_app(container.settings, container, configure_logs=False)) as client:
        run = start_run(client, key="pg-1")
        replay = start_run(client, key="pg-1")
        assert run["id"] == replay["id"]
        container.worker.run_until_idle()
        assert client.get(f"/api/runs/{run['id']}").json()["status"] == "completed"
