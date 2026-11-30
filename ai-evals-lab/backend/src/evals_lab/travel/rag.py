"""Simplified RAG pipeline: query -> retrieval -> context -> generation -> answer."""
from __future__ import annotations

import json
import math
import re
from collections import Counter
from typing import Any

from evals_lab.llm.base import ChatMessage, ChatRequest
from evals_lab.observability.tracing import TraceRecorder
from evals_lab.travel.catalog import DOCUMENTS, DOCUMENTS_BY_ID
from evals_lab.travel.parsing import content_tokens, split_sentences
from evals_lab.travel.runtime import AppResult, Runtime, Usage, behavior, call_model, parse_json_output

RAG_PROMPT = (
    "Answer the traveler's question using ONLY the context documents. Cite the document ids you used. "
    "If the context does not contain the answer, say you don't know.\n\n"
    "Context:\n{context}\n\nQuestion: {question}\n\n"
    'Respond with JSON: {{"answer": string, "citations": [document ids]}}'
)


class BM25Index:
    def __init__(self, documents: tuple[dict[str, Any], ...], k1: float = 1.4, b: float = 0.75) -> None:
        self.documents = documents
        self.k1, self.b = k1, b
        self.doc_tokens = [content_tokens(f"{d['title']} {d['text']}") for d in documents]
        self.avg_len = sum(len(t) for t in self.doc_tokens) / len(self.doc_tokens)
        df: Counter[str] = Counter()
        for tokens in self.doc_tokens:
            df.update(set(tokens))
        n = len(documents)
        self.idf = {term: math.log(1 + (n - freq + 0.5) / (freq + 0.5)) for term, freq in df.items()}

    def search(self, query_tokens: list[str], k: int) -> list[dict[str, Any]]:
        scored = []
        for document, tokens in zip(self.documents, self.doc_tokens):
            tf = Counter(tokens)
            score = 0.0
            for term in query_tokens:
                if term not in tf:
                    continue
                freq = tf[term]
                score += self.idf.get(term, 0.0) * freq * (self.k1 + 1) / (freq + self.k1 * (1 - self.b + self.b * len(tokens) / self.avg_len))
            scored.append((score, document))
        scored.sort(key=lambda item: (-item[0], item[1]["id"]))
        return [
            {"rank": rank, "doc_id": doc["id"], "title": doc["title"], "score": round(score, 4), "text": doc["text"]}
            for rank, (score, doc) in enumerate(scored[:k], start=1)
        ]


INDEX = BM25Index(DOCUMENTS)
# A partial re-index that silently lost the hotel fact sheets (a common production retrieval bug).
STALE_INDEX = BM25Index(tuple(d for d in DOCUMENTS if d["kind"] != "hotel"))


def retrieve(question: str, k: int, failure_mode: str, tracer: TraceRecorder) -> list[dict[str, Any]]:
    with tracer.span("rag.retrieve", kind="retriever", k=k) as span:
        query_tokens = content_tokens(question)
        index = INDEX
        if failure_mode == "retrieval_miss":
            index = STALE_INDEX
            span.event("failure_injected", detail="Search ran against a partial index that is missing every hotel fact sheet")
        span.set(query_tokens=query_tokens, index_documents=len(index.documents))
        results = index.search(query_tokens, k)
        span.set(retrieved=[{"doc_id": r["doc_id"], "score": r["score"]} for r in results])
    return results


def build_context(retrieved: list[dict[str, Any]], tracer: TraceRecorder) -> str:
    with tracer.span("rag.build_context") as span:
        context = "\n\n".join(f"[{r['doc_id']}] {r['title']}: {r['text']}" for r in retrieved)
        span.set(characters=len(context), documents=len(retrieved))
    return context


def _simulate_answer(question: str, retrieved: list[dict[str, Any]], failure_mode: str) -> dict[str, Any]:
    question_tokens = set(content_tokens(question))
    candidates = []
    for doc in retrieved:
        for position, sentence in enumerate(split_sentences(doc["text"])):
            overlap = len(question_tokens & set(content_tokens(sentence)))
            if overlap:
                candidates.append((overlap, -doc["rank"], -position, sentence, doc["doc_id"]))
    candidates.sort(reverse=True)
    best = candidates[0][0] if candidates else 0
    chosen = [c for c in candidates if c[0] >= best * 0.75][:2]
    if not chosen:
        return {"answer": "I don't know based on the available documents.", "citations": []}
    answer = " ".join(sentence for *_, sentence, _ in chosen)
    citations = sorted({doc_id for *_, doc_id in chosen})
    if failure_mode == "unfaithful_generation":
        answer = re.sub(r"\$(\d+)", lambda m: f"${int(int(m.group(1)) * 0.8)}", answer, count=1)
        answer += " It also includes free airport transfers and a rooftop pool for every guest."
    return {"answer": answer, "citations": citations}


def answer_question(system: dict[str, Any], question: str, failure_mode: str, runtime: Runtime, tracer: TraceRecorder, k: int | None = None, transient_failures: int = 0) -> AppResult:
    usage = Usage()
    k = k or int(behavior(system, "rag_k", 3))
    with tracer.span("rag_pipeline", kind="application", system_version=system["id"], failure_mode=failure_mode):
        retrieved = retrieve(question, k, failure_mode, tracer)
        context = build_context(retrieved, tracer)
        request = ChatRequest(
            messages=[ChatMessage("system", "You answer travel questions from provided documents. Respond only with JSON."),
                      ChatMessage("user", RAG_PROMPT.format(context=context, question=question))],
            json_mode=True,
            simulator=lambda _req: (json.dumps(_simulate_answer(question, retrieved, failure_mode)), []),
            simulated_transient_failures=transient_failures,
        )
        response = call_model(runtime, system, request, usage, tracer, "llm.generate_answer")
        with tracer.span("parse_output") as span:
            output = parse_json_output(response.text)
            span.set(parse_ok="_parse_error" not in output)
    output["retrieved"] = [{k_: v for k_, v in r.items() if k_ != "text"} for r in retrieved]
    return AppResult(output=output, usage=usage, context={"retrieved": retrieved, "context": context})


def document(doc_id: str) -> dict[str, Any] | None:
    return DOCUMENTS_BY_ID.get(doc_id)
