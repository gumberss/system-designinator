import { useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { keys, useModule, useModules } from "../api/queries";
import type { CheckResult, ModuleDetail, ModulesResponse } from "../api/types";
import AgentLab from "../components/labs/AgentLab";
import DatasetQualityDemo from "../components/labs/DatasetQualityDemo";
import DeterministicDemo from "../components/labs/DeterministicDemo";
import JudgeLab from "../components/labs/JudgeLab";
import MetricsLab from "../components/labs/MetricsLab";
import ProductionMini from "../components/labs/ProductionMini";
import RagLab from "../components/labs/RagLab";
import RegressionMini from "../components/labs/RegressionMini";
import UnitVsEval from "../components/labs/UnitVsEval";
import { useApiMutation, useToast } from "../components/Toast";
import { Alert, Badge, Card, Collapsible, ErrorState, Skeleton } from "../components/ui";

const DEMOS: Record<string, () => ReactNode> = {
  "unit-vs-eval": () => <UnitVsEval />,
  "dataset-quality": () => <DatasetQualityDemo />,
  "deterministic-evaluators": () => <DeterministicDemo />,
  "judge-lab": () => <JudgeLab />,
  "metrics-lab": () => <MetricsLab />,
  "rag-lab": () => <RagLab />,
  "agent-lab": () => <AgentLab />,
  "regression-lab": () => <RegressionMini />,
  "production-lab": () => <ProductionMini />,
};

const STATUS_TONE = { completed: "green", available: "blue", locked: "gray" } as const;

const sleep = (msValue: number) => new Promise((resolve) => window.setTimeout(resolve, msValue));

function Section({ n, title, children, id }: { n: number; title: string; children: ReactNode; id?: string }) {
  return (
    <section className="module-section" id={id} aria-labelledby={`sec-${n}`}>
      <div className="section-number" aria-hidden>
        {n}
      </div>
      <div className="section-body">
        <h2 id={`sec-${n}`}>{title}</h2>
        {children}
      </div>
    </section>
  );
}

function Exercise({ module }: { module: ModuleDetail }) {
  const [hints, setHints] = useState(0);
  const ex = module.exercise;
  return (
    <Card title={ex.title}>
      <ol className="steps">
        {ex.steps.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
      <div className="hints">
        {ex.hints.slice(0, hints).map((h, i) => (
          <Alert key={i} tone="blue" title={`Hint ${i + 1}`}>
            {h}
          </Alert>
        ))}
        {hints < ex.hints.length && (
          <button type="button" className="button soft small" onClick={() => setHints((h) => h + 1)}>
            💡 Reveal hint {hints + 1} of {ex.hints.length}
          </button>
        )}
      </div>
      <Collapsible title="Expected outcome">
        <p>{ex.expected_outcome}</p>
      </Collapsible>
    </Card>
  );
}

function Checklist({ module, onRefresh, refreshing, result }: { module: ModuleDetail; onRefresh: () => void; refreshing: boolean; result?: CheckResult }) {
  const reqs = result?.requirements ?? module.requirements;
  return (
    <Card
      title="Requirements checklist"
      subtitle="Verified against your real activity in the lab."
      actions={
        <button type="button" className="button small" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? "Refreshing…" : "↻ Refresh"}
        </button>
      }
    >
      <ul className="checklist">
        {reqs.map((r) => (
          <li key={r.id} className={r.met ? "met" : "unmet"}>
            <span className={`check-icon ${r.met ? "ci-pass" : "ci-fail"}`} aria-label={r.met ? "met" : "not met"}>
              {r.met ? "✓" : "✗"}
            </span>
            <div>
              <div>{r.description}</div>
              {!r.met && <div className="small muted">Hint: {r.hint}</div>}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default function ModulePage() {
  const { slug = "" } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const module = useModule(slug);
  const modules = useModules();
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<CheckResult | undefined>();

  useEffect(() => {
    setAnswers({});
    setResult(undefined);
  }, [slug]);

  // Any successful lab action may satisfy a requirement: refresh the checklist.
  useEffect(
    () =>
      qc.getMutationCache().subscribe((event) => {
        if (event.type === "updated" && event.action.type === "success") qc.invalidateQueries({ queryKey: keys.module(slug) });
      }),
    [qc, slug],
  );

  const check = useApiMutation({
    mutationFn: async () => {
      // The API commits after responding: give a just-finished lab action time to land, and re-check once if needed.
      const post = () => api.post<CheckResult>(`/learning/modules/${slug}/check`, { answers });
      let r = await post();
      if (!r.passed && r.requirements.some((x) => !x.met)) {
        await sleep(700);
        r = await post();
      }
      if (r.passed) {
        for (let i = 0; i < 20; i++) {
          const list = await api.get<ModulesResponse>("/learning/modules");
          if (list.modules.find((x) => x.slug === slug)?.status === "completed") {
            qc.setQueryData(keys.modules, list);
            break;
          }
          await sleep(150);
        }
      }
      return r;
    },
    onSuccess: (r) => {
      setResult(r);
      qc.invalidateQueries({ queryKey: keys.modules });
      qc.invalidateQueries({ queryKey: keys.module(slug) });
      if (module.data?.next) qc.invalidateQueries({ queryKey: keys.module(module.data.next) });
      if (r.passed) toast.success("Module complete. The next module is unlocked.");
    },
  });

  if (module.isLoading) return <Skeleton lines={10} />;
  if (module.isError) return <ErrorState error={module.error} retry={() => module.refetch()} />;
  const m = module.data;
  if (!m) return null;
  const order = modules.data?.modules ?? [];
  const prev = order.find((x) => x.slug === m.previous);
  const next = order.find((x) => x.slug === m.next);
  const quizResult = new Map(result?.quiz.map((q) => [q.id, q]) ?? []);

  const header = (
    <div className="module-header">
      <div className="eyebrow">
        Module {m.id} of 9 · {m.duration_minutes} min
      </div>
      <h1>{m.title}</h1>
      <p className="subtitle">{m.summary}</p>
      <Badge tone={STATUS_TONE[m.status]}>{m.status}</Badge>
    </div>
  );

  const nav = (
    <nav className="module-nav" aria-label="Module navigation">
      {prev ? (
        <Link className="button" to={`/learn/${prev.slug}`}>
          ← {prev.title}
        </Link>
      ) : (
        <Link className="button" to="/learn">
          ← All modules
        </Link>
      )}
      {next && (
        <Link className={`button${m.status === "completed" ? " primary" : ""}`} to={`/learn/${next.slug}`}>
          {next.title} →
        </Link>
      )}
    </nav>
  );

  if (m.status === "locked") {
    return (
      <div className="stack-lg module-page">
        {header}
        <Card className="locked-card">
          <div className="lock-icon" aria-hidden>
            🔒
          </div>
          <h2>This module is locked</h2>
          <p>Modules unlock in order. Complete the previous module to open this one.</p>
          {prev && (
            <Link className="button primary" to={`/learn/${prev.slug}`}>
              Go to “{prev.title}”
            </Link>
          )}
        </Card>
        {nav}
      </div>
    );
  }

  const demo = DEMOS[m.demo.component];

  return (
    <div className="stack-lg module-page">
      {header}
      {m.status === "completed" && <Alert tone="green" title="Completed">You finished this module. Everything stays available for review and experimentation.</Alert>}

      <Section n={1} title="Concept">
        {m.concept.map((p, i) => (
          <p key={i} className="prose">
            {p}
          </p>
        ))}
      </Section>

      <Section n={2} title="The problem">
        <div className="scenario-card">
          <div className="eyebrow">Scenario</div>
          <h3>{m.problem.title}</h3>
          <p>{m.problem.scenario}</p>
        </div>
      </Section>

      <Section n={3} title="Interactive demo">
        <p className="muted">{m.demo.instructions}</p>
        <div className="demo-frame">{demo ? demo() : <Alert tone="orange">Demo “{m.demo.component}” is not available.</Alert>}</div>
      </Section>

      <Section n={4} title="Exercise">
        <Exercise module={m} />
      </Section>

      <Section n={5} title="Why it matters">
        <p className="prose">{m.why_it_matters}</p>
      </Section>

      <Section n={6} title="In production">
        <div className="scenario-card prod">
          <h3>{m.production_example.title}</h3>
          <p>{m.production_example.body}</p>
        </div>
      </Section>

      <Section n={7} title="Key takeaways">
        <ul className="takeaways">
          {m.takeaways.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </Section>

      <Section n={8} title="Check your work">
        <div className="stack-lg">
          <Checklist module={m} onRefresh={() => module.refetch()} refreshing={module.isFetching} result={result} />
          <Card title="Quiz">
            <div className="quiz">
              {m.quiz.map((q, qi) => {
                const feedback = quizResult.get(q.id);
                return (
                  <fieldset key={q.id} className={`quiz-question${feedback ? (feedback.correct ? " correct" : " wrong") : ""}`}>
                    <legend>
                      {qi + 1}. {q.question}
                    </legend>
                    {q.options.map((opt, i) => (
                      <label key={i} className={`quiz-option${feedback && feedback.answer === i ? " is-answer" : ""}`}>
                        <input
                          type="radio"
                          name={`quiz-${q.id}`}
                          value={i}
                          checked={answers[q.id] === i}
                          onChange={() => setAnswers((a) => ({ ...a, [q.id]: i }))}
                          data-testid={`quiz-option-${q.id}-${i}`}
                        />
                        <span>{opt}</span>
                      </label>
                    ))}
                    {feedback && (
                      <p className={`quiz-feedback ${feedback.correct ? "text-green" : "text-red"}`}>
                        {feedback.correct ? "✓ Correct. " : `✗ Not quite — the answer is “${q.options[feedback.answer]}”. `}
                        {feedback.explanation}
                      </p>
                    )}
                    {!feedback && m.status === "completed" && q.explanation && <p className="small muted">{q.explanation}</p>}
                  </fieldset>
                );
              })}
            </div>
            <div className="row-between wrap">
              <span className="muted small">{Object.keys(answers).length}/{m.quiz.length} answered</span>
              <button type="button" className="button primary" data-testid="check-module" onClick={() => check.mutate()} disabled={check.isPending}>
                {check.isPending ? "Checking…" : "✓ Check my work"}
              </button>
            </div>
          </Card>
          <div aria-live="polite">
            {result && (
              <div className={`module-result ${result.passed ? "passed" : "failed"}`} data-testid="module-result" data-passed={String(result.passed)}>
                <div className="module-result-icon" aria-hidden>
                  {result.passed ? "🎉" : "⟳"}
                </div>
                <div>
                  <strong>{result.passed ? "Module passed!" : "Module not passed yet"}</strong>
                  <p>{result.message}</p>
                  {!result.passed && (
                    <ul className="bullets small">
                      {result.requirements
                        .filter((r) => !r.met)
                        .map((r) => (
                          <li key={r.id}>
                            {r.description} <span className="muted">({r.hint})</span>
                          </li>
                        ))}
                      {result.quiz
                        .filter((q) => !q.correct)
                        .map((q) => (
                          <li key={q.id}>Quiz question {q.id.replace("q", "")} is incorrect.</li>
                        ))}
                    </ul>
                  )}
                  {result.passed && next && (
                    <Link className="button primary" to={`/learn/${next.slug}`}>
                      Continue to “{next.title}” →
                    </Link>
                  )}
                  {result.passed && !next && <Link className="button primary" to="/">Back to overview</Link>}
                </div>
              </div>
            )}
          </div>
        </div>
      </Section>
      {nav}
    </div>
  );
}
