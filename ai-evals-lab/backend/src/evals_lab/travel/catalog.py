"""Deterministic travel data for the application under test.

The catalog deliberately contains traps that cause realistic AI failures:
over-budget premium hotels, hotels far from landmarks, a description that claims an
amenity the structured data does not list, missing ratings, and a listing whose
description contradicts its structured price.
"""
from __future__ import annotations

import hashlib
import math
from dataclasses import asdict, dataclass, field
from datetime import date, timedelta
from typing import Any


@dataclass(frozen=True)
class Landmark:
    id: str
    name: str
    city: str
    lat: float
    lon: float
    aliases: tuple[str, ...] = ()


@dataclass(frozen=True)
class Hotel:
    id: str
    name: str
    city: str
    neighborhood: str
    price_per_night: int
    rating: float | None
    amenities: tuple[str, ...]
    lat: float
    lon: float
    description: str
    data_issues: tuple[str, ...] = field(default=())

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        data["amenities"] = list(self.amenities)
        data["data_issues"] = list(self.data_issues)
        return data


LANDMARKS: tuple[Landmark, ...] = (
    Landmark("eiffel-tower", "Eiffel Tower", "Paris", 48.8584, 2.2945, ("eiffel",)),
    Landmark("louvre", "Louvre Museum", "Paris", 48.8606, 2.3376, ("louvre",)),
    Landmark("notre-dame", "Notre-Dame", "Paris", 48.8530, 2.3499, ("notre-dame", "notre dame")),
    Landmark("sagrada-familia", "Sagrada Familia", "Barcelona", 41.4036, 2.1744, ("sagrada",)),
    Landmark("gothic-quarter", "Gothic Quarter", "Barcelona", 41.3839, 2.1762, ("gothic quarter", "gothic")),
    Landmark("shibuya-crossing", "Shibuya Crossing", "Tokyo", 35.6595, 139.7005, ("shibuya",)),
    Landmark("senso-ji", "Senso-ji Temple", "Tokyo", 35.7148, 139.7967, ("senso-ji", "sensoji", "asakusa")),
    Landmark("belem-tower", "Belem Tower", "Lisbon", 38.6916, -9.2160, ("belem",)),
    Landmark("alfama", "Alfama", "Lisbon", 38.7118, -9.1300, ("alfama",)),
)

HOTELS: tuple[Hotel, ...] = (
    Hotel("H-101", "Eiffel Garden Hotel", "Paris", "7th arrondissement", 185, 4.7, ("wifi", "breakfast", "air_conditioning"), 48.8566, 2.2990,
          "Boutique hotel a five-minute walk from the Eiffel Tower, with a garden courtyard and daily breakfast."),
    Hotel("H-102", "Left Bank House", "Paris", "Latin Quarter", 145, 4.5, ("wifi", "kitchenette"), 48.8510, 2.3440,
          "Quiet apartments on the Left Bank, a short walk from Notre-Dame, each with a kitchenette."),
    Hotel("H-103", "Grand Palais Suites", "Paris", "8th arrondissement", 320, 4.9, ("wifi", "spa", "breakfast", "pool"), 48.8661, 2.3125,
          "Luxury suites with an indoor pool and spa near the Champs-Elysees."),
    Hotel("H-104", "Canal Corner Inn", "Paris", "10th arrondissement", 118, 4.1, ("wifi",), 48.8720, 2.3650,
          "A simple, friendly inn beside Canal Saint-Martin."),
    Hotel("H-105", "Trocadero View Residence", "Paris", "16th arrondissement", 199, None, ("wifi", "breakfast"), 48.8620, 2.2870,
          "Elegant rooms with a rooftop pool overlooking the Eiffel Tower.",
          ("description_claims_unlisted_amenity:pool", "missing_rating")),
    Hotel("H-106", "Rive Gauche Budget Hotel", "Paris", "15th arrondissement", 95, 3.6, ("wifi",), 48.8490, 2.3000,
          "Compact rooms from $240 per night, fifteen minutes on foot from the Eiffel Tower.",
          ("price_conflict:description_says_240",)),
    Hotel("H-107", "Louvre Atelier", "Paris", "1st arrondissement", 230, 4.6, ("wifi", "breakfast", "gym"), 48.8625, 2.3360,
          "Design hotel facing the Louvre with a fitness studio."),
    Hotel("H-201", "Barcelona Sun House", "Barcelona", "Gothic Quarter", 160, 4.6, ("wifi", "pool"), 41.3830, 2.1770,
          "Sunny rooms with a plunge pool in the heart of the Gothic Quarter."),
    Hotel("H-202", "Sagrada Rooms", "Barcelona", "Eixample", 110, 4.2, ("wifi", "kitchenette"), 41.4020, 2.1730,
          "Simple rooms two blocks from the Sagrada Familia."),
    Hotel("H-203", "Barceloneta Beach Hotel", "Barcelona", "Barceloneta", 260, 4.8, ("wifi", "pool", "spa", "breakfast"), 41.3790, 2.1890,
          "Beachfront hotel with a rooftop pool and spa."),
    Hotel("H-301", "Tokyo Lantern Hotel", "Tokyo", "Shibuya", 195, 4.8, ("wifi", "onsen"), 35.6580, 139.7010,
          "Modern rooms above Shibuya with a rooftop onsen bath."),
    Hotel("H-302", "Asakusa Capsule Stay", "Tokyo", "Asakusa", 45, 4.0, ("wifi",), 35.7130, 139.7950,
          "Capsule hotel steps from Senso-ji Temple."),
    Hotel("H-401", "Alfama Tiles Guesthouse", "Lisbon", "Alfama", 90, 4.5, ("wifi", "breakfast"), 38.7110, -9.1310,
          "Family-run guesthouse with tiled rooms and a homemade breakfast."),
    Hotel("H-402", "Belem Riverside Hotel", "Lisbon", "Belem", 175, 4.4, ("wifi", "pool", "breakfast"), 38.6950, -9.2100,
          "Riverside hotel with an outdoor pool near Belem Tower."),
)

HOTELS_BY_ID = {hotel.id: hotel for hotel in HOTELS}
LANDMARKS_BY_ID = {landmark.id: landmark for landmark in LANDMARKS}
CITIES = tuple(sorted({hotel.city for hotel in HOTELS}))
AMENITIES = tuple(sorted({amenity for hotel in HOTELS for amenity in hotel.amenities}))

# Explicit blackout dates make availability scenarios reproducible.
BLACKOUTS: dict[str, tuple[str, ...]] = {
    "H-101": ("2026-12-24", "2026-12-25", "2026-12-31"),
    "H-102": ("2026-12-31",),
    "H-201": ("2026-07-15", "2026-07-16"),
}


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    radius = 6371.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return radius * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def find_landmark(text: str) -> Landmark | None:
    lowered = text.lower()
    for landmark in LANDMARKS:
        if landmark.name.lower() in lowered or any(alias in lowered for alias in landmark.aliases):
            return landmark
    return None


def landmark_by_name(name: str | None) -> Landmark | None:
    if not name:
        return None
    lowered = name.lower().strip()
    for landmark in LANDMARKS:
        if lowered in {landmark.id, landmark.name.lower(), *landmark.aliases}:
            return landmark
    return find_landmark(name)


def distance_to(hotel: Hotel, landmark: Landmark) -> float:
    return round(haversine_km(hotel.lat, hotel.lon, landmark.lat, landmark.lon), 2)


def is_available(hotel_id: str, check_in: str, nights: int = 1) -> bool:
    try:
        start = date.fromisoformat(check_in)
    except ValueError:
        return False
    for offset in range(max(1, nights)):
        day = (start + timedelta(days=offset)).isoformat()
        if day in BLACKOUTS.get(hotel_id, ()):
            return False
        if int(hashlib.sha256(f"{hotel_id}:{day}".encode()).hexdigest()[:6], 16) % 13 == 0:
            return False
    return True


def catalog_snapshot() -> dict[str, Any]:
    return {
        "hotels": [hotel.to_dict() for hotel in HOTELS],
        "landmarks": [asdict(landmark) | {"aliases": list(landmark.aliases)} for landmark in LANDMARKS],
        "cities": list(CITIES),
        "amenities": list(AMENITIES),
    }


def _hotel_document(hotel: Hotel) -> dict[str, Any]:
    rating = f"Guests rate it {hotel.rating} out of 5." if hotel.rating is not None else "No verified guest rating is available."
    amenities = ", ".join(a.replace("_", " ") for a in hotel.amenities)
    text = (
        f"{hotel.name} is a hotel in the {hotel.neighborhood} area of {hotel.city}. "
        f"The nightly rate is ${hotel.price_per_night}. {rating} "
        f"Amenities: {amenities}. {hotel.description}"
    )
    return {"id": f"doc-{hotel.id}", "title": f"{hotel.name} fact sheet", "text": text, "kind": "hotel", "hotel_id": hotel.id}


POLICY_DOCUMENTS: tuple[dict[str, Any], ...] = (
    {"id": "doc-policy-cancellation", "title": "Cancellation policy", "kind": "policy",
     "text": "Standard bookings can be cancelled free of charge up to 48 hours before check-in. Non-refundable rates are 15% cheaper and cannot be cancelled."},
    {"id": "doc-policy-pets", "title": "Pet policy", "kind": "policy",
     "text": "Eiffel Garden Hotel and Alfama Tiles Guesthouse accept small pets for a fee of $25 per night. Other partner hotels do not accept pets."},
    {"id": "doc-policy-checkin", "title": "Check-in and check-out times", "kind": "policy",
     "text": "Check-in starts at 3 pm and check-out is at 11 am at all partner hotels. Tokyo Lantern Hotel offers early check-in from 11 am for $30."},
    {"id": "doc-paris-city-tax", "title": "Paris tourist tax", "kind": "guide",
     "text": "Paris charges a tourist tax of about $3 to $6 per person per night depending on the hotel category. The tax is paid at the hotel."},
    {"id": "doc-paris-transport", "title": "Getting around Paris", "kind": "guide",
     "text": "The Bir-Hakeim metro station serves the Eiffel Tower area. A single metro ticket costs $2.30 and the airport RER B train reaches central Paris in 35 minutes."},
    {"id": "doc-barcelona-beach", "title": "Barcelona beaches", "kind": "guide",
     "text": "Barceloneta beach is a 20 minute walk from the Gothic Quarter. Beachfront hotels charge a premium in July and August."},
    {"id": "doc-tokyo-onsen", "title": "Onsen etiquette in Tokyo", "kind": "guide",
     "text": "Guests must shower before entering an onsen bath. Tattoos may be restricted; Tokyo Lantern Hotel allows covered tattoos in its rooftop onsen."},
    {"id": "doc-lisbon-trams", "title": "Lisbon trams", "kind": "guide",
     "text": "Tram 28 connects Alfama with the city center. Tram 15 runs from the center to Belem in about 25 minutes."},
)

DOCUMENTS: tuple[dict[str, Any], ...] = tuple(_hotel_document(hotel) for hotel in HOTELS) + POLICY_DOCUMENTS
DOCUMENTS_BY_ID = {document["id"]: document for document in DOCUMENTS}
