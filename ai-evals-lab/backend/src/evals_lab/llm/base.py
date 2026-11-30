from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Protocol


class LLMError(Exception):
    """A non-retryable model provider failure."""


class TransientLLMError(LLMError):
    """A retryable failure: rate limiting, timeouts, or 5xx responses."""


class ProviderNotConfigured(LLMError):
    pass


@dataclass
class ToolSpec:
    name: str
    description: str
    parameters: dict[str, Any]


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict[str, Any]


@dataclass
class ChatMessage:
    role: str
    content: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    tool_call_id: str | None = None
    name: str | None = None

    def to_openai(self) -> dict[str, Any]:
        message: dict[str, Any] = {"role": self.role, "content": self.content}
        if self.tool_calls:
            message["tool_calls"] = [
                {"id": call.id, "type": "function", "function": {"name": call.name, "arguments": json.dumps(call.arguments)}}
                for call in self.tool_calls
            ]
        if self.tool_call_id:
            message["tool_call_id"] = self.tool_call_id
        return message


# A simulator returns (text, tool_calls) for a chat request; it stands in for the model's reasoning.
Simulator = Callable[["ChatRequest"], tuple[str, list[ToolCall]]]


@dataclass
class ChatRequest:
    messages: list[ChatMessage]
    model: str | None = None
    temperature: float = 0.0
    json_mode: bool = False
    tools: list[ToolSpec] = field(default_factory=list)
    simulator: Simulator | None = None
    # Number of transient failures the simulated provider raises before succeeding (failure injection).
    simulated_transient_failures: int = 0


@dataclass
class LLMResponse:
    text: str
    tool_calls: list[ToolCall]
    provider: str
    model: str
    input_tokens: int
    output_tokens: int
    latency_ms: float
    cost_usd: float
    latency_kind: str = "measured"
    attempts: int = 1

    def to_dict(self) -> dict[str, Any]:
        return {
            "provider": self.provider,
            "model": self.model,
            "input_tokens": self.input_tokens,
            "output_tokens": self.output_tokens,
            "latency_ms": round(self.latency_ms, 2),
            "latency_kind": self.latency_kind,
            "cost_usd": round(self.cost_usd, 8),
            "attempts": self.attempts,
        }


class LLMProvider(Protocol):
    name: str
    default_model: str

    def is_configured(self) -> bool: ...

    def chat(self, request: ChatRequest, attempt: int = 1) -> LLMResponse: ...


def estimate_tokens(text: str) -> int:
    return max(1, len(text) // 4)
