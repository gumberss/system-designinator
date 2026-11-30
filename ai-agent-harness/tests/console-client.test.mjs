import test from "node:test";
import assert from "node:assert/strict";
import { ApiClient, ApiError, agentSpec, artifactHash, nextPage, terminal } from "../src/agent_harness/console/client.js";

test("sends authentication, conditional writes and idempotency only to local API paths", async () => {
  let captured;
  const api = new ApiClient("test-token", async (path, options) => {
    captured = { path, options };
    return new Response('{"version":2}', { headers: { ETag: '"2"' } });
  });
  const result = await api.request("/v1/agents/example", {
    method: "PATCH", body: { instructions: "new" }, etag: '"1"', idempotencyKey: "stable-key",
  });
  assert.equal(captured.options.headers.Authorization, "Bearer test-token");
  assert.equal(captured.options.headers["If-Match"], '"1"');
  assert.equal(captured.options.headers["Idempotency-Key"], "stable-key");
  assert.equal(captured.options.credentials, "omit");
  assert.equal(captured.options.redirect, "error");
  assert.equal(captured.options.cache, "no-store");
  assert.deepEqual(JSON.parse(captured.options.body), { instructions: "new" });
  assert.deepEqual(result, { data: { version: 2 }, etag: '"2"' });
  for (const path of ["https://example.invalid/v1/me", "//example.invalid/v1/me", "/v1/../secret", "/console/"]) {
    await assert.rejects(api.request(path), (error) => error.code === "invalid_path");
  }
});

test("errors preserve server classification and correlation without exposing the token", async () => {
  const api = new ApiClient("secret", async () => new Response('{"code":"precondition_failed"}', {
    status: 412, headers: { "x-correlation-id": "correlation-123" },
  }));
  await assert.rejects(api.request("/v1/me"), (error) => error instanceof ApiError
    && error.status === 412 && error.code === "precondition_failed"
    && error.correlation === "correlation-123" && !error.message.includes("secret"));
});

test("explicitly rejects malformed JSON, network failures and unexpected HTTP responses", async () => {
  await assert.rejects(new ApiClient("x", async () => new Response("<html>")).request("/v1/me"),
    (error) => error.code === "invalid_response");
  await assert.rejects(new ApiClient("x", async () => { throw new Error("network"); }).request("/v1/me"),
    (error) => error.code === "network" && error.message.includes("incerto"));
  await assert.rejects(new ApiClient("x", async () => new Response("{}", { status: 401 })).request("/v1/me"),
    (error) => error.status === 401);
});

test("closing a session clears the token and cancels outstanding requests", async () => {
  let complete;
  let signal;
  const api = new ApiClient("secret", async (_path, options) => {
    signal = options.signal;
    return await new Promise((resolve) => { complete = resolve; });
  });
  const pending = api.request("/v1/me");
  api.close();
  assert.equal(api.token, "");
  assert.equal(signal.aborted, true);
  complete(new Response("{}"));
  await assert.rejects(pending, (error) => error.code === "session_closed");
  await assert.rejects(api.request("/v1/me"), (error) => error.code === "session_closed");
});

test("full agent editing preserves all editable policies and resolves server model keys", () => {
  const primary = { provider: "openai", model: "primary" };
  const fallback = { model: "fallback", provider: "anthropic" };
  const agent = {
    instructions: "policy", selection: primary, fallbacks: [fallback], allowed_tools: ["calculator"],
    limits: { max_steps: 3 }, result_schema: { type: "object" }, approval_policy: { required_tools: ["calculator"] },
  };
  assert.deepEqual(agentSpec(agent, { main: { model: "primary", provider: "openai" }, backup: fallback }), {
    instructions: "policy", model_key: "main", fallback_keys: ["backup"], allowed_tools: ["calculator"],
    limits: { max_steps: 3 }, output_schema: { type: "object" }, approval_policy: { required_tools: ["calculator"] },
  });
  assert.throws(() => agentSpec(agent, { main: primary }), /catálogo/);
});

test("pagination keeps filters and artifact binding requires a strong SHA256 ETag", () => {
  assert.equal(nextPage("/v1/executions?limit=20&status=failed", "abc"), "/v1/executions?limit=20&status=failed&cursor=abc");
  assert.equal(artifactHash('"' + "a".repeat(64) + '"'), "a".repeat(64));
  assert.throws(() => artifactHash(null));
  assert.throws(() => artifactHash('W/"' + "a".repeat(64) + '"'));
  for (const status of ["succeeded", "failed", "cancelled", "expired"]) assert.equal(terminal(status), true);
  for (const status of ["queued", "running", "waiting_approval"]) assert.equal(terminal(status), false);
});
