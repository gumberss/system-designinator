# Learning module design

Every module follows the same loop: **understand the problem → observe the failure → build an evaluation → execute it → analyze the result → improve the system**. Content lives in `backend/src/evals_lab/learning/content.py`; verification lives in `backend/src/evals_lab/services/learning.py`.

## Module anatomy

| Section | Purpose |
|---|---|
| Concept | Short explanation of the idea. Kept to a few paragraphs. |
| The problem | A realistic engineering scenario that motivates the module. |
| Interactive demo | A lab component backed by real API calls (`demo.component`). |
| Exercise | Steps, progressive hints, and the expected outcome. |
| Why it matters | The cost of getting it wrong. |
| In production | How teams implement it in real systems. |
| Takeaways | Three bullets to remember. |
| Requirements | Evidence the backend verifies from real state (runs, comparisons, datasets, traces, lab events). |
| Quiz | Short questions. Answers and explanations are revealed only on check or after completion. |

## Modules and their verified evidence

| # | Module | Demo | Evidence required to complete |
|---|---|---|---|
| 1 | What are evals? | Unit tests vs evaluation on the same output | Ran the *valid but wrong* and *paraphrased* variants |
| 2 | Evaluation datasets | Quality reports (anti-pattern vs core) | Viewed the anti-pattern report; built a dataset or version with a negative example scoring ≥ 70 |
| 3 | Deterministic evaluations | Evaluator source and quick runs | A clean deterministic run (100% pass) and a constraint-injection run where *Within budget* fails |
| 4 | LLM-as-a-Judge | Judge prompt/raw output, calibration, consistency | Calibrated a verbosity-biased judge with ≥ 1 false positive; ran a consistency check at temperature > 0 |
| 5 | Evaluation metrics | Editable confusion matrix and outcomes table | Computed a case with accuracy ≥ 80% and recall < 50% |
| 6 | RAG evaluation | Step-by-step RAG pipeline | Produced both a *retrieval* and a *generation* diagnosis |
| 7 | Agent evaluation | Tool-calling agent with trajectory evaluation | A run where the final answer passes but the trajectory fails |
| 8 | Regression testing | A/B comparison | A comparison containing at least one regressed case |
| 9 | Production evals | Traffic simulation, alerts, traces | Simulated traffic and promoted a trace into a dataset |

## Progression rules

- Module 1 is always available. Module N unlocks when module N−1 is completed.
- Completed modules remain fully accessible, and their quiz answers become visible.
- `POST /learning/modules/{slug}/check` re-evaluates the evidence on every call. The response explains each unmet requirement with a hint, and each quiz answer with an explanation. It answers why the work is not complete yet, not only that it is incomplete.
- Progress is stored per user id (`local` in this single-user lab) and can be reset.

## Designed teaching outcomes (verified by tests)

- Version A → B on the core dataset fixes seven cases and regresses two (the amenity cases), so the verdict is *mixed*: pass rate rises from 25% to 67% while cost rises about 12×. B → C fixes the remaining four failures with no regressions, on a cheaper model.
- Calibration: the strict judge matches all 12 human labels; the verbosity-biased judge produces several false positives, all of them long answers.
- RAG: a retrieval miss drives Recall@K to 0; an unfaithful generation keeps retrieval perfect and drops faithfulness.
- Agent: the *wrong path* failure keeps the final answer correct while argument correctness and unnecessary-call checks fail.
