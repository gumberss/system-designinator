# Console web do Agent Harness

Frontend em portugues, conectado exclusivamente a API real. HTML, CSS e
JavaScript modular, sem framework, CDN, processo Node ou build para executar.
Os arquivos acompanham o pacote Python e sao servidos pelo FastAPI na
mesma origem da API. Isso evita um segundo deploy e configuracao de CORS.
Nao altera o status da Fase 10 nem encerra os bloqueios de integracao real.

## Abrir

1. Prepare banco, migrations, logins restritos, memberships/grants, cotas,
   Redis e provedor OIDC conforme o [guia de seguranca](phase-07-security.md).
   O arquivo `server.example.json` contem placeholders: nao e um IdP funcional.
2. No terminal da API, configure `HARNESS_SERVER_CONFIG`,
   `HARNESS_DATABASE_URL` com login restrito de API e `HARNESS_REDIS_URL`.
   Nao utilize o login administrativo ou de worker.
3. Na raiz de `ai-agent-harness`, execute:

   ```powershell
   .\.venv\Scripts\agent-harness-api.exe --host 127.0.0.1 --port 8000
   ```

4. Abra **http://127.0.0.1:8000/console/**.
5. Clique em **Conectar API** e cole um access token do emissor/audience
   configurados, sem o prefixo Bearer. Nao use um ID token.
6. Para processar execucoes, inicie tambem o worker gerenciado conforme o
   guia de seguranca. A API so admite e persiste o job.

O console nao faz login OIDC/PKCE, nao coleta senha, nao renova tokens
e nao cria identidades. O token vem do fluxo de login do seu provedor.
Ele fica apenas na memoria da pagina; sair ou recarregar exige reconectar.
Nao ha token em localStorage, sessionStorage, cookies ou URL. Um 401 limpa
a sessao local. Sair nao revoga o token no provedor.

Fora do loopback, o console exige HTTPS para enviar o token. Configure
tambem `trusted_hosts` para o hostname de implantacao. Nao exponha este
ambiente como producao sem concluir as etapas operacionais restantes.

## Telas e contratos

| Tela | Operacoes reais |
|---|---|
| Visao geral | Primeira pagina das suas execucoes; grants; consumo/cotas UTC do tenant se `metrics:read` |
| Agentes | Listar, inspecionar, criar, publicar configuracao completa e desabilitar com `If-Match` |
| Execucoes | Criar sessao, admitir tarefa com idempotencia, consultar resultado, metricas e cancelar cooperativamente |
| Auditoria de execucao | Carregar eventos sanitizados paginados se `audit:read`; nao e um visualizador de spans OTLP |
| Ferramentas | Inspecionar schemas/politicas, registrar implementacoes instaladas e habilitar/desabilitar com `If-Match` |
| Aprovacoes | Revisar argumentos como texto, hashes, prazo e decidir com justificativa e `If-Match` |
| Avaliacoes | Abrir artefato terminal por ID, carregar rubrica/revisoes e enviar notas 1-5 vinculadas ao SHA256 do ETag |

O endpoint adicional `GET /v1/me` reutiliza autenticacao, consulta de
membership e rate limit existentes. Retorna contexto autenticado e modelos
do servidor, sem credenciais. Os controles visuais sao conveniencia, nunca
uma barreira de seguranca. Revogacoes continuam verificadas no servidor.

### Cuidados ao experimentar

- **Uma execucao pode gerar custo real.** A admissao exige confirmacao
  explicita na tela. Nao ha chamada automatica de modelo ao abrir o console.
- Criar agente exige UUID previamente autorizado nos grants do principal;
  o frontend nao amplia memberships. Ferramentas tambem exigem grants.
- O PATCH de agentes atual substitui a configuracao editavel completa,
  nao faz merge parcial. O editor preserva limites, fallbacks, schema e
  aprovacao e exibe esse comportamento. Nao altera a semantica da API.
  Se uma selecao de modelo antiga saiu do catalogo, o editor falha
  explicitamente em vez de selecionar outro modelo silenciosamente.
- Aprovar a propria acao e avaliar a propria execucao continuam proibidos.
  Para revisar terceiros, use outra identidade autorizada. A listagem de
  execucoes e do proprio subject, mesmo para admin; a tela de avaliacao
  aceita o ID compartilhado da execucao a revisar.
- As listas possuem botao **Carregar mais** quando ha cursor. A ordem e
  por ID, nao por data. Contadores da visao geral identificam a amostra
  carregada; nao sao totais do tenant. Valores de cotas incluem reservas.
- Atualizacao automatica do detalhe de execucao e opt-in, a cada 5 segundos.
  Para em estado terminal, erro, navegacao ou logout, e pausa com aba oculta.
  Consome rate limit e nao representa streaming.
- Traces exibem auditoria segura e contadores de passos/chamadas. A API
  nao expoe cadeia de pensamento nem prompts/respostas intermediarios.
- Avaliacao automatizada de datasets/regressoes permanece na CLI de
  [avaliacao](phase-09-evaluation.md), nao em um endpoint inventado.
- Resultados, argumentos e justificativas sao renderizados como texto,
  nunca como HTML/Markdown executavel. Ainda podem conter dados sensiveis:
  use uma maquina confiavel e nao compartilhe capturas indiscriminadamente.

## Erros e escritas

Erros sao apresentados com codigo e correlation ID quando disponiveis.
HTTP 412 exige reabrir o recurso e revisar a nova versao. Nao ha retry
automatico de escrita, aprovacao ou chamada de modelo.

Em timeout/falha de rede, uma escrita pode ter sido aceita. Confira o
recurso antes de repetir. No mesmo formulario de execucao, reenvios com
conteudo identico reutilizam a chave de idempotencia; alterar a requisicao
gera outra chave. Fechar/recarregar perde a chave local. Na resposta de
admissao perdida antes de conhecer o ID, consulte suas execucoes e reconcilie
antes de iniciar outra tarefa. Avaliacoes reutilizam o ID para retry da
mesma revisao enquanto o formulario permanecer aberto.

## Codigo e verificacao

- [HTML](../src/agent_harness/console/index.html), [estilos](../src/agent_harness/console/styles.css)
  e [telas](../src/agent_harness/console/app.js).
- [Cliente HTTP e conversao de contratos](../src/agent_harness/console/client.js).
- [API e hospedagem](../src/agent_harness/api.py).
- [Testes HTTP/ASGI](../tests/test_console.py) e
  [testes do cliente JavaScript](../tests/console-client.test.mjs).

```powershell
.\.venv\Scripts\python.exe -m pytest tests\test_console.py tests\test_api.py tests\test_evaluation_api.py -q
node --test tests\console-client.test.mjs
.\.venv\Scripts\python.exe -m mypy src\agent_harness\api.py tests\test_console.py
```

Node so e necessario para os testes JavaScript. O console utiliza CSP sem
scripts inline, `frame-ancestors 'none'`, `no-referrer`, `nosniff` e
`Cache-Control: no-store`; nao carrega dependencias de terceiros.

Os testes HTTP usam ASGI real com adaptadores controlados; a validacao de
navegador usa fixture HTTP apenas de teste. Isso nao comprova a integracao
com PostgreSQL/Redis/IdP/LLM reais, ainda pendente no ambiente local.
