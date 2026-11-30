"""Dataset management: immutable versions, validation, diffs, and quality analysis."""
from __future__ import annotations

import re
from collections import Counter
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from evals_lab.db.base import new_id, utcnow
from evals_lab.db.models import Dataset, DatasetVersion
from evals_lab.observability import audit
from evals_lab.services.common import Invalid, NotFound, canonical_hash, iso

TASK_TYPES = ("recommendation", "rag_qa", "agent")
MEASURABLE_FIELDS = {
    "recommendation": ("expected_city", "max_price", "landmark", "min_rating", "required_amenities", "expected_hotel_ids", "forbidden_hotel_ids", "expect_no_results"),
    "rag_qa": ("relevant_doc_ids", "expected_facts"),
    "agent": ("expected_tools", "expected_args", "expected_hotel_ids", "expect_no_results", "max_tool_calls"),
}
REFERENCE_FIELDS = {
    "recommendation": ("expected_hotel_ids", "expect_no_results"),
    "rag_qa": ("expected_facts",),
    "agent": ("expected_hotel_ids", "expect_no_results"),
}
VAGUE_WORDS = re.compile(r"\b(good|great|nice|appropriate|helpful|reasonable|correct answer|something)\b", re.IGNORECASE)


def normalize_cases(cases: list[dict[str, Any]], task_type: str) -> list[dict[str, Any]]:
    if not isinstance(cases, list):
        raise Invalid("cases must be a list")
    normalized, seen = [], set()
    for index, raw in enumerate(cases):
        if not isinstance(raw, dict):
            raise Invalid(f"Case {index + 1} must be an object")
        case = {k: v for k, v in raw.items() if v not in (None, "")}
        if not str(case.get("input") or "").strip():
            raise Invalid(f"Case {index + 1} needs a non-empty input")
        case["id"] = str(case.get("id") or f"case-{index + 1:02d}")
        if case["id"] in seen:
            raise Invalid(f"Duplicate case id '{case['id']}'")
        seen.add(case["id"])
        case.setdefault("name", case["input"][:60])
        case.setdefault("tags", [])
        case.setdefault("category", "general")
        case.setdefault("polarity", "positive")
        if case["polarity"] not in {"positive", "negative"}:
            raise Invalid(f"Case '{case['id']}' polarity must be 'positive' or 'negative'")
        for numeric in ("max_price", "max_distance_km", "min_rating", "max_tool_calls"):
            if numeric in case:
                try:
                    case[numeric] = float(case[numeric]) if numeric != "max_tool_calls" else int(case[numeric])
                except (TypeError, ValueError) as exc:
                    raise Invalid(f"Case '{case['id']}': {numeric} must be a number") from exc
        normalized.append(case)
    return normalized


def dataset_dict(dataset: Dataset, version: DatasetVersion | None = None, include_cases: bool = False) -> dict[str, Any]:
    data = {
        "id": dataset.id,
        "name": dataset.name,
        "description": dataset.description,
        "task_type": dataset.task_type,
        "current_version": dataset.current_version,
        "is_seed": dataset.is_seed,
        "created_at": iso(dataset.created_at),
        "updated_at": iso(dataset.updated_at),
    }
    if version is not None:
        data["version"] = version_dict(version, include_cases)
    return data


def version_dict(version: DatasetVersion, include_cases: bool = True) -> dict[str, Any]:
    data = {
        "id": version.id,
        "dataset_id": version.dataset_id,
        "version": version.version,
        "case_count": len(version.cases),
        "change_note": version.change_note,
        "content_hash": version.content_hash,
        "created_at": iso(version.created_at),
    }
    if include_cases:
        data["cases"] = version.cases
    return data


def get_dataset(session: Session, dataset_id: str) -> Dataset:
    dataset = session.get(Dataset, dataset_id)
    if dataset is None:
        raise NotFound(f"Dataset '{dataset_id}' not found")
    return dataset


def get_version(session: Session, dataset_id: str, version: int | None = None) -> DatasetVersion:
    dataset = get_dataset(session, dataset_id)
    number = version or dataset.current_version
    row = session.scalar(select(DatasetVersion).where(DatasetVersion.dataset_id == dataset_id, DatasetVersion.version == number))
    if row is None:
        raise NotFound(f"Dataset '{dataset_id}' has no version {number}")
    return row


def list_datasets(session: Session) -> list[dict[str, Any]]:
    result = []
    for dataset in session.scalars(select(Dataset).order_by(Dataset.is_seed.desc(), Dataset.created_at)):
        version = get_version(session, dataset.id)
        result.append(dataset_dict(dataset, version) | {"quality_score": analyze_quality(version.cases, dataset.task_type)["score"]})
    return result


def dataset_detail(session: Session, dataset_id: str, version: int | None = None) -> dict[str, Any]:
    dataset = get_dataset(session, dataset_id)
    current = get_version(session, dataset_id, version)
    versions = session.scalars(select(DatasetVersion).where(DatasetVersion.dataset_id == dataset_id).order_by(DatasetVersion.version.desc()))
    return dataset_dict(dataset, current, include_cases=True) | {"versions": [version_dict(v, False) for v in versions]}


def create_dataset(session: Session, name: str, description: str, task_type: str, cases: list[dict[str, Any]], dataset_id: str | None = None,
                   is_seed: bool = False, change_note: str = "Initial version") -> dict[str, Any]:
    if task_type not in TASK_TYPES:
        raise Invalid(f"task_type must be one of {', '.join(TASK_TYPES)}")
    if not name.strip():
        raise Invalid("name is required")
    normalized = normalize_cases(cases, task_type)
    dataset = Dataset(id=dataset_id or new_id("ds"), name=name.strip(), description=description, task_type=task_type, current_version=1, is_seed=is_seed)
    session.add(dataset)
    version = DatasetVersion(id=new_id("dsv"), dataset_id=dataset.id, version=1, cases=normalized, change_note=change_note, content_hash=canonical_hash(normalized))
    session.add(version)
    session.flush()
    audit.record(session, "dataset.created", "dataset", dataset.id, {"name": dataset.name, "task_type": task_type, "cases": len(normalized)},
                 actor="seed" if is_seed else "local-user")
    return dataset_detail(session, dataset.id)


def add_version(session: Session, dataset_id: str, cases: list[dict[str, Any]], change_note: str, name: str | None = None,
                description: str | None = None, actor: str = "local-user") -> dict[str, Any]:
    dataset = get_dataset(session, dataset_id)
    normalized = normalize_cases(cases, dataset.task_type)
    current = get_version(session, dataset_id)
    if canonical_hash(normalized) == current.content_hash and (name is None or name == dataset.name):
        raise Invalid("No changes: the cases are identical to the current version")
    number = dataset.current_version + 1
    session.add(DatasetVersion(id=new_id("dsv"), dataset_id=dataset_id, version=number, cases=normalized,
                               change_note=change_note or f"Version {number}", content_hash=canonical_hash(normalized)))
    dataset.current_version = number
    dataset.updated_at = utcnow()
    if name:
        dataset.name = name.strip()
    if description is not None:
        dataset.description = description
    session.flush()
    diff = diff_cases(current.cases, normalized)
    audit.record(session, "dataset.version_created", "dataset", dataset_id,
                 {"version": number, "change_note": change_note, "added": len(diff["added"]), "removed": len(diff["removed"]), "changed": len(diff["changed"])},
                 actor=actor)
    return dataset_detail(session, dataset_id)


def diff_cases(old: list[dict[str, Any]], new: list[dict[str, Any]]) -> dict[str, Any]:
    old_by_id = {c["id"]: c for c in old}
    new_by_id = {c["id"]: c for c in new}
    changed = []
    for case_id in old_by_id.keys() & new_by_id.keys():
        before, after = old_by_id[case_id], new_by_id[case_id]
        fields = sorted(k for k in before.keys() | after.keys() if before.get(k) != after.get(k))
        if fields:
            changed.append({"id": case_id, "fields": [{"field": f, "before": before.get(f), "after": after.get(f)} for f in fields]})
    return {
        "added": [new_by_id[i] for i in new_by_id.keys() - old_by_id.keys()],
        "removed": [old_by_id[i] for i in old_by_id.keys() - new_by_id.keys()],
        "changed": sorted(changed, key=lambda c: c["id"]),
    }


def diff_versions(session: Session, dataset_id: str, from_version: int, to_version: int) -> dict[str, Any]:
    old = get_version(session, dataset_id, from_version)
    new = get_version(session, dataset_id, to_version)
    return {"dataset_id": dataset_id, "from_version": from_version, "to_version": to_version, **diff_cases(old.cases, new.cases)}


def _check(id: str, title: str, status: str, value: Any, explanation: str, why: str, weight: int) -> dict[str, Any]:
    return {"id": id, "title": title, "status": status, "value": value, "explanation": explanation, "why_it_matters": why, "weight": weight}


def analyze_quality(cases: list[dict[str, Any]], task_type: str) -> dict[str, Any]:
    n = len(cases)
    checks = []
    checks.append(_check("size", "Enough cases", "pass" if n >= 8 else "warn" if n >= 4 else "fail", n,
                         f"{n} cases. Aim for at least 8 for a first iteration and grow it from production traces.",
                         "Too few cases make pass rates swing wildly; one flaky case moves the metric by double digits.", 1))
    negatives = sum(1 for c in cases if c.get("polarity") == "negative")
    share = negatives / n if n else 0
    checks.append(_check("negatives", "Negative examples", "pass" if 0.15 <= share <= 0.6 else "warn" if negatives else "fail", round(share, 2),
                         f"{negatives} negative example(s) ({share:.0%}). Include requests where the right behavior is to refuse or return nothing.",
                         "Without negative examples, a system that always answers confidently looks perfect.", 2))
    categories = Counter(str(c.get("category") or "general") for c in cases)
    checks.append(_check("coverage", "Category coverage", "pass" if len(categories) >= 3 else "warn" if len(categories) == 2 else "fail", dict(categories),
                         f"{len(categories)} categories.", "Evaluations only protect the behaviors they cover; a single category hides whole failure classes.", 2))
    measurable = [c for c in cases if any(c.get(f) not in (None, [], "", {}) for f in MEASURABLE_FIELDS[task_type])]
    m_share = len(measurable) / n if n else 0
    checks.append(_check("measurable", "Measurable criteria", "pass" if m_share >= 0.8 else "warn" if m_share >= 0.5 else "fail", round(m_share, 2),
                         f"{len(measurable)} of {n} cases define machine-checkable expectations.",
                         "Criteria such as 'a good answer' cannot be checked consistently, by code or by people.", 3))
    references = [c for c in cases if any(c.get(f) not in (None, [], "", False) for f in REFERENCE_FIELDS[task_type])]
    r_share = len(references) / n if n else 0
    checks.append(_check("references", "Reference answers", "pass" if r_share >= 0.6 else "warn" if r_share > 0 else "fail", round(r_share, 2),
                         f"{len(references)} of {n} cases have a reference answer.",
                         "References enable correctness checks; without them you only measure plausibility.", 2))
    inputs = Counter(re.sub(r"\W+", " ", str(c.get("input", "")).lower()).strip() for c in cases)
    duplicates = sum(count - 1 for count in inputs.values() if count > 1)
    checks.append(_check("duplicates", "No duplicates", "pass" if duplicates == 0 else "fail", duplicates,
                         f"{duplicates} duplicated input(s).", "Duplicates inflate the weight of one behavior and give a false sense of coverage.", 1))
    vague = [c["id"] for c in cases if VAGUE_WORDS.search(str(c.get("expected_output") or "")) and not any(c.get(f) for f in MEASURABLE_FIELDS[task_type])]
    checks.append(_check("vague", "Specific expectations", "pass" if not vague else "fail", vague,
                         f"{len(vague)} case(s) rely on vague expectations." if vague else "Expectations are specific.",
                         "Vague expected outputs push graders toward subjective, inconsistent judgments.", 2))
    tagged = sum(1 for c in cases if c.get("tags"))
    checks.append(_check("tags", "Tagged cases", "pass" if tagged == n else "warn" if tagged else "fail", tagged,
                         f"{tagged} of {n} cases have tags.", "Tags let you slice results (for example 'budget' failures) and spot regressions by area.", 1))
    points = {"pass": 1.0, "warn": 0.5, "fail": 0.0}
    total = sum(c["weight"] for c in checks)
    score = round(100 * sum(points[c["status"]] * c["weight"] for c in checks) / total) if n else 0
    grade = "strong" if score >= 80 else "usable" if score >= 60 else "weak"
    return {"score": score, "grade": grade, "checks": checks}


def quality_report(session: Session, dataset_id: str, version: int | None = None) -> dict[str, Any]:
    dataset = get_dataset(session, dataset_id)
    row = get_version(session, dataset_id, version)
    return {"dataset_id": dataset_id, "version": row.version, "task_type": dataset.task_type, **analyze_quality(row.cases, dataset.task_type)}
