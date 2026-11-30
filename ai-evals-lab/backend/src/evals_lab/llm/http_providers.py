from __future__ import annotations

import json
import time
import uuid
from typing import Any

import httpx

from evals_lab.llm.base import ChatRequest, LLMError, LLMResponse, ProviderNotConfigured, ToolCall, TransientLLMError
from evals_lab.llm.pricing import cost_for

TRANSIENT_STATUS = {408, 409, 429, 500, 502, 503, 504}


def _tools_payload(request: ChatRequest) -> list[dict[str, Any]]:
    return [{"type": "function", "function": {"name": t.name, "description": t.description, "parameters": t.parameters}} for t in request.tools]


def _post(client_timeout: float, url: str, headers: dict[str, str], body: dict[str, Any]) -> dict[str, Any]:
    try:
        response = httpx.post(url, headers=headers, json=body, timeout=client_timeout)
    except (httpx.TimeoutException, httpx.TransportError) as exc:
        raise TransientLLMError(f"Network error calling model provider: {exc}") from exc
    if response.status_code in TRANSIENT_STATUS:
        raise TransientLLMError(f"Provider returned HTTP {response.status_code}: {response.text[:300]}")
    if response.status_code >= 400:
        raise LLMError(f"Provider returned HTTP {response.status_code}: {response.text[:300]}")
    return response.json()


def _parse_tool_calls(raw_calls: list[dict[str, Any]] | None) -> list[ToolCall]:
    calls: list[ToolCall] = []
    for raw in raw_calls or []:
        function = raw.get("function", {})
        arguments = function.get("arguments") or {}
        if isinstance(arguments, str):
            try:
                arguments = json.loads(arguments) if arguments.strip() else {}
            except json.JSONDecodeError:
                arguments = {"_unparseable": arguments}
        calls.append(ToolCall(id=raw.get("id") or f"call_{uuid.uuid4().hex[:8]}", name=function.get("name", ""), arguments=arguments))
    return calls


class OpenAICompatibleProvider:
    """OpenAI Chat Completions API; also used for Azure OpenAI deployments."""

    def __init__(self, name: str, url: str, headers: dict[str, str], default_model: str, timeout: float, configured: bool, send_model: bool = True) -> None:
        self.name = name
        self._url = url
        self._headers = headers
        self.default_model = default_model
        self._timeout = timeout
        self._configured = configured
        self._send_model = send_model
        self.models = [default_model] if default_model else []

    def is_configured(self) -> bool:
        return self._configured

    def chat(self, request: ChatRequest, attempt: int = 1) -> LLMResponse:
        if not self._configured:
            raise ProviderNotConfigured(f"Provider '{self.name}' is not configured")
        model = request.model or self.default_model
        body: dict[str, Any] = {"messages": [m.to_openai() for m in request.messages], "temperature": request.temperature}
        if self._send_model:
            body["model"] = model
        if request.json_mode and not request.tools:
            body["response_format"] = {"type": "json_object"}
        if request.tools:
            body["tools"] = _tools_payload(request)
        started = time.perf_counter()
        data = _post(self._timeout, self._url, self._headers, body)
        latency = (time.perf_counter() - started) * 1000
        try:
            message = data["choices"][0]["message"]
        except (KeyError, IndexError) as exc:
            raise LLMError(f"Unexpected provider response shape: {str(data)[:300]}") from exc
        usage = data.get("usage") or {}
        input_tokens = int(usage.get("prompt_tokens", 0))
        output_tokens = int(usage.get("completion_tokens", 0))
        reported_model = data.get("model") or model
        return LLMResponse(
            text=message.get("content") or "",
            tool_calls=_parse_tool_calls(message.get("tool_calls")),
            provider=self.name,
            model=reported_model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            latency_ms=latency,
            cost_usd=cost_for(model, input_tokens, output_tokens),
        )


class OllamaProvider:
    name = "ollama"

    def __init__(self, base_url: str | None, default_model: str, timeout: float) -> None:
        self._base_url = (base_url or "").rstrip("/")
        self.default_model = default_model
        self._timeout = timeout
        self.models = [default_model]

    def is_configured(self) -> bool:
        return bool(self._base_url)

    def chat(self, request: ChatRequest, attempt: int = 1) -> LLMResponse:
        if not self.is_configured():
            raise ProviderNotConfigured("Provider 'ollama' is not configured")
        model = request.model or self.default_model
        messages = []
        for message in request.messages:
            item: dict[str, Any] = {"role": message.role, "content": message.content}
            if message.tool_calls:
                item["tool_calls"] = [{"function": {"name": c.name, "arguments": c.arguments}} for c in message.tool_calls]
            messages.append(item)
        body: dict[str, Any] = {"model": model, "messages": messages, "stream": False, "options": {"temperature": request.temperature}}
        if request.json_mode and not request.tools:
            body["format"] = "json"
        if request.tools:
            body["tools"] = _tools_payload(request)
        started = time.perf_counter()
        data = _post(self._timeout, f"{self._base_url}/api/chat", {}, body)
        latency = (time.perf_counter() - started) * 1000
        message = data.get("message") or {}
        return LLMResponse(
            text=message.get("content") or "",
            tool_calls=_parse_tool_calls(message.get("tool_calls")),
            provider=self.name,
            model=model,
            input_tokens=int(data.get("prompt_eval_count", 0)),
            output_tokens=int(data.get("eval_count", 0)),
            latency_ms=latency,
            cost_usd=0.0,
        )
