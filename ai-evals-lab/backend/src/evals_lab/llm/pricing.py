from __future__ import annotations

# USD per 1M tokens (input, output). Simulated prices are fictional and exist only to teach cost trade-offs.
PRICING: dict[str, tuple[float, float]] = {
    "sim-small": (0.20, 0.80),
    "sim-large": (2.50, 10.00),
    "gpt-4o-mini": (0.15, 0.60),
    "gpt-4o": (2.50, 10.00),
    "gpt-4.1-mini": (0.40, 1.60),
    "gpt-4.1": (2.00, 8.00),
    "gpt-4.1-nano": (0.10, 0.40),
}


def cost_for(model: str, input_tokens: int, output_tokens: int) -> float:
    if model not in PRICING:
        return 0.0
    price_in, price_out = PRICING[model]
    return (input_tokens * price_in + output_tokens * price_out) / 1_000_000


def has_pricing(model: str) -> bool:
    return model in PRICING
