import { expect, test, type Page } from "@playwright/test";

// The flows share one backend database and build on each other (learning progress), so they run in order.
test.describe.configure({ mode: "serial" });

let consoleErrors: string[] = [];

test.beforeEach(({ page }) => {
  consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(e.message));
});

test.afterEach(() => {
  expect(consoleErrors, "browser console errors").toEqual([]);
});

const tid = (page: Page, id: string) => page.getByTestId(id);

test("every page renders", async ({ page }) => {
  const paths = ["/", "/learn", "/learn/what-are-evals", "/concepts", "/playground", "/playground?tab=try", "/playground?tab=rag",
    "/playground?tab=agent", "/datasets", "/datasets/ds-travel-reco", "/evaluators", "/evaluators?tab=configs", "/evaluators?tab=judge",
    "/experiments", "/regression", "/production", "/settings"];
  for (const path of paths) {
    await page.goto(path);
    await expect(page.locator("main h1").first(), path).toBeVisible();
  }
  for (const id of ["nav-learn", "nav-concepts", "nav-playground", "nav-datasets", "nav-evaluators", "nav-experiments", "nav-regression", "nav-production", "nav-settings", "nav-overview"]) {
    await tid(page, id).click();
    await expect(page.locator("main h1").first()).toBeVisible();
  }
});

test("experiment run completes once, even on double click, and cases are inspectable", async ({ page, request }) => {
  await page.goto("/playground");
  await tid(page, "run-system-select").selectOption("travel-v3");
  await tid(page, "run-dataset-select").selectOption("ds-travel-reco");
  await tid(page, "run-config-select").selectOption("ec-reco-deterministic");
  await tid(page, "run-failure-select").selectOption("none");
  await tid(page, "run-submit").dblclick();
  await expect(tid(page, "run-status")).toHaveText("completed", { timeout: 60_000 });
  await expect(tid(page, "run-pass-rate")).toContainText("100%");
  expect(await (await request.get("/api/runs")).json()).toHaveLength(1);
  await tid(page, "case-row").first().click();
  await expect(tid(page, "case-inspector")).toBeVisible();
  await expect(tid(page, "trace-timeline")).toBeVisible();
});

test("regression A vs B is mixed with two regressions", async ({ page }) => {
  await page.goto("/regression");
  await tid(page, "regression-dataset-select").selectOption("ds-travel-reco");
  await tid(page, "regression-config-select").selectOption("ec-reco-deterministic");
  await tid(page, "regression-baseline-select").selectOption("travel-v1");
  await tid(page, "regression-candidate-select").selectOption("travel-v2");
  await tid(page, "regression-submit").click();
  await expect(tid(page, "comparison-verdict")).toContainText("mixed", { timeout: 60_000 });
  await expect(tid(page, "comparison-regressed-count")).toHaveText("2");
  await expect(tid(page, "comparison-fixed-count")).toHaveText("7");
});

test("RAG lab distinguishes retrieval and generation failures", async ({ page }) => {
  await page.goto("/playground?tab=rag");
  await tid(page, "rag-case-select").selectOption("rag-01");
  await tid(page, "rag-failure-select").selectOption("retrieval_miss");
  await tid(page, "rag-run").click();
  await expect(tid(page, "rag-diagnosis")).toHaveAttribute("data-stage", "retrieval");
  await tid(page, "rag-failure-select").selectOption("unfaithful_generation");
  await tid(page, "rag-run").click();
  await expect(tid(page, "rag-diagnosis")).toHaveAttribute("data-stage", "generation");
});

test("agent lab exposes a correct answer reached through a wrong path", async ({ page }) => {
  await page.goto("/playground?tab=agent");
  await tid(page, "agent-case-select").selectOption("agent-01");
  await tid(page, "agent-failure-select").selectOption("wrong_path");
  await tid(page, "agent-run").click();
  await expect(tid(page, "agent-verdict-final")).toHaveAttribute("data-passed", "true");
  await expect(tid(page, "agent-verdict-trajectory")).toHaveAttribute("data-passed", "false");
});

test("a verbosity-biased judge produces false positives", async ({ page }) => {
  await page.goto("/evaluators?tab=judge");
  await tid(page, "judge-bias-select").selectOption("verbosity");
  await tid(page, "judge-calibrate").click();
  await expect(tid(page, "judge-fp-count")).toBeVisible();
  expect(Number(await tid(page, "judge-fp-count").textContent())).toBeGreaterThanOrEqual(1);
});

test("production incident raises alerts and a trace can be promoted", async ({ page }) => {
  await page.goto("/production");
  await tid(page, "simulate-scenario-select").selectOption("hallucination_spike");
  await tid(page, "simulate-count").fill("150");
  await tid(page, "simulate-run").click();
  await expect(tid(page, "alert-hallucinations")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("trace-filter-failed").click();
  await tid(page, "trace-row").first().click();
  await expect(tid(page, "trace-drawer")).toBeVisible();
  await tid(page, "promote-trace").click();
  await tid(page, "promote-submit").click();
  await expect(page.getByText(/Added case prod-/)).toBeVisible();
});

test("completing module 1 unlocks module 2", async ({ page }) => {
  await page.goto("/learn/what-are-evals");
  await tid(page, "variant-valid_but_wrong").click();
  // The structural test passes this wrong answer, but the exact-match test fails it, so the combined unit verdict is "fail".
  await expect(tid(page, "unit-verdict")).toHaveAttribute("data-passed", "false");
  await expect(tid(page, "eval-verdict")).toHaveAttribute("data-passed", "false");
  await tid(page, "variant-paraphrased").click();
  await expect(tid(page, "eval-verdict")).toHaveAttribute("data-passed", "true");
  await tid(page, "quiz-option-q1-1").check();
  await tid(page, "quiz-option-q2-1").check();
  await tid(page, "check-module").click();
  await expect(tid(page, "module-result")).toHaveAttribute("data-passed", "true");
  await page.goto("/learn");
  await expect(tid(page, "module-status-what-are-evals")).toHaveText("completed");
  await expect(tid(page, "module-status-evaluation-datasets")).toHaveText("available");
  await expect(tid(page, "module-status-deterministic-evaluators")).toHaveText("locked");
});

test("dataset editor saves a new immutable version", async ({ page }) => {
  await page.goto("/datasets");
  await page.getByLabel("Name").fill("E2E dataset");
  await page.getByRole("button", { name: /Create dataset/ }).click();
  await page.waitForURL(/\/datasets\/ds_/);
  await tid(page, "case-add").click();
  const editor = page.locator(".case-editor");
  await editor.getByLabel("Input (user request)").fill("Hotel in Paris under $150 near the Louvre");
  await editor.getByLabel("Expected city").fill("Paris");
  await editor.getByLabel("Max price (USD/night)").fill("150");
  await page.getByRole("button", { name: "Add to draft" }).click();
  await tid(page, "case-save-version").click();
  await expect(page.getByText(/Saved as version 2/)).toBeVisible();
  await expect(tid(page, "quality-score")).toHaveText(/^\d+$/);
});
