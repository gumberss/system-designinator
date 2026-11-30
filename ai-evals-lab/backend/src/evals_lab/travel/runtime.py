"""Shared runtime for the AI application under test."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any

from evals_lab.llm.base import ChatRequest, LLMResponse
from evals_lab.llm.registry import ProviderRegistry
from evals_lab.observability.tracing import TraceRecorder


@dataclass
class Runtime:
    registry: ProviderRegistry
    max_attempts: int = 3
    retry_base_seconds: float = 0.2


@dataclass
class Usage:
    provider: str = ""
    model: str = ""
    calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    latency_ms: float = 0.0
    latency_kind: str = "measured"
    cost_usd: float = 0.0
    attempts: int = 0
    retries: list[dict[str, Any]] = field(default_factory=list)

    def add(self, response: LLMResponse) -> None:
        self.provider, self.model, self.latency_kind = response.provider, response.model, response.latency_kind
        self.calls += 1
        self.input_tokens += response.input_tokens
        self.output_tokens += response.output_tokens
        self.latency_ms += response.latency_ms
        self.cost_usd += response.cost_usd
        self.attempts += response.attempts

    @property
    def tokens(self) -> int:
        return self.input_tokens + self.output_tokens

    def to_dict(self) -> dict[str, Any]:
        return {
            "provider": self.provider,
            "model": self.model,
            "calls": self.calls,
            "input_tokens": self.input_tokens,
            "output_tokens": self.output_tokens,
            "tokens": self.tokens,
            "latency_ms": round(self.latency_ms, 2),
            "latency_kind": self.latency_kind,
            "cost_usd": round(self.cost_usd, 8),
            "attempts": self.attempts,
            "retries": self.retries,
        }


@dataclass
class AppResult:
    output: dict[str, Any]
    usage: Usage
    context: dict[str, Any] = field(default_factory=dict)


def call_model(runtime: Runtime, system: dict[str, Any], request: ChatRequest, usage: Usage, tracer: TraceRecorder, span_name: str = "llm.chat") -> LLMResponse:
    request.model = request.model or system["model"]
    with tracer.span(span_name, kind="llm", provider=system["provider"], model=request.model, prompt_version=system.get("prompt_version")) as span:
        span.set(prompt=[{"role": m.role, "content": m.content[:4000]} for m in request.messages if m.role in {"system", "user"}][:2])

        def on_retry(attempt: int, error: BaseException) -> None:
            event = {"attempt": attempt, "error": str(error)}
            usage.retries.append(event)
            span.event("retry", **event)

        response = runtime.registry.chat_with_retry(system["provider"], request, runtime.max_attempts, runtime.retry_base_seconds, on_retry)
        span.set(**response.to_dict(), completion=response.text[:4000], tool_calls=[{"name": c.name, "arguments": c.arguments} for c in response.tool_calls])
    usage.add(response)
    return response


def parse_json_output(text: str) -> dict[str, Any]:
    try:
        value = json.loads(text)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", text, re.DOTALL)
        if not match:
            return {"_parse_error": "Model output is not JSON", "_raw": text}
        try:
            value = json.loads(match.group(0))
        except json.JSONDecodeError as exc:
            return {"_parse_error": f"Invalid JSON: {exc}", "_raw": text}
    if not isinstance(value, dict):
        return {"_parse_error": "Model output is JSON but not an object", "_raw": text}
    return value


def behavior(system: dict[str, Any], key: str, default: Any) -> Any:
    return (system.get("behavior") or {}).get(key, default)
