"""RAG evaluators: retrieval quality and generation quality are measured separately."""
from __future__ import annotations

from evals_lab.evaluation.base import EvalContext, EvalOutcome, evaluator, outcome, skip
from evals_lab.travel.parsing import content_tokens, numbers_in, split_sentences

RAG = ("rag_qa",)


def retrieved_ids(ctx: EvalContext) -> list[str]:
    return [r["doc_id"] for r in ctx.app_context.get("retrieved") or ctx.output.get("retrieved") or []]


def precision_at_k(retrieved: list[str], relevant: set[str]) -> float:
    return sum(1 for d in retrieved if d in relevant) / len(retrieved) if retrieved else 0.0


def recall_at_k(retrieved: list[str], relevant: set[str]) -> float:
    return sum(1 for d in relevant if d in retrieved) / len(relevant) if relevant else 0.0


def reciprocal_rank(retrieved: list[str], relevant: set[str]) -> float:
    for rank, doc_id in enumerate(retrieved, start=1):
        if doc_id in relevant:
            return 1.0 / rank
    return 0.0


def claim_support(claim: str, context_sentences: list[str]) -> tuple[bool, float, str | None]:
    claim_tokens = set(content_tokens(claim))
    if not claim_tokens:
        return True, 1.0, None
    best, best_sentence = 0.0, None
    for sentence in context_sentences:
        overlap = len(claim_tokens & set(content_tokens(sentence))) / len(claim_tokens)
        if overlap > best:
            best, best_sentence = overlap, sentence
    context_numbers = set().union(*(numbers_in(s) for s in context_sentences)) if context_sentences else set()
    numbers_ok = numbers_in(claim) <= context_numbers
    return best >= 0.6 and numbers_ok, round(best, 3), best_sentence


def analyze_claims(ctx: EvalContext) -> list[dict]:
    answer = str(ctx.output.get("answer") or "")
    context_sentences = [s for r in ctx.app_context.get("retrieved") or [] for s in split_sentences(r.get("text", ""))]
    claims = []
    for sentence in split_sentences(answer):
        supported, overlap, evidence = claim_support(sentence, context_sentences)
        claims.append({"claim": sentence, "supported": supported, "overlap": overlap, "evidence": evidence})
    return claims


@evaluator("precision_at_k", "Precision@K", "rag_retrieval", RAG,
           "Share of the K retrieved documents that are relevant. Low precision fills the context with noise.",
           "When context window space and distraction matter.", threshold=0.3)
def precision_at_k_eval(ctx: EvalContext) -> EvalOutcome:
    relevant = set(ctx.case.get("relevant_doc_ids") or [])
    if not relevant:
        return skip("precision_at_k", "The case has no relevance labels.")
    ids = retrieved_ids(ctx)
    value = precision_at_k(ids, relevant)
    threshold = float(ctx.params.get("threshold", 0.3))
    return outcome(ctx, "precision_at_k", value >= threshold, f"{value:.0%} of {len(ids)} retrieved documents are relevant (threshold {threshold:.0%}).", value,
                   retrieved=ids, relevant=sorted(relevant))


@evaluator("recall_at_k", "Recall@K", "rag_retrieval", RAG,
           "Share of relevant documents that appear in the top K. If recall is low, the generator never sees the evidence.",
           "The first metric to check when a RAG answer is wrong.", threshold=1.0)
def recall_at_k_eval(ctx: EvalContext) -> EvalOutcome:
    relevant = set(ctx.case.get("relevant_doc_ids") or [])
    if not relevant:
        return skip("recall_at_k", "The case has no relevance labels.")
    ids = retrieved_ids(ctx)
    value = recall_at_k(ids, relevant)
    threshold = float(ctx.params.get("threshold", 1.0))
    missing = sorted(relevant - set(ids))
    explanation = f"Found {len(relevant) - len(missing)} of {len(relevant)} relevant documents in the top {len(ids)}."
    if missing:
        explanation += f" Missing: {', '.join(missing)}."
    return outcome(ctx, "recall_at_k", value >= threshold, explanation, value, missing=missing)


@evaluator("mrr", "Mean Reciprocal Rank", "rag_retrieval", RAG,
           "1/rank of the first relevant document. Rewards putting the best evidence first.",
           "When generators weigh earlier context more heavily or you truncate context.", threshold=0.5)
def mrr_eval(ctx: EvalContext) -> EvalOutcome:
    relevant = set(ctx.case.get("relevant_doc_ids") or [])
    if not relevant:
        return skip("mrr", "The case has no relevance labels.")
    value = reciprocal_rank(retrieved_ids(ctx), relevant)
    threshold = float(ctx.params.get("threshold", 0.5))
    rank = round(1 / value) if value else None
    return outcome(ctx, "mrr", value >= threshold, f"First relevant document at rank {rank}." if rank else "No relevant document retrieved.", value)


@evaluator("faithfulness", "Faithfulness", "rag_generation", RAG,
           "Share of answer claims supported by the retrieved context (lexical overlap plus exact number matching).",
           "To detect hallucination: the answer adds facts the evidence does not contain.", threshold=0.99)
def faithfulness(ctx: EvalContext) -> EvalOutcome:
    claims = analyze_claims(ctx)
    if not claims:
        return outcome(ctx, "faithfulness", False, "Empty answer.", 0.0)
    supported = sum(1 for c in claims if c["supported"])
    value = supported / len(claims)
    threshold = float(ctx.params.get("threshold", 0.99))
    unsupported = [c["claim"] for c in claims if not c["supported"]]
    explanation = f"{supported} of {len(claims)} claims are supported by the context."
    if unsupported:
        explanation += f" Unsupported: \"{unsupported[0]}\""
    return outcome(ctx, "faithfulness", value >= threshold, explanation, value, claims=claims)


@evaluator("answer_relevance", "Answer relevance", "rag_generation", RAG,
           "How much of the question's key content the answer addresses (token coverage).",
           "To catch answers that are true but off-topic.", threshold=0.5)
def answer_relevance(ctx: EvalContext) -> EvalOutcome:
    question = set(content_tokens(str(ctx.case.get("input") or "")))
    answer = set(content_tokens(str(ctx.output.get("answer") or "")))
    value = len(question & answer) / len(question) if question else 0.0
    threshold = float(ctx.params.get("threshold", 0.5))
    return outcome(ctx, "answer_relevance", value >= threshold, f"The answer covers {value:.0%} of the question's key terms.", value,
                   missing_terms=sorted(question - answer))


@evaluator("context_relevance", "Context relevance", "rag_generation", RAG,
           "Share of context sentences that relate to the question. Label-free: works without relevance annotations.",
           "When you have no gold labels yet but need a signal about retrieval noise.", threshold=0.2)
def context_relevance(ctx: EvalContext) -> EvalOutcome:
    question = set(content_tokens(str(ctx.case.get("input") or "")))
    sentences = [s for r in ctx.app_context.get("retrieved") or [] for s in split_sentences(r.get("text", ""))]
    if not sentences:
        return outcome(ctx, "context_relevance", False, "No context was retrieved.", 0.0)
    related = sum(1 for s in sentences if question & set(content_tokens(s)))
    value = related / len(sentences)
    threshold = float(ctx.params.get("threshold", 0.2))
    return outcome(ctx, "context_relevance", value >= threshold, f"{related} of {len(sentences)} context sentences relate to the question.", value)


@evaluator("correctness", "Correctness", "rag_generation", RAG,
           "Share of reference facts (from the dataset) that appear in the answer.",
           "When you have a reference answer. Measures end-to-end correctness regardless of where the failure came from.", threshold=0.99)
def correctness(ctx: EvalContext) -> EvalOutcome:
    facts = [str(f) for f in ctx.case.get("expected_facts") or []]
    if not facts:
        return skip("correctness", "The case has no expected facts.")
    answer = str(ctx.output.get("answer") or "").lower()
    found = [f for f in facts if f.lower() in answer]
    value = len(found) / len(facts)
    threshold = float(ctx.params.get("threshold", 0.99))
    missing = [f for f in facts if f not in found]
    explanation = f"{len(found)} of {len(facts)} expected facts present."
    if missing:
        explanation += f" Missing: {', '.join(missing)}."
    return outcome(ctx, "correctness", value >= threshold, explanation, value, missing=missing)


def diagnose(outcomes: dict[str, EvalOutcome]) -> dict[str, str]:
    recall = outcomes.get("recall_at_k")
    faith = outcomes.get("faithfulness")
    correct = outcomes.get("correctness")
    generation_failed = bool((faith and faith.applicable and faith.passed is False) or (correct and correct.applicable and correct.passed is False))
    recall_value = recall.score if recall and recall.applicable else None
    if recall_value == 0:
        return {"stage": "retrieval", "summary": "Retrieval failure: none of the evidence needed to answer reached the model."}
    if recall_value is not None and recall_value < 1 and generation_failed:
        return {"stage": "retrieval", "summary": "Retrieval failure: only part of the evidence was retrieved, and the answer suffered for it."}
    if generation_failed:
        return {"stage": "generation", "summary": "Generation failure: the right evidence was retrieved, but the answer misused or ignored it."}
    if recall_value is not None and recall_value < 1:
        return {"stage": "healthy", "summary": "The answer is correct, but retrieval missed some relevant evidence; this may break on harder questions."}
    return {"stage": "healthy", "summary": "Retrieval found the evidence and the answer stayed faithful to it."}
