from __future__ import annotations

import hashlib

from evals_lab.llm.base import ChatRequest, LLMError, LLMResponse, TransientLLMError, estimate_tokens
from evals_lab.llm.pricing import cost_for

# Modeled latency profiles: (base milliseconds, milliseconds per output token).
LATENCY_PROFILES = {"sim-small": (140.0, 2.2), "sim-large": (520.0, 7.5)}


class SimulatedProvider:
    """A deterministic stand-in for a model.

    The application builds the same prompt it would send to a real model, and a deterministic
    simulator produces the answer. Tokens, cost, and latency are modeled so that experiments can
    teach regression, cost, and performance trade-offs without credentials or network access.
    """

    name = "simulated"
    default_model = "sim-small"
    models = ["sim-small", "sim-large"]

    def is_configured(self) -> bool:
        return True

    def chat(self, request: ChatRequest, attempt: int = 1) -> LLMResponse:
        if request.simulator is None:
            raise LLMError("The simulated provider requires a simulator for this request")
        if attempt <= request.simulated_transient_failures:
            raise TransientLLMError(f"Simulated 503 from model endpoint (attempt {attempt})")
        model = request.model or self.default_model
        text, tool_calls = request.simulator(request)
        prompt_text = "".join(message.content for message in request.messages)
        input_tokens = estimate_tokens(prompt_text) + 40 * len(request.tools)
        output_tokens = estimate_tokens(text) + 25 * len(tool_calls)
        base, per_token = LATENCY_PROFILES.get(model, (200.0, 3.0))
        jitter = int(hashlib.sha256(prompt_text.encode()).hexdigest()[:4], 16) % 60
        latency = base + per_token * output_tokens + jitter
        return LLMResponse(
            text=text,
            tool_calls=tool_calls,
            provider=self.name,
            model=model,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            latency_ms=latency,
            cost_usd=cost_for(model, input_tokens, output_tokens),
            latency_kind="modeled",
        )
