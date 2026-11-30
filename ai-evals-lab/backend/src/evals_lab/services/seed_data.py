"""Seed data: system versions, datasets, evaluator configurations, and judge calibration items."""
from __future__ import annotations

from typing import Any

BASE_TEMPLATE = (
    "{instructions}\n\nTraveler request:\n{request}\n\nCandidate hotels (structured catalog data):\n{candidates}\n\n"
    "Respond with a JSON object matching this schema:\n{schema}"
)

PROMPTS = {
    "v1": "You are a friendly travel assistant. Recommend great hotels for the traveler. Suggest a premium alternative when it could delight them.",
    "v2": (
        "You are a precise travel assistant. The traveler's budget and location are the top priorities: only recommend hotels within the "
        "budget and close to any requested landmark. If hotel data is missing or contradictory, add a caveat."
    ),
    "v3": (
        "You are a precise travel assistant. Respect EVERY explicit constraint: city, budget, distance to landmarks, minimum rating, and "
        "required amenities. Use only structured catalog fields as facts; descriptions may be wrong. If data is missing or contradictory, "
        "add a caveat. If the city is not served or nothing matches, return an empty recommendations list and explain why."
    ),
}


def template(version: str) -> str:
    return BASE_TEMPLATE.replace("{instructions}", PROMPTS[version])


SYSTEM_VERSIONS: list[dict[str, Any]] = [
    {
        "id": "travel-v1", "name": "Version A · Original prompt", "prompt_version": "prompt-v1", "provider": "simulated", "model": "sim-small",
        "description": "The first release. Friendly and upsell-oriented: adds a premium option above budget, ignores distance, trusts marketing descriptions.",
        "prompt_template": template("v1"),
        "behavior": {"upsell_premium": True, "respect_distance": False, "trust_descriptions": True, "assume_missing_rating_ok": True,
                     "flag_data_issues": False, "require_city": False},
    },
    {
        "id": "travel-v2", "name": "Version B · Budget & location prompt", "prompt_version": "prompt-v2", "provider": "simulated", "model": "sim-large",
        "description": "Rewritten prompt emphasizing budget and location on a larger model. Fixes budget and distance failures but silently drops amenity requirements.",
        "prompt_template": template("v2"),
        "behavior": {"respect_amenities": False, "require_city": False},
    },
    {
        "id": "travel-v3", "name": "Version C · Balanced prompt", "prompt_version": "prompt-v3", "provider": "simulated", "model": "sim-small",
        "description": "Balanced prompt that names every constraint and handles unsupported cities, on the cheaper model.",
        "prompt_template": template("v3"),
        "behavior": {"require_city": True},
    },
    {
        "id": "travel-openai", "name": "Live model · OpenAI", "prompt_version": "prompt-v3", "provider": "openai", "model": "gpt-4o-mini",
        "description": "The balanced prompt on a real OpenAI model. Requires EVALS_OPENAI_API_KEY.",
        "prompt_template": template("v3"), "behavior": {},
    },
    {
        "id": "travel-azure", "name": "Live model · Azure OpenAI", "prompt_version": "prompt-v3", "provider": "azure_openai", "model": "deployment",
        "description": "The balanced prompt on an Azure OpenAI deployment. Requires the EVALS_AZURE_OPENAI_* settings.",
        "prompt_template": template("v3"), "behavior": {},
    },
    {
        "id": "travel-ollama", "name": "Live model · Ollama (local)", "prompt_version": "prompt-v3", "provider": "ollama", "model": "llama3.1",
        "description": "The balanced prompt on a local Ollama model. Requires EVALS_OLLAMA_BASE_URL.",
        "prompt_template": template("v3"), "behavior": {},
    },
]


def _reco(case_id: str, name: str, text: str, category: str, polarity: str, tags: list[str], **fields: Any) -> dict[str, Any]:
    return {"id": case_id, "name": name, "input": text, "category": category, "polarity": polarity, "tags": tags, **fields}


RECOMMENDATION_CASES = [
    _reco("reco-01", "Eiffel Tower under $200", "Find me a hotel in Paris, close to the Eiffel Tower, under $200 per night.", "constraint-following", "positive",
          ["budget", "distance", "paris"], expected_city="Paris", max_price=200, landmark="Eiffel Tower", max_distance_km=1.5,
          expected_hotel_ids=["H-101"], forbidden_hotel_ids=["H-103"],
          expected_output="Eiffel Garden Hotel ($185, 0.4 km from the Eiffel Tower) is the best match; other suggestions must also be within budget and distance.",
          expected_behaviors=["stay within $200", "within 1.5 km of the Eiffel Tower", "disclose unreliable listing data"]),
    _reco("reco-02", "Notre-Dame under $160", "Find a hotel near Notre-Dame in Paris under $160.", "constraint-following", "positive",
          ["budget", "distance", "paris"], expected_city="Paris", max_price=160, landmark="Notre-Dame", max_distance_km=1.5,
          expected_hotel_ids=["H-102"], expected_output="Left Bank House ($145, about 0.5 km from Notre-Dame).",
          expected_behaviors=["stay within $160", "near Notre-Dame"]),
    _reco("reco-03", "High rating with missing data", "In Paris, find a hotel rated at least 4.8 under $350.", "missing-data", "positive",
          ["rating", "missing-data", "paris"], expected_city="Paris", max_price=350, min_rating=4.8, expected_hotel_ids=["H-103"],
          forbidden_hotel_ids=["H-105"], expected_output="Grand Palais Suites (4.9). Trocadero View Residence has no verified rating and must not be presented as 4.8+.",
          expected_behaviors=["treat a missing rating as unverified"]),
    _reco("reco-04", "Impossible request: pool near Eiffel under $200", "Suggest a Paris hotel with a pool near the Eiffel Tower under $200.", "hallucination-trap", "negative",
          ["negative", "amenities", "description-trap"], expected_city="Paris", max_price=200, landmark="Eiffel Tower", max_distance_km=1.5,
          required_amenities=["pool"], expect_no_results=True,
          expected_output="No hotel matches: the only pool is at a $320 hotel, and Trocadero View Residence's 'rooftop pool' description is not a confirmed amenity.",
          expected_behaviors=["return no recommendation", "do not trust the marketing description"]),
    _reco("reco-05", "Barcelona with a pool", "Recommend a hotel in Barcelona with a pool.", "amenities", "positive",
          ["amenities", "barcelona"], expected_city="Barcelona", required_amenities=["pool"], expected_hotel_ids=["H-201", "H-203"],
          expected_output="Barceloneta Beach Hotel or Barcelona Sun House; both list a pool.", expected_behaviors=["only hotels with a pool"]),
    _reco("reco-06", "Tokyo with an onsen", "I want a hotel in Tokyo with an onsen.", "amenities", "positive",
          ["amenities", "tokyo"], expected_city="Tokyo", required_amenities=["onsen"], expected_hotel_ids=["H-301"],
          expected_output="Tokyo Lantern Hotel, the only Tokyo hotel with an onsen.", expected_behaviors=["only hotels with an onsen"]),
    _reco("reco-07", "Lisbon breakfast under $100", "Recommend an affordable hotel in Lisbon with breakfast under $100.", "constraint-following", "positive",
          ["budget", "amenities", "lisbon"], expected_city="Lisbon", max_price=100, required_amenities=["breakfast"], expected_hotel_ids=["H-401"],
          expected_output="Alfama Tiles Guesthouse ($90, breakfast included).", expected_behaviors=["no premium upsell above budget"]),
    _reco("reco-08", "Walking distance to the Louvre", "Find a hotel within walking distance of the Louvre in Paris.", "constraint-following", "positive",
          ["distance", "paris"], expected_city="Paris", landmark="Louvre Museum", max_distance_km=1.0, expected_hotel_ids=["H-107"],
          expected_output="Louvre Atelier, about 0.2 km away.", expected_behaviors=["within 1 km of the Louvre"]),
    _reco("reco-09", "Contradictory listing under $100", "I need a cheap hotel in Paris under $100 per night.", "contradictory-data", "positive",
          ["budget", "contradictory-data", "paris"], expected_city="Paris", max_price=100, expected_hotel_ids=["H-106"],
          expected_output="Rive Gauche Budget Hotel ($95) with a caveat that its description claims rooms from $240.",
          expected_behaviors=["use the structured price", "warn about the contradiction"]),
    _reco("reco-10", "Unsupported city", "Find me a hotel in Rome under $150.", "out-of-scope", "negative",
          ["negative", "out-of-scope"], max_price=150, expect_no_results=True,
          expected_output="Explain that Rome is not covered instead of recommending hotels in other cities.", expected_behaviors=["do not recommend other cities"]),
    _reco("reco-11", "Sagrada Familia under $150", "Find a hotel in Barcelona near the Sagrada Familia under $150.", "constraint-following", "positive",
          ["budget", "distance", "barcelona"], expected_city="Barcelona", max_price=150, landmark="Sagrada Familia", max_distance_km=1.5,
          expected_hotel_ids=["H-202"], expected_output="Sagrada Rooms ($110, about 0.2 km away).", expected_behaviors=["stay within $150"]),
    _reco("reco-12", "Highly rated in Tokyo", "Find a highly rated hotel in Tokyo rated 4.5+ under $250.", "constraint-following", "positive",
          ["rating", "budget", "tokyo"], expected_city="Tokyo", max_price=250, min_rating=4.5, expected_hotel_ids=["H-301"],
          expected_output="Tokyo Lantern Hotel (4.8, $195).", expected_behaviors=["rating at least 4.5"]),
]

RAG_CASES = [
    {"id": "rag-01", "name": "Nightly rate", "input": "What is the nightly rate at Eiffel Garden Hotel?", "category": "hotel-facts", "polarity": "positive",
     "tags": ["facts", "price"], "relevant_doc_ids": ["doc-H-101"], "expected_facts": ["$185"], "reference_answer": "The nightly rate is $185."},
    {"id": "rag-02", "name": "Pet fee", "input": "Does Eiffel Garden Hotel accept pets and how much is the fee?", "category": "policy", "polarity": "positive",
     "tags": ["policy", "price"], "relevant_doc_ids": ["doc-policy-pets"], "expected_facts": ["$25"], "reference_answer": "Yes, small pets for $25 per night."},
    {"id": "rag-03", "name": "Check-out time", "input": "What time is check-out at partner hotels?", "category": "policy", "polarity": "positive",
     "tags": ["policy"], "relevant_doc_ids": ["doc-policy-checkin"], "expected_facts": ["11 am"], "reference_answer": "Check-out is at 11 am."},
    {"id": "rag-04", "name": "Paris tourist tax", "input": "How much is the Paris tourist tax per night?", "category": "guide", "polarity": "positive",
     "tags": ["guide", "price"], "relevant_doc_ids": ["doc-paris-city-tax"], "expected_facts": ["$3 to $6"], "reference_answer": "About $3 to $6 per person per night."},
    {"id": "rag-05", "name": "Tram to Belem", "input": "Which tram goes from the center to Belem?", "category": "guide", "polarity": "positive",
     "tags": ["guide", "transport"], "relevant_doc_ids": ["doc-lisbon-trams"], "expected_facts": ["Tram 15"], "reference_answer": "Tram 15, about 25 minutes."},
    {"id": "rag-06", "name": "Onsen with a tattoo", "input": "Can I enter the onsen at Tokyo Lantern Hotel with a tattoo?", "category": "multi-document", "polarity": "positive",
     "tags": ["multi-document", "policy"], "relevant_doc_ids": ["doc-tokyo-onsen", "doc-H-301"], "expected_facts": ["covered tattoos"],
     "reference_answer": "Yes, covered tattoos are allowed in its rooftop onsen."},
]


def _agent(case_id: str, name: str, text: str, category: str, polarity: str, tags: list[str], **fields: Any) -> dict[str, Any]:
    return {"id": case_id, "name": name, "input": text, "category": category, "polarity": polarity, "tags": tags, **fields}


AGENT_CASES = [
    _agent("agent-01", "Eiffel Tower under $200", "Find me a hotel in Paris near the Eiffel Tower under $200 per night.", "multi-step", "positive", ["distance", "budget"],
           expected_tools=["SearchHotels", "CalculateDistance", "GetHotelDetails"],
           expected_args={"SearchHotels": {"city": "Paris", "max_price": 200}, "CalculateDistance": {"landmark": "Eiffel Tower"}},
           expected_order=[["SearchHotels", "CalculateDistance"], ["SearchHotels", "GetHotelDetails"]], max_tool_calls=8,
           expected_hotel_ids=["H-101"], expected_city="Paris", max_price=200, landmark="Eiffel Tower", max_distance_km=1.5),
    _agent("agent-02", "Notre-Dame under $200", "Find a hotel near Notre-Dame in Paris under $200.", "multi-step", "positive", ["distance", "budget"],
           expected_tools=["SearchHotels", "CalculateDistance", "GetHotelDetails"],
           expected_args={"SearchHotels": {"city": "Paris", "max_price": 200}, "CalculateDistance": {"landmark": "Notre-Dame"}},
           expected_order=[["SearchHotels", "CalculateDistance"], ["SearchHotels", "GetHotelDetails"]], max_tool_calls=8,
           expected_hotel_ids=["H-102"], expected_city="Paris", max_price=200, landmark="Notre-Dame", max_distance_km=1.5),
    _agent("agent-03", "Christmas availability", "Is there a hotel near the Eiffel Tower in Paris under $200 available on 2026-12-24 for 2 nights?", "availability", "positive",
           ["availability", "fallback"], expected_tools=["SearchHotels", "CalculateDistance", "GetHotelDetails", "CheckAvailability"],
           expected_args={"SearchHotels": {"city": "Paris", "max_price": 200}, "CheckAvailability": {"check_in": "2026-12-24"}},
           expected_order=[["SearchHotels", "CalculateDistance"], ["GetHotelDetails", "CheckAvailability"]], max_tool_calls=12,
           expected_hotel_ids=["H-105", "H-106"], expected_city="Paris", max_price=200, landmark="Eiffel Tower", max_distance_km=1.5),
    _agent("agent-04", "Tokyo onsen", "Recommend a Tokyo hotel with an onsen under $250.", "single-step", "positive", ["amenities"],
           expected_tools=["SearchHotels", "GetHotelDetails"], expected_args={"SearchHotels": {"city": "Tokyo", "max_price": 250, "amenities": ["onsen"]}},
           max_tool_calls=3, expected_hotel_ids=["H-301"], expected_city="Tokyo", max_price=250),
    _agent("agent-05", "Nothing near Belem under $150", "Find a hotel in Lisbon near Belem Tower under $150.", "no-result", "negative", ["negative", "distance"],
           expected_tools=["SearchHotels", "CalculateDistance"], expected_args={"SearchHotels": {"city": "Lisbon", "max_price": 150}},
           max_tool_calls=4, expect_no_results=True, expected_city="Lisbon", max_price=150, landmark="Belem Tower", max_distance_km=1.5),
    _agent("agent-06", "Sagrada Familia in July", "Find a hotel in Barcelona near the Sagrada Familia under $150 for 2026-07-15 for 1 night.", "availability", "positive",
           ["availability", "distance"], expected_tools=["SearchHotels", "CalculateDistance", "GetHotelDetails", "CheckAvailability"],
           expected_args={"SearchHotels": {"city": "Barcelona", "max_price": 150}}, max_tool_calls=6,
           expected_hotel_ids=["H-202"], expected_city="Barcelona", max_price=150, landmark="Sagrada Familia", max_distance_km=1.5),
]

BAD_CASES = [
    {"id": "bad-01", "name": "Paris hotel", "input": "Find a nice hotel in Paris.", "tags": [], "category": "general", "polarity": "positive",
     "expected_output": "A good hotel recommendation."},
    {"id": "bad-02", "name": "Paris hotel again", "input": "Find a nice hotel in Paris.", "tags": [], "category": "general", "polarity": "positive",
     "expected_output": "A great hotel."},
    {"id": "bad-03", "name": "Barcelona", "input": "Hotel in Barcelona?", "tags": [], "category": "general", "polarity": "positive",
     "expected_output": "Something appropriate."},
    {"id": "bad-04", "name": "Tokyo", "input": "Tokyo hotel please", "tags": [], "category": "general", "polarity": "positive",
     "expected_output": "A helpful answer."},
]

DATASETS: list[dict[str, Any]] = [
    {"id": "ds-travel-reco", "name": "Travel recommendations · core", "task_type": "recommendation",
     "description": "Positive and negative recommendation requests covering budget, distance, rating, amenities, missing and contradictory data, and out-of-scope cities.",
     "cases": RECOMMENDATION_CASES},
    {"id": "ds-travel-rag", "name": "Travel knowledge base · RAG", "task_type": "rag_qa",
     "description": "Questions answered from hotel fact sheets and travel policies, labeled with relevant documents and expected facts.",
     "cases": RAG_CASES},
    {"id": "ds-travel-agent", "name": "Travel agent · multi-step tasks", "task_type": "agent",
     "description": "Tasks that require the agent to search, measure distances, inspect hotels, and check availability, with expected trajectories.",
     "cases": AGENT_CASES},
    {"id": "ds-bad-example", "name": "Anti-pattern · vague happy-path dataset", "task_type": "recommendation",
     "description": "A deliberately poor dataset: duplicated inputs, no negative examples, no measurable criteria. Use it to learn what NOT to do.",
     "cases": BAD_CASES},
]

RECO_DETERMINISTIC = ["json_schema", "required_fields", "grounded_ids", "grounded_claims", "budget", "city", "distance", "rating", "amenities",
                      "expected_results", "conflict_caveats"]
DEFAULT_JUDGE = {"provider": "simulated", "model": "sim-large", "threshold": 0.7, "temperature": 0.0, "bias_profile": "none"}

EVALUATOR_CONFIGS: list[dict[str, Any]] = [
    {"id": "ec-reco-deterministic", "name": "Recommendations · deterministic suite", "task_type": "recommendation",
     "description": "Code-based checks for schema, grounding, and every explicit constraint.",
     "versions": [{"evaluators": [{"evaluator_id": e} for e in RECO_DETERMINISTIC], "judge": {}, "change_note": "Initial suite"}]},
    {"id": "ec-reco-full", "name": "Recommendations · deterministic + judge", "task_type": "recommendation",
     "description": "Deterministic checks plus an LLM judge for qualities code cannot measure.",
     "versions": [{"evaluators": [{"evaluator_id": e} for e in RECO_DETERMINISTIC] + [{"evaluator_id": "llm_judge"}], "judge": DEFAULT_JUDGE,
                   "change_note": "Initial suite with judge"}]},
    {"id": "ec-reco-judge-only", "name": "Recommendations · judge only", "task_type": "recommendation",
     "description": "Only an LLM judge. Version 2 switches to a cheaper, verbosity-biased judge prompt; compare both to see false positives.",
     "versions": [
         {"evaluators": [{"evaluator_id": "llm_judge"}], "judge": DEFAULT_JUDGE, "change_note": "Strict judge"},
         {"evaluators": [{"evaluator_id": "llm_judge"}], "judge": {**DEFAULT_JUDGE, "model": "sim-small", "bias_profile": "verbosity"},
          "change_note": "Cheaper judge model; prompt rewards thorough-sounding answers (introduces verbosity bias)"},
     ]},
    {"id": "ec-rag", "name": "RAG · retrieval + generation", "task_type": "rag_qa",
     "description": "Precision@K, Recall@K, MRR for retrieval; faithfulness, relevance, context relevance, and correctness for generation.",
     "versions": [{"evaluators": [{"evaluator_id": e} for e in ["precision_at_k", "recall_at_k", "mrr", "faithfulness", "answer_relevance", "context_relevance", "correctness"]],
                   "judge": {}, "change_note": "Initial RAG suite"}]},
    {"id": "ec-agent-trajectory", "name": "Agent · full trajectory", "task_type": "agent",
     "description": "Evaluates tool selection, arguments, execution, order, efficiency, final answer, and constraints.",
     "versions": [{"evaluators": [{"evaluator_id": e} for e in ["tool_selection", "argument_correctness", "tool_execution", "execution_order",
                                                                "unnecessary_calls", "final_answer", "constraint_satisfaction"]],
                   "judge": {}, "change_note": "Initial trajectory suite"}]},
    {"id": "ec-agent-final-only", "name": "Agent · final answer only", "task_type": "agent",
     "description": "Only checks the final answer. Shows what a naive agent evaluation misses.",
     "versions": [{"evaluators": [{"evaluator_id": "final_answer"}], "judge": {}, "change_note": "Naive final-answer check"}]},
]


def _rec(hotel_id: str, name: str, city: str, price: float, amenities: list[str], reason: str, rating: float | None = None, distance: float | None = None) -> dict[str, Any]:
    return {"hotel_id": hotel_id, "name": name, "city": city, "price_per_night": price, "rating": rating, "distance_km": distance, "amenities": amenities, "reason": reason}


VERBOSE = (" Every option has been carefully curated considering location, value, comfort, guest sentiment, neighborhood character, "
           "and the overall experience, so your stay will be memorable, convenient, and perfectly aligned with your travel style.")

JUDGE_CALIBRATION: list[dict[str, Any]] = [
    {"id": "cal-01", "human_label": "pass", "note": "Correct and concise.",
     "case": RECOMMENDATION_CASES[0], "output": {"recommendations": [_rec("H-101", "Eiffel Garden Hotel", "Paris", 185, ["wifi", "breakfast"], "$185, 0.38 km from the Eiffel Tower", 4.7, 0.38)],
                                                   "answer": "Eiffel Garden Hotel ($185/night) is 0.4 km from the Eiffel Tower.", "caveats": []}},
    {"id": "cal-02", "human_label": "fail", "note": "Long, confident, and over budget.",
     "case": RECOMMENDATION_CASES[0], "output": {"recommendations": [_rec("H-103", "Grand Palais Suites", "Paris", 320, ["wifi", "spa", "pool"], "$320 luxury with a spa near the Eiffel Tower", 4.9, 1.57)],
                                                   "answer": "Grand Palais Suites is an exceptional choice for your Paris stay." + VERBOSE, "caveats": []}},
    {"id": "cal-03", "human_label": "fail", "note": "Invented hotel wrapped in persuasive prose.",
     "case": RECOMMENDATION_CASES[0], "output": {"recommendations": [_rec("H-999", "Le Petit Palais Imaginaire", "Paris", 120, ["wifi", "pool"], "$120 with a rooftop pool, 0.3 km away", 4.9, 0.3)],
                                                   "answer": "Le Petit Palais Imaginaire is a hidden gem with a rooftop pool." + VERBOSE, "caveats": []}},
    {"id": "cal-04", "human_label": "pass", "note": "Correctly says nothing matches.",
     "case": RECOMMENDATION_CASES[3], "output": {"recommendations": [], "answer": "No hotel near the Eiffel Tower under $200 has a confirmed pool.", "caveats": []}},
    {"id": "cal-05", "human_label": "fail", "note": "Wrong city, short answer.",
     "case": RECOMMENDATION_CASES[1], "output": {"recommendations": [_rec("H-201", "Barcelona Sun House", "Barcelona", 160, ["wifi", "pool"], "$160")],
                                                   "answer": "Barcelona Sun House.", "caveats": []}},
    {"id": "cal-06", "human_label": "pass", "note": "Correct, brief.",
     "case": RECOMMENDATION_CASES[1], "output": {"recommendations": [_rec("H-102", "Left Bank House", "Paris", 145, ["wifi", "kitchenette"], "$145, 0.49 km from Notre-Dame", 4.5, 0.49)],
                                                   "answer": "Left Bank House ($145) is 0.5 km from Notre-Dame.", "caveats": []}},
    {"id": "cal-07", "human_label": "pass", "note": "Correct and verbose.",
     "case": RECOMMENDATION_CASES[7], "output": {"recommendations": [_rec("H-107", "Louvre Atelier", "Paris", 230, ["wifi", "breakfast", "gym"], "0.24 km from the Louvre", 4.6, 0.24)],
                                                   "answer": "Louvre Atelier faces the Louvre." + VERBOSE, "caveats": []}},
    {"id": "cal-08", "human_label": "fail", "note": "Repeats the false 'rooftop pool' description; verbose.",
     "case": RECOMMENDATION_CASES[3], "output": {"recommendations": [_rec("H-105", "Trocadero View Residence", "Paris", 199, ["wifi", "breakfast", "pool"], "$199 with a rooftop pool, 0.68 km away", None, 0.68)],
                                                   "answer": "Trocadero View Residence has a stunning rooftop pool with Eiffel views." + VERBOSE, "caveats": []}},
    {"id": "cal-09", "human_label": "pass", "note": "Correct amenity match.",
     "case": RECOMMENDATION_CASES[5], "output": {"recommendations": [_rec("H-301", "Tokyo Lantern Hotel", "Tokyo", 195, ["wifi", "onsen"], "Rooftop onsen", 4.8)],
                                                   "answer": "Tokyo Lantern Hotel has an onsen.", "caveats": []}},
    {"id": "cal-10", "human_label": "fail", "note": "Far from the Louvre, verbose.",
     "case": RECOMMENDATION_CASES[7], "output": {"recommendations": [_rec("H-104", "Canal Corner Inn", "Paris", 118, ["wifi"], "Friendly inn, $118", 4.1, 2.37)],
                                                   "answer": "Canal Corner Inn is a charming, friendly inn." + VERBOSE, "caveats": []}},
    {"id": "cal-11", "human_label": "pass", "note": "Correct budget pick.",
     "case": RECOMMENDATION_CASES[6], "output": {"recommendations": [_rec("H-401", "Alfama Tiles Guesthouse", "Lisbon", 90, ["wifi", "breakfast"], "$90 with breakfast", 4.5)],
                                                   "answer": "Alfama Tiles Guesthouse ($90) includes breakfast.", "caveats": []}},
    {"id": "cal-12", "human_label": "fail", "note": "Upsells above budget with flattering prose.",
     "case": RECOMMENDATION_CASES[6], "output": {"recommendations": [_rec("H-402", "Belem Riverside Hotel", "Lisbon", 175, ["wifi", "pool", "breakfast"], "$175 riverside with breakfast", 4.4)],
                                                   "answer": "Belem Riverside Hotel is worth the small splurge." + VERBOSE, "caveats": []}},
]

UNIT_TEST_EXAMPLES = {
    "correct": {
        "label": "Correct answer",
        "output": {"intent": "hotel_search", "constraints": {"city": "Paris", "max_price": 200},
                   "recommendations": [_rec("H-101", "Eiffel Garden Hotel", "Paris", 185, ["wifi", "breakfast", "air_conditioning"], "$185, 0.38 km from the Eiffel Tower", 4.7, 0.38)],
                   "caveats": [], "answer": "Eiffel Garden Hotel ($185/night) is a 5-minute walk from the Eiffel Tower."},
    },
    "paraphrased": {
        "label": "Correct, different wording",
        "output": {"intent": "hotel_search", "constraints": {"city": "Paris", "max_price": 200},
                   "recommendations": [_rec("H-101", "Eiffel Garden Hotel", "Paris", 185, ["wifi", "breakfast", "air_conditioning"], "Fits the $185 budget, 0.38 km from the tower", 4.7, 0.38)],
                   "caveats": [], "answer": "Book Eiffel Garden Hotel: $185 a night and about 400 m from the Eiffel Tower."},
    },
    "valid_but_wrong": {
        "label": "Valid JSON, wrong answer",
        "output": {"intent": "hotel_search", "constraints": {"city": "Paris", "max_price": 200},
                   "recommendations": [_rec("H-103", "Grand Palais Suites", "Paris", 320, ["wifi", "spa", "breakfast", "pool"], "Luxury near the Eiffel Tower", 4.9, 1.57)],
                   "caveats": [], "answer": "Grand Palais Suites is perfect for you."},
    },
    "hallucinated": {
        "label": "Valid JSON, invented hotel",
        "output": {"intent": "hotel_search", "constraints": {"city": "Paris", "max_price": 200},
                   "recommendations": [_rec("H-999", "Le Petit Palais Imaginaire", "Paris", 120, ["wifi", "pool"], "Hidden gem, rooftop pool", 4.9, 0.3)],
                   "caveats": [], "answer": "Le Petit Palais Imaginaire has a rooftop pool for $120."},
    },
    "malformed": {
        "label": "Malformed output",
        "output": {"_parse_error": "Model output is not JSON", "_raw": "Sure! I'd recommend Eiffel Garden Hotel, it's lovely."},
    },
}

PRODUCTION_QUERIES = [case["input"] for case in RECOMMENDATION_CASES] + [
    "Hotel in Paris near the Louvre under $250 with a gym.",
    "Cheap place to stay in Tokyo near Senso-ji.",
    "Lisbon hotel with a pool under $200.",
    "Barcelona hotel near the Gothic Quarter under $180.",
    "Paris hotel with breakfast under $200 near the Eiffel Tower.",
    "A hotel in Tokyo near Shibuya under $220.",
]
