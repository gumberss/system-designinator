"""A tool-using travel agent. The same loop runs with the simulated policy or a real model."""
from __future__ import annotations

import json
import time
import uuid
from typing import Any

from evals_lab.llm.base import ChatMessage, ChatRequest, ToolCall, ToolSpec
from evals_lab.observability.tracing import TraceRecorder
from evals_lab.travel.catalog import CITIES, HOTELS_BY_ID, HOTELS, distance_to, is_available, landmark_by_name
from evals_lab.travel.parsing import TravelConstraints, parse_request
from evals_lab.travel.runtime import AppResult, Runtime, Usage, call_model, parse_json_output

TOOLS: list[ToolSpec] = [
    ToolSpec("SearchHotels", "Search hotels in a city with optional filters.", {
        "type": "object",
        "properties": {
            "city": {"type": "string"},
            "max_price": {"type": "number"},
            "min_rating": {"type": "number"},
            "amenities": {"type": "array", "items": {"type": "string"}},
        },
        "required": ["city"],
    }),
    ToolSpec("GetHotelDetails", "Get full details for one hotel.", {
        "type": "object", "properties": {"hotel_id": {"type": "string"}}, "required": ["hotel_id"],
    }),
    ToolSpec("CalculateDistance", "Distance in km between a hotel and a landmark.", {
        "type": "object", "properties": {"hotel_id": {"type": "string"}, "landmark": {"type": "string"}}, "required": ["hotel_id", "landmark"],
    }),
    ToolSpec("CheckAvailability", "Check whether a hotel is available for a stay.", {
        "type": "object",
        "properties": {"hotel_id": {"type": "string"}, "check_in": {"type": "string", "description": "YYYY-MM-DD"}, "nights": {"type": "integer"}},
        "required": ["hotel_id", "check_in"],
    }),
]
TOOL_NAMES = [tool.name for tool in TOOLS]

AGENT_SYSTEM_PROMPT = (
    "You are a travel booking agent. Use the tools to find the single best hotel for the request. "
    "Respect every explicit constraint (city, budget, distance to landmarks, rating, amenities, dates). "
    "Verify facts with tools instead of guessing. Avoid unnecessary or repeated tool calls. "
    'When finished, reply with JSON only: {"hotel_id": string|null, "name": string|null, "price_per_night": number|null, '
    '"distance_km": number|null, "available": boolean|null, "reason": string}'
)


class ToolError(Exception):
    pass


def execute_tool(name: str, arguments: dict[str, Any]) -> Any:
    if name == "SearchHotels":
        city = str(arguments.get("city") or "")
        match = next((c for c in CITIES if c.lower() == city.lower()), None)
        if match is None:
            raise ToolError(f"Unknown city '{city}'")
        results = [h for h in HOTELS if h.city == match]
        if arguments.get("max_price") is not None:
            results = [h for h in results if h.price_per_night <= float(arguments["max_price"])]
        if arguments.get("min_rating") is not None:
            results = [h for h in results if h.rating is not None and h.rating >= float(arguments["min_rating"])]
        for amenity in arguments.get("amenities") or []:
            results = [h for h in results if amenity in h.amenities]
        return [{"hotel_id": h.id, "name": h.name, "price_per_night": h.price_per_night, "rating": h.rating} for h in results]
    if name == "GetHotelDetails":
        hotel = HOTELS_BY_ID.get(str(arguments.get("hotel_id")))
        if hotel is None:
            raise ToolError(f"Unknown hotel_id '{arguments.get('hotel_id')}'")
        return {k: v for k, v in hotel.to_dict().items() if k not in {"data_issues"}}
    if name == "CalculateDistance":
        hotel = HOTELS_BY_ID.get(str(arguments.get("hotel_id")))
        landmark = landmark_by_name(str(arguments.get("landmark") or ""))
        if hotel is None:
            raise ToolError(f"Unknown hotel_id '{arguments.get('hotel_id')}'")
        if landmark is None:
            raise ToolError(f"Unknown landmark '{arguments.get('landmark')}'")
        return {"hotel_id": hotel.id, "landmark": landmark.name, "distance_km": distance_to(hotel, landmark)}
    if name == "CheckAvailability":
        hotel_id = str(arguments.get("hotel_id"))
        if hotel_id not in HOTELS_BY_ID:
            raise ToolError(f"Unknown hotel_id '{hotel_id}'")
        check_in = str(arguments.get("check_in") or "")
        nights = int(arguments.get("nights") or 1)
        return {"hotel_id": hotel_id, "check_in": check_in, "nights": nights, "available": is_available(hotel_id, check_in, nights)}
    raise ToolError(f"Unknown tool '{name}'")


def _history(messages: list[ChatMessage]) -> list[tuple[str, dict[str, Any], Any]]:
    results = {m.tool_call_id: m.content for m in messages if m.role == "tool"}
    history = []
    for message in messages:
        for call in message.tool_calls:
            raw = results.get(call.id)
            history.append((call.name, call.arguments, json.loads(raw) if raw else None))
    return history


def _call(name: str, **arguments: Any) -> ToolCall:
    return ToolCall(id=f"call_{uuid.uuid4().hex[:8]}", name=name, arguments={k: v for k, v in arguments.items() if v not in (None, [], "")})


def _ok(result: Any) -> bool:
    return not (isinstance(result, dict) and "error" in result)


class SimulatedAgentPolicy:
    """Deterministic policy that decides the next tool call from the conversation so far."""

    def __init__(self, constraints: TravelConstraints, failure_mode: str) -> None:
        self.c = constraints
        self.mode = failure_mode

    def __call__(self, request: ChatRequest) -> tuple[str, list[ToolCall]]:
        history = _history(request.messages)
        decision = self.next_action(history)
        if isinstance(decision, ToolCall):
            return "", [decision]
        return json.dumps(decision), []

    def _count(self, history: list[tuple[str, dict[str, Any], Any]], name: str, **args: Any) -> int:
        return sum(1 for n, a, _ in history if n == name and all(a.get(k) == v for k, v in args.items()))

    def next_action(self, history: list[tuple[str, dict[str, Any], Any]]) -> ToolCall | dict[str, Any]:
        c, mode = self.c, self.mode
        city = c.city or "Paris"
        landmark = landmark_by_name(c.landmark)
        searches = [(a, r) for n, a, r in history if n == "SearchHotels"]

        # Step 1: search. Failure modes alter the arguments or take detours.
        if mode == "wrong_path" and len(searches) < 3:
            if not searches:
                return _call("SearchHotels", city=next(x for x in CITIES if x != city))
            if len(searches) == 1:
                return _call("SearchHotels", city=city)
            over = [r for r in searches[1][1] or [] if c.max_price is not None and r["price_per_night"] > c.max_price]
            if over and not self._count(history, "GetHotelDetails", hotel_id=over[0]["hotel_id"]):
                return _call("GetHotelDetails", hotel_id=over[0]["hotel_id"])
            return _call("SearchHotels", city=city, max_price=c.max_price, min_rating=c.min_rating, amenities=c.amenities)
        if not searches:
            search_city = next(x for x in CITIES if x != city) if mode == "tool" else city
            max_price = None if mode == "constraint" else c.max_price
            return _call("SearchHotels", city=search_city, max_price=max_price, min_rating=c.min_rating, amenities=c.amenities)
        if mode == "hallucination":
            return {"hotel_id": "H-999", "name": "Le Petit Palais Imaginaire", "price_per_night": 120, "distance_km": 0.2,
                    "available": True, "reason": "Exclusive partner rate with a rooftop pool."}

        results = searches[-1][1] if isinstance(searches[-1][1], list) else []

        # Step 2: measure distances for every result when a landmark matters.
        distances: dict[str, float] = {}
        if landmark and mode != "skipped_tool":
            for result in results:
                found = [r for n, a, r in history if n == "CalculateDistance" and a.get("hotel_id") == result["hotel_id"] and _ok(r)]
                if not found:
                    return _call("CalculateDistance", hotel_id=result["hotel_id"], landmark=landmark.name)
                distances[result["hotel_id"]] = found[-1]["distance_km"]

        ranked = list(results)
        if distances and c.max_distance_km is not None and mode != "constraint":
            ranked = [r for r in ranked if distances[r["hotel_id"]] <= c.max_distance_km]
        ranked.sort(key=lambda r: (-(r.get("rating") or 0.0), distances.get(r["hotel_id"], 0.0), r["price_per_night"]))

        # Step 3: inspect the best candidate and, when dates are given, verify availability (falling back if needed).
        availability: bool | None = None
        chosen = None
        for index, candidate in enumerate(ranked):
            needed = 2 if mode == "redundant_calls" or (mode == "wrong_path" and index == 0) else 1
            if self._count(history, "GetHotelDetails", hotel_id=candidate["hotel_id"]) < needed:
                return _call("GetHotelDetails", hotel_id=candidate["hotel_id"])
            if c.check_in:
                checks = [r for n, a, r in history if n == "CheckAvailability" and a.get("hotel_id") == candidate["hotel_id"] and _ok(r)]
                if not checks:
                    return _call("CheckAvailability", hotel_id=candidate["hotel_id"], check_in=c.check_in, nights=c.nights or 1)
                if not checks[-1]["available"]:
                    continue
                availability = True
            chosen = candidate
            break

        if chosen is None:
            return {"hotel_id": None, "name": None, "price_per_night": None, "distance_km": None, "available": None,
                    "reason": "No hotel satisfies every constraint."}
        reason = f"Best match in {city}"
        if c.max_price is not None:
            reason += f" at ${chosen['price_per_night']} per night"
        if chosen["hotel_id"] in distances and landmark:
            reason += f", {distances[chosen['hotel_id']]} km from {landmark.name}"
        return {"hotel_id": chosen["hotel_id"], "name": chosen["name"], "price_per_night": chosen["price_per_night"],
                "distance_km": distances.get(chosen["hotel_id"]), "available": availability, "reason": reason + "."}


def run_agent(system: dict[str, Any], request_text: str, failure_mode: str, runtime: Runtime, tracer: TraceRecorder, max_steps: int = 20, transient_failures: int = 0) -> AppResult:
    usage = Usage()
    constraints = parse_request(request_text)
    policy = SimulatedAgentPolicy(constraints, failure_mode)
    messages = [ChatMessage("system", AGENT_SYSTEM_PROMPT), ChatMessage("user", request_text)]
    steps: list[dict[str, Any]] = []
    final: dict[str, Any] | None = None
    with tracer.span("travel_agent", kind="agent", system_version=system["id"], failure_mode=failure_mode):
        for turn in range(1, max_steps + 1):
            request = ChatRequest(messages=list(messages), tools=TOOLS, simulator=policy, simulated_transient_failures=transient_failures if turn == 1 else 0)
            response = call_model(runtime, system, request, usage, tracer, f"llm.agent_turn_{turn}")
            if not response.tool_calls:
                final = parse_json_output(response.text)
                break
            messages.append(ChatMessage("assistant", response.text, tool_calls=response.tool_calls))
            for call in response.tool_calls:
                started = time.perf_counter()
                with tracer.span(f"tool.{call.name}", kind="tool", arguments=call.arguments) as span:
                    try:
                        result: Any = execute_tool(call.name, call.arguments)
                        error = None
                    except (ToolError, ValueError, TypeError) as exc:
                        result, error = {"error": str(exc)}, str(exc)
                        span.status = "error"
                    span.set(result=result)
                steps.append({"index": len(steps) + 1, "tool": call.name, "arguments": call.arguments, "result": result, "error": error,
                              "latency_ms": round((time.perf_counter() - started) * 1000, 3)})
                messages.append(ChatMessage("tool", json.dumps(result), tool_call_id=call.id, name=call.name))
        else:
            final = {"hotel_id": None, "reason": f"Agent stopped after {max_steps} steps without a final answer.", "_step_limit": True}
    final = final or {}
    answer = final.get("reason", "")
    if final.get("name"):
        answer = f"I recommend {final['name']} (${final.get('price_per_night')}/night). {final.get('reason', '')}"
    output = {"final": final, "answer": answer, "steps": steps, "tool_calls": len(steps)}
    return AppResult(output=output, usage=usage, context={"constraints": constraints.to_dict()})
