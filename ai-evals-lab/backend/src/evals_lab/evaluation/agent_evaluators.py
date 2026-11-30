"""Agent evaluators: evaluate the trajectory (tools, arguments, order, efficiency), not only the answer."""
from __future__ import annotations

import json
from typing import Any

from evals_lab.evaluation.base import EvalContext, EvalOutcome, evaluator, outcome, skip
from evals_lab.travel.catalog import HOTELS_BY_ID, distance_to, landmark_by_name

AGENT = ("agent",)


def _steps(ctx: EvalContext) -> list[dict[str, Any]]:
    return [s for s in ctx.output.get("steps") or [] if isinstance(s, dict)]


def _final(ctx: EvalContext) -> dict[str, Any]:
    final = ctx.output.get("final")
    return final if isinstance(final, dict) else {}


@evaluator("tool_selection", "Tool selection", "agent_trajectory", AGENT,
           "Did the agent use every tool the task requires (and only known tools)?",
           "When skipping a verification tool (distance, availability) silently produces unverified answers.")
def tool_selection(ctx: EvalContext) -> EvalOutcome:
    expected = set(ctx.case.get("expected_tools") or [])
    if not expected:
        return skip("tool_selection", "The case does not list expected tools.")
    used = {s["tool"] for s in _steps(ctx)}
    missing = sorted(expected - used)
    score = len(expected & used) / len(expected)
    if missing:
        return outcome(ctx, "tool_selection", False, f"Required tools never called: {', '.join(missing)}.", score, used=sorted(used), missing=missing)
    return outcome(ctx, "tool_selection", True, f"Used all required tools: {', '.join(sorted(expected))}.", score, used=sorted(used))


def _arg_matches(actual: Any, expected: Any) -> bool:
    if isinstance(expected, str):
        return str(actual or "").lower() == expected.lower()
    if isinstance(expected, (int, float)) and not isinstance(expected, bool):
        return actual is not None and float(actual) <= float(expected) + 1e-9
    if isinstance(expected, list):
        return set(expected) <= set(actual or [])
    return actual == expected


@evaluator("argument_correctness", "Argument correctness", "agent_trajectory", AGENT,
           "Every call to a tool with expected arguments must carry them (city, budget filter, ...).",
           "When a correct final answer could hide a wasteful or unsafe call (wrong city, missing filter).")
def argument_correctness(ctx: EvalContext) -> EvalOutcome:
    expected_args: dict[str, dict[str, Any]] = ctx.case.get("expected_args") or {}
    if not expected_args:
        return skip("argument_correctness", "The case does not specify expected arguments.")
    checked, wrong = 0, []
    for step in _steps(ctx):
        expectations = expected_args.get(step["tool"])
        if not expectations:
            continue
        checked += 1
        bad = [f"{k}={step['arguments'].get(k)!r} (expected {v!r})" for k, v in expectations.items() if not _arg_matches(step["arguments"].get(k), v)]
        if bad:
            wrong.append(f"step {step['index']} {step['tool']}: {', '.join(bad)}")
    if checked == 0:
        return outcome(ctx, "argument_correctness", False, "None of the tools with expected arguments were called.", 0.0)
    score = (checked - len(wrong)) / checked
    if wrong:
        return outcome(ctx, "argument_correctness", False, f"{len(wrong)} of {checked} calls had incorrect arguments.", score, wrong=wrong)
    return outcome(ctx, "argument_correctness", True, f"All {checked} checked calls used correct arguments.", score)


@evaluator("tool_execution", "Tool execution", "agent_trajectory", AGENT,
           "Tool calls must succeed: no unknown IDs, invalid arguments, or tool errors.",
           "When agents act on systems; failed calls waste latency and may hide fallbacks.")
def tool_execution(ctx: EvalContext) -> EvalOutcome:
    steps = _steps(ctx)
    if not steps:
        return outcome(ctx, "tool_execution", False, "The agent did not call any tool.", 0.0)
    errors = [f"step {s['index']} {s['tool']}: {s['error']}" for s in steps if s.get("error")]
    score = (len(steps) - len(errors)) / len(steps)
    if errors:
        return outcome(ctx, "tool_execution", False, f"{len(errors)} tool call(s) failed.", score, errors=errors)
    return outcome(ctx, "tool_execution", True, f"All {len(steps)} tool calls succeeded.", score)


@evaluator("execution_order", "Execution order", "agent_trajectory", AGENT,
           "Ordering rules (search before details) and data dependencies: a hotel must be found before it is inspected.",
           "When a step only makes sense after another one (look before you book).")
def execution_order(ctx: EvalContext) -> EvalOutcome:
    steps = _steps(ctx)
    rules = ctx.case.get("expected_order") or [["SearchHotels", "GetHotelDetails"]]
    first: dict[str, int] = {}
    for step in steps:
        first.setdefault(step["tool"], step["index"])
    violations = [f"{a} must happen before {b}" for a, b in rules if a in first and b in first and first[a] > first[b]]
    seen_ids: set[str] = set()
    for step in steps:
        if step["tool"] == "SearchHotels" and isinstance(step.get("result"), list):
            seen_ids |= {r["hotel_id"] for r in step["result"]}
        elif (hotel_id := step["arguments"].get("hotel_id")) and hotel_id not in seen_ids:
            violations.append(f"step {step['index']} used {hotel_id} before any search returned it")
    if violations:
        return outcome(ctx, "execution_order", False, "; ".join(violations) + ".", violations=violations)
    return outcome(ctx, "execution_order", True, "Steps respect ordering rules and data dependencies.")


@evaluator("unnecessary_calls", "No unnecessary calls", "agent_trajectory", AGENT,
           "Flags duplicate calls (same tool and arguments), superseded searches, and exceeding the call budget.",
           "To control cost and latency; inefficient trajectories pass answer checks but fail in production budgets.")
def unnecessary_calls(ctx: EvalContext) -> EvalOutcome:
    steps = _steps(ctx)
    budget = ctx.case.get("max_tool_calls")
    signatures: dict[str, int] = {}
    duplicates = []
    for step in steps:
        signature = f"{step['tool']}:{json.dumps(step['arguments'], sort_keys=True)}"
        if signature in signatures:
            duplicates.append(f"step {step['index']} repeats step {signatures[signature]} ({step['tool']})")
        signatures.setdefault(signature, step["index"])
    searches = sum(1 for s in steps if s["tool"] == "SearchHotels")
    problems = list(duplicates)
    if searches > 1:
        problems.append(f"{searches} searches where one well-formed search suffices")
    if budget is not None and len(steps) > int(budget):
        problems.append(f"{len(steps)} calls exceed the budget of {budget}")
    waste = len(duplicates) + max(0, searches - 1)
    score = max(0.0, 1 - waste / len(steps)) if steps else 0.0
    if problems:
        return outcome(ctx, "unnecessary_calls", False, "; ".join(problems) + ".", score, problems=problems, total_calls=len(steps))
    return outcome(ctx, "unnecessary_calls", True, f"{len(steps)} calls, none redundant.", score, total_calls=len(steps))


@evaluator("final_answer", "Final answer correct", "agent_final", AGENT,
           "Compares the chosen hotel with the reference answer. This is all a final-answer-only eval would check.",
           "Always, but never alone for agents.")
def final_answer(ctx: EvalContext) -> EvalOutcome:
    acceptable = set(ctx.case.get("expected_hotel_ids") or [])
    expect_none = bool(ctx.case.get("expect_no_results"))
    chosen = _final(ctx).get("hotel_id")
    if not acceptable and not expect_none:
        return skip("final_answer", "The case has no reference answer.")
    if expect_none:
        return outcome(ctx, "final_answer", chosen is None, "Correctly reported that nothing matches." if chosen is None else f"Expected no hotel but chose {chosen}.")
    if chosen in acceptable:
        return outcome(ctx, "final_answer", True, f"Chose {chosen}, an acceptable answer.")
    return outcome(ctx, "final_answer", False, f"Chose {chosen}; acceptable: {', '.join(sorted(acceptable))}.")


@evaluator("constraint_satisfaction", "Constraints satisfied", "agent_final", AGENT,
           "Verifies the chosen hotel against the request's constraints using the catalog, not the agent's claims.",
           "When several answers can be acceptable but all must respect hard constraints.")
def constraint_satisfaction(ctx: EvalContext) -> EvalOutcome:
    chosen = _final(ctx).get("hotel_id")
    if chosen is None:
        if ctx.case.get("expect_no_results"):
            return outcome(ctx, "constraint_satisfaction", True, "No hotel chosen, as expected.")
        return outcome(ctx, "constraint_satisfaction", False, "The agent did not choose a hotel.")
    hotel = HOTELS_BY_ID.get(str(chosen))
    if hotel is None:
        return outcome(ctx, "constraint_satisfaction", False, f"{chosen} does not exist in the catalog (hallucinated).")
    violations = []
    if ctx.case.get("expected_city") and hotel.city != ctx.case["expected_city"]:
        violations.append(f"city is {hotel.city}")
    if ctx.case.get("max_price") is not None and hotel.price_per_night > float(ctx.case["max_price"]):
        violations.append(f"price ${hotel.price_per_night} exceeds ${ctx.case['max_price']}")
    landmark = landmark_by_name(ctx.case.get("landmark"))
    if landmark and ctx.case.get("max_distance_km") is not None and distance_to(hotel, landmark) > float(ctx.case["max_distance_km"]):
        violations.append(f"{distance_to(hotel, landmark)} km from {landmark.name}")
    if violations:
        return outcome(ctx, "constraint_satisfaction", False, f"{hotel.name} violates: {', '.join(violations)}.", violations=violations)
    return outcome(ctx, "constraint_satisfaction", True, f"{hotel.name} satisfies every constraint.")


def verdicts(outcomes: list[EvalOutcome]) -> dict[str, Any]:
    by_id = {o.evaluator_id: o for o in outcomes if o.applicable}
    final_only = by_id.get("final_answer")
    trajectory = [o for o in outcomes if o.applicable and o.kind == "agent_trajectory"]
    full = all(o.passed for o in outcomes if o.applicable)
    final_passed = bool(final_only.passed) if final_only else None
    insight = None
    if final_passed and not full:
        insight = "Correct answer, flawed path: a final-answer-only evaluation would pass this run, hiding wasted or incorrect tool use."
    elif final_passed is False and all(o.passed for o in trajectory):
        insight = "Clean trajectory but wrong answer: the reasoning over tool results, not tool use, failed."
    return {"final_answer_only": final_passed, "full_trajectory": full, "insight": insight}
