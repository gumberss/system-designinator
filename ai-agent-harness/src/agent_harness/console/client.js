export class ApiError extends Error {
  constructor(message, status = 0, code = "network", correlation = "") {
    super(message);
    this.status = status;
    this.code = code;
    this.correlation = correlation;
  }
}

export class ApiClient {
  constructor(token, transport = globalThis.fetch.bind(globalThis)) {
    this.token = token;
    this.transport = transport;
    this.controllers = new Set();
    this.closed = false;
  }

  close() {
    this.closed = true;
    this.token = "";
    for (const controller of this.controllers) controller.abort();
    this.controllers.clear();
  }

  async request(path, { method = "GET", body, etag, idempotencyKey } = {}) {
    if (this.closed) throw new ApiError("Sessão encerrada.", 0, "session_closed");
    if (!/^\/v1\/[a-zA-Z0-9/?=&_%.-]+$/.test(path) || path.includes("..")) {
      throw new ApiError("Caminho de API inválido.", 0, "invalid_path");
    }
    const controller = new AbortController();
    this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 15000);
    const headers = { Authorization: `Bearer ${this.token}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (etag) headers["If-Match"] = etag;
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    try {
      const response = await this.transport(path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal, credentials: "omit", cache: "no-store", redirect: "error",
      });
      if (this.closed) throw new ApiError("Sessão encerrada.", 0, "session_closed");
      const text = await response.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        throw new ApiError("A API retornou uma resposta que não é JSON.", response.status, "invalid_response");
      }
      if (!response.ok) {
        const hints = {
          401: "Token ausente, inválido ou expirado. Reconecte com um access token válido.",
          403: "Seu vínculo ou suas permissões não permitem esta operação.",
          404: "Recurso inexistente ou não visível para esta identidade.",
          409: "Conflito de estado. Atualize os dados antes de tentar novamente.",
          412: "Outra pessoa alterou este recurso. Reabra-o antes de salvar.",
          422: "Dados inválidos. Confira os campos e os contratos em /docs.",
          429: "Limite de requisições ou cota atingido. Aguarde antes de tentar novamente.",
          503: "Uma dependência do backend está indisponível.",
        };
        throw new ApiError(
          hints[response.status] || `A API recusou a operação (HTTP ${response.status}).`,
          response.status, typeof data?.code === "string" ? data.code : "http_error",
          response.headers.get("x-correlation-id") || data?.correlation_id || "",
        );
      }
      return { data, etag: response.headers.get("etag") };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (controller.signal.aborted) {
        throw new ApiError(
          this.closed ? "Sessão encerrada." : "Tempo de resposta excedido. A operação pode ter sido aceita; confira antes de repetir.",
          0, this.closed ? "session_closed" : "timeout",
        );
      }
      throw new ApiError("Não foi possível acessar a API. Em uma escrita, o resultado pode ser incerto; confira antes de repetir.");
    } finally {
      clearTimeout(timer);
      this.controllers.delete(controller);
    }
  }
}

export const terminal = (status) => ["succeeded", "failed", "cancelled", "expired"].includes(status);
export const segment = (value) => encodeURIComponent(value);
export function canonical(value) {
  if (Array.isArray(value)) return JSON.stringify(value.map((item) => JSON.parse(canonical(item))));
  if (value !== null && typeof value === "object") {
    return JSON.stringify(Object.fromEntries(Object.keys(value).sort().map((key) => [key, JSON.parse(canonical(value[key]))])));
  }
  return JSON.stringify(value);
}
export function agentSpec(agent, models) {
  const find = (selection) => {
    const match = Object.keys(models).find((key) => canonical(models[key]) === canonical(selection));
    if (!match) throw new Error("O modelo desta versão não está mais no catálogo. Crie uma configuração explicitamente com os modelos atuais.");
    return match;
  };
  return {
    instructions: agent.instructions, model_key: find(agent.selection),
    fallback_keys: agent.fallbacks.map(find), allowed_tools: agent.allowed_tools,
    limits: agent.limits, output_schema: agent.result_schema, approval_policy: agent.approval_policy,
  };
}
export function nextPage(path, cursor) {
  const url = new URL(path, "http://console.invalid");
  if (cursor) url.searchParams.set("cursor", cursor);
  return url.pathname + url.search;
}
export function artifactHash(etag) {
  if (!/^"[0-9a-f]{64}"$/.test(etag || "")) throw new Error("A API não retornou o ETag do artefato. Não é seguro enviar a avaliação.");
  return etag.slice(1, -1);
}
