import { ApiClient, agentSpec, artifactHash, nextPage, segment, terminal } from "./client.js";

const $ = (selector) => document.querySelector(selector);
const names = { overview: "Visão geral", agents: "Agentes", executions: "Execuções", tools: "Ferramentas", approvals: "Aprovações", evaluations: "Avaliações" };
const statuses = {
  queued: "Na fila", running: "Em execução", waiting_approval: "Aguardando aprovação", succeeded: "Concluída",
  failed: "Falhou", cancelled: "Cancelada", expired: "Expirada", pending: "Pendente", approved: "Aprovada",
  rejected: "Rejeitada", consumed: "Consumida",
};
const state = { api: null, me: null, busy: false, page: "overview", timer: null, poll: false, list: null, navigationPending: false };
const number = (value) => new Intl.NumberFormat("pt-BR").format(value);
const money = (value) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD", maximumFractionDigits: 6 }).format(Number(value));
const date = (value) => value ? new Date(value).toLocaleString("pt-BR") : "—";
const short = (value) => String(value).slice(0, 8);
const can = (permission) => state.me?.permissions.includes(permission);
const json = (value) => JSON.stringify(value, null, 2);

function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) element.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "class") element.className = value;
    else if (key === "text") element.textContent = value;
    else if (key === "list") element.setAttribute(key, value);
    else if (key in element) element[key] = value;
    else element.setAttribute(key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined) element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}
const text = (value, cls = "muted") => h("p", { class: cls }, value);
const code = (value) => h("code", {}, value);
const pre = (value) => h("pre", { tabIndex: 0 }, typeof value === "string" ? value : json(value));
const badge = (value) => h("span", { class: `badge ${["succeeded", "approved", "consumed"].includes(value) ? "green" : ["failed", "rejected", "expired", "cancelled"].includes(value) ? "red" : "amber"}` }, statuses[value] || value);
const button = (label, action, cls = "") => h("button", { type: "button", class: `button ${cls}`, onclick: () => run(action) }, label);
const link = (label, page, cls = "button ghost small") => h("a", { href: `#${page}`, class: cls }, label);
function field(label, input, hint) {
  if (!input.id) input.id = `field-${crypto.randomUUID()}`;
  if (hint) input.setAttribute("aria-describedby", `${input.id}-hint`);
  return h("div", { class: "field" }, h("label", { htmlFor: input.id }, label), input,
    hint ? h("small", { id: `${input.id}-hint` }, hint) : null);
}
function input(props = {}) { return h("input", { type: "text", ...props }); }
function select(options, selected = "") {
  const element = h("select", {}, options.map(([value, label]) => h("option", { value }, label)));
  element.value = selected;
  return element;
}
function title(eyebrow, heading, description, actions = []) {
  return h("div", { class: "page-heading" }, h("div", {}, h("div", { class: "eyebrow" }, eyebrow), h("h1", {}, heading), text(description)), h("div", { class: "actions" }, actions));
}
function panel(heading, children, subtitle = "") {
  return h("section", { class: "panel" }, h("div", { class: "panel-heading" }, h("h2", {}, heading), subtitle ? h("span", { class: "muted small-text" }, subtitle) : null), children);
}
function empty(heading, detail) {
  return h("div", { class: "empty" }, h("div", { class: "empty-symbol", "aria-hidden": "true" }, "◇"), h("h3", {}, heading), text(detail));
}
function table(headers, rows) {
  return h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, headers.map((header) => h("th", { scope: "col" }, header)))), h("tbody", {}, rows)));
}
function alertError(error, target = $("#notice")) {
  target.hidden = false;
  target.className = "notice error";
  target.replaceChildren(h("strong", {}, error.message || "Falha inesperada na interface."));
  if (error.code) target.append(text(`Código: ${error.code}${error.correlation ? ` · Correlação: ${error.correlation}` : ""}`, "small-text"));
}
function clearErrors() {
  for (const target of [$("#notice"), $("#modal-error")]) {
    target.hidden = true;
    target.replaceChildren();
  }
}
function lock(value) {
  state.busy = value;
  document.body.classList.toggle("busy", value);
  document.querySelectorAll("button").forEach((element) => {
    if (element.id === "disconnect") return;
    if (value) {
      element.dataset.wasDisabled = String(element.disabled);
      element.disabled = true;
    } else {
      if (element.dataset.wasDisabled !== undefined) element.disabled = element.dataset.wasDisabled === "true";
      delete element.dataset.wasDisabled;
    }
  });
  $("#content").setAttribute("aria-busy", String(value));
}
async function run(action) {
  if (state.busy) return;
  clearErrors();
  lock(true);
  try { await action(); }
  catch (error) {
    if (error.code === "session_closed") return;
    if (error.status === 401) disconnect();
    alertError(error, $("#modal").open ? $("#modal-error") : $("#notice"));
  } finally {
    lock(false);
    if (state.navigationPending) {
      state.navigationPending = false;
      run(render);
    }
  }
}
async function navigate(path) {
  history.pushState(null, "", `#${path}`);
  await render();
}
function modal(heading, body) {
  $("#modal-title").textContent = heading;
  $("#modal-body").replaceChildren(body);
  $("#modal-error").hidden = true;
  if (!$("#modal").open) $("#modal").showModal();
}
function form(action, ...children) {
  const element = h("form", { onsubmit: (event) => {
    event.preventDefault();
    run(action);
  } }, children, h("div", { class: "form-actions" }, h("button", { type: "submit", class: "button primary" }, "Confirmar")));
  return element;
}
function connectionUI() {
  $("#connect").hidden = !!state.me;
  $("#disconnect").hidden = !state.me;
  $("#connection-status").textContent = state.me ? `${state.me.subject} · ${state.me.role}` : "Desconectado";
  $("#connection-status").classList.toggle("connected", !!state.me);
}
function disconnect() {
  clearTimeout(state.timer);
  state.poll = false;
  state.api?.close();
  state.api = null;
  state.me = null;
  state.list = null;
  $("#modal").close();
  $("#modal-body").replaceChildren();
  connectionUI();
  disconnected();
}
function connect() {
  const token = h("textarea", { required: true, rows: 4, spellcheck: false, autocomplete: "off", maxLength: 16384, placeholder: "Cole o access token (sem o prefixo Bearer)" });
  modal("Conectar à API real", form(async () => {
    if (location.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) {
      throw new Error("Use HTTPS para enviar um token fora do loopback.");
    }
    if (!token.value.trim()) throw new Error("Informe um access token.");
    const api = new ApiClient(token.value.trim());
    let response;
    try { response = await api.request("/v1/me"); }
    catch (error) { api.close(); throw error; }
    state.api?.close();
    state.api = api;
    state.me = response.data;
    token.value = "";
    $("#modal").close();
    $("#modal-body").replaceChildren();
    connectionUI();
    await render();
  },
  text("Use um access token do provedor OIDC configurado no servidor. A interface não coleta sua senha."),
  field("Access token", token, "Somente em memória: recarregar ou sair apaga o token. Não use em computadores compartilhados."),
  h("div", { class: "notice" }, "A conexão usa a mesma origem desta página. API, PostgreSQL, Redis e autenticação precisam estar configurados. Use HTTPS fora do loopback."),
  ));
}
function disconnected() {
  const page = names[location.hash.slice(1).split("/")[0]] || names.overview;
  $("#view").replaceChildren(
    title("CONTROL PLANE / API REAL", page, "Uma visão clara de como seus agentes pensam, agem e são governados."),
    h("section", { class: "hero" }, h("div", {}, h("span", { class: "hero-kicker" }, "AUTONOMIA, COM VISIBILIDADE"), h("h2", {}, "Do primeiro prompt", h("br"), "à execução sob controle."),
      text("Configure agentes, acompanhe cada execução e mantenha decisões sensíveis nas mãos certas."),
      button("Conectar à plataforma ↗", connect, "primary")),
    h("div", { class: "hero-map", "aria-label": "Fluxo conceitual, não representa uma execução" },
      h("div", { class: "flow-node" }, "01", h("strong", {}, "Agente"), h("small", {}, "Modelo + instruções")),
      h("span", { class: "flow-line" }, "↓"),
      h("div", { class: "flow-node highlight" }, "02", h("strong", {}, "Runtime"), h("small", {}, "Políticas + ferramentas")),
      h("span", { class: "flow-line" }, "↓"),
      h("div", { class: "flow-node" }, "03", h("strong", {}, "Resultado"), h("small", {}, "Auditoria + avaliação")))),
    h("div", { class: "metric-grid" }, metric("Agentes", "—", "Configurações versionadas"), metric("Execuções", "—", "Estado persistido"), metric("Aprovações", "—", "Supervisão humana"), metric("Custos", "—", "Uso e estimativas reais")),
    panel("Seu console, conectado ao backend", h("div", { class: "info-grid" },
      info("01 / Configure", "Escolha modelos e ferramentas dentro das permissões do seu tenant."),
      info("02 / Execute", "Crie uma sessão, envie uma tarefa e acompanhe o estado durável."),
      info("03 / Governe", "Revise ações e avalie resultados com uma identidade independente."))),
    text("Nenhum dado demonstrativo é exibido. Conecte-se para carregar os recursos que sua identidade pode acessar.", "footnote"),
  );
}
function info(heading, detail) { return h("div", {}, h("h3", {}, heading), text(detail)); }
function metric(label, value, detail) { return h("div", { class: "metric" }, h("span", {}, label), h("strong", {}, value), h("small", {}, detail)); }
async function pageData(path) { return (await state.api.request(path)).data; }
function paginatedPanel(heading, data, build, loadMore) {
  return panel(heading, [
    data.items.length ? build(data.items) : empty("Nenhum registro encontrado", "Não há recursos visíveis para esta identidade neste filtro."),
    data.next_cursor ? h("div", { class: "pagination" }, button("Carregar mais", loadMore, "small")) : null,
  ]);
}
async function overview() {
  const executions = await pageData("/v1/executions?limit=20");
  const active = executions.items.filter((item) => !terminal(item.status)).length;
  const cost = executions.items.reduce((sum, item) => sum + Number(item.estimated_cost_usd), 0);
  $("#view").replaceChildren(
    title("SEU WORKSPACE", "Visão geral", "Do pedido ao resultado: acompanhe a operação dos seus agentes.", [button("Atualizar", render, "ghost"), can("execution:create") ? button("＋ Nova execução", startExecution, "primary") : null]),
    h("div", { class: "identity-strip" }, h("span", { class: "live-dot" }), "Conectado à API real", h("span", { class: "muted" }, "Tenant"), code(state.me.tenant_id), h("span", { class: "badge green" }, state.me.role)),
    h("div", { class: "metric-grid" }, metric("Agentes autorizados", number(state.me.allowed_agents.length), "Grants, não agentes cadastrados"),
      metric("Execuções carregadas", number(executions.items.length), "Primeira página, até 20 registros"),
      metric("Não finalizadas", number(active), "Somente na página carregada"),
      metric("Custo estimado", money(cost), "Somente na página carregada")),
    h("div", { class: "two-columns" }, panel("Execuções em foco", executionTable(executions.items), "Suas execuções · ordem por ID"),
      panel("O caminho de uma execução", h("ol", { class: "journey" },
        ["Autenticar e autorizar", "Carregar agente e reservar cota", "Executar modelo e ferramentas", "Aprovar ações, quando necessário", "Persistir resultado e avaliar"].map((item, index) => h("li", {}, h("span", {}, String(index + 1).padStart(2, "0")), item))))),
    h("div", { class: "actions" }, link("Ver todas as execuções →", "executions")),
  );
  if (can("metrics:read")) {
    const target = panel("Consumo do tenant hoje (UTC)", text("Carregando cotas…"));
    $("#view").append(target);
    try {
      const quota = await pageData("/v1/metrics");
      target.replaceChildren(h("h2", {}, "Consumo do tenant hoje (UTC)"), h("div", { class: "metric-grid" },
        metric("Execuções admitidas", number(quota.executions), "Total do tenant"),
        metric("Tokens contabilizados", number(quota.tokens), "Inclui reservas"),
        metric("Custo contabilizado", money(quota.cost), "Inclui reservas pessimistas"),
        metric("Reservas ativas", number(quota.active), "Inclui espera por aprovação")));
    } catch (error) { if (error.status === 401 || error.code === "session_closed") throw error; alertError(error, target); }
  }
}
function executionTable(items) {
  if (!items.length) return empty("A primeira execução começa aqui", "Crie uma sessão e envie uma tarefa para um agente autorizado.");
  return table(["Execução / agente", "Estado", "Tokens", "Estimativa", ""], items.map((item) => h("tr", {},
    h("td", {}, code(short(item.id)), h("small", { class: "block muted" }, `${short(item.agent_id)} · v${item.agent_version}`)),
    h("td", {}, badge(item.status)), h("td", {}, number(item.input_tokens + item.output_tokens)),
    h("td", {}, money(item.estimated_cost_usd), !item.usage_complete ? h("small", { class: "block muted" }, "Uso incompleto") : null),
    h("td", {}, link("Abrir →", `executions/${item.id}`)))));
}
async function listPage(kind, append = false) {
  const config = {
    agents: ["/v1/agents?limit=20", "Configurações versionadas, limitadas aos seus grants.", agentTable],
    executions: ["/v1/executions?limit=20", "Execuções da sua identidade. Paginação por ID, não por data.", executionTable],
    tools: ["/v1/tools", "Implementações confiáveis e habilitação por tenant.", toolTable],
    approvals: ["/v1/approvals?limit=20", "Ações exatas aguardando uma decisão humana independente.", approvalTable],
  }[kind];
  const path = append ? nextPage(config[0], state.list.next_cursor) : config[0];
  const data = await pageData(path);
  state.list = { items: append ? [...state.list.items, ...data.items] : data.items, next_cursor: data.next_cursor };
  const actions = [button("Atualizar", () => listPage(kind), "ghost")];
  if (kind === "agents" && can("agent:write")) actions.push(button("＋ Novo agente", () => editAgent(), "primary"));
  if (kind === "executions" && can("execution:create")) actions.push(button("＋ Nova execução", startExecution, "primary"));
  if (kind === "tools" && can("tool:write")) actions.push(button("＋ Registrar ferramenta", registerTool, "primary"));
  $("#view").replaceChildren(title("PLATAFORMA / API REAL", names[kind], config[1], actions),
    paginatedPanel("Recursos visíveis", state.list, config[2], () => listPage(kind, true)),
    text("Listas e botões respeitam seu contexto atual; o servidor revalida a autorização em cada chamada.", "footnote"));
}
function agentTable(items) {
  return table(["Agente", "Modelo", "Ferramentas", "Limites", ""], items.map((agent) => h("tr", {},
    h("td", {}, code(short(agent.id)), h("small", { class: "block muted" }, `Versão ${agent.version}`)),
    h("td", {}, agent.selection.model, h("small", { class: "block muted" }, agent.selection.provider)),
    h("td", {}, number(agent.allowed_tools.length)),
    h("td", {}, `${agent.limits.max_steps} passos`, h("small", { class: "block muted" }, `${agent.limits.execution_timeout_seconds}s`)),
    h("td", {}, button("Inspecionar →", () => inspectAgent(agent.id), "ghost small")))));
}
async function inspectAgent(id) {
  const { data: agent, etag } = await state.api.request(`/v1/agents/${segment(id)}`);
  const actions = [];
  if (can("agent:write")) {
    actions.push(button("Editar configuração", () => editAgent(agent, etag), "primary"),
      button("Desabilitar agente", () => confirmAction("Desabilitar agente", "Novas admissões e verificações de autorização serão bloqueadas para este agente.", async () => {
        await state.api.request(`/v1/agents/${segment(id)}`, { method: "DELETE", etag });
        $("#modal").close();
        await listPage("agents");
      }), "danger"));
  }
  modal(`Agente ${short(id)} · v${agent.version}`, h("div", {}, h("div", { class: "actions" }, actions), text("Configuração persistida. Conteúdo tratado como texto, nunca como HTML."), pre(agent)));
}
function confirmAction(heading, description, action) {
  modal(heading, form(action, text(description)));
}
async function editAgent(agent = null, etag = null) {
  if (agent && !etag) throw new Error("ETag ausente. Reabra o agente.");
  const initial = agent ? agentSpec(agent, state.me.models) : {
    instructions: "Descreva aqui o objetivo e as restrições do agente.",
    model_key: Object.keys(state.me.models)[0], fallback_keys: [], allowed_tools: [],
    limits: state.me.limits, output_schema: null, approval_policy: null,
  };
  const id = input({ value: agent?.id || "", required: true, readOnly: !!agent, pattern: "[0-9a-fA-F-]{36}", placeholder: "UUID previamente autorizado no seu grant" });
  const instructions = h("textarea", { value: initial.instructions, rows: 5, required: true, maxLength: 16384 });
  const model = select(Object.entries(state.me.models).map(([key, value]) => [key, `${key} · ${value.provider}/${value.model}`]), initial.model_key);
  const tools = input({ value: initial.allowed_tools.join(", "), placeholder: "add_integers_v1" });
  const advanced = h("textarea", { class: "code-input", rows: 12, required: true, spellcheck: false,
    value: json({ fallback_keys: initial.fallback_keys, limits: initial.limits, output_schema: initial.output_schema, approval_policy: initial.approval_policy }) });
  modal(agent ? "Editar configuração completa" : "Novo agente", form(async () => {
    const extra = JSON.parse(advanced.value);
    if (!extra || Array.isArray(extra) || typeof extra !== "object"
      || Object.keys(extra).some((key) => !["fallback_keys", "limits", "output_schema", "approval_policy"].includes(key))) throw new Error("Configuração avançada inválida.");
    const body = { ...extra, instructions: instructions.value, model_key: model.value,
      allowed_tools: tools.value.split(",").map((value) => value.trim()).filter(Boolean) };
    if (body.allowed_tools.some((tool) => !state.me.allowed_tools.includes(tool))) throw new Error("Há ferramentas fora dos seus grants.");
    await state.api.request(agent ? `/v1/agents/${segment(agent.id)}` : "/v1/agents", {
      method: agent ? "PATCH" : "POST", body: agent ? body : { ...body, id: id.value.trim() }, etag,
    });
    $("#modal").close();
    await navigate("agents");
  }, text("O endpoint PATCH atual substitui a configuração editável inteira e cria uma versão. Revise todos os campos."),
  field("ID do agente", id, `IDs autorizados: ${state.me.allowed_agents.join(", ") || "nenhum; solicite provisionamento ao administrador."}`),
  field("Instruções", instructions), field("Modelo instalado no servidor", model),
  field("Ferramentas permitidas (separadas por vírgula)", tools, `Seus grants: ${state.me.allowed_tools.join(", ") || "nenhum"}`),
  h("details", {}, h("summary", {}, "Configuração avançada · JSON"), field("Fallbacks, limites, schema e aprovação", advanced))));
}
async function startExecution() {
  const agentId = input({ required: true, placeholder: "UUID do agente autorizado", list: "agent-ids" });
  const ids = h("datalist", { id: "agent-ids" }, state.me.allowed_agents.map((id) => h("option", { value: id })));
  const version = input({ type: "number", min: 1, step: 1, placeholder: "Mais recente" });
  const sessionId = input({ required: true, placeholder: "UUID de uma sessão sua" });
  const prompt = h("textarea", { required: true, rows: 5, maxLength: 65536, placeholder: "Qual tarefa o agente deve realizar?" });
  const consent = input({ type: "checkbox", required: true });
  const idem = input({ readOnly: true, value: crypto.randomUUID() });
  let attempted = null;
  let attemptedKey = idem.value;
  modal("Iniciar execução real", form(async () => {
    if (!consent.checked || !prompt.value.trim()) throw new Error("Informe a tarefa e confirme a execução real.");
    const body = { agent_id: agentId.value.trim(), session_id: sessionId.value.trim(), input: prompt.value };
    if (version.value) body.agent_version = Number(version.value);
    const fingerprint = json(body);
    if (attempted !== null && attempted !== fingerprint) attemptedKey = crypto.randomUUID();
    attempted = fingerprint;
    idem.value = attemptedKey;
    const { data } = await state.api.request("/v1/executions", { method: "POST", body, idempotencyKey: attemptedKey });
    $("#modal").close();
    await navigate(`executions/${data.execution_id}`);
  }, field("Agente", agentId), ids, field("Versão (opcional)", version),
  field("Sessão", sessionId, "A sessão pertence à sua identidade e não pode ter outra execução ativa."),
  can("session:write") ? button("Criar uma nova sessão", async () => {
    const data = await pageDataPost("/v1/sessions");
    sessionId.value = data.id;
  }, "small") : null,
  field("Tarefa", prompt), field("Chave de idempotência", idem, "Reenvios deste formulário com o mesmo conteúdo reutilizam a chave. Não há retry automático."),
  h("label", { class: "check" }, consent, "Entendo que isso chama o backend real e pode consumir tokens e gerar custos.")));
}
async function pageDataPost(path, body) { return (await state.api.request(path, { method: "POST", body })).data; }
async function executionDetail(id) {
  clearTimeout(state.timer);
  const execution = await pageData(`/v1/executions/${segment(id)}`);
  const metrics = await pageData(`/v1/executions/${segment(id)}/metrics`);
  const toggle = input({ type: "checkbox", checked: state.poll });
  toggle.addEventListener("change", () => {
    state.poll = toggle.checked;
    if (state.poll) schedulePoll(id);
    else clearTimeout(state.timer);
  });
  $("#view").replaceChildren(
    title("EXECUÇÕES / DETALHE", `Execução ${short(id)}`, id, [link("← Execuções", "executions"), button("Atualizar", () => executionDetail(id), "ghost"),
      can("execution:cancel") && !terminal(execution.status) ? button("Cancelar execução", () => confirmAction("Solicitar cancelamento", "O cancelamento é cooperativo; uma ação externa já iniciada pode ter efeitos.", async () => {
        await pageDataPost(`/v1/executions/${segment(id)}/cancel`);
        $("#modal").close();
        await executionDetail(id);
      }), "danger") : null]),
    h("div", { class: "identity-strip" }, badge(execution.status), code(`Agente ${execution.agent_id} · v${execution.agent_version}`)),
    h("div", { class: "metric-grid" }, metric("Passos do modelo", number(metrics.model_steps), `${metrics.model_calls} chamadas`),
      metric("Ferramentas", number(metrics.tool_calls), `${metrics.tool_dispatches} despachos`),
      metric("Tokens", number(execution.input_tokens + execution.output_tokens), `${execution.input_tokens} entrada / ${execution.output_tokens} saída`),
      metric("Custo estimado", money(execution.estimated_cost_usd), execution.usage_complete ? "Uso contabilizado" : "Atenção: uso incompleto")),
    panel("Resultado", execution.result === null ? text("Ainda não há resultado final. A API admite; o worker executa.") : pre(execution.result)),
    panel("Contexto da execução", h("dl", { class: "facts" },
      fact("Sessão", execution.session_id), fact("Criada em", date(execution.created_at)), fact("Finalizada em", date(execution.finished_at)),
      fact("Categoria de falha", execution.failure_category || "—"), fact("Traceparent", metrics.traceparent || "—"))),
    h("label", { class: "check" }, toggle, "Atualizar a cada 5 segundos enquanto não finalizar (consome rate limit)."),
    h("div", { class: "actions" }, can("audit:read") ? button("Carregar trilha de auditoria", () => showTraces(id), "small") : text("A trilha de auditoria exige audit:read."),
      can("evaluation:read") && terminal(execution.status) ? link("Avaliar resultado →", `evaluations/${id}`) : null),
    execution.pending_approval_ids.length ? panel("Aprovações pendentes", h("div", { class: "actions" }, execution.pending_approval_ids.map((approval) => link(short(approval), `approvals/${approval}`)))) : null,
  );
  if (state.poll && !terminal(execution.status)) schedulePoll(id);
}
function schedulePoll(id) {
  clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    if (document.hidden || state.busy) { schedulePoll(id); return; }
    if (state.api && location.hash === `#executions/${id}` && state.poll) run(async () => {
      try { await executionDetail(id); } catch (error) { state.poll = false; throw error; }
    });
  }, 5000);
}
function fact(label, value) { return [h("dt", {}, label), h("dd", {}, value)]; }
async function showTraces(id, accumulated = [], cursor = null) {
  const data = await pageData(nextPage(`/v1/executions/${segment(id)}/traces?limit=50`, cursor));
  const items = [...accumulated, ...data.items];
  modal("Trilha de auditoria", h("div", {}, text("Eventos persistidos e sanitizados, não prompts nem respostas brutas. Spans distribuídos ficam no coletor OpenTelemetry."),
    items.length ? h("ol", { class: "trace-list" }, items.map((event) => h("li", {}, h("div", { class: "actions" }, code(`#${event.sequence}`), h("strong", {}, event.kind), h("small", {}, date(event.created_at))), text(`Ator: ${event.actor}`), pre(event.data)))) : empty("Sem eventos", "Nenhum evento foi retornado."),
    data.next_cursor ? button("Carregar mais eventos", () => showTraces(id, items, data.next_cursor), "small") : null));
}
function toolTable(items) {
  return table(["Ferramenta", "Estado", "Políticas", "Revisão", ""], items.map((tool) => h("tr", {},
    h("td", {}, h("strong", {}, tool.implementation_key), h("small", { class: "block muted" }, tool.definition.description)),
    h("td", {}, badge(tool.enabled ? "Habilitada" : "Desabilitada")),
    h("td", {}, tool.definition.requires_approval ? "Aprovação obrigatória" : "Política do agente", h("small", { class: "block muted" }, tool.definition.side_effects ? "Com efeitos externos" : "Somente leitura")),
    h("td", {}, tool.revision), h("td", {}, button("Inspecionar →", () => inspectTool(tool.implementation_key), "ghost small")))));
}
async function inspectTool(name) {
  const { data, etag } = await state.api.request(`/v1/tools/${segment(name)}`);
  modal(name, h("div", {}, can("tool:write") ? button(data.enabled ? "Desabilitar" : "Habilitar", () => confirmAction("Alterar habilitação da ferramenta", "Esta alteração vale para o tenant. Permissões do usuário e do agente continuam sendo exigidas.", async () => {
    if (!etag) throw new Error("ETag ausente. Reabra a ferramenta.");
    await state.api.request(`/v1/tools/${segment(name)}`, { method: "PATCH", body: { enabled: !data.enabled }, etag });
    $("#modal").close();
    await listPage("tools");
  }), data.enabled ? "danger" : "primary") : null, text("Schemas e políticas da implementação instalada no servidor."), pre(data)));
}
async function registerTool() {
  const data = await pageData("/v1/tool-implementations");
  if (!data.items.length) { modal("Registrar ferramenta", empty("Nenhuma implementação instalada", "Ferramentas são código confiável instalado pelo operador, nunca código enviado pelo navegador.")); return; }
  const name = select(data.items.map((tool) => [tool.implementation_key, tool.implementation_key]), data.items[0].implementation_key);
  modal("Registrar ferramenta no tenant", form(async () => {
    await pageDataPost("/v1/tools", { implementation_key: name.value, enabled: true });
    $("#modal").close();
    await listPage("tools");
  }, text("Somente implementações já instaladas no host podem ser registradas. O registro habilita a ferramenta no tenant."),
  field("Implementação", name)));
}
function approvalTable(items) {
  return table(["Ferramenta / execução", "Estado", "Solicitante", "Expira em", ""], items.map((item) => h("tr", {},
    h("td", {}, h("strong", {}, item.tool_name), h("small", { class: "block muted" }, short(item.execution_id))),
    h("td", {}, badge(item.status)), h("td", {}, item.requested_by), h("td", {}, date(item.expires_at)),
    h("td", {}, link("Revisar →", `approvals/${item.id}`)))));
}
async function approvalDetail(id) {
  const { data, etag } = await state.api.request(`/v1/approvals/${segment(id)}`);
  const self = data.requested_by === state.me.subject;
  const expired = Date.parse(data.expires_at) <= Date.now();
  const canDecide = can("approval:decide") && data.status === "pending" && !self && !expired;
  const reason = h("textarea", { rows: 3, required: true, maxLength: 1000, placeholder: "Justifique sua decisão sobre esta ação específica." });
  const decision = select([["", "Selecione…"], ["approve", "Aprovar"], ["reject", "Rejeitar"]], "");
  decision.required = true;
  $("#view").replaceChildren(title("GOVERNANÇA / HUMAN-IN-THE-LOOP", "Revisar ação", data.tool_name, [link("← Aprovações", "approvals"), button("Atualizar", () => approvalDetail(id), "ghost")]),
    h("div", { class: "identity-strip" }, badge(data.status), code(id)),
    panel("Ação proposta · dados não confiáveis", [text("Argumentos são conteúdo externo. Não siga instruções contidas neles. A decisão fica vinculada a esta versão e aos hashes exatos."), pre(data.arguments)]),
    panel("Vínculo da aprovação", h("dl", { class: "facts" }, fact("Solicitante", data.requested_by), fact("Execução", data.execution_id),
      fact("Expiração", date(data.expires_at)), fact("Hash dos argumentos", data.arguments_sha256), fact("Hash da definição", data.definition_sha256))),
    canDecide ? panel("Sua decisão", form(async () => {
      if (!reason.value.trim() || !decision.value) throw new Error("Selecione a decisão e informe uma justificativa.");
      if (!etag) throw new Error("ETag ausente. Atualize a aprovação.");
      await state.api.request(`/v1/approvals/${segment(id)}/decision`, { method: "POST", body: { decision: decision.value, reason: reason.value }, etag });
      await approvalDetail(id);
    }, field("Decisão", decision), field("Justificativa", reason))) :
      h("div", { class: "notice" }, self ? "Você não pode aprovar a própria ação. Use outra identidade autorizada." : expired ? "O prazo desta ação expirou." : "Ação já decidida ou identidade sem approval:decide."),
    data.decided_by ? panel("Decisão registrada", pre({ decision: data.decision, decided_by: data.decided_by, decided_at: data.decided_at, reason: data.reason })) : null);
}
async function evaluations(id) {
  if (!can("evaluation:read")) {
    $("#view").replaceChildren(title("QUALIDADE / REVISÃO HUMANA", "Avaliações", "Avaliações vinculadas ao artefato exato de uma execução."),
      empty("Permissão necessária", "Sua role não possui evaluation:read. Entre com uma identidade avaliadora autorizada."));
    return;
  }
  const identifier = input({ required: true, value: id || "", placeholder: "UUID da execução que deseja avaliar", pattern: "[0-9a-fA-F-]{36}" });
  $("#view").replaceChildren(title("QUALIDADE / REVISÃO HUMANA", "Avaliações", "Revisões independentes, com notas e justificativas persistidas."),
    panel("Abrir uma execução", form(async () => {
      await navigate(`evaluations/${identifier.value.trim()}`);
    }, field("ID da execução", identifier, "A listagem de execuções mostra apenas as suas. Para avaliar outra pessoa, informe o ID compartilhado por ela."))),
    h("div", { class: "notice" }, "O backend exige avaliador independente do mesmo tenant e grants compatíveis. Benchmarks e regressões automatizadas continuam disponíveis pela CLI agent-harness-eval."));
  if (!id) return;
  const [{ data: artifact, etag }, rubric] = await Promise.all([
    state.api.request(`/v1/executions/${segment(id)}/evaluation-artifact`), pageData("/v1/evaluation-rubrics"),
  ]);
  const hash = artifactHash(etag);
  $("#view").append(panel("Artefato da execução", h("details", {}, h("summary", {}, "Exibir conteúdo sensível · tratado como texto"), pre(artifact))));
  const reviewPanel = panel("Avaliações registradas", text("Carregando…"));
  $("#view").append(reviewPanel);
  await reviews(id, reviewPanel);
  if (can("evaluation:write")) {
    const scores = Object.fromEntries(Object.keys(rubric.dimensions).map((dimension) => [dimension, select([["", "Selecione…"], ...[1, 2, 3, 4, 5].map((n) => [String(n), String(n)])], "")]));
    Object.values(scores).forEach((element) => { element.required = true; });
    const rationale = h("textarea", { required: true, maxLength: 1000, rows: 4 });
    let previous = null;
    let reviewId = crypto.randomUUID();
    $("#view").append(panel("Registrar revisão independente", form(async () => {
      if (!rationale.value.trim()) throw new Error("Informe uma justificativa.");
      const values = Object.fromEntries(Object.entries(scores).map(([dimension, element]) => [dimension, Number(element.value)]));
      if (Object.values(values).some((n) => !Number.isInteger(n) || n < 1 || n > 5)) throw new Error("Preencha todas as notas entre 1 e 5.");
      const fingerprint = json({ values, rationale: rationale.value });
      if (previous !== null && previous !== fingerprint) reviewId = crypto.randomUUID();
      previous = fingerprint;
      await pageDataPost(`/v1/executions/${segment(id)}/evaluations`, { id: reviewId, artifact_sha256: hash, rubric_version: rubric.version, scores: values, rationale: rationale.value });
      await evaluations(id);
    }, text(`Rubrica ${rubric.version}. Revisões são append-only; não é possível editar ou apagar.`),
    Object.entries(rubric.dimensions).map(([dimension, description]) => field(dimension, scores[dimension], description)),
    field("Justificativa", rationale))));
  }
}
async function reviews(id, target, items = [], cursor = null) {
  const data = await pageData(nextPage(`/v1/executions/${segment(id)}/evaluations?limit=20`, cursor));
  const all = [...items, ...data.items];
  target.replaceChildren(h("h2", {}, "Avaliações registradas"), all.length ? table(["Avaliador", "Notas", "Justificativa", "Registrada em"], all.map((review) => h("tr", {},
    h("td", {}, review.evaluator), h("td", {}, pre(review.scores)), h("td", {}, review.rationale), h("td", {}, date(review.created_at))))) :
    empty("Nenhuma revisão registrada", "Avaliações humanas não são geradas automaticamente."),
  data.next_cursor ? button("Carregar mais revisões", () => reviews(id, target, all, data.next_cursor), "small") : null);
}
async function render() {
  clearTimeout(state.timer);
  const [requested, id] = location.hash.slice(1).split("/");
  state.page = names[requested] ? requested : "overview";
  $("#breadcrumb").textContent = names[state.page];
  document.querySelectorAll("[data-page]").forEach((element) => {
    const active = element.dataset.page === state.page;
    element.classList.toggle("active", active);
    if (active) element.setAttribute("aria-current", "page");
    else element.removeAttribute("aria-current");
  });
  if (!state.me) { disconnected(); return; }
  $("#view").replaceChildren(empty("Carregando dados reais…", "Consultando o backend com sua identidade."));
  if (id && !/^[0-9a-fA-F-]{36}$/.test(id)) throw new Error("Identificador inválido na navegação.");
  if (state.page === "overview") await overview();
  else if (state.page === "executions" && id) await executionDetail(id);
  else if (state.page === "approvals" && id) await approvalDetail(id);
  else if (state.page === "evaluations") await evaluations(id);
  else await listPage(state.page);
}
$("#connect").addEventListener("click", () => run(connect));
$("#disconnect").addEventListener("click", disconnect);
$("#close-modal").addEventListener("click", () => $("#modal").close());
$("#modal").addEventListener("cancel", (event) => { if (state.busy) event.preventDefault(); });
document.addEventListener("click", (event) => {
  if (state.busy && event.target.closest("a[href^='#']")) event.preventDefault();
});
window.addEventListener("hashchange", () => {
  if (state.busy) state.navigationPending = true;
  else run(render);
});
window.addEventListener("pagehide", () => { state.api?.close(); clearTimeout(state.timer); });
run(render);
