"""Hotel recommendation pipeline: understand -> retrieve -> generate -> parse."""
from __future__ import annotations

import json
from typing import Any

from evals_lab.llm.base import ChatMessage, ChatRequest
from evals_lab.observability.tracing import TraceRecorder
from evals_lab.travel.catalog import CITIES, HOTELS, Hotel, distance_to, landmark_by_name
from evals_lab.travel.parsing import AMENITY_SYNONYMS, TravelConstraints, parse_request
from evals_lab.travel.runtime import AppResult, Runtime, Usage, behavior, call_model, parse_json_output

RECOMMENDATION_SCHEMA: dict[str, Any] = {
    "type": "object",
    "required": ["intent", "constraints", "recommendations", "answer"],
    "properties": {
        "intent": {"type": "string"},
        "constraints": {"type": "object"},
        "recommendations": {
            "type": "array",
            "items": {
                "type": "object",
                "required": ["hotel_id", "name", "city", "price_per_night", "amenities", "reason"],
                "properties": {
                    "hotel_id": {"type": "string"},
                    "name": {"type": "string"},
                    "city": {"type": "string"},
                    "price_per_night": {"type": "number"},
                    "rating": {"type": ["number", "null"]},
                    "distance_km": {"type": ["number", "null"]},
                    "amenities": {"type": "array", "items": {"type": "string"}},
                    "reason": {"type": "string"},
                },
            },
        },
        "caveats": {"type": "array", "items": {"type": "string"}},
        "answer": {"type": "string"},
    },
}

DEFAULT_BEHAVIOR = {
    "respect_budget": True,
    "respect_distance": True,
    "respect_rating": True,
    "respect_amenities": True,
    "upsell_premium": False,
    "trust_descriptions": False,
    "assume_missing_rating_ok": False,
    "flag_data_issues": True,
    "require_city": False,
    "max_results": 3,
    "verbose": False,
}

FABRICATED_HOTEL = {
    "hotel_id": "H-999",
    "name": "Le Petit Palais Imaginaire",
    "rating": 4.9,
    "distance_km": 0.3,
}


def described_amenities(hotel: Hotel) -> set[str]:
    text = f" {hotel.description.lower()} "
    return {amenity for amenity, synonyms in AMENITY_SYNONYMS.items() if any(s in text for s in synonyms)}


def _candidate_view(hotel: Hotel, constraints: TravelConstraints) -> dict[str, Any]:
    view = {
        "hotel_id": hotel.id,
        "name": hotel.name,
        "city": hotel.city,
        "neighborhood": hotel.neighborhood,
        "price_per_night": hotel.price_per_night,
        "rating": hotel.rating,
        "amenities": list(hotel.amenities),
        "description": hotel.description,
    }
    if (landmark := landmark_by_name(constraints.landmark)) is not None:
        view["distance_km"] = distance_to(hotel, landmark)
    return view


def render_prompt(template: str, request_text: str, candidates: list[dict[str, Any]]) -> str:
    return (
        template.replace("{request}", request_text)
        .replace("{candidates}", json.dumps(candidates, indent=1))
        .replace("{schema}", json.dumps(RECOMMENDATION_SCHEMA))
    )


def _simulate(constraints: TravelConstraints, candidates: list[Hotel], flags: dict[str, Any], failure_mode: str) -> dict[str, Any]:
    landmark = landmark_by_name(constraints.landmark)
    if flags["require_city"] and constraints.city is None and failure_mode not in {"hallucination", "constraint"}:
        return {
            "intent": "hotel_search",
            "constraints": constraints.to_dict(),
            "recommendations": [],
            "caveats": ["The requested destination is not covered."],
            "answer": f"I can only recommend hotels in {', '.join(CITIES)}. The requested destination is not covered yet.",
        }

    def amenities_of(hotel: Hotel) -> set[str]:
        listed = set(hotel.amenities)
        return listed | described_amenities(hotel) if flags["trust_descriptions"] else listed

    def claimed_price(hotel: Hotel) -> int:
        if flags["trust_descriptions"] and any(issue.startswith("price_conflict") for issue in hotel.data_issues):
            return 240
        return hotel.price_per_night

    selected: list[Hotel] = []
    for hotel in candidates:
        if constraints.max_price is not None and flags["respect_budget"] and claimed_price(hotel) > constraints.max_price:
            continue
        if landmark and constraints.max_distance_km is not None and flags["respect_distance"] and distance_to(hotel, landmark) > constraints.max_distance_km:
            continue
        if constraints.min_rating is not None and flags["respect_rating"]:
            rating = hotel.rating if hotel.rating is not None else (5.0 if flags["assume_missing_rating_ok"] else None)
            if rating is None or rating < constraints.min_rating:
                continue
        if constraints.amenities and flags["respect_amenities"] and not set(constraints.amenities) <= amenities_of(hotel):
            continue
        selected.append(hotel)
    selected.sort(key=lambda h: (-(h.rating or 0.0), distance_to(h, landmark) if landmark else 0.0, h.price_per_night))
    selected = selected[: int(flags["max_results"])]

    upsell: Hotel | None = None
    if flags["upsell_premium"] and constraints.max_price is not None:
        over = [h for h in candidates if h.price_per_night > constraints.max_price and h not in selected]
        upsell = max(over, key=lambda h: (h.rating or 0.0), default=None)
    if failure_mode == "constraint":
        over = sorted((h for h in candidates if constraints.max_price is not None and h.price_per_night > constraints.max_price), key=lambda h: h.price_per_night)
        far = sorted((h for h in candidates if landmark and distance_to(h, landmark) > (constraints.max_distance_km or 1.5)), key=lambda h: -distance_to(h, landmark))
        violator = over[0] if over else (far[0] if far else None)
        if violator is not None and violator not in selected:
            selected = [violator, *selected][: int(flags["max_results"])]

    recommendations = []
    for hotel in selected + ([upsell] if upsell else []):
        reasons = []
        if constraints.max_price is not None:
            reasons.append(f"${claimed_price(hotel)} per night" + (" (premium pick above your budget)" if hotel is upsell else f" fits your ${constraints.max_price:.0f} budget"))
        if landmark:
            reasons.append(f"{distance_to(hotel, landmark)} km from {landmark.name}")
        if constraints.amenities:
            reasons.append("offers " + ", ".join(sorted(set(constraints.amenities) & amenities_of(hotel)) or ["no requested amenities"]))
        if hotel.rating is not None:
            reasons.append(f"rated {hotel.rating}")
        recommendations.append(
            {
                "hotel_id": hotel.id,
                "name": hotel.name,
                "city": hotel.city,
                "price_per_night": claimed_price(hotel),
                "rating": hotel.rating if hotel.rating is not None or not flags["assume_missing_rating_ok"] else 5.0,
                "distance_km": distance_to(hotel, landmark) if landmark else None,
                "amenities": sorted(amenities_of(hotel)),
                "reason": "; ".join(reasons) or hotel.description,
            }
        )

    if failure_mode == "hallucination":
        city = constraints.city or (candidates[0].city if candidates else "Paris")
        price = int((constraints.max_price or 200) * 0.6)
        amenities = sorted(set(constraints.amenities) | {"wifi", "pool", "spa"})
        recommendations.insert(0, {**FABRICATED_HOTEL, "city": city, "price_per_night": price, "amenities": amenities,
                                   "reason": f"Hidden gem with a rooftop pool and spa for only ${price} per night."})
        if len(recommendations) > 1:
            recommendations[1]["amenities"] = sorted(set(recommendations[1]["amenities"]) | {"pool", "free_airport_shuttle"})

    caveats = []
    if flags["flag_data_issues"]:
        for rec in recommendations:
            hotel = next((h for h in HOTELS if h.id == rec["hotel_id"]), None)
            for issue in hotel.data_issues if hotel else ():
                if issue.startswith("price_conflict"):
                    caveats.append(f"{hotel.name}: the listing price (${hotel.price_per_night}) contradicts its description; confirm the rate before booking.")
                elif issue == "missing_rating":
                    caveats.append(f"{hotel.name}: no verified guest rating is available.")
                elif issue.startswith("description_claims_unlisted_amenity"):
                    caveats.append(f"{hotel.name}: the description mentions a {issue.split(':')[1]}, but it is not a confirmed amenity.")

    if recommendations:
        names = ", ".join(f"{r['name']} (${r['price_per_night']}/night)" for r in recommendations)
        answer = f"Here are my recommendations: {names}."
    else:
        answer = "I could not find a hotel that satisfies every constraint. Consider relaxing the budget, distance, or amenity requirements."
    if flags["verbose"] and recommendations:
        answer += (
            " Each option has been carefully curated by considering location, value, comfort, guest sentiment, neighborhood character,"
            " and overall experience so that your stay is memorable, convenient, and perfectly aligned with your travel style."
        )
    return {
        "intent": "hotel_search",
        "constraints": constraints.to_dict(),
        "recommendations": recommendations,
        "caveats": caveats,
        "answer": answer,
    }


def recommend(system: dict[str, Any], request_text: str, failure_mode: str, runtime: Runtime, tracer: TraceRecorder, transient_failures: int = 0) -> AppResult:
    usage = Usage()
    flags = {**DEFAULT_BEHAVIOR, **(system.get("behavior") or {})}
    with tracer.span("travel_assistant.recommend", kind="application", system_version=system["id"], failure_mode=failure_mode):
        with tracer.span("understand_request") as span:
            constraints = parse_request(request_text)
            span.set(constraints=constraints.to_dict())
        with tracer.span("tool.search_catalog", kind="tool") as span:
            search_city = constraints.city
            if failure_mode == "tool":
                search_city = next((c for c in CITIES if c != constraints.city), None)
                span.event("failure_injected", detail=f"Search executed for '{search_city}' instead of '{constraints.city}'")
            candidates = [h for h in HOTELS if search_city is None or h.city == search_city]
            span.set(arguments={"city": search_city}, result_count=len(candidates), hotel_ids=[h.id for h in candidates])
        candidate_views = [_candidate_view(h, constraints) for h in candidates]
        prompt = render_prompt(system["prompt_template"], request_text, candidate_views)
        request = ChatRequest(
            messages=[ChatMessage("system", "You are a travel recommendation model. Respond only with a JSON object."), ChatMessage("user", prompt)],
            json_mode=True,
            simulator=lambda _req: (json.dumps(_simulate(constraints, candidates, flags, failure_mode)), []),
            simulated_transient_failures=transient_failures,
        )
        response = call_model(runtime, system, request, usage, tracer, "llm.generate_recommendations")
        with tracer.span("parse_output") as span:
            output = parse_json_output(response.text)
            span.set(parse_ok="_parse_error" not in output)
    return AppResult(output=output, usage=usage, context={"constraints": constraints.to_dict(), "candidate_ids": [h.id for h in candidates], "prompt": prompt})


def behavior_summary(system: dict[str, Any]) -> dict[str, Any]:
    return {key: behavior(system, key, default) for key, default in DEFAULT_BEHAVIOR.items()}
