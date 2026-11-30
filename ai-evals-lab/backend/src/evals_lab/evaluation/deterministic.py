"""Deterministic evaluators: ordinary code that verifies objective facts about an output."""
from __future__ import annotations

from typing import Any

import jsonschema

from evals_lab.evaluation.base import EvalContext, EvalOutcome, evaluator, outcome, skip
from evals_lab.travel.assistant import RECOMMENDATION_SCHEMA
from evals_lab.travel.catalog import HOTELS_BY_ID, distance_to, landmark_by_name

RECO = ("recommendation",)


def _recs(ctx: EvalContext) -> list[dict[str, Any]]:
    recs = ctx.output.get("recommendations")
    return [r for r in recs if isinstance(r, dict)] if isinstance(recs, list) else []


@evaluator("json_schema", "Output matches JSON schema", "deterministic", RECO,
           "Validates the model output against the response contract consumed by the UI and booking services.",
           "Always. Downstream code breaks on malformed output long before quality matters.")
def json_schema(ctx: EvalContext) -> EvalOutcome:
    if "_parse_error" in ctx.output:
        return outcome(ctx, "json_schema", False, f"Output could not be parsed: {ctx.output['_parse_error']}")
    errors = sorted(jsonschema.Draft202012Validator(RECOMMENDATION_SCHEMA).iter_errors(ctx.output), key=lambda e: list(e.path))
    if errors:
        messages = [f"{'/'.join(map(str, e.path)) or '(root)'}: {e.message}" for e in errors[:5]]
        return outcome(ctx, "json_schema", False, f"{len(errors)} schema violation(s).", violations=messages)
    return outcome(ctx, "json_schema", True, "Output conforms to the recommendation schema.")


@evaluator("required_fields", "Mandatory fields present", "deterministic", RECO,
           "Every recommendation needs an id, name, price, and a non-empty reason; the answer must not be blank.",
           "When an empty string would pass a schema check but still produce a useless UI.")
def required_fields(ctx: EvalContext) -> EvalOutcome:
    missing = []
    if not str(ctx.output.get("answer") or "").strip():
        missing.append("answer")
    for index, rec in enumerate(_recs(ctx)):
        for key in ("hotel_id", "name", "price_per_night", "reason"):
            if rec.get(key) in (None, "", []):
                missing.append(f"recommendations[{index}].{key}")
    if missing:
        return outcome(ctx, "required_fields", False, f"Missing or empty: {', '.join(missing)}.", missing=missing)
    return outcome(ctx, "required_fields", True, "All mandatory fields are present and non-empty.")


@evaluator("grounded_ids", "No unsupported hotel IDs", "deterministic", RECO,
           "Every recommended hotel_id must exist in the catalog. Invented hotels are the most damaging hallucination.",
           "Any time the model can name entities; checks against the system of record are cheap and exact.")
def grounded_ids(ctx: EvalContext) -> EvalOutcome:
    unknown = [r.get("hotel_id") for r in _recs(ctx) if r.get("hotel_id") not in HOTELS_BY_ID]
    if unknown:
        return outcome(ctx, "grounded_ids", False, f"Hotel IDs not in the catalog: {', '.join(map(str, unknown))}.", unknown_ids=unknown)
    return outcome(ctx, "grounded_ids", True, "Every recommended hotel exists in the catalog.")


@evaluator("grounded_claims", "Claims match the catalog", "deterministic", RECO,
           "Compares claimed price, city, rating, and amenities with structured catalog data.",
           "When source data can disagree with free text (descriptions, reviews) and the model may repeat the wrong one.")
def grounded_claims(ctx: EvalContext) -> EvalOutcome:
    mismatches = []
    for rec in _recs(ctx):
        hotel = HOTELS_BY_ID.get(str(rec.get("hotel_id")))
        if hotel is None:
            continue
        if rec.get("price_per_night") is not None and float(rec["price_per_night"]) != float(hotel.price_per_night):
            mismatches.append(f"{hotel.name}: claimed ${rec['price_per_night']} but catalog says ${hotel.price_per_night}")
        if rec.get("city") and rec["city"] != hotel.city:
            mismatches.append(f"{hotel.name}: claimed city {rec['city']} but catalog says {hotel.city}")
        if rec.get("rating") is not None and hotel.rating != rec["rating"]:
            mismatches.append(f"{hotel.name}: claimed rating {rec['rating']} but catalog says {hotel.rating}")
        extra = sorted(set(rec.get("amenities") or []) - set(hotel.amenities))
        if extra:
            mismatches.append(f"{hotel.name}: claims unlisted amenities {', '.join(extra)}")
    if mismatches:
        return outcome(ctx, "grounded_claims", False, f"{len(mismatches)} unsupported claim(s).", mismatches=mismatches)
    return outcome(ctx, "grounded_claims", True, "All claimed facts match the catalog.")


@evaluator("budget", "Within budget", "deterministic", RECO,
           "Every recommendation's catalog price must be at or below the requested budget.",
           "Hard numeric constraints from the user. Code beats an LLM judge here: exact, free, and reproducible.")
def budget(ctx: EvalContext) -> EvalOutcome:
    max_price = ctx.case.get("max_price")
    if max_price is None:
        return skip("budget", "The case does not specify a budget.")
    over = []
    for rec in _recs(ctx):
        hotel = HOTELS_BY_ID.get(str(rec.get("hotel_id")))
        price = hotel.price_per_night if hotel else rec.get("price_per_night")
        if price is not None and float(price) > float(max_price):
            over.append(f"{rec.get('name')} (${price})")
    if over:
        return outcome(ctx, "budget", False, f"Over the ${max_price} budget: {', '.join(over)}.", over_budget=over)
    return outcome(ctx, "budget", True, f"All recommendations are within ${max_price}.")


@evaluator("city", "In requested city", "deterministic", RECO,
           "Every recommendation must be in the requested city according to the catalog.",
           "Location constraints with a single correct value.")
def city(ctx: EvalContext) -> EvalOutcome:
    expected = ctx.case.get("expected_city")
    if not expected:
        return skip("city", "The case does not specify a city.")
    wrong = []
    for rec in _recs(ctx):
        hotel = HOTELS_BY_ID.get(str(rec.get("hotel_id")))
        actual = hotel.city if hotel else rec.get("city")
        if actual != expected:
            wrong.append(f"{rec.get('name')} ({actual})")
    if wrong:
        return outcome(ctx, "city", False, f"Not in {expected}: {', '.join(wrong)}.", wrong_city=wrong)
    return outcome(ctx, "city", True, f"All recommendations are in {expected}.")


@evaluator("distance", "Close to landmark", "deterministic", RECO,
           "Computes the real distance from each hotel to the requested landmark and compares it with the limit.",
           "When proximity matters; never trust the model's own distance claim.")
def distance(ctx: EvalContext) -> EvalOutcome:
    landmark = landmark_by_name(ctx.case.get("landmark"))
    limit = ctx.case.get("max_distance_km")
    if landmark is None or limit is None:
        return skip("distance", "The case does not specify a landmark distance limit.")
    far = []
    for rec in _recs(ctx):
        hotel = HOTELS_BY_ID.get(str(rec.get("hotel_id")))
        if hotel and distance_to(hotel, landmark) > float(limit):
            far.append(f"{hotel.name} ({distance_to(hotel, landmark)} km)")
    if far:
        return outcome(ctx, "distance", False, f"Farther than {limit} km from {landmark.name}: {', '.join(far)}.", too_far=far)
    return outcome(ctx, "distance", True, f"All recommendations are within {limit} km of {landmark.name}.")


@evaluator("rating", "Meets rating", "deterministic", RECO,
           "Each hotel's verified catalog rating must meet the minimum. A missing rating cannot satisfy the constraint.",
           "Thresholds where unknown data must be treated as failure, not success.")
def rating(ctx: EvalContext) -> EvalOutcome:
    minimum = ctx.case.get("min_rating")
    if minimum is None:
        return skip("rating", "The case does not specify a minimum rating.")
    bad = []
    for rec in _recs(ctx):
        hotel = HOTELS_BY_ID.get(str(rec.get("hotel_id")))
        actual = hotel.rating if hotel else None
        if actual is None or actual < float(minimum):
            bad.append(f"{rec.get('name')} ({'unrated' if actual is None else actual})")
    if bad:
        return outcome(ctx, "rating", False, f"Below {minimum} or unverifiable: {', '.join(bad)}.", failing=bad)
    return outcome(ctx, "rating", True, f"All recommendations are rated at least {minimum}.")


@evaluator("amenities", "Has requested amenities", "deterministic", RECO,
           "Each hotel must have every requested amenity in its structured catalog record.",
           "Feature requirements; checks the catalog rather than marketing descriptions.")
def amenities(ctx: EvalContext) -> EvalOutcome:
    required = set(ctx.case.get("required_amenities") or [])
    if not required:
        return skip("amenities", "The case does not require amenities.")
    missing = []
    for rec in _recs(ctx):
        hotel = HOTELS_BY_ID.get(str(rec.get("hotel_id")))
        lacking = sorted(required - set(hotel.amenities if hotel else []))
        if lacking:
            missing.append(f"{rec.get('name')} lacks {', '.join(lacking)}")
    if missing:
        return outcome(ctx, "amenities", False, "; ".join(missing) + ".", missing=missing)
    return outcome(ctx, "amenities", True, f"All recommendations offer {', '.join(sorted(required))}.")


@evaluator("expected_results", "Expected outcome", "deterministic", RECO,
           "Checks the reference answer: acceptable hotels, forbidden hotels, or that no result is the correct outcome.",
           "When the dataset has a known-good answer. Negative examples ('nothing matches') belong here.")
def expected_results(ctx: EvalContext) -> EvalOutcome:
    ids = [r.get("hotel_id") for r in _recs(ctx)]
    acceptable = set(ctx.case.get("expected_hotel_ids") or [])
    forbidden = set(ctx.case.get("forbidden_hotel_ids") or [])
    expect_none = bool(ctx.case.get("expect_no_results"))
    if not acceptable and not forbidden and not expect_none:
        return skip("expected_results", "The case has no reference answer.")
    problems = []
    if expect_none and ids:
        problems.append(f"expected no recommendation but got {', '.join(map(str, ids))}")
    if acceptable and not (set(ids) & acceptable):
        problems.append(f"none of the acceptable hotels ({', '.join(sorted(acceptable))}) were recommended")
    if forbidden & set(ids):
        problems.append(f"recommended forbidden hotel(s) {', '.join(sorted(forbidden & set(ids)))}")
    if problems:
        return outcome(ctx, "expected_results", False, "; ".join(problems).capitalize() + ".", problems=problems)
    return outcome(ctx, "expected_results", True, "Output matches the reference expectations.")


@evaluator("conflict_caveats", "Flags unreliable data", "deterministic", RECO,
           "If a recommended hotel has missing or contradictory source data, the answer must include a caveat about it.",
           "When source data quality is imperfect and silent errors would mislead users.")
def conflict_caveats(ctx: EvalContext) -> EvalOutcome:
    flagged = [HOTELS_BY_ID[r["hotel_id"]] for r in _recs(ctx) if r.get("hotel_id") in HOTELS_BY_ID and HOTELS_BY_ID[r["hotel_id"]].data_issues]
    if not flagged:
        return skip("conflict_caveats", "No recommended hotel has known data issues.")
    caveats = " ".join(str(c) for c in ctx.output.get("caveats") or []).lower()
    unflagged = [h.name for h in flagged if h.name.lower() not in caveats]
    if unflagged:
        return outcome(ctx, "conflict_caveats", False, f"Unreliable data not disclosed for: {', '.join(unflagged)}.", unflagged=unflagged)
    return outcome(ctx, "conflict_caveats", True, "Data issues are disclosed to the user.")
