# Fluxos principais do Agent Harness

Este guia mostra o caminho **implementado** ate a Fase 9. Comece pela visao
geral e siga os numeros de cada desenho ate a tabela de codigo logo abaixo.
Os links abrem os arquivos no VS Code ou no repositorio; procure o simbolo
indicado para encontrar a funcao mesmo se suas linhas mudarem.

Os diagramas usam Mermaid: no VS Code, abra a visualizacao Markdown com
`Ctrl+Shift+V`. Alguns pontos de entrada no codigo tambem apontam de volta
para este guia com `Fluxo: ...`.

> **Situacao da validacao:** os testes locais passaram, mas as integracoes
> com PostgreSQL, Redis e Collector reais ainda estao pendentes por causa do
> Docker/WSL. Os fluxos mostram a implementacao, nao uma garantia de
> prontidao para producao.

## 1. Visao geral

```mermaid
flowchart LR
    U[Cliente] -->|1. Token e requisicao| API[FastAPI]
    API -->|2. Validar identidade| IDP[IdP / JWKS]
    API -->|3. Membership e estado| PG[(PostgreSQL)]
    API -->|4. Rate limit| REDIS[(Redis)]
    API -->|5. 202 e execution_id| U
    W[Worker seguro] -->|6. Adquirir job| PG
    W --> RT[Runtime do agente]
    RT -->|7. Pedido de geracao| LLM[Provedor LLM]
    LLM -->|Decisao ou proposta de tool| RT
    RT -->|8. Validar e autorizar| TOOLS[Ferramentas instaladas]
    W -->|9. Checkpoint, auditoria e resultado| PG
    RT -.-> OTEL[Logs, traces e metricas]
    W -.-> OTEL
    U -->|10. Consultar status| API
    U -->|Revisar acao pendente| API
    E[Avaliador] -->|Avaliar execucao| API
```

**Como ler:** a API recebe o pedido e devolve um identificador; o worker
processa o trabalho depois. O cliente consulta a API para acompanhar o estado.
O LLM **propoe** chamadas de ferramentas, mas nao concede permissoes.

| Etapa | Onde comecar no codigo |
|---|---|
| 1-4 | [`create_app`, `authorize`](../src/agent_harness/api.py), [`JWKSClient.authenticate`](../src/agent_harness/security.py), [`SecurityRepository.access`](../src/agent_harness/adapters/security_postgres.py), [`RateLimiter.check`](../src/agent_harness/adapters/rate_limit.py) |
| 5-6 | [`execute`](../src/agent_harness/api.py), [`PostgresStore.enqueue` e `claim`](../src/agent_harness/adapters/postgres.py), [`Worker.run_once`](../src/agent_harness/worker.py) |
| 7-8 | [`Runtime._drive`](../src/agent_harness/runtime.py), [`ModelExecutor.generate`](../src/agent_harness/models.py), [`ToolExecutor.invoke_batch`](../src/agent_harness/tools.py) |
| 9-10 | [`PostgresStore._save`](../src/agent_harness/adapters/postgres.py), [`execution` e `traces`](../src/agent_harness/api.py), [`telemetry`](../src/agent_harness/telemetry.py) |

PostgreSQL e a fonte de verdade de jobs, checkpoints, cotas e auditoria.
Redis e usado para rate limit e coordenacao/sinais auxiliares; nao substitui
o checkpoint. O host gerenciado usa autorizacao atual e roles de banco
separadas para API e worker.

## 2. Pedido e ciclo de execucao

```mermaid
sequenceDiagram
    actor C as Cliente
    participant A as API
    participant P as PostgreSQL
    participant W as Worker
    participant R as Runtime
    participant M as Modelo

    C->>A: 1. POST /v1/executions + token + Idempotency-Key
    A->>A: 2. Autenticar; carregar membership; rate limit
    A->>P: 3. Carregar versao autorizada do agente
    A->>P: 4. Transacao: sessao, execucao, job, cota e auditoria
    P-->>A: execution_id
    A-->>C: 5. 202 Accepted + Location
    W->>P: 6. Claim: lease + fencing token
    W->>P: 7. Reautorizar e carregar contexto, se necessario
    W->>R: 8. Executar ou retomar checkpoint
    loop Enquanto houver passos e prazo
        R->>M: 9. Gerar proximo passo
        M-->>R: Decisao ou proposta de ferramentas
        R->>P: 10. Salvar progresso via checkpoint
    end
    R-->>W: Resultado, falha ou espera de aprovacao
    W->>P: 11. Salvar estado final ou pausa
    C->>A: 12. GET /v1/executions/{id}
    A->>P: Buscar execucao no escopo do cliente
    A-->>C: Status e resultado quando disponivel
```

1. O endpoint nao espera o LLM terminar. `Idempotency-Key` identifica uma
   admissao repetida com o mesmo pedido; reutiliza-la com outro pedido falha.
2. A transacao de admissao tambem impede duas execucoes mutantes simultaneas
   na mesma sessao e reserva cota para execucoes gerenciadas.
3. O worker renova a lease enquanto trabalha. O runtime verifica cancelamento,
   prazo, numero de passos e tamanho de contexto.
4. Ao terminar, o checkpoint terminal reconcilia a cota, grava o historico e
   libera a sessao. A espera por aprovacao **nao** libera sessao nem cota.

| Numero | Codigo para acompanhar |
|---|---|
| 1-3 | [`authorize` e `execute`](../src/agent_harness/api.py); [`SecurityRepository.agent`](../src/agent_harness/adapters/security_postgres.py) |
| 4 | [`PostgresStore.enqueue`](../src/agent_harness/adapters/postgres.py); [`reserve_quota`](../src/agent_harness/adapters/security_postgres.py) |
| 6-7 | [`PostgresStore.claim` e `heartbeat`](../src/agent_harness/adapters/postgres.py); [`Worker.run_once` e `_execute_observed`](../src/agent_harness/worker.py); [`ContextManager.prepare`](../src/agent_harness/context.py) |
| 8-10 | [`Runtime.execute` e `_drive`](../src/agent_harness/runtime.py); [`ModelExecutor._generate`](../src/agent_harness/models.py) |
| 11-12 | [`PostgresStore._save`](../src/agent_harness/adapters/postgres.py); [`execution`](../src/agent_harness/api.py) |

## 3. Modelo, ferramentas e aprovacao

```mermaid
flowchart TD
    A[1. Runtime solicita proximo passo] --> B[2. ModelExecutor: modelo, limites e tentativas]
    B --> C{Resposta do modelo}
    C -->|Resposta final| D[Validar schema e concluir]
    C -->|Continuar| A
    C -->|Proposta de ferramentas| E[3. Salvar propostas no checkpoint]
    E --> F[4. Preparar e validar todo o lote]
    F --> G{Permissao e argumentos validos?}
    G -->|Nao| X[Falhar sem despachar proposta rejeitada]
    G -->|Sim| H{Alguma chamada exige aprovacao?}
    H -->|Sim, pendente| I[5. Persistir pedidos e pausar lote]
    I --> J[6. Revisor independente aprova ou rejeita]
    J --> K{Decisoes suficientes?}
    K -->|Ainda ha pendentes| I
    K -->|Aprovadas| L[7. Enfileirar e retomar checkpoint]
    K -->|Rejeicao ou expiracao| Y[Acordar para falhar ou expirar]
    H -->|Nao| M[8. Reautorizar e despachar]
    L --> M
    M --> N[9. Validar resultado da ferramenta]
    N --> O[Adicionar resultado como dado nao confiavel]
    O --> A
```

- Antes de qualquer efeito do lote, o executor prepara as chamadas e identifica
  pedidos de aprovacao necessarios. Se faltar uma decisao, o lote aguarda.
- O pedido de aprovacao vincula execucao, chamada, argumentos e definicao da
  ferramenta. O revisor precisa ser outro subject autorizado do mesmo tenant.
- Depois da aprovacao, o worker revalida permissoes e consome a autorizacao
  antes do callback. A espera continua contando no deadline original.
- `consumed` significa que a autorizacao foi consumida para despacho; **nao**
  prova que um efeito externo terminou. Cancelar ou revogar depois do despacho
  pode nao interromper uma chamada ja em voo.
- Ferramentas e suas respostas sao dados nao confiaveis. O modelo nao pode
  transformar o conteudo da resposta em uma nova permissao.

| Numero | Codigo para acompanhar |
|---|---|
| 1-2 | [`Runtime._drive`](../src/agent_harness/runtime.py); [`ModelExecutor._generate`](../src/agent_harness/models.py) |
| 3-4 | [`Runtime._run_tools`](../src/agent_harness/runtime.py); [`ToolExecutor.invoke_batch` e `_prepare`](../src/agent_harness/tools.py); [`ToolRegistry.authorize`](../src/agent_harness/tools.py) |
| 5 | [`requires_approval` e `request_for`](../src/agent_harness/approvals.py); [`PostgresStore._save`](../src/agent_harness/adapters/postgres.py) |
| 6-7 | [`decide_approval`](../src/agent_harness/api.py); [`ApprovalRepository.check_reviewer`, `decide` e `_wake`](../src/agent_harness/adapters/approvals_postgres.py) |
| 8-9 | [`ToolExecutor._invoke_observed` e `TypedTool.prepare`](../src/agent_harness/tools.py); [`ApprovalRepository.consume`](../src/agent_harness/adapters/approvals_postgres.py) |

Os retries, breakers e fallbacks ficam no caminho do modelo/ferramenta e
respeitam politicas e limites. Mais detalhes: [confiabilidade](phase-05-reliability.md),
[ferramentas](phase-03-tools.md) e [aprovacoes](phase-08-approvals.md).

## 4. Recuperacao, cancelamento e estados

```mermaid
stateDiagram-v2
    [*] --> queued: 1. Admissao
    queued --> running: 2. Worker adquire lease
    running --> waiting_approval: 3. Aprovacao pendente
    waiting_approval --> queued: Decisoes resolvidas / rejeicao
    waiting_approval --> queued: Cancelamento ou prazo acorda job
    running --> running: 4. Checkpoint / renovacao da lease
    running --> succeeded: Resultado validado
    running --> failed: Erro / rejeicao / efeito incerto
    running --> cancelled: Cancelamento observado
    running --> expired: Deadline ultrapassado
```

**Recuperacao apos interrupcao:** se uma lease vencer, outro worker pode
adquirir o job e recebe um fencing token maior. Antes de salvar, o banco
confere worker, token, estado e validade da lease. Um worker antigo nao pode
gravar um checkpoint com token obsoleto.

O diagrama representa estados da **execucao**; o estado interno do job no
banco e separado. Em cancelamento ou prazo de uma execucao em espera, o job
fica elegivel para processamento e o worker materializa o estado terminal.
Nao existe rollback automatico de efeitos externos.

| Caminho | Codigo |
|---|---|
| Estados | [`Status` e `Execution`](../src/agent_harness/domain.py) |
| Adquirir e renovar lease | [`PostgresStore.claim`, `heartbeat` e `_check_lease`](../src/agent_harness/adapters/postgres.py); [`Worker.run_once`](../src/agent_harness/worker.py) |
| Pausar e salvar | [`Runtime.execute`](../src/agent_harness/runtime.py); [`PostgresStore._save`](../src/agent_harness/adapters/postgres.py) |
| Cancelar | [`cancel`](../src/agent_harness/api.py); [`PostgresStore._cancel`](../src/agent_harness/adapters/postgres.py) |
| Recuperar ferramenta | [`ToolExecutor._prepare`](../src/agent_harness/tools.py): efeito nao idempotente em estado incerto nao e repetido cegamente |

## 5. Workflow com varios agentes

Um workflow e um DAG: cada no pode depender de outros. No exemplo, B e C
podem rodar em paralelo depois de A; D espera seus pre-requisitos. O desenho
e um **exemplo de definicao**, nao um workflow criado automaticamente.

```mermaid
flowchart LR
    U[1. Cliente cria workflow] --> P[2. Validar definicao e persistir]
    P --> S[3. Planejar nos prontos]
    S --> A[No A: execucao de agente]
    A --> B[No B: execucao de agente]
    A --> C[No C: execucao de agente]
    B --> D[No D: join ou condicao]
    C --> D
    D --> F[4. Workflow terminal]
    W[Worker] -. Avanca o workflow e processa jobs .-> S
```

O planejador verifica dependencias, condicoes e limite de paralelismo; cada no
admitido vira uma execucao com sua propria sessao e cota. Quando configurado,
o handoff carrega resultados anteriores como **dados nao confiaveis**.
Falha de um filho interrompe novas admissoes e solicita cancelamento dos
filhos ainda ativos. Uma chamada externa ja em voo pode nao ser desfeita.

| Numero | Codigo |
|---|---|
| 1 | [`workflow`](../src/agent_harness/api.py) |
| 2-3 | [`WorkflowStore.submit`, `tick` e `_advance`](../src/agent_harness/adapters/workflow_postgres.py); [`plan_nodes`](../src/agent_harness/workflows.py) |
| 3-4 | [`Worker.run_once`](../src/agent_harness/worker.py); [`PostgresStore.enqueue`](../src/agent_harness/adapters/postgres.py); [`WorkflowStore._advance`](../src/agent_harness/adapters/workflow_postgres.py) |

## 6. Avaliacao e regressao

```mermaid
flowchart LR
    D[1. Dataset JSONL] --> R{Modo de avaliacao}
    R -->|Artefatos existentes| S[2. Scorer]
    R -->|Execucao real opt-in| L[API gerenciada + worker]
    L --> A[Artefatos de execucoes terminadas]
    A --> S
    S --> M[3. F1, schema, seguranca, custo e latencia]
    M --> C[4. Comparar com baseline compativel]
    C --> O[Relatorio / regressao]
    A --> H[5. Avaliador humano independente]
    H --> DB[(Avaliacao imutavel + auditoria)]
```

O scorer compara nome **e argumentos** das ferramentas, verifica schema e
gates de seguranca e rejeita amostras ausentes ou vinculadas ao alvo errado.
O runner real requer consentimento, token e orcamento; nao aprova ferramentas
automaticamente. O baseline de referencia do repositorio usa um provedor
roteirizado de teste: ele verifica o harness, nao a qualidade de um LLM real.

| Numero | Codigo e dados |
|---|---|
| 1 | [`reference-v1.jsonl`](../evaluations/reference-v1.jsonl); [`load_dataset`](../src/agent_harness/evaluation.py) |
| 2-3 | [`run_live` e `run_case`](../src/agent_harness/evaluation_cli.py); [`score` e `evaluate`](../src/agent_harness/evaluation.py) |
| 4 | [`regressions`](../src/agent_harness/evaluation.py); [`reference-baseline-v1.json`](../evaluations/reference-baseline-v1.json) |
| 5 | [`evaluation_artifact` e `human_evaluation`](../src/agent_harness/api.py); [`EvaluationRepository.create`](../src/agent_harness/adapters/evaluations_postgres.py) |

Para executar os exemplos e entender limites e rubrica, consulte o
[guia da Fase 9](phase-09-evaluation.md).

## 7. Identidade, isolamento e contexto

```mermaid
flowchart TD
    U[1. Requisicao com JWT] --> J[Validar assinatura, emissor e audiencia]
    J --> M[2. Buscar membership ativa no tenant]
    M --> RBAC[3. Verificar role e grants do servidor]
    RBAC --> T[4. Abrir transacao com tenant no escopo]
    T --> RLS[PostgreSQL: RLS forcada]
    RLS --> S[5. Conferir dono e sessao]
    S --> C[Carregar historico e memorias dessa sessao]
    C --> CTX[6. Montar contexto com dados nao confiaveis]
    CTX --> LLM[Enviar ao modelo dentro do limite]
```

O token identifica o chamador; roles e grants efetivos vem da membership no
banco. Na API, cada transacao recebe o tenant autenticado em um parametro
local da conexao. A RLS e uma camada adicional contra consultas sem filtro
de tenant; ela **nao** protege contra alguem com a credencial do banco e
capacidade de executar SQL arbitrario. O worker e um host confiavel com role
propria e policy cross-tenant explicita.

A verificacao de dono/sessao tambem importa: RLS por tenant, sozinha, nao
separa duas sessoes do mesmo tenant. Memorias, resumos e historico sao
montados como contexto, sem conceder autoridade a seu conteudo.

| Numero | Codigo |
|---|---|
| 1-3 | [`JWKSClient.authenticate` e `Access.require`](../src/agent_harness/security.py); [`authorize`](../src/agent_harness/api.py); [`SecurityRepository.access`](../src/agent_harness/adapters/security_postgres.py) |
| 4 | [`PostgresStore.scoped` e `transaction`](../src/agent_harness/adapters/postgres.py); policies em [`security.sql`](../src/agent_harness/adapters/security.sql), [`approvals.sql`](../src/agent_harness/adapters/approvals.sql) e [`evaluations.sql`](../src/agent_harness/adapters/evaluations.sql) |
| 5-6 | [`PostgresStore._session` e `context`](../src/agent_harness/adapters/postgres.py); [`ContextManager.prepare`](../src/agent_harness/context.py) |

Mais detalhes e limites em [seguranca e RLS](phase-07-security.md#rls-e-roles-de-banco).

## 8. Trilha de leitura sugerida

Para acompanhar uma requisicao de ponta a ponta no editor:

1. [`api.py`: `authorize` e `execute`](../src/agent_harness/api.py).
2. [`postgres.py`: `enqueue`, `claim`, `_check_lease` e `_save`](../src/agent_harness/adapters/postgres.py).
3. [`worker.py`: `run_once` e `_execute_observed`](../src/agent_harness/worker.py).
4. [`runtime.py`: `execute`, `_drive` e `_run_tools`](../src/agent_harness/runtime.py).
5. [`models.py`: `_generate`](../src/agent_harness/models.py) e
   [`tools.py`: `invoke_batch` / `_invoke_observed`](../src/agent_harness/tools.py).
6. Para aprovacoes, siga para [`approvals_postgres.py`](../src/agent_harness/adapters/approvals_postgres.py);
   para DAGs, [`workflow_postgres.py`](../src/agent_harness/adapters/workflow_postgres.py);
   para avaliacao, [`evaluation.py`](../src/agent_harness/evaluation.py).

Para observar evidencias em testes, veja
[`test_runtime.py`](../tests/test_runtime.py),
[`test_tool_runtime.py`](../tests/test_tool_runtime.py),
[`test_approvals.py`](../tests/test_approvals.py),
[`test_workflow_planner.py`](../tests/test_workflow_planner.py) e
[`test_evaluation.py`](../tests/test_evaluation.py).
Os testes com servicos reais sao opt-in e permanecem pendentes neste ambiente.
