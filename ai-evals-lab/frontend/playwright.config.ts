import { defineConfig } from "@playwright/test";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const port = Number(process.env.E2E_PORT ?? 8010);
// The config is evaluated by the runner and again by each worker; the env var keeps one fresh database per test run.
process.env.E2E_DB ??= path.join(os.tmpdir(), `evals-e2e-${Date.now()}.db`);
const dbFile = process.env.E2E_DB;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1440, height: 950 },
    trace: "retain-on-failure",
    // Lets you reuse an already-installed Chromium when the bundled build is missing.
    launchOptions: process.env.CHROME_EXE ? { executablePath: process.env.CHROME_EXE } : {},
  },
  webServer: {
    // Serves the built SPA (run `npm run build` first) and the API against a fresh SQLite database.
    command: `python -m uvicorn evals_lab.main:create_app --factory --host 127.0.0.1 --port ${port}`,
    cwd: fileURLToPath(new URL("../backend", import.meta.url)),
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PYTHONPATH: "src",
      EVALS_DATABASE_URL: `sqlite:///${dbFile.replace(/\\/g, "/")}`,
      EVALS_LOG_LEVEL: "WARNING",
      EVALS_RETRY_BASE_SECONDS: "0",
    },
  },
});
