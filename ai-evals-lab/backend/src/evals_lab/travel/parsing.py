"""Deterministic constraint extraction used by the simulated model and by evaluators."""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field
from typing import Any

from evals_lab.travel.catalog import CITIES, find_landmark

AMENITY_SYNONYMS = {
    "wifi": ("wifi", "wi-fi", "internet"),
    "pool": ("pool", "swimming"),
    "breakfast": ("breakfast",),
    "spa": ("spa",),
    "gym": ("gym", "fitness"),
    "kitchenette": ("kitchenette", "kitchen"),
    "onsen": ("onsen",),
    "air_conditioning": ("air conditioning", "air-conditioning", " ac "),
}

PRICE_PATTERNS = (
    r"(?:under|below|less than|max(?:imum)?|at most|up to|no more than|budget of|cheaper than)\s*(?:us)?\$?\s*(\d{2,4})",
    r"\$\s*(\d{2,4})\s*(?:or less|max|per night or less)",
)


@dataclass
class TravelConstraints:
    city: str | None = None
    max_price: float | None = None
    landmark: str | None = None
    max_distance_km: float | None = None
    min_rating: float | None = None
    amenities: list[str] = field(default_factory=list)
    check_in: str | None = None
    nights: int | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def parse_request(text: str) -> TravelConstraints:
    lowered = f" {text.lower()} "
    constraints = TravelConstraints()
    for city in CITIES:
        if city.lower() in lowered:
            constraints.city = city
            break
    for pattern in PRICE_PATTERNS:
        if match := re.search(pattern, lowered):
            constraints.max_price = float(match.group(1))
            break
    if landmark := find_landmark(lowered):
        constraints.landmark = landmark.name
        constraints.city = constraints.city or landmark.city
        if match := re.search(r"within\s*(\d+(?:\.\d+)?)\s*km", lowered):
            constraints.max_distance_km = float(match.group(1))
        elif re.search(r"walking distance|walk(?:able)? to|steps from", lowered):
            constraints.max_distance_km = 1.0
        elif re.search(r"near|close to|next to|by the|around", lowered):
            constraints.max_distance_km = 1.5
    if match := re.search(r"(?:rated|rating(?: of)?)\s*(?:at least|above|over|of at least)?\s*(\d(?:\.\d)?)", lowered):
        constraints.min_rating = float(match.group(1))
    elif match := re.search(r"(\d(?:\.\d)?)\s*\+?\s*(?:stars?|rating)", lowered):
        constraints.min_rating = float(match.group(1))
    for amenity, synonyms in AMENITY_SYNONYMS.items():
        if any(synonym in lowered for synonym in synonyms):
            constraints.amenities.append(amenity)
    if match := re.search(r"(20\d{2}-\d{2}-\d{2})", lowered):
        constraints.check_in = match.group(1)
    if match := re.search(r"(\d+)\s*nights?", lowered):
        constraints.nights = int(match.group(1))
    return constraints


STOPWORDS = {
    "a", "an", "the", "and", "or", "in", "on", "at", "of", "to", "for", "is", "are", "it", "its", "with", "what", "which",
    "does", "do", "how", "much", "i", "me", "my", "can", "there", "this", "that", "be", "by", "from", "per", "any", "about",
    "you", "your", "near", "hotel", "hotels", "find", "please", "tell", "show", "have", "has", "will", "would", "should",
}


def tokenize(text: str) -> list[str]:
    return [token for token in re.findall(r"[a-z0-9$][a-z0-9$\-\.]*", text.lower().replace("'s", "")) if token.strip(".-")]


def content_tokens(text: str) -> list[str]:
    return [token.strip(".") for token in tokenize(text) if token.strip(".") not in STOPWORDS and len(token.strip(".")) > 1]


def numbers_in(text: str) -> set[str]:
    return {match.lstrip("$").rstrip(".") for match in re.findall(r"\$?\d+(?:\.\d+)?", text)}


def split_sentences(text: str) -> list[str]:
    return [sentence.strip() for sentence in re.split(r"(?<=[.!?])\s+", text.strip()) if sentence.strip()]
