from __future__ import annotations

from collections.abc import Callable
from typing import Any

from tenacity import RetryCallState, Retrying, retry_if_exception_type, stop_after_attempt, wait_exponential

from evals_lab.config import Settings
from evals_lab.llm.base import ChatRequest, LLMProvider, LLMResponse, ProviderNotConfigured, TransientLLMError
from evals_lab.llm.http_providers import OllamaProvider, OpenAICompatibleProvider
from evals_lab.llm.pricing import has_pricing
from evals_lab.llm.simulated import SimulatedProvider


class ProviderRegistry:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        azure_url = ""
        if settings.azure_openai_endpoint and settings.azure_openai_deployment:
            azure_url = (
                f"{settings.azure_openai_endpoint.rstrip('/')}/openai/deployments/{settings.azure_openai_deployment}"
                f"/chat/completions?api-version={settings.azure_openai_api_version}"
            )
        self._providers: dict[str, LLMProvider] = {
            "simulated": SimulatedProvider(),
            "openai": OpenAICompatibleProvider(
                "openai",
                f"{settings.openai_base_url.rstrip('/')}/chat/completions",
                {"Authorization": f"Bearer {settings.openai_api_key}"} if settings.openai_api_key else {},
                settings.openai_model,
                settings.provider_timeout_seconds,
                configured=bool(settings.openai_api_key),
            ),
            "azure_openai": OpenAICompatibleProvider(
                "azure_openai",
                azure_url,
                {"api-key": settings.azure_openai_api_key or ""},
                settings.azure_openai_deployment or "",
                settings.provider_timeout_seconds,
                configured=bool(azure_url and settings.azure_openai_api_key),
                send_model=False,
            ),
            "ollama": OllamaProvider(settings.ollama_base_url, settings.ollama_model, settings.provider_timeout_seconds),
        }

    def register(self, provider: LLMProvider) -> None:
        self._providers[provider.name] = provider

    def is_available(self, name: str) -> bool:
        provider = self._providers.get(name)
        return bool(provider and provider.is_configured())

    def get_default_model(self, name: str) -> str:
        provider = self._providers.get(name)
        return provider.default_model if provider else ""

    def get(self, name: str) -> LLMProvider:
        provider = self._providers.get(name)
        if provider is None:
            raise ProviderNotConfigured(f"Unknown provider '{name}'")
        if not provider.is_configured():
            raise ProviderNotConfigured(f"Provider '{name}' is not configured. Set its EVALS_* environment variables (see README).")
        return provider

    def describe(self) -> list[dict[str, Any]]:
        notes = {
            "simulated": "Deterministic simulator. No network or credentials. Latency and cost are modeled.",
            "openai": "Set EVALS_OPENAI_API_KEY (and optionally EVALS_OPENAI_MODEL / EVALS_OPENAI_BASE_URL).",
            "azure_openai": "Set EVALS_AZURE_OPENAI_ENDPOINT, EVALS_AZURE_OPENAI_API_KEY, EVALS_AZURE_OPENAI_DEPLOYMENT.",
            "ollama": "Set EVALS_OLLAMA_BASE_URL (for example http://localhost:11434) and EVALS_OLLAMA_MODEL.",
        }
        result = []
        for name, provider in self._providers.items():
            models = list(getattr(provider, "models", [provider.default_model]))
            result.append(
                {
                    "name": name,
                    "configured": provider.is_configured(),
                    "default_model": provider.default_model,
                    "models": [m for m in models if m],
                    "pricing_known": {m: has_pricing(m) for m in models if m},
                    "notes": notes.get(name, ""),
                }
            )
        return result

    def chat_with_retry(
        self,
        provider_name: str,
        request: ChatRequest,
        max_attempts: int,
        base_delay: float,
        on_retry: Callable[[int, BaseException], None] | None = None,
    ) -> LLMResponse:
        provider = self.get(provider_name)
        attempt_counter = {"n": 0}

        def before_sleep(state: RetryCallState) -> None:
            if on_retry and state.outcome is not None and state.outcome.exception() is not None:
                on_retry(state.attempt_number, state.outcome.exception())

        retrying = Retrying(
            stop=stop_after_attempt(max_attempts),
            wait=wait_exponential(multiplier=base_delay, min=0, max=base_delay * 8),
            retry=retry_if_exception_type(TransientLLMError),
            reraise=True,
            before_sleep=before_sleep,
        )
        for attempt in retrying:
            with attempt:
                attempt_counter["n"] = attempt.retry_state.attempt_number
                response = provider.chat(request, attempt=attempt_counter["n"])
        response.attempts = attempt_counter["n"]
        return response
