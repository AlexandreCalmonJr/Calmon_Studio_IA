# ADR-017 — Backend de aplicação 100% Rust

**Status:** Aceito · 2026-12-16

## Contexto

A Fase 4 foi encerrada com adiamentos: 213/490 rotas atendidas pelo Axum em algum modo, com os grupos restantes dependendo de runtime de IA/streaming, ponte WebSocket, criptografia de cofre, execução no SO e binários. O dono do produto decidiu que o objetivo final é **todo o backend de aplicação em Rust**.

## Decisão

1. O backend de aplicação (API, estado, orquestração, eventos, ferramentas, execução) converge para **Rust (Axum + Tokio)**.
2. O Express/Node é **retirado** quando os grupos adiados forem migrados; até lá permanece atrás das flags (`CALMON_USE_AXUM`, `CALMON_RUST_WRITES`, `CALMON_AXUM_FRONTDOOR`).
3. **Exceção declarada:** o worker de ML/modelos continua em **Python** (ADR-007), por ecossistema de modelos; ele é opcional e roda sob demanda. Se o dono quiser removê-lo, será outra decisão.
4. Nenhuma funcionalidade nova é desenvolvida no Express; correções urgentes continuam permitidas até a retirada.
5. O Tauri shell (Rust) segue como desktop oficial do 4.0.

## Sequência de migração dos grupos restantes

1. Ponte WebSocket (em andamento).
2. Binários/multipart.
3. Execução no SO (`remote-control`).
4. Criptografia do cofre (`models`, `auth`).
5. Runtime de IA/streaming (agentes, chat, assistant, workflows) — o maior e último.

## Consequências

- Trabalho grande e incremental, por grupo, com contratos de equivalência antes de cada troca.
- O frontend continua sem reescrita; o contrato HTTP/JSON/WS/SSE é preservado.
- Critério de retirada do Node: todos os grupos migrados, contratos verdes, 72 h de monitoramento.

## Riscos

- Runtime de IA em Rust é o item de maior esforço e risco; o Python pode continuar como executor de modelos durante a transição.
- Duplicação temporária de lógica entre Express e Axum é proibida: cada grupo migra inteiro.

## Nota de implementação — runtime de IA, fatia 1

O grupo 5 começa em `src-rust/crates/calmon-services`: `provider::OpenAiClient`
fala OpenAI-compatible (`POST {base}/chat/completions`, `stream: true`) e
devolve `StreamEvent`s tipados (`Started`, `TextDelta`, `ReasoningDelta`,
`ToolCallDelta` agregado por index, `Completed`, `Failed`). O
`provider::SseDecoder` porta o contrato de `consumeOpenAiSseStream`
(`server/providers/providerEngine.ts`): frames partidos, CRLF, `data:`
multi-linha, keep-alive, `[DONE]`, `event: error` e `data: {"error":...}`.
Cancelamento é o `Drop` do stream; inatividade usa `read_timeout` do reqwest.
Os testes sobem um provedor falso em porta efêmera (nada sai da máquina).
Próxima fatia: loop de ferramentas (`tool_calls` → execução → nova rodada).

## Nota de implementação — runtime de IA, fatia 2

O loop de ferramentas vive em `calmon-services`: `provider::run_tool_loop`
consome cada rodada do stream, acumula texto e `tool_calls`, executa as chamadas
por um `ToolExecutor` injetável (contrato: `execute(ToolCall) -> ToolOutcome`,
sem nenhuma ferramenta real) e repete com a mensagem `assistant` (tool_calls) e
as mensagens `role: tool` anexadas à transcrição. `max_steps` limita as rodadas e
a última é enviada sem `tools`, forçando resposta em texto. `ToolLoopOptions`
ainda oferece timeout por rodada, `CancelToken` (interrompe e fecha o stream) e
uma lista opcional de ferramentas conhecidas: nome desconhecido, executor que
falha ou argumentos inválidos viram resultado de erro para o modelo, nunca
panic. O loop não loga conteúdo. Nove testes de integração cobrem o ciclo com 1 e
2 tool calls, ferramenta desconhecida, executor falhando, limite de passos,
cancelamento, timeout, argumentos inválidos e resposta direta, contra um
servidor SSE falso multi-rodada e um executor falso. Próximo passo: registry e
executor reais das ferramentas do Studio.

## Plano da fatia 3 — registry e executor reais

**Objetivo.** Trocar o executor falso por um executor construído do catálogo real
de capacidades, com os invariantes do `toolGateway` do Express: schema →
política → aprovação → execução → undo → auditoria → métrica. O modelo continua
só propondo; nada executa fora do gateway.

**Onde fica.** Módulo `control_plane` em `calmon-api` (já depende de
`calmon-storage` e `calmon-services`): `registry`, `policy`, `approvals`, `undo`,
`gateway`, `executor`. O `run_tool_loop` segue genérico em `calmon-services`; o
adapter `ToolExecutor` mora no módulo.

**Golden files (gerados do Node, versionados).** Mapa nome-de-ferramenta ↔
capability (sanitização + sufixo hex de colisão); declarações (`name`,
`description`, `parameters`); decisões de política por cenário; hash canônico
(`canonicalize` + sha256) para um corpus com chaves fora de ordem, números,
`-0`, unicode e aninhamento; `ToolResult` e entrada de auditoria sem campos
voláteis (`id`, timestamps, `durationMs`).

**Fatias.**

1. **3a Registro e declarações.** `CapabilityDescriptor` (id, namespace,
   título, descrição, risco, `undoable`, `requiresApproval`, escopos, JSON
   Schema, tags) + handler. Registro montado no boot por domínio
   (`register(...)`); `MODEL_EXCLUDED_CAPABILITIES` portado. O manifesto do Node
   continua a fonte única: teste compara descritor a descritor com
   `control_plane_manifest.json`; um namespace só entra quando migra inteiro.
2. **3b Política pura.** `normalize_scopes`, `has_scope` e `evaluate_policy` sem
   estado global (kill switch e override de autonomia por parâmetro). Testes de
   tabela espelhando `policyEngine` e os casos do `toolGateway`.
3. **3c Aprovações, undo e auditoria.** Namespace `approvals` do SQLite
   existente: TTL de 30 min, uso único atômico, vínculo capacidade + hash +
   dono, decisão reexecutada com o contexto do solicitante. Ledger de undo em
   memória com ação tipada (o Node usa closures), exposto por
   `GET /control-plane/undo`. Auditoria em `audit_logs`. Nada de conteúdo em log.
4. **3d Gateway e executor.** `invoke_capability(capability_id, input, ctx,
   approval_id) -> ToolResult`. Validação com um validador do subconjunto de JSON
   Schema usado pelo catálogo, reproduzindo as mensagens do zod v4 para os
   domínios migrados (corpus de erros golden). `pending_approval` devolve resumo
   + `approvalId` e não executa. O adapter `ToolExecutor` faz parse dos
   argumentos: JSON inválido, ferramenta desconhecida ou falha do handler viram
   `ToolOutcome::failure` para o modelo, nunca panic. Testes com capacidades
   falsas + gateway real.
5. **3e Primeiros domínios.** `studio.navigation` (estado em memória + módulos
   estáticos), `studio.system` (kill switch), depois `context` e `memory`
   (store). Cada domínio migra inteiro, com teste de paridade Express × Axum
   (mesmo input, mesmo `ToolResult`) antes do flip. Live, mídia binária, voz,
   rede externa, cofre e SO continuam adiados.
6. **3f Ligação no runtime.** Executor injetado no loop do assistente sob flag,
   declarações do registro e eventos de aprovação no SSE atual. Só então migram
   as rotas adiadas do `control-plane`: `POST /invoke`, `commands/execute`,
   `approvals/:id/decide` e undo real.

**Invariantes (testados em toda fatia).**

- O modelo nunca chama handler; só o gateway.
- Kill switch ativo nega tudo (menos ativá-lo).
- Aprovação `pending` nunca autoriza; só decisão humana, não consumida, não
  expirada, mesma capacidade, mesmo hash e mesmo dono.
- A decisão usa o contexto do solicitante, nunca um elevado.
- Sem duplicação Express × Axum: namespace migra inteiro.
- Nenhuma capacidade de autoelevação no catálogo do modelo.

**Gate por fatia.** `cargo test` do crate; golden de equivalência verde; nenhum
comportamento novo; nota de implementação ao final. Risco maior: mensagens de
validação (zod × Rust) e estado global dos handlers; mitigação é corpus golden e
portar o estado por domínio, um dono por vez.

**Próximo passo.** 3a + 3b, que não tocam estado nem rotas.

## Nota de implementação — fatia 3a: registro e declarações

`calmon-api/src/control_plane/registry.rs` porta `capabilityRegistry.ts` e as
regras de `assistantTools.ts`. `CapabilityRegistry::embedded()` lê o manifesto
gerado pelo Node (81 capabilities) uma única vez e preserva a ordem do arquivo;
o índice por id é `HashMap`, mas toda iteração (nomes, declarações, `ids()`) usa
o `Vec`. `tool_name_map` reproduz `sanitizeToolName`/`buildToolNameMap`,
inclusive o sufixo `_` + 6 dígitos hex dos bytes UTF-8 para colisão e o corte em
64. `tool_declarations` aplica `MODEL_EXCLUDED_CAPABILITIES`, o limite de 128 e
a descrição `"{title}. {description} {riskHint}"` cortada em 1024.

`tests/golden/tool_names.golden.json` foi gerado executando o algoritmo JS real
extraído verbatim de `assistantTools.ts` sobre os 81 ids; o teste compara o mapa
inteiro. `tests/golden/tool_declarations.golden.json` faz o mesmo para as 78
declarações finais (nome, descrição com `riskHint`, `parameters` = `inputSchema`
do manifesto). A ponte `From<&CapabilityDescriptor> for PolicyCapability` liga o
registro à política, pronta para o gateway. Diferença declarada: o corte de 1024
conta `char`s (pontos de código) no Rust e unidades UTF-16 no Node — idêntico
para o texto do manifesto.

## Nota de implementação — fatia 3b: política

`calmon-api/src/control_plane/policy.rs` porta `policyEngine.ts` sem estado
global: kill switch e override de autonomia entram por `PolicyOptions`. Mesma
ordem de decisões e mesmas mensagens do Node, incluindo ativação do kill switch
sempre permitida e a truthiness do JS para `active`. `normalize_scopes` e
`has_scope` (curinga `*`) são portes diretos; `denyUnscoped` não existe porque o
Node nunca a lê. Testes de tabela cobrem todos os ramos (18 cenários) mais
escopos e truthiness.

`cargo test -p calmon-api`: 379 testes verdes, 0 falhas. Nenhuma rota mudou de
dono. Próximo passo: 3c (aprovações, undo e auditoria).

## Nota de implementação — fatia 3c: aprovações, undo e auditoria

Módulos em `calmon-api/src/control_plane/`, todos puros e sem estado global:

- `clock.rs`: `Clock` injetável (`SystemClock`, `FixedClock`), formatação e
  parse de ISO-8601 com milissegundos (`YYYY-MM-DDTHH:mm:ss.sssZ`, igual a
  `Date.prototype.toISOString`), `base36` igual a `Number.prototype.toString(36)`
  e `IdSource` (`OsIdSource` com `getrandom`, `SequentialIdSource` para testes)
  no formato `{prefix}_{base36(ms)}_{hex}` do Node.
- `hash.rs`: `canonicalize` (chaves ordenadas por unidades UTF-16, como
  `Object.keys().sort()`) + `hash_tool_input` (SHA-256 hex). Os números usam um
  formatador dedicado que reproduz `Number::toString` do ECMAScript (`-0` → `0`,
  decimal para `1e-6 ≤ |x| < 1e21`, exponencial fora disso), validado por
  `tests/golden/tool_input_hash.golden.json` (50 entradas geradas do Node real).
- `approvals.rs`: `ApprovalStore` com o teto de 500 e `unshift` do
  `recordApprovalEntry`; `APPROVAL_TTL_MS` de 30 min; `validate` na ordem exata
  do Node (existe → não consumida → não expirada, com fallback
  `created_at + TTL` e data inválida contando como expirada → não recusada →
  `approved` (pendente nunca autoriza) → capacidade → hash da entrada → dono);
  `consume` síncrono antes do `await` do handler (uso único); `decide` só grava
  a decisão, sem executar.
- `undo.rs`: `UndoLedger` limitado a 100, mais novo primeiro, ação tipada
  (`Pin<Box<dyn Future>>`, sem `async-trait`), retry após falha e
  `already_undone` na segunda execução.
- `audit.rs`: `AuditLog` limitado a 2.000 com os defaults do Node
  (`system_event`, `recorded`, `info`), `AuditSink` opcional para persistência
  futura.

Diferenças declaradas: `summarize_input` corta em `char`s (o Node corta em
unidades UTF-16) e a persistência em SQLite (`approvals`, `audit_logs`) fica
para o gateway, sob lease de escrita. Testes: 5 de `clock`, 8 de `hash`
(incluindo o golden), 14 de `approvals`, 13 de `undo` e 10 de `audit`.

## Nota de implementação — fatia 3d: gateway e executor

- `schema.rs`: validador do subconjunto de JSON Schema do catálogo
  (`object`, `string`, `boolean`, `integer`, `number`, `array`, uniões,
  `enum`, `items`, `properties`, `required`, `additionalProperties`,
  `propertyNames` ignorado, limites inclusivos, schema vazio). Reproduz o zod
  v4: objetos REMOVEM chaves extras (apesar de `additionalProperties: false` no
  manifesto) e saem na ordem do schema; `record` preserva as chaves; strings
  contam pontos de código (o zod v4 usa `Array.from(value).length`, não
  `String.length`: 121 emojis passam em `max(240)`); `.int()` exige inteiro
  seguro e não aborta antes de `minimum`/`maximum`; checks abortam na ordem da
  cadeia (array checa comprimento antes dos itens); união falha com uma única
  issue `invalid_union`. `format_issues` reproduz
  `path.join('.') || 'input'` + mensagem, join `'; '` e corte em 500 unidades
  UTF-16 (sem partir par substituto). `tests/golden/schema_validation.golden.json`
  tem 695 casos gerados do zod REAL de `listCapabilities()` (via `tsx`),
  cobrindo as 81 capabilities: dados parseados, issues (código, caminho,
  mensagem) e a mensagem formatada.
- `gateway.rs`: `ToolGateway` com o pipeline do `invokeCapability` (registro →
  schema → aprovação → política → `pending_approval` sem executar → consumo
  atômico → handler → undo → auditoria → métrica). Handlers são tipados
  (`CapabilityHandler`) e recebem `CapabilityContext` com `register_undo`; o
  kill switch, o override de autonomia, o relógio e a fonte de ids são
  injetados. `decide_approval` porta `decideApproval`: aprovar reexecuta com o
  contexto ORIGINAL do solicitante (papel, autonomia e escopos preservados; o
  ator da decisão vira só o `actor`), nunca com contexto elevado. Estado em
  memória com os tetos do Node (500 aprovações, 100 undo, 2.000 auditoria,
  2.000 métricas). 15 testes com capacidades falsas e gateway real cobrem
  schema, política, kill switch, aprovação pendente, expirada, reutilizada,
  entrada/dono divergentes, undo e falha do handler.
- `executor.rs`: `GatewayExecutor` implementa o `ToolExecutor` do loop
  (`calmon-services`), resolve o nome pelo mapa invertido do registro, faz o
  parse dos argumentos e devolve ao modelo o mesmo objeto `resultData` do Node
  (`status`, `capabilityId`, `undoId`, `approvalId`, `error`, `output`). JSON
  inválido vira `ToolOutcome::failure` (o Node trata como `{}`; diferença
  declarada conforme o ADR), argumentos não-objeto viram `{}`. 6 testes.
  `calmon-api` passou a depender de `calmon-services` (workspace).

`cargo test -p calmon-api`: 454 testes verdes, 0 falhas. Pendências para as
próximas fatias: persistência SQLite de aprovações/auditoria sob lease e
resumos por domínio
(`describeOutput`) junto com os domínios migrados. A feature `float_roundtrip`
do `serde_json` foi ligada no workspace: o parse de decimais grandes agora
segue o double do `JSON.parse` do Node (o hash da 3c já era fiel). O golden de
decisões de política foi gerado depois (`policy_decisions.golden.json`, 653
casos). O `latencyBudgetMs` agora sai no manifesto (gerado do Node) e alimenta
`budgetMs`/`budgetExceeded` das métricas do gateway.

## Nota de implementação — fatia 3e: primeiros domínios

`studio.navigation` e `studio.system` migraram inteiros para
`calmon-api/src/control_plane/domains/`, seguidos de `context` e `memory`:

- `studio_modules.rs`: o catálogo de 32 módulos de `studioModules.ts` como
  constantes Rust (fonte dos ids válidos de navegação).
- `navigation.rs`: `NavigationState` (o `controlPlaneState.navigation`) com
  histórico limitado a 30 e os seis handlers (`list`, `open`, `focus`, `close`,
  `back`, `deep_link`). Cada escrita registra a operação inversa no ledger de
  undo, como `ctx.registerUndo` no Node.
- `system.rs`: `SystemState` (`performanceModeState`, contadores e início do
  processo) e os quatro handlers (`status`, `kill_switch`, `undo`, `set_mode`).
  O kill switch é o `AtomicBool` do gateway, compartilhado com o handler pelo
  contexto; `undo` usa o ledger do gateway via contexto.
- `context.rs`: `ContextService` com as seis regras de PII do Node (regexes
  portadas verbatim, `\d` → `[0-9]`), snapshots por usuário limitados a 20 e os
  handlers `snapshot`, `describe` e `redact`.
- `memory.rs`: `MemoryState` com as memórias curtas por `usuario:sessao` e os
  resumos duráveis, mais `summarizeTurns` portado (primeira frase, palavras
  frequentes sem stopwords, truncamentos) e os handlers `read`, `write`,
  `forget` e `summarize`. O undo de `memory.write` reproduz a cópia rasa do
  Node (ver doc do módulo); `text.rs` concentra os cortes por UTF-16.

O `CapabilityContext` passou a entregar explicitamente o que os handlers do
Node importam de módulos globais: relógio, fonte de ids, ledger de undo, kill
switch e store de aprovações (todos `Arc`), mantendo o control plane sem
variável estática. Nenhum handler roda fora do gateway.

Paridade medida contra o Node real:
`tests/golden/domains_navigation_system.golden.json` tem 52 casos gerados
executando o `invokeCapability` verdadeiro (ctx admin autônomo, auto-aprovação
quando a política pede revisão) e capturando `ToolResult` sem campos voláteis,
estado após a chamada (navegação, kill switch, modo, ledger de undo, último
contexto, memórias de sessão e resumos) e estado após o undo. Cobre navegação
completa (histórico cheio, módulo inválido, undo), contenção pelo kill switch
(negação de leitura e escrita), status, ligar/desligar o kill switch (inclusive
o caso travado de desligar com ele ativo), troca de modo, as três variações de
`studio.system.undo`, redação de PII, captura/descrição de contexto, memória de
sessão (criação, atualização, esquecimento, sessão explícita) e resumo durável
(criação, atualização com undo, cerca de código, acentos e muitos turnos). O
teste Rust reproduz cada caso no gateway real e compara tudo.

`cargo test -p calmon-api`: 475 testes verdes, 0 falhas. Próximo passo: ligação
no runtime (3f): executor no loop do assistente sob flag, eventos de aprovação
no SSE e as rotas do control-plane.

## Nota de implementação — fatia 3f: rotas do executor

`AppState` passou a carregar o `ToolGateway` do processo (`state.gateway`),
montado no boot com o registro embutido (`CapabilityRegistry::embedded`) e os
domínios da 3e registrados; testes podem substituí-lo por um gateway de
capacidades falsas (`with_gateway`).

Em `routes/control_plane.rs`, as rotas adiadas do executor migraram para o
Axum sobre esse gateway:

- `POST /control-plane/invoke` (200 `executed`, 202 `pending_approval`, 400 nos
  demais status). O corpo `InvokeSchema` é validado com as mensagens do zod v4
  e o envelope `validation_error` do `parseBody`; o `ToolContext` do turno é
  montado como `buildToolContext` (username da sessão como ator/dono, papel e
  autonomia da sessão, escopos de `normalizeScopes`, `session_id` do corpo ou da
  sessão e `approval_id`).
- `POST /control-plane/approvals/:id/decide`, com `requireRole('admin')`
  equivalente (403 para não-admin), 404 `approval_not_found` e 409 nos demais
  erros.
- `POST /control-plane/undo/latest` (com a auditoria `undo.latest` do Node) e
  `POST /control-plane/undo/:id`, ambos 200 em sucesso e 409 na falha.

`GET /undo` e `GET /approvals` passaram a ler o estado do gateway Rust (os
headers internos antigos foram removidos). Também migraram para o gateway:
`GET/POST /context` (2), resumos de memória (3), `GET/POST /autonomy` (2) e
`GET /metrics/summary|trace|loops` (3), com `control_plane/observability.rs`
portando `summarizeMetrics`, `readTrace`, `detectLoops` e `recommendAutonomy`.
Restam 9 rotas no Express: proatividade (7) e exportação/custo de
métricas (2, dependem da telemetria e do SQLite do Node). Também migraram para
o gateway as sessões Live (7 rotas + o namespace `live` de capacidades em
`domains/live.rs`) e o `POST /mcp` (JSON-RPC 2.0 em `control_plane/mcp.rs`).
A proatividade migrou em seguida (7 rotas + 4 capacidades em
`domains/proactivity.rs`, hora local via Win32), junto com
`GET /metrics/export` (buffer do gateway; a persistência de métricas no SQLite
ainda não foi portada) e `GET /metrics/cost` (zeros equivalentes à telemetria
ainda não migrada). Com isso, **todas as 41 rotas do control-plane** estão no
Axum.

### Loop do assistente

`control_plane/assistant_loop.rs` porta o núcleo de `assistantLlm.ts` para o
caminho OpenAI-compatible: `build_system_instruction` (paridade exata com o
Node, incluindo o plano multi-agente), `normalize_history` (turnos válidos,
corte em 8.000 unidades UTF-16, últimos 12), `tool_specs` a partir das
declarações do registro e `run_assistant_turn`, que roda o `run_tool_loop` real
com o `GatewayExecutor`. O executor publica eventos por canal
(`tool_start`, `tool_output`, `approval_required`, `token`, `done`, `error`);
aprovações pendentes voltam também no resultado do turno.

O `AssistantRuntime` (cliente do provedor + modelo + rodadas) entra no
`AppState` por `CALMON_RUST_ASSISTANT_LOOP=1` com
`CALMON_ASSISTANT_BASE_URL`, `CALMON_ASSISTANT_API_KEY` e
`CALMON_ASSISTANT_MODEL` (opcional `CALMON_ASSISTANT_MAX_STEPS`). A rota
transitória `POST /control-plane/assistant/stream` só é registrada com o
runtime e responde SSE com os eventos acima; o texto é transmitido por delta
(`ToolLoopOptions::on_text`) e ferramenta/aprovação saem ao vivo pelo executor.

Diferenças declaradas em relação ao Node: provedor OpenAI-compatible injetado
(sem a escolha Gemini/Ollama/externo) e orquestração automática de múltiplos
agentes ainda no Express. O `/chat/stream` do Express continua sendo o caminho
de produção por padrão; a rota equivalente do Axum existe sob a mesma flag.

### Motor de comandos

`control_plane/commands.rs` porta `commandRegistry.ts`: normalização da fala
(NFD aproximado por tabela de acentos), aliases de módulo, os 45 comandos da
tabela com os `buildArgs`, pontuação de confiança, ordenação, desambiguação e
`commandHelp`. Os padrões JS são compilados uma vez (`(?<nome>` → `(?P<nome>`);
catálogo de agentes e refs "latest" entram por parâmetro, sem estado global.
`POST /control-plane/commands/resolve` e `POST /control-plane/commands/execute`
migraram para o Axum: o execute reproduz `command_not_found` (404),
`disambiguation`, `handled_locally` e `{status, commandId, confidence, result}`,
executando pelo gateway. Paridade medida por
`tests/golden/commands.golden.json`: 57 frases cobrindo todos os grupos, casos
de desambiguação ("abre o zz"), agente existente/ausente e o help completo (15
grupos). Diferença declarada: o catálogo de agentes está vazio neste processo
(o domínio `agents` ainda não foi migrado), então pausar/retomar por nome cai
no chat até essa migração.

`cargo test -p calmon-api`: 523 testes verdes, 0 falhas.

### Contexto do turno e guardas do chat

`control_plane/turn_context.rs` porta `resolveTurnAgent`/`buildTurnContext` de
`server/agents/turnContext.ts` (com os trechos puros de `agentPackagePrompt`,
`agentRuntime`, orçamento de contexto, ativação de skills e busca do Segundo
Cérebro), com catálogo de agentes, resumo do núcleo, referências e arquivos de
regra injetados em vez do `serverState`/cwd. `control_plane/chat_guard.rs`
porta `validateMultimodalAttachments` (`chatStudioLogic.ts`) e
`checkChatRateAndQuota` (`chatSessionPersistence.ts`) com relógio e store
injetados (trait `ChatActivityStore` + implementação em memória). Paridade
medida contra o Node real: `tests/golden/turn_context.golden.json` (21 casos) e
`tests/golden/chat_guard.golden.json` (79 casos: 49 de anexos, 30 de quota).
Ambas já estão ligadas a `POST /control-plane/assistant/stream`: o contexto do
turno fornece a instrução do agente, o histórico compactado e o modelo
resolvido; o rate limit/cota roda antes de abrir o SSE; os anexos são validados
(texto vira nota no prompt, PDF deixa nota declarada e imagens viram partes
`image_url` da mensagem do usuário).

### Chat: runs duráveis, sandbox e `/chat/stream`

As 21 rotas do `chatRouter.ts` migraram para `routes/chat.rs`:

- `calmon-storage/src/durable_runs.rs` porta as 4 tabelas de execução
  (`agent_runs`, `agent_run_steps`, `run_artifacts`, `sandbox_sessions`) com as
  normalizações do repositório Node; `control_plane/durable_runs.rs` porta o
  `DurableRunEngine` (start/step/artefato/complete/fail, detalhe e retomada de
  checkpoint dividida em `prepare_resume`/`finish_resume`, porque a inferência
  vive na rota). A retomada usa o runtime do assistente quando configurado e,
  sem ele, devolve o replay local (`checkpoint_local_replay`), como o caminho
  do Node sem provedor; erro do provedor vira `checkpoint_local_fallback`.
- `control_plane/artifact_storage.rs` porta o `LocalConfinedStorageAdapter`
  (sanitização de segmento, chave `{user}/{run}/{base36}_{arquivo}`, SHA-256 e
  defesa contra escape do diretório-base). O adaptador S3/GCS/MinIO continua
  fora (fatia de rede): `storage_driver` responde `local_confined`.
- `control_plane/sandbox.rs` porta `validateSandboxCommand` e o executor
  `local_confined` (allowlist, bloqueio de caminho absoluto/traversal/NUL/
  protegidos, git só leitura, interpretadores só `-v/--version`, timeout
  500–12000 ms) com execução de processo injetável; o driver
  `docker_ephemeral` reusa as flags endurecidas do Node via CLI do Docker.
- `control_plane/orchestration.rs` porta `multiOrchestrator.ts` (plano
  `single`/`sequential`/`parallel`/`roundtable`/`deep_research`,
  `resolveSessionAgent`, `selectSecondaryAgents`, detecção de entregável e de
  intenção de mídia), `detectInvokedAgent`, `IterationBudget`,
  `buildProgressRecitation`, `isMaestroOwnedIntent` e `shouldEnableWebSearch`.
  O stream usa o plano real (modo, agentes, passos, entregável), delega aos
  agentes secundários e reconstrói o contexto final com os pareceres, a
  recitação e os avisos de orçamento.
- `control_plane/artifact_engine.rs` porta `generateStructuredArtifact` para o
  runtime OpenAI-compatible: o payload JSON de `pptx`/`pdf`/`png` (slides,
  seções, SVG do pôster) com os mesmos prompts, parsing e templates locais. A
  materialização binária (PPTX/PDF/PNG) fica no grupo de binários do ADR.
- `GET /chat/preflight` responde o formato do Node com os fatos do processo
  Rust: Gemini/Ollama nativos são `false`, o runtime injetado decide `ready` e
  o cofre entra apenas como contagem informativa. `POST /chat` (síncrono) e
  `POST /chat/compare` usam o runtime OpenAI-compatible, com o `/chat`
  persistindo turno/tarefa/uso e ambos devolvendo os mesmos campos do Node
  (`task_data` + `telemetry`; lados `left`/`right` no compare).
- As leituras de runs abrem `DurableRunsRepository::read_only`; as escritas
  usam o lease `chat` (`CALMON_RUST_WRITES=chat`) e respondem 503 sem ele. O
  `GET /chat/runs` mantém o default 25 da rota (o repositório clampa 1..200).
- `POST /chat/stream` segue a ordem de gates do Node (contenção → rate/cota →
  schema estrito → anexos), emite os eventos `run_started`, `run_step`
  (plan/memory/model/mcp/artifact), `meta`, `status`, `token`, `tool_output`,
  `run_artifact`, `run_completed`, `done` e `error`, e persiste o turno
  (`chat_sessions`, `chat_messages`, `app_tasks`, `usage_ledger`) sob o mesmo
  lease. A telemetria estimada porta `estimateInferenceTelemetry` e
  `control_plane/redaction.rs` porta a redação de segredos do Node.

Diferenças declaradas do `/chat/stream`: a geração de mídia
(`resolveNaturalChatMedia`: imagem/vídeo/planilha) e a busca web (Google Search
Grounding do Gemini) seguem fora, porque o runtime Rust é OpenAI-compatible e
não tem provedor de imagem/vídeo nem de busca; a deliberação de roundtable
(`runRoundtableDeliberation`) e a materialização binária dos artefatos ficam com
as fatias de workflows/binários. `provider`/`execution_mode` fixos em
`openai_compatible`/`CLOUD`; `sources`/`citations`/`reasoning` vazios;
`media_assets` omitido do `done` (o `budget`, os `agent_outputs` e o
`artifact_payload` já saem); passos de ferramenta gravam o status disponível no
evento do loop; quarentena/pausa por agente permanece no Node. No `/chat` e no
`/chat/compare` o provedor também é o injetado, e o `preflight` não enxerga
conectividade viva de Gemini/Ollama (só o runtime).
Os scripts de contrato `axum-chat.mjs` ainda tratam essas rotas como adiadas e
precisam ser atualizados na próxima rodada de contratos.

`cargo test -p calmon-api`: 1300 testes verdes, 0 falhas.

Onda final de domínios: `agents` ganhou 5 rotas (`GET`/`POST /agents`, `PUT
/agents/:role/skills`, `DELETE /agents/:role` e `rollback`), `assistant` ganhou o
PIN (`security/pin` e `/pin/verify`, scrypt + DPAPI sob o lease `security`),
`voice` ganhou `android-app/preview|package.zip` com o ZIP portado e `system`
teve as 6 restantes documentadas como dependentes do processo Node (com teste de
fronteira 404).

`GET /apps`, `POST /apps/scaffold`, `GET /apps/:id/download` e `DELETE /apps/:id`
migraram em `routes/studios.rs`: projetos persistidos em
`app_state_snapshots['app_projects_rust']` sob o lease `studios`, ZIP armazenado
no download e scaffold por preset/IA no runtime. O Node não vê os projetos do
Axum (store em memória) e vice-versa.

`ALL /mock(/*)?` migrou em `routes/studios.rs`: o catch-all lê `mock_endpoints`
do snapshot, casa método + caminho, aplica a latência (até 2 s) e devolve o
status/corpo configurados, com o 404 literal do Node quando não há match.

`GET /assistant/metrics` migrou com o registro de métricas do assistente portado
(`control_plane/assistant_metrics.rs`): contadores por status, percentis de
duração, rate limit, gauge de stream e o texto Prometheus no formato do Node,
alimentados pelas rotas `command`/`command/stream`.

`health`, `schema`, `profiles/:id/activate` e `mcp/runtime` migraram; `info`,
`profiles/:id/ping`, `infra/diagnostics` e `postgres/migrate` seguem adiados por
dependerem de adaptadores/rede do Node, e `apps`/`mock` pertencem ao domínio
`studios`.

`POST /channels/webhook/:provider` e `POST /channels/bindings/:id/test-reply`
migraram: webhook público com segredo em tempo constante, normalização da
mensagem, vínculo ativo, run `channel_24x7` de 3 passos com IA no runtime e
fallback local; o envio externo aos provedores segue adiado (sem cliente HTTP
de saída nos canais), respondendo no formato do Node.

O executor do scheduler passou a rodar rotinas do tipo `workflow` pelo núcleo
compartilhado `execute_saved_workflow` (extraído do handler `POST
/workflows/:id/run`), gravando run/resumo e datas como o Node; fluxo
inexistente vira falha registrada sem derrubar o `tick`.

O proxy ganhou as escritas de `auth`/`models` (repasse dos `Set-Cookie`, recarga de `users`/`sessions`/perfis/progresso/`hybridConfig` após 2xx) e o executor do scheduler migrou (`POST /scheduler/tick` e `/scheduler/jobs/:id/run`, com `agent_prompt` no runtime e `mcp_tool` no supervisor; execução de `workflow` segue no Express).

O proxy ganhou passthrough de SSE (`proxyStreamRoute`: `/chat/stream`,
`/assistant/command/stream`, `/agents/:role/stream`, `/coding/run/stream` e
logs, com abort no disconnect e gate de `CALMON_RUST_ASSISTANT_LOOP`), e
`POST /brain/export|import` migraram (pacote `calmon-brain-pack` montado do
SQLite; import transacional com auditoria e validação do Node).

### P0: ligar o Rust atrás do Express

O proxy de `server.ts` passou a encaminhar ~51 rotas já migradas ao Axum (com os
headers internos de cada handler, corpo preservado no fallback e o helper
`proxyBodyRoute` compartilhado), os caminhos do cérebro foram alinhados ao mount
`/api/v1/brain` do Express (4 rotas renomeadas) e 22 scripts `axum-*.mjs` foram
atualizados para o estado migrado. O proxy cobre leituras, escritas, SSE e
respostas binárias (ZIP/download via `proxyBinaryRoute`). Ainda em aberto no P0:
as rotas que dependem de estado em memória sem header de ponte.

`POST /maestro/route`, `POST /artifacts/inline-edit`, `POST /models/arena` e
`POST /studio-projects/:id/documents` migraram: decisão do Maestro com cache
semântica (conectores de rede seguem no Express), edição inline de artefato com
versões e diff, arena de modelos com o cofre e documento de projeto com
chunking + embeddings do worker.

`GET /packs`, `POST /packs/:packId/install` e `DELETE /packs/:packId` migraram
(catálogo mesclado, upsert/remoção com auditoria e filtro de `agents_list`;
`updates`, `registry` e `apply` de versões seguem adiadas). As 12 rotas
restantes de integrações ficaram documentadas como adiadas (rede externa,
segredos/mapas em memória do Express e escrita multi-namespace), com teste de
fronteira 404 no Axum.

`GET/POST /agents/:role/package/export|import` migraram sobre o módulo ZIP
(manifesto, SHA-256, limites, segredos e transação sob o lease `agents`; o
import aceita só ZIP armazenado até existir inflate) e `POST
/remote/system-action` migrou com a allowlist do Node, aprovação de uso único,
rate limit 15/min, Kill Switch e execução por comandos fixos/saneados.

`POST /openclaw/sync` ganhou superfície no Axum (não existia rota Node): resolve
o workspace ativo sob o lease `brain`, envia só o slug ao worker e devolve o
JSON dele; a fila de jobs (`/jobs*`) segue como capacidade do worker sem rota de
aplicação.

`GET/PUT /models/hardware` migraram: o GET junta o advisor de hardware com o
`/hardware/scan` do worker e o PUT normaliza o perfil e grava
`app_state_snapshots['hardware_profile']` sob o lease `models` (o Node mantém
esse estado em memória; a persistência Rust é uma diferença declarada).

Voz real e memória do cérebro migraram sobre o worker HTTP:
`voice/engines`, `voice/tts` e `voice/transcribe` (motores locais; provedores de
nuvem declarados) e `memory/markdown` + `memory/entries` (listar/criar/apagar)
com vetorização pelo worker e gravações na lane serial sob o lease `brain`.

O supervisor do servidor Python foi portado
(`control_plane/python_supervisor.rs`: ciclo de vida, health-check, restart com
backoff, stop gracioso e status no formato do Node) e as rotas `system/sidecar`
`GET/start/stop` migraram; o `calmon-api` faz autostart no boot quando
habilitado, tornando o worker Python componente de primeira classe do produto
local-first.

O worker Python passou a ser componente de primeira classe: o transporte default
é o servidor FastAPI completo via HTTP (`PYTHON_SIDECAR_URL`/`PYTHON_WORKER_URL`),
com a ponte stdio opt-in (`CALMON_PYTHON_WORKER_TRANSPORT=stdio`);
`calmon-services::python_worker` ganhou um método por endpoint (`/health`,
`/rag/ingest`, `/rag/query`, `/rag/extract-facts`, `/openclaw/sync`,
`/embeddings`, `/tts`, `/hardware/scan`, `/voice/transcribe`, `/code/symbols` e
`/jobs` stats/submit/status).

O nível 0 fechou o que é portável: auth `local-security`/perfil/progresso
(snapshots `local_security`/`user_profiles`/`learning_progress` sob lease
`auth`), cofre de provedores (`provider-keys`, defaults, `hybrid-config`; probes
HTTP adiados), cofre da Sentinela (PIN, lockout, rate limit) e
`remote_input`/`terminal_exec` no WS nativo. Continuam no Express:
`register-personal` e o `live.*` do WebSocket.

`frontdoor/ws.rs` ganhou o servidor WebSocket nativo (sob `CALMON_RUST_WS=1`)
com o `RealtimeHub` (`control_plane/realtime.rs`: registro, broadcast e alvo por
sessão/usuário), autenticação no upgrade, heartbeat e close; `live.*` restantes,
`remote_input` e `terminal_exec` respondem erro claro. `control_plane/assistant_llm.rs`
porta `generateAssistantReply` (contexto do turno, orquestração, memória, privacy
mode com redação de PII, timeout, tokens e tool steps).

`frontdoor/ws_protocol.rs` porta o handshake e o codec de frames RFC 6455 (sem
`tokio-tungstenite`) e `control_plane/password_hash.rs` porta o scrypt do Node em
Rust puro (RFC 7914, formato `salt:hash`, verificação em tempo constante),
destravando o WebSocket nativo e o auth mutável.

`control_plane/zip.rs` implementa um ZIP mínimo em Rust puro (entradas
armazenadas, CRC32, datas DOS injetadas; ZIP64/criptografia/compreensão
recusados) e `GET /workspace/projects/:id/export-zip` migrou com ele,
empacotando os arquivos da IDE (allowlist + bloqueio de segredos) e o
`README.calmon.md`.

Também avançaram os grupos restantes: rotas em disco do workspace (`import`,
leitura de arquivo do projeto com guardas de caminho/segredo/Vault, `ide/apply`
e restore de checkpoint; `export-zip` adiado por depender de crate de ZIP) e 18
rotas do `systemRouter` (resources, telemetria/feedback, webhooks, approvals,
audit, kill-switch, performance-mode, backup, onboarding, discovery,
client-errors, hardware), com 8 adiadas por dependerem do worker Python, do
estado em memória do Node ou de rede externa. O proxy do Express ainda precisa
encaminhar as novas rotas e injetar os headers internos (`X-Calmon-Kill-Switch`,
`X-Calmon-Vault-Locked`, `X-Calmon-Security-Flags`) para elas receberem tráfego
fora do modo frontdoor.

As escritas de skills (6) e notebooks (7) também migraram sob os leases
`skills`/`notebooks`, com os corpos e coerções do Express; no upload de
notebooks, o fetch do link, a extração `.xlsx` e a transcrição de áudio
continuam no proxy Express por dependerem de rede/Node.

Também migraram as rotas de scheduler/canais/backups (10: status/toggle/jobs CRUD,
bindings CRUD, `GET /backups`, `POST /backup`), o `POST /artifacts/generate` (payload
estruturado do motor de artefatos) e o roteamento de modelos
(`control_plane/model_routing.rs`). O daemon 24/7, o executor do agendador, o envio
real de canais e `export/import` continuam no Express.

`GET /lanes` migrou (snapshot da fila serial + `session_lane_jobs` com o SQL e a faixa
1..100 do Node) e `control_plane/agent_tool_policy.rs` porta `agentToolPolicy.ts`
(allowlist fechada por agente + skills, read-only, autonomia, escopos por papel do
usuário e classificação de risco de ferramentas nativas/Sandbox/MCP).

Também migraram as rotas de perfis isolados (`GET/POST /workspaces`,
`POST /workspaces/:slug/activate`) sobre o `WorkspaceRegistry`, a ponte do
assistente (`control_plane/assistant_bridge.rs`) e as rotas de sandbox do
cérebro (`GET /sandbox/sessions` com diagnóstico do runner e `POST
/sandbox/exec` admin, validado pela allowlist e persistido sob lease). A ponte
porta orquestração resumida, instrução do plano e execução de comandos do
control plane pelo gateway com desambiguação em duas falas, intenção pendente e
idempotência de escrita.

### Motores portados em paralelo

`control_plane/maestro_engine.rs` porta `maestroEngine.ts` (rota do Maestro,
cascade tier, parser de automação, cálculo rápido, professor, dashboard,
reflexão e playbooks; 18 testes) e `control_plane/mcp_supervisor.rs` porta
`mcpSupervisor.ts` (validação HTTP/stdio, discover, invoke, probe e status;
6 testes). O `/assistant/command` já usa a rota e o cascade tier reais do
Maestro; os ramos determinísticos de execução do Maestro seguem no Express. As
rotas `POST /mcp/servers/:id/discover|invoke` migraram sobre o supervisor
(admin, lease `brain`, logs de ferramenta e ferramentas `memory.*`/
`workspace.*`) e `control_plane/offline_brain.rs` porta `offlineBrainEngine.ts`
(PII para a nuvem, intenções offline por similaridade, cache semântico,
governança, auditoria, backup e checkpoints) com o banco injetado por trait.

### Pré-requisitos do cérebro: workspace store e fila de sessões

`calmon-storage/src/workspace_memory.rs` porta `WorkspaceMemoryStore` (SQLite do
workspace ativo com os mesmos PRAGMAs, Markdown, entradas de memória, chunks +
FTS + embeddings e index/table stats), `calmon-api/src/lane_queue.rs` porta
`SessionLaneQueue` (fila serial por sessão, snapshot, exclusividade de escrita,
erro isolado e persistência injetada) e `calmon-storage/src/workspace_registry.rs`
porta a resolução dos perfis isolados (`agent_workspaces`: listar, ativo, abrir o
store, criar e ativar, com auditoria). O cliente do worker Python já existe
(`calmon-services::python_worker`). `POST /memory/search` migrou em
`routes/brain.rs` sobre o workspace ativo, sob o lease `brain`. O Axum usa a
`PythonWorkerBridge` stdio (`hybrid_search`) quando ela está configurada
(`AppState::from_env`); sem ponte cai no endpoint HTTP `/rag/query` do FastAPI,
o que pode mudar o conjunto de resultados. As demais rotas (`python/*`,
`mcp/servers/:id/invoke`) seguem no Express.

### Arquitetura do projeto

`control_plane/architecture.rs` porta `analyzeProjectArchitecture`
(`architectureAnalyzer.ts`) com a raiz injetada e o instante opcional,
reproduzindo o relatório de 12 campos (camadas, diretórios, padrões, pilares,
sugestões e maiores arquivos) com os mesmos limites e ignores. `GET
/architecture/analyze` migrou em `routes/workspace.rs`: analisa o cwd em
`spawn_blocking` e responde 500 `architecture_analysis_failed` em erro.
Diferenças: caminhos com `/`, entradas de diretório ordenadas por nome e raiz
inválida vira erro (o Node devolve relatório vazio).

### Worker Python e `POST /workspace/symbols`

`calmon-services::python_worker` porta o cliente HTTP do worker
(`PYTHON_SIDECAR_URL`/`PYTHON_WORKER_URL`, `X-Worker-Token` vindo de
`INTERNAL_WORKER_TOKEN` ou de `.calmon-brain/python-worker/.worker-token`,
timeout mínimo de 400 ms, `None` em falha de rede/status/JSON).
`POST /workspace/symbols` migrou: confina o caminho do projeto ao cwd (403
`forbidden_project_path`), clampa `max_files` em 10..2000 e devolve o JSON do
worker com `worker_online: true` (ou `{ok:false, worker_online:false, count:0,
symbols:[]}` quando offline). Diferença: o supervisor do sidecar que cria o
token continua no Node.

### IDE e logs: núcleo do `/ide/propose` e keepalive

`control_plane/ide_proposal.rs` porta `evaluateAgentFolderPermission` (matriz
de permissões como JSON, Vault Lock e Kill Switch), `buildDeterministicIdeProposal`
e `buildSimpleUnifiedDiff`, e `POST /ide/propose` migrou em
`routes/workspace.rs`: lê `ide_files`/`permissions_matrix`, tenta a IA opcional
no runtime com timeout de 5 s (fallback determinístico), grava o incidente da
Sentinela em caminho protegido sob o lease `workspace` e responde
`{file_path, original, proposed, diff, summary, requires_approval}` (ou
`blocked_reason`). Diferença: o Vault Lock não é observável no processo Rust,
então caminho protegido é tratado como trancado; os eventos WS do incidente
continuam no Express.

`GET /system/server-logs/stream` migrou como no Node: SSE de keepalive
(`: ping <ms>` a cada 20 s) sem enviar logs (eles trafegam pelo WebSocket do
Express). O buffer `serverState.serverLogs` e as rotas de listagem/limpeza
continuam no Node.

### Coding Studio: `POST /coding/run/stream`

Migrada sob `CALMON_RUST_ASSISTANT_LOOP`: SSE com `start`, `thinking`,
`assistant` e `final` (e `error`), gravando as mensagens do usuário/assistente
em `coding_session_messages` de forma best-effort sob o lease `studios` (como o
`store?.` do Node). O agente vem do `agents_list` (papel `coding_agent` ou
`agent_role` do corpo, fallback no primeiro) e a inferência usa o runtime
OpenAI-compatible com `system_prompt` do agente. Diferença: provedor/modelo
injetados em vez do motor híbrido Gemini/Ollama do Node.

### Mesa Redonda do escritório

`POST /office/roundtable` migrou: `control_plane/artifact_engine.rs` porta
`runRoundtableDeliberation` sobre o runtime OpenAI-compatible (mesmo prompt,
casamento de turnos por papel, defaults por departamento e conselho híbrido
local em falha/JSON inválido), e `routes/workflows.rs` resolve os participantes
do `agents_list` (até 6, com os 3 embutidos de fallback), persiste o veredito em
`brain_memories` sob o lease `workflows` (id `mem_rt_<hex>`, layer household,
tags, embedding) e responde a sessão (`turns`, `verdict`, `action_items`).
Eventos WS (`office_agent_event`, `roundtable_started`, `roundtable_turn`,
`roundtable_verdict`, `brain_memory_updated`) saem pela ponte Axum → Express
quando configurada. Diferenças: provedor/modelo injetados, o estado em memória
do escritório (`officeAgentStatuses`, `activeRoundtable`, `recentRoundtables`)
continua no Express, e sem runtime a rota responde 502 em vez do conselho
híbrido local do Node.

### Assistente: comando e stream

`POST /assistant/command` e `POST /assistant/command/stream` migraram sob
`CALMON_RUST_ASSISTANT_LOOP`: validação estrita do `AssistantCommandSchema`,
contenção, plano multiagente no campo `orchestration`, inferência pelo runtime
OpenAI-compatible com as ferramentas do gateway e SSE (`token`, `tool`,
`final`, `error`). O `route`/`cascadeTier` são o placeholder da rota de conversa
(`routeMaestroCommand` ainda não portado), e os ramos determinísticos do
Maestro (offline brain, intenções pessoais, conectores, mídia, notebooks,
air-gapped), a persistência de sessão do assistente e o rate limit próprio da
rota continuam no Express.

### Automações do assistente

`control_plane/automation_executor.rs` porta `executeAutomationRule` e
`ackAutomationOutboxItem` (`automationExecutor.ts`) com as dependências
injetadas por trait (nada abre SQLite no executor): classificação e parsing da
regra, ações de dados (lembrete/tarefa/nota/memória/resumo) na fila offline,
ações de dispositivo (volume/mídia/lock/app) no outbox, resumo com contagens,
redação de segredos e o mesmo formato de retorno do Node.

As duas rotas de `assistantAutomationRoutes.ts` migraram:
`POST /assistant/automations/webhook/:id` (pública, HMAC-SHA256 opcional via
`CALMON_WEBHOOK_SECRET` no header `x-calmon-signature`, comparação em tempo
constante; 401/403 como o Node) e `POST /assistant/automations/:id/run`
(sessão; 400 id inválido, 404 por dono, 409 não aprovada). Ambas executam sob o
lease `assistant`, atualizam `last_run_at` e gravam `assistant_automation_runs`
(inclusive falha com a mensagem cortada em 180). Diferenças: o HMAC cobre o JSON
re-serializado (mesma limitação numérica do `hash.rs`), ids opacos com prefixos
próprios e o webhook responde 503 sem writer configurado.

### Workflows: execução de fluxo

`POST /workflows/:id/run` migrou sob `CALMON_RUST_WRITES=workflows`: lê o fluxo
do snapshot `saved_workflows`, executa os nós (`trigger` valida o gatilho,
`agent` chama o runtime OpenAI-compatible com fallback textual quando o
provedor falha, demais nós gravam uma memória no Segundo Cérebro) e persiste sob
o lease `workflows`: `saved_workflows` (status/updated_at), `workflow_runs` e
`brain_memories`, devolvendo o mesmo `runRecord` do Node. Diferenças: os eventos
WS de progresso (`workflow_run_progress`/`office_agent_event`) continuam no
Express nesta fase e o espelho da tabela `workflows` não é atualizado pela
execução (o snapshot é a fonte).

### Agentes: `POST /agents/:role/stream`

A rota 29 do `agentsRouter.ts` migrou sob `CALMON_RUST_ASSISTANT_LOOP` com o lease
`agents`: o papel explícito da URL é resolvido no snapshot `agents_list` (404
`agent_not_found` antes de abrir o SSE), a contenção roda antes do stream, e os
eventos seguem o Node (`start`, `thinking`, `status`, `assistant` com o texto
acumulado + chunk, `final` com a tarefa e `error`). O turno grava
`agent_conversation_history` (usuário/assistente) e `app_tasks` no mesmo lease,
e reutiliza o contexto do turno e o runtime OpenAI-compatible. Diferenças: as
ferramentas de referência do agente e o estado de quarentena/pausa por agente
ainda dependem do Node. O `POST /agents/:role/playground` e o
`POST /agents/:role/task` também migraram sob a mesma flag: o playground só
responde (`agent_name`, `response`, telemetria de tokens estimada) e o task grava
`agent_conversation_history` + `app_tasks` sob o lease `agents`, com o caminho
degradado `llm_unavailable` (200) e o 502 `agent_task_failed` do Node.

### Estúdios: Brand Kits e Apresentações

Dois domínios CRUD novos migraram inteiros para o Axum, sem duplicar lógica de
estado: `brand-kits` (`calmon-storage/src/brand_kits.rs`,
`calmon-api/src/routes/brand_kits.rs`) e `presentations`
(`presentations.rs` nos dois crates). Ambos usam os MESMOS namespaces do Node
(`brand_kits` e `presentation_decks` em `app_state_snapshots`), escrevem sob
lease (`CALMON_RUST_WRITES=brand-kits|presentations`) e releem o SQLite a cada
requisição. O proxy de escrita do Express é registrado antes do router da API e
NÃO tem fallback para o Express quando a flag está ligada (ADR-008); com a flag
desligada o Node segue atendendo. O export de Apresentações reutiliza o motor de
artefatos (fallback determinístico sem IA) e o `ai-edit` exige runtime de IA
(502 sem ele). Examples de equivalência Node × Rust foram adicionados em
`calmon-storage/examples/`.

### Voz: perfis e transcrições

O domínio `voice` ganhou as tabelas `voice_profiles` e `voice_transcripts`
(schema Rust-owned, criado de forma idempotente na primeira escrita), com 7
rotas novas: CRUD de perfis e lista/criação/exclusão de transcrições. Tudo é
escopado por `owner_user_id` (isolamento entre usuários é testado), há no máximo
um perfil default por usuário, tetos de 20 perfis e 30 transcrições, e as
escritas exigem `CALMON_RUST_WRITES=voice` sob lease. A página usa essas rotas
quando disponíveis e mantém `localStorage` como fallback fora do runtime Axum.

### Export binário de apresentações

`POST /presentations/:id/export/file` materializa o deck persistido em PPTX
(OOXML mínimo montado com o `ZipWriter` do workspace) e PDF 1.4 (escrito à mão,
sem crate). PNG responde 501 e o export estruturado de `/export` continua
intacto. A rota é somente leitura e existe no Axum.

### DDL em cópia de teste

`POST /backend-studio/sql/apply-draft` valida DDL de criação
(`CREATE TABLE/INDEX/VIEW`, `ALTER TABLE ... ADD COLUMN`), copia o banco para um
`draft_*.db` descartável sob o lease `studios` e aplica o DDL somente na cópia;
a origem é aberta read-only. A cópia aparece na listagem de bancos e pode ser
consultada no console SQL.

## Atualização de execução — 2026-12-26

O launcher local padrão (`npm run dev`) agora inicia o Axum como porta pública
(:3000), o Express em porta interna (:3001) para domínios ainda adiados e o
`frontend-server` em :5174. O runtime Tauri também inicia a topologia frontdoor
por padrão; `CALMON_AXUM_FRONTDOOR=0` mantém o modo Node de compatibilidade.
O bundle Tauri é o único release desktop mantido. A camada Express continua
empacotada apenas como serviço interno de fallback até os domínios adiados
migrarem para o Axum.
