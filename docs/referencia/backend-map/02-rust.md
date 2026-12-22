# Backend Rust/Axum (`src-rust/`)

Referência do runtime Rust do Calmon Studio IA: o workspace Cargo em
`src-rust/` (`calmon-api`, `calmon-storage`, `calmon-services`,
`calmon-contracts`) e a separação com o shell desktop Tauri em `src-tauri/`.
Documenta o código real desta árvore; quando um cabeçalho de arquivo e o
registro de rotas divergem, vale o registro (o código manda) e a divergência é
apontada.

> O backend Node/Express que ainda atende boa parte das rotas é documentado em
> `01-node.md`. Aqui ele aparece apenas como upstream do proxy, fonte de estado
> por headers internos e dono do WebSocket.

---

## 1. Papel no sistema

O backend de aplicação está em migração do Express/Node para Rust (Axum +
Tokio), conforme o `docs/referencia/ADR-017-BACKEND-RUST.md`. O processo Rust
(`calmon-api`) acumula hoje cinco papéis:

| Papel | Como aparece no código |
|---|---|
| **API de aplicação migrada** | 24 módulos de rota em `src-rust/crates/calmon-api/src/routes/`; 465 rotas declaradas nos domínios, das quais 282 estão registradas no roteador Axum (método + caminho) e 183 seguem no Express. |
| **Leitor read-only do SQLite** | `calmon_storage::ReadOnlyDb` abre o `brain.db` com `read_only(true)`, `pragma query_only=true`, `busy_timeout` de 5 s e valida cada SQL com `validate_read_query` antes de chegar ao SQLite (`src-rust/crates/calmon-storage/src/lib.rs:186-257`). O runtime do `calmon-api` nunca abre conexão gravável permanente. |
| **Escritor sob lease** | Só para domínios ligados por `CALMON_RUST_WRITES`: `DomainWriter` adquire o lease do `WriterCoordinator`, confere o epoch, abre uma conexão gravável de vida curta (`BEGIN IMMEDIATE`), escreve, fecha e libera (`src-rust/crates/calmon-api/src/writer.rs:1-21`). |
| **Runtime de IA OpenAI-compatible** | `calmon-services::provider` (cliente HTTP com streaming SSE + loop de ferramentas) ligado ao `ToolGateway` do control plane; `AssistantRuntime` existe só com `CALMON_RUST_ASSISTANT_LOOP` ligada (`src-rust/crates/calmon-api/src/control_plane/assistant_loop.rs:244-274`). |
| **Frontdoor opcional** | Com `CALMON_AXUM_FRONTDOOR=1`, o Axum vira a porta de entrada e proxia o que não migrou para o Express interno, preservando streaming e o upgrade de WebSocket (`src-rust/crates/calmon-api/src/frontdoor/mod.rs:1-22`). |

Invariantes que valem em todos os módulos:

- o Node continua sendo a fonte da verdade do estado que ainda não migrou; o
  Axum recebe esse estado por **headers internos** injetados pelo proxy e
  responde **503** quando o header obrigatório está ausente (nunca inventa
  estado);
- rota migrada só escreve no SQLite sob lease e com a flag do domínio ligada;
- o contrato HTTP/JSON/SSE do Express é preservado (mesmos envelopes de erro,
  mesmos cortes de string em unidades UTF-16 via `calmon_storage::js_*`).

O shell desktop Tauri (`src-tauri/`) é um crate separado (`calmon-desktop`)
que empacota a UI e gerencia os processos locais; ele **não** faz parte do
workspace `src-rust/` e não compartilha código com `calmon-api` (ver §2).

---

## 2. Processos e pontos de entrada

### 2.1 `calmon-api` (binário Axum)

`src-rust/crates/calmon-api/src/main.rs`:

1. inicializa `tracing_subscriber` em nível `INFO` (`main.rs:9-11`);
2. lê `CALMON_AXUM_PORT` (default **4310**) (`main.rs:13-16`);
3. monta `AppState::from_env()` (`main.rs:18`) e tenta
   `ReadOnlyDb::connect_from_env()`; se o SQLite não abrir, loga `warn` e o
   processo continua de pé (rotas que exigem sessão respondem 503 até o banco
   existir) (`main.rs:19-32`);
4. faz `TcpListener::bind(("127.0.0.1", port))` — **sempre loopback**
   (`main.rs:34`);
5. serve `build_app(state)` com `into_make_service_with_connect_info::<SocketAddr>()`,
   que alimenta o `X-Forwarded-For` do frontdoor (`main.rs:39-43`).

`build_app` (`src-rust/crates/calmon-api/src/lib.rs:23-78`) faz o merge dos 24
routers de domínio e decide o fallback:

- **frontdoor desligado** (Fase 4): `fallback(error::not_found)` → 404
  `{"detail": "...", "error": "...", "code": "not_found"}`;
- **frontdoor ligado** (`FrontdoorConfig` presente): registra
  `/internal/realtime/broadcast` como 404 local (nunca proxiado), `/ws` como
  túnel de upgrade, e `fallback`/`method_not_allowed_fallback` para o proxy
  reverso; aplica a camada de borda (CORS/headers de segurança).

### 2.2 Topologias

| Topologia | Quem escuta a porta pública | Quem atende o migrado | Quando |
|---|---|---|---|
| Fase 4 | Express | Axum via proxy interno do Express | `CALMON_AXUM_FRONTDOOR` ausente/≠`1` |
| Fase 4b (frontdoor) | Axum (`calmon-api`) | Axum; o resto cai no proxy para o Express interno | `CALMON_AXUM_FRONTDOOR=1` + `CALMON_EXPRESS_INTERNAL_URL`/`CALMON_EXPRESS_INTERNAL_PORT` |

Na topologia 4b o `server.ts` do Node passa a escutar a porta interna e força
`CALMON_USE_AXUM`/`CALMON_RUST_WRITES` vazios no processo Express para evitar
proxy de volta ao Axum (`src-tauri/src/runtime/sidecar.rs:13-17`).

### 2.3 `src-tauri` (shell desktop)

Pacote Cargo `calmon-desktop`, edição 2024, Tauri 2 (`src-tauri/Cargo.toml`).
Não está no workspace `src-rust/` e não depende de `calmon-api` como crate: ele
embarca `calmon-api` e `calmon-node` como `externalBin`
(`src-tauri/tauri.conf.json:33-36`) e os inicia como sidecars.

| Área | Arquivos | O que faz |
|---|---|---|
| Entrada | `src-tauri/src/main.rs`, `src-tauri/src/lib.rs` | Janela principal `main` (1360×860), janela `spotlight`, permissão de microfone só para `main`, plugins (single-instance, notification, global-shortcut, dialog, updater, opener, log em debug). |
| Estado | `src-tauri/src/state.rs` | `BackendStatus` (`starting`/`ready`/`failed`/`stopped`) e endpoint do backend, com o `SidecarRuntime` do processo Node. |
| Runtime | `src-tauri/src/runtime/{mod,ports,sidecar,health,python,update}.rs` | Escolha de portas loopback livres, ciclo de vida dos sidecars, probe `GET /readyz`, resolução do Python empacotado (ADR-007), política do updater. |
| Comandos | `src-tauri/src/commands/{backend,files,maintenance,media,system,updater,window}.rs` (+ `error.rs` com os tipos de erro) | IPC exposta ao frontend (`get_backend_endpoint`, abrir arquivo/pasta, travar estação, clipboard, teclas de mídia, volume, updater, janela). |
| Segurança | `src-tauri/src/security/{ipc_guard,path_guard}.rs` | Guardas de IPC e de caminho para os comandos nativos. |
| Plataforma | `src-tauri/src/platform/{mod,windows,linux}.rs` | Chamadas Win32 nativas (clipboard, lock) sem shell. |

O lado Rust de `src-tauri` é um host de UI e de processos; toda a lógica de
API vive em `calmon-api`.

---

## 3. Crates do workspace

Workspace em `src-rust/Cargo.toml` (resolver 2, edition 2021, versão 0.1.0).

| Crate | Responsabilidade | Principais módulos |
|---|---|---|
| `calmon-api` | Binário e biblioteca do servidor Axum: rotas, estado, auth, frontdoor, control plane, escritores sob lease, ponte de eventos, integração com o SO. | `routes/*` (24 domínios), `control_plane/*`, `frontdoor/*`, `auth`, `state`, `writer`, `event_bridge`, `platform`, `rate_limit`, `error` |
| `calmon-storage` | Acesso ao SQLite compartilhado: pool read-only validado, repositórios por domínio, utilidades JS-compatíveis, criptografia do cofre e o coordenador de lease de escrita. | `agents`, `assistant`, `brain`, `chat`, `durable_runs`, `integrations`, `knowledge`, `maestro`, `models`, `notebooks`, `packs`, `security`, `skills`, `studios`, `studio_extensions`, `sync`, `vault`, `vault_crypto`, `voice`, `workflows`, `workspace`, `writer_lease`, `query`, `recovery`, `path`, `error`, `write_support`, `test_support` |
| `calmon-services` | Runtime de IA OpenAI-compatible: cliente HTTP/SSE e loop de ferramentas genérico (sem ferramentas reais). | `provider::client`, `provider::sse`, `provider::tool_loop`, `provider::events`, `provider::error` |
| `calmon-contracts` | Contratos serde dos payloads HTTP no formato do Node (respostas tipadas, sem lógica e sem dependência de Axum/SQLite). | `lib.rs` (ex.: `HealthResponse`, `SidecarStatusResponse`, `OnboardingResponse`, `UpdateCheckResponse`, `PonytailState`, `BrainMemoriesResponse`, `FederationResponse`, `SyncDeltaResponse`, `ProviderVaultKeysResponse`, `DetailCodeError`, `JsNumber`) |

Features de `calmon-storage` (`src-rust/crates/calmon-storage/Cargo.toml:7-14`):

- `writer` — habilita o caminho de escrita em runtime; **só** o `calmon-api`
  a habilita, e só quando `CALMON_RUST_WRITES` liga domínios;
- `test-writable` — pool gravável para testes e binários de equivalência; nunca
  habilitado pelo runtime.

Dependências de destaque do workspace (`src-rust/Cargo.toml:15-49`): `axum 0.8`,
`tokio 1`, `hyper 1` (só upgrade de WebSocket), `sqlx 0.8` (SQLite),
`rusqlite 0.32` (escrita curta), `reqwest 0.13` com rustls puro em Rust,
`serde_json` com `preserve_order` + `float_roundtrip` (paridade com o
`JSON.stringify` do Node), `regex`, `tempfile`, `thiserror`, `tracing`.

---

## 4. Diretórios e arquivos

Base: `src-rust/crates/calmon-api/src/`.

| Caminho | Responsabilidade |
|---|---|
| `main.rs` | Binário: tracing, porta, estado, SQLite read-only, bind loopback, serve. |
| `lib.rs` | `build_app`: merge dos routers, fallback 404 ou frontdoor, camada de borda. |
| `state.rs` | `AppState` (todos os campos), `default_ponytail`, `default_gateway`, `from_env` (flags, escritores, runtime, ponte). |
| `auth.rs` | Sessão no SQLite (`auth_sessions` + `auth_users`), middlewares `require_session`, `csrf_origin_guard`, `require_password_change_cleared`, `require_role`/`role_guard`, parsing de Origin, fixture de teste. |
| `error.rs` | `ApiError` (envelope `{detail,error,code}`, 401 só `{detail,code}`) e fallback `not_found`. |
| `rate_limit.rs` | `RateLimiter`: janela fixa em memória por `rota::chave`, com limpeza oportunista acima de 1024 buckets. |
| `writer.rs` | `DomainWriter`, aquisição de lease com retry, `WriteError`/`DomainWriteError`, parser e validação de `CALMON_RUST_WRITES`. |
| `event_bridge.rs` | Ponte Axum → Express `POST /internal/realtime/broadcast`: token interno, validação de URL loopback, evento `{type,payload,target?}`, cliente HTTP/1.1 mínimo. |
| `platform.rs` | `HostControl` + `NativeHost` (Win32: teclas, mouse, texto, clipboard, screenshot; não-Windows devolve `Unsupported`), `ClipboardSnapshot`. |
| `routes/mod.rs` | Declaração dos 24 módulos de domínio. |
| `routes/system.rs` | `GET /system/health`, `/system/update-check` (públicas), `/system/sidecar`, `/system/onboarding` (sessão + headers internos). |
| `routes/skills.rs` | Domínio `skills` (8 rotas; 6 escritas sob flag). |
| `routes/notebooks.rs` | Domínio `notebooks` (11 rotas; 7 escritas sob flag). |
| `routes/media.rs` | Domínio `media` (2 leituras migradas via headers; 9 adiadas). |
| `routes/models.rs` | Domínio `models` (cofre: metadados read-only; 2 escritas sob flag; 20 adiadas). |
| `routes/workflows.rs` | Domínio `workflows` (2 leituras + 5 escritas sob flag + mesa redonda, artefatos e cancelamento; nenhuma adiada). |
| `routes/workspace.rs` | Domínio `workspace` (21 rotas: 13 registradas sempre + 8 escritas sob flag; nenhuma adiada), com path guard e Vault Lock. |
| `routes/knowledge.rs` | Domínio `knowledge` (4 leituras + 9 escritas sob flag; 4 adiadas). |
| `routes/packs.rs` | Domínio `packs` (1 leitura + 3 escritas sob flag; 6 adiadas). |
| `routes/remote_control.rs` | Domínio `remote-control` (10 rotas registradas só com flag; execução no SO via `platform`; 3 adiadas). |
| `routes/maestro.rs` | Domínio `maestro` (4 leituras + 3 escritas sob flag; 4 adiadas). |
| `routes/sync.rs` | Domínio `sync` (`GET /sync/delta`; o POST segue no Express). |
| `routes/studios.rs` | Domínio `studios` (15 leituras + 5 escritas sob flag; 6 adiadas). |
| `routes/studio_extensions.rs` | Domínio `studio-extensions` (9 leituras + 15 escritas sob flag; 4 adiadas). |
| `routes/agents.rs` | Domínio `agents` (8 leituras + 5 escritas + `stream` sob flag; 18 adiadas). |
| `routes/chat.rs` | Domínio `chat` (13 leituras + 4 escritas sob flag + `POST /chat`/`/chat/stream` sob loop; 2 adiadas) e o runtime durável do chat. |
| `routes/security.rs` | Domínio `security` (5 leituras + 3 escritas sob flag; 4 adiadas). |
| `routes/voice.rs` | Domínio `voice` (7 leituras + 2 escritas sob flag; 13 adiadas). |
| `routes/assistant.rs` | Domínio `assistant` (17 leituras + 10 escritas sob flag; 19 adiadas). |
| `routes/brain.rs` | Domínio `brain` (2 leituras + 6 escritas sob flag; 43 adiadas). |
| `routes/integrations.rs` | Domínio `integrations` (2 leituras + 4 escritas sob flag; 9 adiadas). |
| `routes/intelligence.rs` | Domínio `intelligence` (3 leituras, todas migradas). |
| `routes/control_plane.rs` | Domínio `control-plane` (41 rotas + a transitória `POST /control-plane/assistant/stream`), manifesto embutido e ponte para o `ToolGateway`. |
| `routes/auth.rs` | Domínio `auth` (6 leituras migradas; 18 adiadas por dependerem de credencial/cofre). |
| `routes/control_plane_manifest.json` | Manifesto estático de capabilities/comandos/grupos do control plane, embutido com `include_str!`. |
| `routes/agents_tools.json` | Dados estáticos das ferramentas dos agentes. |
| `frontdoor/mod.rs` | `FrontdoorConfig`, `UpstreamTarget` e leitura das variáveis do modo 4b. |
| `frontdoor/proxy.rs` | Proxy reverso HTTP/1.1 com streaming nos dois sentidos, `dispatch` (fallback só para 503 em GET/HEAD/OPTIONS), bloqueio do endpoint interno. |
| `frontdoor/edge.rs` | CORS/Origin e headers de segurança para respostas locais no modo frontdoor. |
| `frontdoor/ws.rs` | `/ws` como túnel TCP bidirecional após o upgrade (handshake repassado ao Express). |
| `control_plane/mod.rs` | Declara os módulos do control plane e documenta as fatias 3a–3f do ADR-017. |
| `control_plane/types.rs` | Tipos compartilhados (`ToolContext`, `ToolResult`, `MetricRecord`, `ApprovalRequest`, enums de papel/autonomia/status, etc.). |
| `control_plane/clock.rs` | Traits `Clock`/`IdSource` e implementações de sistema, fixas e sequenciais. |
| `control_plane/registry.rs` | `CapabilityRegistry` a partir do manifesto; nomes de ferramenta sanitizados; declarações neutras. |
| `control_plane/policy.rs` | `normalize_scopes`, `has_scope`, `evaluate_policy` (decisão determinística). |
| `control_plane/hash.rs` | Canonicalização estilo `JSON.stringify` e SHA-256 da entrada de ferramenta. |
| `control_plane/approvals.rs` | `ApprovalStore`: TTL de 30 min, uso único, vínculo capacidade+hash+dono, decisão. |
| `control_plane/undo.rs` | `UndoLedger` em memória (teto 100), ação tipada, retry em falha. |
| `control_plane/audit.rs` | Trilha de auditoria em memória (teto 2.000) com `AuditSink` como ponto de extensão. |
| `control_plane/schema.rs` | Validador do subconjunto de JSON Schema do catálogo, replicando mensagens do zod v4. |
| `control_plane/gateway.rs` | `ToolGateway`: o único caminho de execução (schema → política → aprovação → execução → undo → auditoria → métrica). |
| `control_plane/executor.rs` | `GatewayExecutor`: adapter `ToolExecutor` do loop de ferramentas para o gateway. |
| `control_plane/commands.rs` | Motor de comandos do assistente (45 comandos, normalização, matching, desambiguação, resolução de refs). |
| `control_plane/observability.rs` | `summarize_metrics`, `read_trace`, `detect_loops`, `recommend_autonomy`. |
| `control_plane/mcp.rs` | MCP mínimo JSON-RPC 2.0 (`initialize`, `ping`, `tools/list`, `tools/call`) sobre o gateway. |
| `control_plane/redaction.rs` | Redação de credenciais (mesmas regras de `server/security/redaction.ts`). |
| `control_plane/assistant_loop.rs` | `AssistantRuntime` (env), `run_assistant_turn`, instrução de sistema, normalização de histórico, `ToolSpec`s, eventos `AssistantEvent`. |
| `control_plane/turn_context.rs` | `resolve_turn_agent` e `build_turn_context`: pacote do agente, skills, memórias, orçamento de contexto e prompt final. |
| `control_plane/chat_guard.rs` | Validação de anexos multimodais, telemetria estimada e rate limit/cota do chat (store em memória por trait). |
| `control_plane/orchestration.rs` | Orquestração multiagente do chat: plano, agentes invocados, secundários, orçamento de iterações, intenções. |
| `control_plane/durable_runs.rs` | Motor de runs duráveis do chat: iniciar, passo, artefato, completar/falhar, preparar/concluir retomada. |
| `control_plane/sandbox.rs` | Validação da allowlist de comandos e execução confinada local ou Docker efêmero. |
| `control_plane/artifact_engine.rs` | Geração de artefatos estruturados (`pptx`/`pdf`/`png`) via provedor OpenAI-compatible injetado. |
| `control_plane/artifact_storage.rs` | Object storage local confinado dos artefatos de run (chave `{user}/{run}/{base36}_{arquivo}`, recibo com SHA-256). |
| `control_plane/domains/mod.rs` | `FirstDomainState` e `register`: registra `studio.navigation`, `studio.system`, `context`, `memory`, `live` e `proactivity`. |
| `control_plane/domains/navigation.rs` | Capacidades `studio.navigation.*` com estado em `Mutex` e undo. |
| `control_plane/domains/system.rs` | Capacidades `studio.system.*` (status, kill switch, undo, modo). |
| `control_plane/domains/context.rs` | `context.snapshot/describe/redact` + `ContextService` (snapshots por usuário). |
| `control_plane/domains/memory.rs` | `memory.*` e resumos de sessão (`MemoryState`). |
| `control_plane/domains/live.rs` | Sessões de voz do Modo Live (`LiveState`, barge-in, mute, modo). |
| `control_plane/domains/proactivity.rs` | Quiet hours, snooze, orçamento de interrupção e fila de sugestões (`ProactivityState`). |
| `control_plane/domains/studio_modules.rs` | Catálogo estático de módulos do Studio (ids válidos da navegação). |
| `control_plane/domains/text.rs` | `slice_utf16` e utilidades de texto com semântica JS. |

---

## 5. Rotas

Cada arquivo de domínio documenta a enumeração completa no cabeçalho e registra
o router em uma função `pub fn router(state: AppState) -> Router<AppState>`.
Toda rota de sessão passa, na ordem do `requireAuth` do Express, por
`require_session` → `csrf_origin_guard` → `require_password_change_cleared`
(no Axum o último `route_layer` aplicado é o mais externo). Rotas públicas são
registradas fora dessa cadeia.

Legendas usadas nas tabelas:

- **Auth** `sessão` = sessão válida no SQLite; `+admin`, `+admin/dev` = papel
  exigido por middleware ou pelo handler; `pública` = sem sessão.
- **Flag/lease** `writes:<domínio>` = rota só registrada quando
  `CALMON_RUST_WRITES` contém o domínio (escrita sob lease daquele domínio);
  `loop` = só registrada com `CALMON_ASSISTANT_LOOP`/`AssistantRuntime`;
  `runtime` = registrada sempre, mas responde 503 sem a flag correspondente.
- **Status** `migrada`, `migrada sob flag`, `migrada sob loop` ou `adiada`
  (segue no Express).

Resumo por domínio:

| Domínio | Arquivo | Declaradas | Registradas no Axum | Só com `CALMON_RUST_WRITES` | Só com runtime/loop | Adiadas |
|---|---|---:|---:|---:|---:|---:|
| chat | `routes/chat.rs` | 21 | 19 | 4 | 2 | 2 |
| control-plane | `routes/control_plane.rs` | 41 (+1) | 41 (+1) | 0 | 1 | 0 |
| agents | `routes/agents.rs` | 32 | 14 | 6 | 1 | 18 |
| assistant | `routes/assistant.rs` | 46 | 27 | 10 | 0 | 19 |
| brain | `routes/brain.rs` | 51 | 8 | 6 | 0 | 43 |
| knowledge | `routes/knowledge.rs` | 17 | 13 | 9 | 0 | 4 |
| maestro | `routes/maestro.rs` | 11 | 7 | 3 | 0 | 4 |
| media | `routes/media.rs` | 11 | 2 | 0 | 0 | 9 |
| models | `routes/models.rs` | 26 | 6 | 2 | 0 | 20 |
| notebooks | `routes/notebooks.rs` | 11 | 11 | 7 | 0 | 0 |
| packs | `routes/packs.rs` | 10 | 4 | 3 | 0 | 6 |
| remote-control | `routes/remote_control.rs` | 13 | 10 | 10 | 0 | 3 |
| security | `routes/security.rs` | 12 | 8 | 3 | 0 | 4 |
| skills | `routes/skills.rs` | 8 | 8 | 6 | 0 | 0 |
| studios | `routes/studios.rs` | 26 | 20 | 5 | 0 | 6 |
| studio-extensions | `routes/studio_extensions.rs` | 28 | 24 | 15 | 0 | 4 |
| sync | `routes/sync.rs` | 2 | 1 | 0 | 0 | 1 |
| system | `routes/system.rs` | 4 | 4 | 0 | 0 | 0 |
| voice | `routes/voice.rs` | 22 | 9 | 2 | 0 | 13 |
| workflows | `routes/workflows.rs` | 10 | 10 | 5 | 0 | 0 |
| workspace | `routes/workspace.rs` | 21 | 21 | 8 | 0 | 0 |
| integrations | `routes/integrations.rs` | 15 | 6 | 4 | 0 | 9 |
| intelligence | `routes/intelligence.rs` | 3 | 3 | 0 | 0 | 0 |
| auth | `routes/auth.rs` | 24 | 6 | 0 | 0 | 18 |
| **Total** | | **465 (+1)** | **282 (+1)** | **108** | **4** | **183** |

Além dos 24 domínios, `build_app` registra no modo frontdoor o túnel `/ws` e o
bloqueio local de `/internal/realtime/broadcast`. Uma rota que exige duas flags
(ex.: `POST /agents/{role}/stream`, com escrita e loop) aparece em mais de uma
coluna do resumo.

### chat (21)

Arquivo `src-rust/crates/calmon-api/src/routes/chat.rs` (cabeçalho
`chat.rs:1-71`). 19 rotas registradas; `POST /chat` e `POST /chat/stream` só
existem com o runtime do assistente; 4 escritas de sessão só com
`CALMON_RUST_WRITES=chat`.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/chat/preflight` | sessão | — | migrada |
| POST | `/api/v1/chat/compare` | sessão | — | migrada |
| GET | `/api/v1/chat/sessions` | sessão | — | migrada |
| GET | `/api/v1/chat/sessions/{id}` | sessão | header `X-Calmon-Chat-Tasks` | migrada |
| PATCH | `/api/v1/chat/sessions/{id}` | sessão | writes:chat | migrada sob flag |
| DELETE | `/api/v1/chat/sessions/{id}` | sessão | writes:chat | migrada sob flag |
| POST | `/api/v1/chat/sessions/{id}/fork` | sessão | writes:chat | migrada sob flag |
| POST | `/api/v1/chat/sessions/{id}/branch` | sessão | writes:chat | migrada sob flag |
| GET | `/api/v1/chat/search` | sessão | — | migrada (FTS5 + fallback LIKE) |
| GET | `/api/v1/chat/sessions/{id}/export` | sessão | — | migrada (Markdown) |
| POST | `/api/v1/chat` | sessão | loop | migrada sob loop |
| POST | `/api/v1/chat/stream` | sessão | loop | migrada sob loop (SSE) |
| GET | `/api/v1/chat/runs` | sessão | — | migrada |
| GET | `/api/v1/chat/runs/stats` | sessão | — | migrada |
| GET | `/api/v1/chat/runs/{run_id}` | sessão | — | migrada |
| POST | `/api/v1/chat/runs/{run_id}/sandbox` | sessão | runtime (`chat`): 503 sem escritor | migrada sob flag |
| POST | `/api/v1/chat/runs/{run_id}/resume` | sessão | runtime (`chat`; usa o loop quando presente) | migrada sob flag |
| GET | `/api/v1/chat/runs/{run_id}/artifacts/{artifact_id}/download` | sessão | — | migrada |
| GET | `/api/v1/tasks` | sessão | header `X-Calmon-Tasks-List` | migrada |
| DELETE | `/api/v1/tasks/{id}` | sessão | — | **adiada** (memória do Node é a fonte do `deleted`) |
| POST | `/api/v1/tasks/purge` | sessão | — | **adiada** (idem; `purged_count = max(mem, db)`) |

Limites declarados (`chat.rs:40-71`): o runtime é OpenAI-compatible, então
`provider=openai_compatible`, `execution_mode=CLOUD`, `sources`/`citations`/
`reasoning` saem vazios; geração de mídia e busca web do Gemini ficam no
Express; quarentena/pausa por agente depende da memória do Node. Estado do Node
chega por header: ausente → 503, inválido/acima do teto → 400, e o proxy
**omite** (nunca trunca) o estado grande.

### control-plane (41)

Arquivo `src-rust/crates/calmon-api/src/routes/control_plane.rs` (cabeçalho
`control_plane.rs:1-74`). Todas com sessão; `decide_approval` exige admin.
Todas as 41 estão registradas: `metrics/export` e `metrics/cost` aparecem como
“adiada” no cabeçalho, mas os handlers existem e estão no router
(`control_plane.rs:190-191`), com as limitações declaradas abaixo.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/control-plane/health` | sessão | — | migrada |
| GET | `/api/v1/control-plane/capabilities` | sessão | — | migrada |
| GET | `/api/v1/control-plane/commands` | sessão | — | migrada |
| GET | `/api/v1/control-plane/commands/help` | sessão | — | migrada |
| POST | `/api/v1/control-plane/commands/resolve` | sessão | — | migrada |
| POST | `/api/v1/control-plane/commands/execute` | sessão | — | migrada |
| POST | `/api/v1/control-plane/invoke` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/undo` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/undo/latest` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/undo/{id}` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/approvals` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/approvals/{id}/decide` | sessão + admin | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/live/session` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/live/sessions` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/live/session/{id}` | sessão | — | migrada (gateway Rust) |
| DELETE | `/api/v1/control-plane/live/session/{id}` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/live/session/{id}/interrupt` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/live/session/{id}/mute` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/live/session/{id}/mode` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/context/snapshot` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/context` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/context/redact` | sessão | — | migrada |
| GET | `/api/v1/control-plane/proactivity` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/proactivity/suggest` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/proactivity/snooze` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/proactivity/configure` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/proactivity/queue` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/proactivity/queue` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/proactivity/tick` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/memory/summaries` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/memory/summaries/{session_id}` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/memory/summarize` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/metrics/summary` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/metrics/trace` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/metrics/loops` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/metrics/export` | sessão | — | migrada com limite (buffer em memória; `persistenceEnabled:false`) |
| GET | `/api/v1/control-plane/metrics/cost` | sessão | — | migrada com limite (resumo zerado; telemetria no Node) |
| GET | `/api/v1/control-plane/autonomy` | sessão | — | migrada (gateway Rust) |
| POST | `/api/v1/control-plane/autonomy` | sessão | — | migrada (gateway Rust) |
| GET | `/api/v1/control-plane/mcp` | sessão | — | migrada |
| POST | `/api/v1/control-plane/mcp` | sessão | — | migrada (JSON-RPC sobre o gateway) |
| POST | `/api/v1/control-plane/assistant/stream` | sessão | loop | transitória (só com runtime) |

O estado do Express que vivia em memória (aprovações, ledger de undo,
auditoria, métricas, live, proatividade, contexto e memória de sessão) vive no
`ToolGateway`/domínios Rust; a persistência em SQLite desses dados fica para a
ligação sob lease no runtime (`control_plane.rs:49-57`). O único header do Node
aceito é `X-Calmon-Kill-Switch` (`0|1`).

### agents (32)

Arquivo `src-rust/crates/calmon-api/src/routes/agents.rs` (cabeçalho
`agents.rs:1-61`). 14 registradas, 18 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/agents/{role}/versions` | sessão | header `X-Calmon-Agent-Versions` | migrada |
| GET | `/api/v1/agent-routes` | sessão | header `X-Calmon-Agent-Routes` | migrada |
| GET | `/api/v1/agents/{role}/memories` | sessão | header `X-Calmon-Agent-Memories` | migrada |
| GET | `/api/v1/agents/{role}/references/{referencePath}` | sessão | — | migrada (SQLite read-only) |
| GET | `/api/v1/agents/{role}/references` | sessão | — | migrada (SQLite read-only) |
| GET | `/api/v1/agents/{role}/history` | sessão | — | migrada (SQLite read-only) |
| GET | `/api/v1/tools` | sessão | — | migrada (estática) |
| GET | `/api/v1/agents/{role}` | sessão | header `X-Calmon-Agents-List` | migrada |
| POST | `/api/v1/agents/{role}/memories` | sessão | writes:agents | migrada sob flag |
| DELETE | `/api/v1/agents/{role}/memories/{memoryId}` | sessão | writes:agents | migrada sob flag |
| PUT | `/api/v1/agent-routes/{role}` | sessão | writes:agents | migrada sob flag |
| DELETE | `/api/v1/agent-routes/{role}` | sessão | writes:agents | migrada sob flag |
| POST | `/api/v1/agents/apply-model-recommendations` | sessão | writes:agents | migrada sob flag |
| POST | `/api/v1/agents/{role}/stream` | sessão | writes:agents + loop | migrada sob flag |

**Adiadas (18):** `GET /agents`, `GET /agents/cores`,
`GET|PUT /agents/:role/core`, `POST /agents`, `PUT /agents/:role/config`,
`PUT /agents/:role/skills`, `DELETE /agents/:role`,
`POST /agents/:role/rollback`, `GET|PUT /agents/:role/package`,
`POST /agents/:role/package/restore`,
`PUT|DELETE /agents/:role/references/:referencePath`,
`GET /agents/:role/package/export`, `POST /agents/:role/package/import`,
`POST /agents/:role/playground`, `POST /agents/:role/task` — dependem de
provisão/semeadura, múltiplos namespaces, disco, ZIP binário ou IA.

### assistant (46)

Arquivo `src-rust/crates/calmon-api/src/routes/assistant.rs` (cabeçalho
`assistant.rs:1-68`). 27 registradas, 19 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/assistant/playbooks` | sessão | — | migrada |
| GET | `/api/v1/assistant/sessions` | sessão | — | migrada |
| GET | `/api/v1/assistant/sessions/{sessionId}` | sessão | — | migrada |
| DELETE | `/api/v1/assistant/sessions/{sessionId}` | sessão | writes:assistant | migrada sob flag |
| GET | `/api/v1/assistant/governance` | sessão | — | migrada |
| PUT | `/api/v1/assistant/governance` | sessão | writes:assistant | migrada sob flag |
| GET | `/api/v1/assistant/brain/memories` | sessão | — | migrada |
| DELETE | `/api/v1/assistant/brain/memories` | sessão | writes:assistant | migrada sob flag |
| GET | `/api/v1/assistant/brain/audit` | sessão | — | migrada |
| GET | `/api/v1/assistant/brain/backup` | sessão | — | migrada |
| GET | `/api/v1/assistant/offline/queue` | sessão | — | migrada |
| POST | `/api/v1/assistant/offline/queue` | sessão | writes:assistant | migrada sob flag |
| GET | `/api/v1/assistant/meta/support` | sessão | — | migrada |
| POST | `/api/v1/assistant/system/app-check` | sessão | — | migrada |
| POST | `/api/v1/assistant/system/volume-clamp` | sessão | — | migrada |
| GET | `/api/v1/assistant/system/lock-command` | sessão | — | migrada |
| POST | `/api/v1/assistant/mobile/action-card` | sessão | — | migrada |
| GET | `/api/v1/assistant/notifications` | sessão | — | migrada |
| GET | `/api/v1/assistant/automations` | sessão | — | migrada |
| GET | `/api/v1/assistant/automations/runs` | sessão | — | migrada |
| GET | `/api/v1/assistant/automations/outbox` | sessão | — | migrada |
| POST | `/api/v1/assistant/brain/restore` | sessão | writes:assistant | migrada sob flag |
| POST | `/api/v1/assistant/offline/sync` | sessão | writes:assistant | migrada sob flag |
| POST | `/api/v1/assistant/notifications/ack` | sessão | writes:assistant | migrada sob flag |
| POST | `/api/v1/assistant/notifications/ack-all` | sessão | writes:assistant | migrada sob flag |
| POST | `/api/v1/assistant/automations/outbox/{id}/ack` | sessão | writes:assistant | migrada sob flag |
| POST | `/api/v1/assistant/automations/decide` | sessão | writes:assistant | migrada sob flag |

**Adiadas (19):** `GET /assistant/metrics`,
`POST /assistant/command`, `POST /assistant/command/stream`,
`POST /assistant/excel-dashboard`,
`POST /assistant/connectors/home-assistant`,
`POST /assistant/connectors/youtube-search`,
`POST /assistant/system/winget-validate`,
`GET /assistant/system/diagnostics`,
`GET /assistant/system/winget-search`, `GET /assistant/briefing/live`,
`POST /assistant/security/pin`, `POST /assistant/security/pin/verify`,
`POST /assistant/mobile/pair/ticket`, `POST /assistant/mobile/pair/exchange`,
`GET /assistant/mobile/devices`, `POST /assistant/mobile/devices/revoke`,
`POST /assistant/mobile/upload-to-folder`,
`POST /assistant/automations/webhook/:id`,
`POST /assistant/automations/:id/run` — IA/SSE, xlsx binário, rede externa,
execução no SO, cofre/PIN, estado efêmero do Node, cross-domain ou executor de
automações.

### brain (51)

Arquivo `src-rust/crates/calmon-api/src/routes/brain.rs` (cabeçalho
`brain.rs:1-72`). 8 registradas, 43 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/brain/profiles` | sessão | — | migrada |
| GET | `/api/v1/brain/mcp/servers` | sessão | — | migrada |
| PATCH | `/api/v1/brain/identity` | sessão | writes:brain | migrada sob flag |
| POST | `/api/v1/brain/profiles` | sessão | writes:brain | migrada sob flag |
| DELETE | `/api/v1/brain/profiles/{id}` | sessão | writes:brain | migrada sob flag |
| POST | `/api/v1/brain/mcp/servers` | sessão (+admin no handler) | writes:brain | migrada sob flag |
| PATCH | `/api/v1/brain/mcp/servers/{id}/approval` | sessão (+admin no handler) | writes:brain | migrada sob flag |
| DELETE | `/api/v1/brain/mcp/servers/{id}` | sessão (+admin no handler) | writes:brain | migrada sob flag |

**Adiadas (43):** `GET /health`, `GET /info`, `GET /schema`,
`POST /profiles/:id/activate`, `POST /profiles/:id/ping`,
`GET|POST /workspaces`, `POST /workspaces/:slug/activate`,
`GET /memory/markdown`, `PUT /memory/markdown/:filename`,
`GET|POST /memory/entries`, `DELETE /memory/entries/:id`,
`POST /memory/search`, `GET /python/status`, `POST /python/reindex`,
`POST /python/extract-facts`, `GET /lanes`,
`POST /mcp/servers/:id/discover`, `POST /mcp/servers/:id/invoke`,
`POST /export`, `POST /import`, `GET /backups`, `POST /backup`,
`POST /bundle/preview`, `POST /bundle.zip`, `GET /infra/diagnostics`,
`POST /infra/postgres/migrate`, `GET /sandbox/sessions`, `POST /sandbox/exec`,
`GET /mcp/runtime`, `GET /scheduler/status`, `POST /scheduler/tick`,
`POST /scheduler/toggle`, `GET|POST /scheduler/jobs`,
`POST /scheduler/jobs/:id/run`, `DELETE /scheduler/jobs/:id`,
`GET|POST /channels/bindings`, `POST /channels/bindings/:id/test-reply`,
`DELETE /channels/bindings/:id`, `POST /channels/webhook/:provider` —
dependem do worker Python, do runtime MCP stdio/HTTP, do daemon do agendador,
do gateway de canais, do sandbox do SO, de ZIP/binário, do pacote
`calmon-pack` ou do estado insubstituível do Node (workspace/perfil ativos,
infraestrutura).

### knowledge (17)

Arquivo `src-rust/crates/calmon-api/src/routes/knowledge.rs` (cabeçalho
`knowledge.rs:1-30`). 13 registradas, 4 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/knowledge/documents` | sessão | — | migrada |
| POST | `/api/v1/knowledge/search` | sessão | — | migrada |
| GET | `/api/v1/brain/memories` | sessão | — | migrada |
| GET | `/api/v1/assistants/federation` | sessão | headers internos | migrada |
| POST | `/api/v1/knowledge/index-text` | sessão | writes:knowledge | migrada sob flag |
| POST | `/api/v1/knowledge/upload` | sessão | writes:knowledge | migrada sob flag |
| POST | `/api/v1/knowledge/index-folder` | sessão | writes:knowledge | migrada sob flag |
| DELETE | `/api/v1/knowledge/documents/{name}` | sessão | writes:knowledge | migrada sob flag |
| POST | `/api/v1/brain/memories` | sessão | writes:knowledge | migrada sob flag |
| POST | `/api/v1/brain/distill` | sessão | writes:knowledge | migrada sob flag |
| PUT | `/api/v1/brain/memories/{id}` | sessão | writes:knowledge | migrada sob flag |
| DELETE | `/api/v1/brain/memories/{id}` | sessão | writes:knowledge | migrada sob flag |
| PUT | `/api/v1/brain/settings` | sessão | writes:knowledge | migrada sob flag |

**Adiadas (4):** `PUT /assistants/peers/:id`, `POST /assistants/relay`,
`POST /assistants/share-asset`,
`POST /assistants/shared-assets/:id/accept` — mutam só memória do Node e
emitem WebSocket.

### maestro (11)

Arquivo `src-rust/crates/calmon-api/src/routes/maestro.rs` (cabeçalho
`maestro.rs:1-33`). 7 registradas, 4 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/maestro/playbooks` | sessão | — | migrada |
| POST | `/api/v1/maestro/excel-dashboard` | sessão | — | migrada |
| POST | `/api/v1/offline-brain/query` | sessão | — | migrada |
| GET | `/api/v1/offline-brain/queue` | sessão | — | migrada |
| POST | `/api/v1/offline-brain/cache` | sessão | writes:maestro | migrada sob flag |
| POST | `/api/v1/offline-brain/queue` | sessão | writes:maestro | migrada sob flag |
| POST | `/api/v1/offline-brain/sync` | sessão | writes:maestro | migrada sob flag |

**Adiadas (4):** `POST /maestro/route` (IA do Maestro + cache de escrita +
conectores), `GET /domains/economy/selic`, `GET /domains/science/search`,
`GET /domains/health/product/:barcode` (rede externa BCB/OpenAlex/Open Food
Facts).

### media (11)

Arquivo `src-rust/crates/calmon-api/src/routes/media.rs` (cabeçalho
`media.rs:1-30`). 2 leituras migradas; 9 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/spreadsheets` | sessão | headers `X-Calmon-Spreadsheet-Presets`/`-Items` | migrada |
| GET | `/api/v1/media/videos/{jobId}` | sessão | header `X-Calmon-Video-Job` (ou `-Overflow`) | migrada |

**Adiadas (9):** `POST /spreadsheets/generate`, `GET /spreadsheets/:id/download`,
`DELETE /spreadsheets/:id`, `GET /media/youtube/search`,
`GET /media/assets`, `POST /media/images`, `POST /media/videos`,
`GET /media/videos/:jobId/file`, `DELETE /media/assets/:id` — geração por IA,
buffers binários (xlsx/vídeo/base64), rede externa ou mutação do estado em
memória do Node.

### models (26)

Arquivo `src-rust/crates/calmon-api/src/routes/models.rs` (cabeçalho
`models.rs:1-65`). 6 registradas, 20 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/models/vault` | sessão | — | migrada (só metadados; não lê `encrypted_api_key`) |
| POST | `/api/v1/models/vault` | sessão | writes:models | migrada sob flag |
| DELETE | `/api/v1/models/vault/{keyId}` | sessão | writes:models | migrada sob flag |
| POST | `/api/v1/models/detect-provider` | sessão | — | migrada |
| GET | `/api/v1/models/huggingface/curated` | sessão | headers `X-Calmon-Hf-Connected`/`-Hardware-Profile` | migrada |
| GET | `/api/v1/models/agent-recommendations` | sessão | header `X-Calmon-Agent-Recommendations` | migrada |

**Adiadas (20):** `GET /models`, `GET|PUT /models/hardware`,
`PUT /models/providers`, `POST /models/recommendations/apply`,
`POST /models/arena`, `GET|POST /models/hybrid-config`,
`POST /models/hybrid-config/test`, `GET /models/huggingface/search`,
`POST /models/huggingface/install`, `GET /settings/provider-keys`,
`PUT /settings/provider-keys/:provider`,
`POST /settings/provider-keys/:provider/test`,
`POST /settings/provider-keys/health`,
`POST /settings/provider-keys/:provider/default`,
`DELETE /settings/provider-keys/:provider`,
`POST /models/vault/:keyId/default`, `POST /models/vault/:keyId/test`,
`POST /models/calmon-ia/provision` — cofre/criptografia selada no cookie,
estado mutável do Node, rede/SSE, worker Python ou IA.

As duas escritas do cofre exigem `KEYVAULT_MASTER_KEY`/`JWT_SECRET` com 16+
caracteres; sem isso respondem 503 (`models.rs:57-65`). A fiação do proxy
Express para essas duas rotas em `server.ts` estava pendente no momento do
cabeçalho.

### notebooks (11)

Arquivo `src-rust/crates/calmon-api/src/routes/notebooks.rs` (cabeçalho
`notebooks.rs:1-28`). Todas as 11 registradas; 7 escritas só com
`CALMON_RUST_WRITES=notebooks`.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/notebooks/folders` | sessão | — | migrada |
| GET | `/api/v1/notebooks/folders/{id}/sources` | sessão | — | migrada |
| GET | `/api/v1/notebooks/folders/{id}/deliverables` | sessão | — | migrada |
| POST | `/api/v1/notebooks/folders/{id}/query` | sessão | — | migrada (ranking híbrido puro) |
| POST | `/api/v1/notebooks/folders` | sessão | writes:notebooks | migrada sob flag |
| DELETE | `/api/v1/notebooks/folders/{id}` | sessão | writes:notebooks | migrada sob flag |
| POST | `/api/v1/notebooks/folders/{id}/sources` | sessão | writes:notebooks | migrada sob flag |
| POST | `/api/v1/notebooks/folders/{id}/sources/upload` | sessão | writes:notebooks | migrada sob flag |
| PATCH | `/api/v1/notebooks/folders/{id}/sources/{source_id}` | sessão | writes:notebooks | migrada sob flag |
| DELETE | `/api/v1/notebooks/folders/{id}/sources/{source_id}` | sessão | writes:notebooks | migrada sob flag |
| POST | `/api/v1/notebooks/folders/{id}/deliverables` | sessão | writes:notebooks | migrada sob flag |

As leituras usam o `username` da sessão validada (`calmonUser.username`), como
o `resolveUserId` do Express.

### packs (10)

Arquivo `src-rust/crates/calmon-api/src/routes/packs.rs` (cabeçalho
`packs.rs:1-35`). 4 registradas; papel do Pack Studio exigido; 6 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/admin/packs` | sessão + papel | — | migrada |
| POST | `/api/v1/admin/packs` | sessão + papel | writes:packs | migrada sob flag |
| PUT | `/api/v1/admin/packs/{pack_id}` | sessão + papel | writes:packs | migrada sob flag |
| DELETE | `/api/v1/admin/packs/{pack_id}` | sessão + papel | writes:packs | migrada sob flag |

**Adiadas (6):** `GET /packs`, `GET /packs/updates`, `GET /packs/registry`,
`POST /packs/:packId/install`, `DELETE /packs/:packId`,
`POST /admin/packs/updates/apply` — todas passam pelo provisionamento de
agentes/skills/trilhas no estado do Node (`hydrateInstalledPackResourcesForUser`)
e/ou pelo `packageVersionEngine`; a do registry também faz fetch externo.

### remote-control (13)

Arquivo `src-rust/crates/calmon-api/src/routes/remote_control.rs` (cabeçalho
`remote_control.rs:1-53`). Todas as rotas do domínio exigem
`requireAuth` + `requireRole('admin')` no Express, e no Axum o router inteiro
só existe com `CALMON_RUST_WRITES` contendo `remote-control`
(`remote_control.rs:86-91`). 10 registradas, 3 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/remote/status` | admin | writes:remote-control + ponte | migrada sob flag |
| POST | `/api/v1/remote/media` | admin | writes:remote-control (lease) | migrada sob flag |
| POST | `/api/v1/remote/input` | admin | writes:remote-control (lease) | migrada sob flag |
| POST | `/api/v1/remote/slides` | admin | writes:remote-control (lease) | migrada sob flag |
| GET | `/api/v1/remote/screen-peek` | admin | writes:remote-control (sem lease) | migrada sob flag |
| GET | `/api/v1/remote/clipboard` | admin | writes:remote-control + ponte | migrada sob flag |
| POST | `/api/v1/remote/clipboard` | admin | writes:remote-control (lease) + ponte | migrada sob flag |
| POST | `/api/v1/remote/notification` | admin | writes:remote-control + ponte | migrada sob flag |
| POST | `/api/v1/remote/upload` | admin | writes:remote-control (lease) + ponte | migrada sob flag |
| POST | `/api/v1/remote/wol` | admin | writes:remote-control (lease) | migrada sob flag |

**Adiadas (3):** `POST /remote/system-action` (aprovações em `serverState` +
auditoria + WS), `POST /remote/ring`, `POST /remote/battery` (WebSocket).

### security (12)

Arquivo `src-rust/crates/calmon-api/src/routes/security.rs` (cabeçalho
`security.rs:1-39`). 8 registradas, 4 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/security/cyber-shield-status` | sessão | headers internos | migrada |
| GET | `/api/v1/security/policy-templates` | sessão | — | migrada |
| POST | `/api/v1/security/red-team/{project_id}` | sessão | headers internos | migrada |
| GET | `/api/v1/security/permissions-matrix` | sessão | headers internos | migrada |
| GET | `/api/v1/security/sentinel` | sessão | headers internos | migrada |
| POST | `/api/v1/security/network-isolation` | sessão + admin | writes:security | migrada sob flag |
| PUT | `/api/v1/security/permissions-matrix/{agent_role}` | sessão + admin | writes:security | migrada sob flag |
| POST | `/api/v1/security/apply-policy` | sessão + admin/dev | writes:security | migrada sob flag |

**Adiadas (4):** `POST /security/scan-cves/:projectId` (disco/cwd do Node),
`POST /security/sentinel/scan`,
`POST /security/sentinel/incidents/:id/playbook` (estado do Node + WS),
`POST /security/sentinel/vault` (cofre/PIN com lockout).

### skills (8)

Arquivo `src-rust/crates/calmon-api/src/routes/skills.rs` (cabeçalho
`skills.rs:1-23`). Todas as 8 registradas; 6 escritas só com
`CALMON_RUST_WRITES=skills`.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/skills` | sessão | header `X-Calmon-Skills-List` | migrada |
| GET | `/api/v1/skills/ponytail` | sessão | header `X-Calmon-Ponytail-State` | migrada |
| POST | `/api/v1/skills/ponytail` | sessão | writes:skills | migrada sob flag |
| POST | `/api/v1/skills/create` | sessão | writes:skills | migrada sob flag |
| POST | `/api/v1/skills/import-ecc` | sessão | writes:skills | migrada sob flag |
| POST | `/api/v1/skills/{id}/toggle` | sessão | writes:skills | migrada sob flag |
| POST | `/api/v1/skills/{id}/assign-agents` | sessão | writes:skills | migrada sob flag |
| DELETE | `/api/v1/skills/{id}` | sessão | writes:skills | migrada sob flag |

### studios (26)

Arquivo `src-rust/crates/calmon-api/src/routes/studios.rs` (cabeçalho
`studios.rs:1-50`). 20 registradas, 6 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/coding/tools` | sessão | — | migrada |
| POST | `/api/v1/mcp/reload` | sessão | — | migrada |
| GET | `/api/v1/coding/sessions/{id}/messages` | sessão | — | migrada |
| GET | `/api/v1/mock-server/endpoints` | sessão | header `X-Calmon-Mock-Endpoints` | migrada |
| GET | `/api/v1/backend-studio/databases/{project_id}` | sessão | — | migrada |
| POST | `/api/v1/backend-studio/sql/inspect` | sessão | — | migrada |
| POST | `/api/v1/backend-studio/sql/query` | sessão | — | migrada |
| POST | `/api/v1/backend-studio/sql/audit` | sessão | — | migrada |
| GET | `/api/v1/quality-studio/tests/{project_id}` | sessão | — | migrada |
| POST | `/api/v1/quality-studio/run` | sessão | — | migrada |
| POST | `/api/v1/quality-studio/generate-playwright` | sessão | — | migrada |
| GET | `/api/v1/quality-studio/chaos-edge-cases` | sessão | — | migrada |
| POST | `/api/v1/design-studio/palette` | sessão | — | migrada |
| POST | `/api/v1/design-studio/audit-wcag` | sessão | — | migrada |
| GET | `/api/v1/design-studio/components/{component_type}` | sessão | — | migrada |
| POST | `/api/v1/coding/sessions/{id}/messages` | sessão | writes:studios | migrada sob flag |
| DELETE | `/api/v1/coding/sessions/{id}/messages` | sessão | writes:studios | migrada sob flag |
| POST | `/api/v1/coding/approvals/{id}/decide` | sessão | writes:studios | migrada sob flag |
| POST | `/api/v1/mock-server/endpoints` | sessão | writes:studios | migrada sob flag |
| DELETE | `/api/v1/mock-server/endpoints/{id}` | sessão | writes:studios | migrada sob flag |

**Adiadas (6):** `POST /coding/run/stream` (IA/SSE), `ALL /mock(/*)?`
(latência simulada de até 2 s maior que o timeout do proxy), `GET /apps`,
`POST /apps/scaffold`, `GET /apps/:id/download`, `DELETE /apps/:id`
(`appProjectStore` em memória com buffers ZIP).

### studio-extensions (28)

Arquivo `src-rust/crates/calmon-api/src/routes/studio_extensions.rs`
(cabeçalho `studio_extensions.rs:1-53`). 24 registradas, 4 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/chat/folders` | sessão | — | migrada |
| GET | `/api/v1/studio-projects` | sessão | — | migrada |
| GET | `/api/v1/studio-projects/{id}` | sessão | — | migrada |
| GET | `/api/v1/prompts` | sessão | — | migrada (503 se o seed inicial estiver pendente) |
| GET | `/api/v1/prompts/{id}/versions` | sessão | — | migrada |
| GET | `/api/v1/artifacts/{id}/versions` | sessão | — | migrada |
| GET | `/api/v1/usage/quotas` | sessão | — | migrada |
| GET | `/api/v1/usage/pgvector-schema` | sessão | — | migrada |
| GET | `/api/v1/studios/preferences` | sessão | — | migrada |
| POST | `/api/v1/chat/folders` | sessão | writes:studio-extensions | migrada sob flag |
| PATCH | `/api/v1/chat/folders/{id}` | sessão | writes:studio-extensions | migrada sob flag |
| DELETE | `/api/v1/chat/folders/{id}` | sessão | writes:studio-extensions | migrada sob flag |
| POST | `/api/v1/studio-projects` | sessão | writes:studio-extensions | migrada sob flag |
| PATCH | `/api/v1/studio-projects/{id}` | sessão | writes:studio-extensions | migrada sob flag |
| DELETE | `/api/v1/studio-projects/{id}` | sessão | writes:studio-extensions | migrada sob flag |
| DELETE | `/api/v1/studio-projects/{id}/documents/{doc_id}` | sessão | writes:studio-extensions | migrada sob flag |
| POST | `/api/v1/prompts` | sessão | writes:studio-extensions | migrada sob flag |
| PATCH | `/api/v1/prompts/{id}` | sessão | writes:studio-extensions | migrada sob flag |
| DELETE | `/api/v1/prompts/{id}` | sessão | writes:studio-extensions | migrada sob flag |
| POST | `/api/v1/prompts/{id}/use` | sessão | writes:studio-extensions | migrada sob flag |
| POST | `/api/v1/artifacts/{id}/versions` | sessão | writes:studio-extensions | migrada sob flag |
| PUT | `/api/v1/usage/quotas` | sessão | writes:studio-extensions | migrada sob flag |
| POST | `/api/v1/studios/preferences/visit` | sessão | writes:studio-extensions | migrada sob flag |
| POST | `/api/v1/studios/preferences/favorite` | sessão | writes:studio-extensions | migrada sob flag |

**Adiadas (4):** `POST /studio-projects/:id/documents` (IA/embeddings),
`POST /studio-projects/:id/documents/upload` (binário + IA),
`POST /artifacts/inline-edit` (IA), `POST /system/provider-diagnostics`
(probes de rede + cofre).

### sync (2)

Arquivo `src-rust/crates/calmon-api/src/routes/sync.rs` (cabeçalho
`sync.rs:1-27`).

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/sync/delta` | sessão | headers internos | migrada |

**Adiada (1):** `POST /api/v1/sync/delta` — muta só `serverState.chatSessions`
em memória e emite WS; migrar criaria segunda fonte da verdade.

### system (4)

Arquivo `src-rust/crates/calmon-api/src/routes/system.rs`.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/system/update-check` | pública | — | migrada |
| GET | `/api/v1/system/health` | pública | header opcional `X-Calmon-Kill-Switch` | migrada |
| GET | `/api/v1/system/sidecar` | sessão | header `X-Calmon-Sidecar-Status` | migrada |
| GET | `/api/v1/system/onboarding` | sessão | header `X-Calmon-Onboarding` (`1`/`0`) | migrada |

Header de estado ausente → 503, não-ASCII ou JSON inválido → 400, acima de
2048 bytes → 400 (`system.rs:108-126`).

### voice (22)

Arquivo `src-rust/crates/calmon-api/src/routes/voice.rs` (cabeçalho
`voice.rs:1-48`). 9 registradas, 13 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/voice/briefing` | sessão | headers internos | migrada |
| GET | `/api/v1/voice/local-models` | sessão | `PIPER_BIN_PATH` (presença) | migrada |
| POST | `/api/v1/voice/tts/sentences` | sessão | — | migrada |
| GET | `/api/v1/push/config` | sessão | headers internos | migrada |
| PUT | `/api/v1/push/config` | sessão | writes:voice | migrada sob flag |
| GET | `/api/v1/companion/state` | sessão | headers internos | migrada |
| GET | `/api/v1/companion/script` | sessão | headers internos | migrada |
| GET | `/api/v1/devices` | sessão | headers internos | migrada |
| DELETE | `/api/v1/devices/{id}` | sessão | writes:voice | migrada sob flag |

**Adiadas (13):** `POST /voice/converse`, `GET /voice/engines`,
`POST /voice/tts`, `POST /voice/transcribe`, `POST /push/test`,
`POST /companion/pair`, `POST /companion/heartbeat`,
`POST /companion/commands`, `POST /companion/commands/:id/decide`,
`POST /devices/pair/init`, `POST /devices/pair/confirm`,
`POST /android-app/preview`, `POST /android-app/package.zip` — IA/TTS/STT,
áudio binário, probes do worker Python, WebSocket, estado efêmero do Node ou
ZIP binário.

### workflows (10)

Arquivo `src-rust/crates/calmon-api/src/routes/workflows.rs` (cabeçalho
`workflows.rs:1-43`). Todas as 10 registradas; 5 só com
`CALMON_RUST_WRITES=workflows` (a mesa redonda, a fábrica de artefatos e o
cancelamento existem sempre). Nenhuma adiada.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/workflows` | sessão | headers internos + `?limit=` 1..60 | migrada |
| GET | `/api/v1/office/state` | sessão | headers internos | migrada |
| POST | `/api/v1/office/roundtable` | sessão | runtime de IA; lease `workflows` para o veredito | migrada |
| POST | `/api/v1/artifacts/generate` | sessão | runtime de IA | migrada |
| POST | `/api/v1/workflows/{id}/cancel` | sessão | registro de execuções do processo | migrada |
| POST | `/api/v1/workflows` | sessão | writes:workflows | migrada sob flag |
| POST | `/api/v1/workflows/generate` | sessão | writes:workflows | migrada sob flag |
| POST | `/api/v1/workflows/{id}/run` | sessão | writes:workflows + runtime de IA | migrada sob flag |
| PUT | `/api/v1/workflows/{id}` | sessão | writes:workflows | migrada sob flag |
| DELETE | `/api/v1/workflows/{id}` | sessão | writes:workflows | migrada sob flag |

O `run` executa os nós (`trigger`, `agent` no runtime OpenAI-compatible com
fallback textual, `condition`, memória no Segundo Cérebro), grava sob o lease
`saved_workflows` (com `last_run_at`/`last_run_status`), o namespace
`workflow_runs` (corte 60), o espelho `workflows` e `brain_memories` (corte
300) por `WorkflowsRepository::persist_run`, e emite os eventos WS de
progresso pela ponte. O `cancel` marca a execução ativa do processo
(`ActiveWorkflowRuns`) e o run encerra como `error` com o resumo
"cancelado após N/M etapas". Diferenças declaradas: provedor/modelo
injetados, estado do escritório em memória no Express e a tabela legada
`workflow_runs` sem escritor (igual ao Node).

### workspace (21)

Arquivo `src-rust/crates/calmon-api/src/routes/workspace.rs` (cabeçalho
`workspace.rs:1-58`). 21 registradas, 0 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/workspace/projects` | sessão | header `X-Calmon-Workspace-Projects` | migrada |
| GET | `/api/v1/workspace/projects/{id}/memory` | sessão | header `X-Calmon-Project-Memories` | migrada |
| GET | `/api/v1/workspace/projects/{id}/git-history` | sessão | header `X-Calmon-Ide-Checkpoints` | migrada |
| GET | `/api/v1/workspace/projects/{id}/preview` | sessão | header `X-Calmon-Workspace-Projects` | migrada |
| GET | `/api/v1/workspace/projects/{id}/file` | sessão | headers `X-Calmon-Ide-Files`/`-Workspace-Projects`/`-Vault-Locked` + disco | migrada |
| GET | `/api/v1/workspace/projects/{id}/export-zip` | sessão | SQLite (`ide_files` + projetos) | migrada |
| GET | `/api/v1/ide/workspace` | sessão | headers `X-Calmon-Ide-Files`/`-Ide-Checkpoints`/`-Vault-Locked` | migrada |
| GET | `/api/v1/architecture/analyze` | sessão | raiz = `cwd` | migrada |
| POST | `/api/v1/workspace/open-root` | sessão | — | migrada (resposta estática `web_mode`) |
| POST | `/api/v1/workspace/projects/{id}/open-folder` | sessão | header `X-Calmon-Workspace-Projects` | migrada (resposta estática `web_mode`) |
| POST | `/api/v1/workspace/projects/{id}/open-code` | sessão | — | migrada (resposta estática `web_mode`) |
| POST | `/api/v1/workspace/symbols` | sessão | worker Python; caminho confinado ao `cwd` | migrada |
| POST | `/api/v1/ide/propose` | sessão | IA opcional; incidente sob lease `workspace` | migrada |
| POST | `/api/v1/workspace/import` | sessão | writes:workspace | migrada sob flag |
| POST | `/api/v1/workspace/projects/{id}/memory` | sessão | writes:workspace | migrada sob flag |
| POST | `/api/v1/workspace/projects/{id}/files/write` | sessão | writes:workspace | migrada sob flag |
| POST | `/api/v1/workspace/projects/{id}/rollback` | sessão | writes:workspace | migrada sob flag |
| POST | `/api/v1/workspace/projects/{id}/dockerize` | sessão | writes:workspace | migrada sob flag |
| POST | `/api/v1/ide/apply` | sessão | writes:workspace | migrada sob flag |
| POST | `/api/v1/ide/checkpoints/{id}/restore` | sessão | writes:workspace | migrada sob flag |
| DELETE | `/api/v1/workspace/projects/{id}` | sessão | writes:workspace | migrada sob flag |

O contrato `contract:axum:workspace` (`scripts/contract/axum-workspace.mjs`)
enumera as 21 rotas em `ALL_ROUTES`: 21 migradas, 0 adiadas. Além do 401 sem
credencial em todas, compara Express sem proxy × Express com proxy × Axum
direto nas leituras e nas respostas estáticas de abertura (200) e no
`export-zip`, cujas entradas e conteúdo do ZIP são idênticos nos 3 backends
(os bytes diferem do JSZip do Node; o ZIP do Axum é montado pelo escritor
armazenado de `control_plane/zip.rs`). `open-root`, `open-folder` e
`open-code` respondem `web_mode` estático; a abertura real no SO
pertence ao 11 Runtime do SO. `POST /workspace/symbols` resolve o caminho com
`resolve_workspace_path`, que normaliza `.`/`..` como o `path.resolve` do Node
(o `std::path::absolute` preservava `..` e permitia escape); fora da raiz
responde 403.

### integrations (15)

Arquivo `src-rust/crates/calmon-api/src/routes/integrations.rs` (cabeçalho
`integrations.rs:1-44`). 6 registradas, 9 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/integrations` | sessão | headers internos | migrada |
| GET | `/api/v1/github/history` | sessão | header `X-Calmon-Github-Inspections` | migrada |
| PUT | `/api/v1/integrations/{id}` | sessão | writes:integrations | migrada sob flag |
| POST | `/api/v1/integrations/context-sets` | sessão | writes:integrations | migrada sob flag |
| PUT | `/api/v1/integrations/context-sets/{id}/agents` | sessão | writes:integrations | migrada sob flag |
| DELETE | `/api/v1/integrations/context-sets/{id}` | sessão | writes:integrations | migrada sob flag |

**Adiadas (9):** `POST /integrations/github/inspect`,
`POST /integrations/github/import-skill`, `POST /integrations/figma/sync`,
`POST /github/inspect`, `POST /github/incorporate`,
`GET /integrations/oauth/github/start`,
`GET /integrations/oauth/github/callback`,
`GET /integrations/oauth/google/start`,
`GET /integrations/oauth/google/callback` — rede externa, IA opcional,
mapa OAuth em memória ou mutações multi-namespace do estado do Node.

### intelligence (3)

Arquivo `src-rust/crates/calmon-api/src/routes/intelligence.rs` (cabeçalho
`intelligence.rs:1-36`). Todas migradas, com estado do Node via headers.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/intelligence/productivity-roi` | sessão + admin (no handler) | headers `X-Calmon-Tasks-List`, `X-Calmon-Telemetry-Records` | migrada |
| GET | `/api/v1/intelligence/tech-debt/{projectId}` | sessão | headers `X-Calmon-Workspace-Projects`, `X-Calmon-Ide-Files`, `X-Calmon-Process-Cwd` | migrada |
| GET | `/api/v1/intelligence/executive-report` | sessão | os mesmos + papel da sessão + `X-Calmon-Local-Offset-Minutes` | migrada |

### auth (24)

Arquivo `src-rust/crates/calmon-api/src/routes/auth.rs` (cabeçalho
`auth.rs:1-46`). 6 registradas, 18 adiadas.

| Método | Caminho | Auth | Flag/lease | Status |
|---|---|---|---|---|
| GET | `/api/v1/auth/mode` | pública | `CALMON_DEPLOYMENT_MODE` + origem loopback | migrada |
| GET | `/api/v1/auth/profiles` | pública | header `X-Calmon-Auth-Profiles` | migrada |
| GET | `/api/v1/auth/me` | lê a sessão (sem `requireAuth`) | — | migrada |
| GET | `/api/v1/auth/users` | sessão + admin (no handler) | header `X-Calmon-Auth-Users` | migrada |
| GET | `/api/v1/user/profile` | sessão | header `X-Calmon-User-Profile` | migrada |
| GET | `/api/v1/learning/progress` | sessão | header `X-Calmon-Learning-Progress` | migrada |

**Adiadas (18):** `POST /auth/password-login`, `POST /auth/login`,
`POST /auth/bootstrap/exchange`, `POST /auth/local`,
`POST /auth/register-personal`, `POST /auth/firebase-session`,
`POST /auth/logout`, `POST /auth/change-password`, `POST /auth/users`,
`PUT /auth/users/:username/password`,
`PATCH /auth/users/:username/status`, `POST /mobile/pair`,
`GET /auth/local-security`, `GET /auth/local-security/challenge`,
`POST /auth/local-security/setup`, `POST /auth/local-security/unlock`,
`POST /user/profile`, `POST /learning/progress` — nenhuma credencial foi
reimplementada (scrypt, token, cofre, Firebase); todas as escritas terminam em
`persistAllUsersAndProfiles`, que reescreve `auth_users` a partir da memória do
Node. `auth` não entra em `CALMON_RUST_WRITES`.

---

## 6. Estado do processo

### 6.1 `AppState`

Definido em `src-rust/crates/calmon-api/src/state.rs:44-129`. É clonado por
router (todos os campos são `Arc`/valores baratos).

| Campo | Tipo | Para que serve |
|---|---|---|
| `app_version` | `String` | Versão devolvida por `/system/update-check`; `CALMON_APP_VERSION` ou `3.9.0`. |
| `storage` | `Option<Arc<ReadOnlyDb>>` | Pool read-only do SQLite para auth e leituras. `None` → rotas de sessão respondem 503. |
| `skills_writer`, `notebooks_writer`, `workflows_writer`, `workspace_writer`, `knowledge_writer`, `packs_writer`, `maestro_writer`, `remote_control_writer`, `studios_writer`, `studio_extensions_writer`, `agents_writer`, `chat_writer`, `security_writer`, `voice_writer`, `assistant_writer`, `brain_writer`, `integrations_writer`, `models_writer` | cada um `Option<Arc<DomainWriter>>` | Escritor do domínio; existe só quando `CALMON_RUST_WRITES` contém o domínio. Sem ele, as rotas de escrita daquele domínio não são registradas (ou respondem 503, quando registradas sempre). |
| `ponytail` | `Arc<Mutex<PonytailState>>` | Estado em memória de `GET/POST /skills/ponytail` (o Node também não persiste no SQLite). |
| `frontdoor` | `Option<Arc<FrontdoorConfig>>` | Presente só com `CALMON_AXUM_FRONTDOOR=1` e upstream válido. |
| `event_bridge` | `Option<Arc<EventBridge>>` | Presente só com token interno e URL loopback; habilita as rotas cujo efeito é evento WS. |
| `rate_limiter` | `Arc<RateLimiter>` | Buckets de janela fixa por sessão das rotas migradas. |
| `host` | `Arc<dyn HostControl>` | Operações no SO do `remote-control` (Win32 nativo); testes injetam dublê. |
| `remote_clipboard` | `SharedClipboard` (`Arc<Mutex<ClipboardSnapshot>>`) | Cache de clipboard compartilhado por `status`/`clipboard` (antes variáveis de módulo do router Express). |
| `gateway` | `Arc<ToolGateway>` | Executor de capacidades do control plane; único caminho de execução, também usado pelo loop de ferramentas. |
| `domains` | `FirstDomainState` | Estado em memória dos domínios migrados (ver 6.2). |
| `assistant_loop` | `Option<Arc<AssistantRuntime>>` | Runtime de inferência; `None` mantém `POST /chat`, `/chat/stream`, `/agents/{role}/stream` e `/control-plane/assistant/stream` fora do roteador. |
| `chat_activity` | `Arc<Mutex<InMemoryChatActivityStore>>` | Estado de rate limit/cota do chat (o SQLite do Node vira store em memória até a persistência sob lease ser portada). |

Construtores: `AppState::new(version)` (defaults), `with_*` (writers, storage,
gateway, host, event bridge, assistant loop) e `from_env()` (flags e escritores)
(`state.rs:131-378`).

### 6.2 Estados de domínio em memória

`FirstDomainState` (`src-rust/crates/calmon-api/src/control_plane/domains/mod.rs:21-37`):

| Campo | Tipo | Origem no Node |
|---|---|---|
| `navigation` | `Arc<Mutex<NavigationState>>` | `controlPlaneState.navigation` |
| `system` | `Arc<Mutex<SystemState>>` | `serverState` (modo de performance, contadores, início do processo) |
| `context` | `Arc<ContextService>` | `contextService.snapshots` (recortes de tela redigidos) |
| `memory` | `Arc<Mutex<MemoryState>>` | `controlPlaneState.sessionMemory` + `memorySummarizer.cache` |
| `live` | `Arc<Mutex<LiveState>>` | `controlPlaneState.liveSessions` |
| `proactivity` | `Arc<Mutex<ProactivityState>>` | preferências e fila de sugestões proativas |

O `ToolGateway` guarda o restante do estado do control plane em memória:
aprovações (teto 500), ledger de undo (100), auditoria (2.000) e métricas
(2.000) (`control_plane/gateway.rs`). Nada disso é persistido no SQLite nesta
fase.

---

## 7. Variáveis de ambiente

Lidas pelo processo `calmon-api` (e crates do workspace). Defaults conferidos no
código.

| Nome | Default | Efeito |
|---|---|---|
| `CALMON_AXUM_PORT` | `4310` | Porta do bind loopback (`main.rs:13-16`). |
| `CALMON_SQLITE_PATH` | vazio | Caminho completo do SQLite; vence `SQLITE_DATA_DIR` (`calmon-storage/src/path.rs:8-18`). |
| `SQLITE_DATA_DIR` | vazio | Diretório de dados; o banco é `<dir>/brain.db`; `~` expande por `USERPROFILE`/`HOME`. |
| _(nenhuma)_ | `./.calmon-brain/brain.db` | Fallback relativo quando as duas acima estão vazias (`path.rs:6`). |
| `CALMON_RUST_WRITES` | vazio (desligado) | Lista CSV de domínios com escrita Rust: `skills,notebooks,workflows,workspace,knowledge,packs,maestro,remote-control,studios,studio-extensions,agents,chat,security,voice,assistant,brain,integrations,models`. Case-insensitive, deduplicada; desconhecidos são ignorados com `warn` (`writer.rs:41-92`). |
| `CALMON_WRITER_LEASE_TIMEOUT_MS` | `5000` | Timeout para adquirir o lease de escrita (`writer.rs:221-234`). |
| `CALMON_WRITER_LEASE_STALE_MS` | `10000` | Tempo sem heartbeat até um lease ser considerado abandonado (`writer.rs:204-216`). |
| `CALMON_RUST_ASSISTANT_LOOP` | desligado | `1`/`true`/`yes` liga o runtime de IA; exige base URL, chave e modelo (`assistant_loop.rs:244-258`). |
| `CALMON_ASSISTANT_BASE_URL` | — | Base URL do provedor OpenAI-compatible (ex.: `http://127.0.0.1:11434/v1`). |
| `CALMON_ASSISTANT_API_KEY` | — | Chave da API do provedor. |
| `CALMON_ASSISTANT_MODEL` | — | Modelo padrão das requisições. |
| `CALMON_ASSISTANT_MAX_STEPS` | `8` (`DEFAULT_MAX_STEPS`) | Rodadas máximas do loop de ferramentas (`assistant_loop.rs:263-267`). |
| `CALMON_AXUM_FRONTDOOR` | desligado | Só o valor exato `1` liga a topologia 4b (`frontdoor/mod.rs:118-121`). |
| `CALMON_EXPRESS_INTERNAL_URL` | — | Upstream do proxy (ex.: `http://127.0.0.1:3001`); precede a porta (`frontdoor/mod.rs:42-60`). |
| `CALMON_EXPRESS_INTERNAL_PORT` | — | Porta do upstream com host `127.0.0.1` quando não há URL. |
| `CALMON_FRONTDOOR_DEBUG_HEADERS` | desligado | `1` acrescenta o header `x-calmon-frontdoor` com `axum` ou `express`. |
| `CALMON_EVENT_BRIDGE_URL` | — | URL da ponte de eventos; se vazia, usa `CALMON_EXPRESS_INTERNAL_URL` (`event_bridge.rs:187-194`). |
| `CALMON_INTERNAL_EVENT_TOKEN` | — | Token interno obrigatório da ponte (≤256 bytes ASCII visível). Sem ele a ponte fica desligada. |
| `CALMON_EVENT_BRIDGE_TIMEOUT_MS` | `1500` | Timeout da entrega da ponte (máx. 10 s). |
| `CALMON_APP_VERSION` | `3.9.0` | Versão anunciada por `/system/update-check` (`state.rs:310-315`). |
| `CALMON_DEPLOYMENT_MODE` | `local` | `server` ou `local` em `/auth/mode`; valor inválido → `local` com `warn` (`routes/auth.rs:351-367`). |
| `calmon_ALLOWED_ORIGINS` | vazio | Allowlist de origens do guard CSRF e do CORS do frontdoor (nome minúsculo assim mesmo). |
| `NODE_ENV` | — | `production` remove as origens de loopback da allowlist CSRF. |
| `SANDBOX_DRIVER` | `local_confined` | `docker`/`docker_ephemeral` seleciona Docker efêmero; qualquer outro valor cai no local confinado (`sandbox.rs:112-135`). |
| `SANDBOX_DOCKER_IMAGE` | vazio | Imagem do container, validada por `resolve_safe_docker_image`. |
| `SANDBOX_DOCKER_FALLBACK_LOCAL` | desligado | `true` permite cair no local quando o Docker falha. |
| `REDIS_URL` | vazio | Não conecta Redis: só muda o campo informativo `queue_driver` de `/chat/runs/stats` para `redis_distributed` (`chat.rs:1213-1221`). |
| `CHAT_MAX_TOKENS_PER_RUN` | `160000` | Orçamento de tokens do turno do chat, com piso efetivo de 10.000 (`chat.rs:2386-2400`). |
| `CALMON_BRAIN_AUTO_DISTILL` | ligado | `0`/`false`/`no`/`off` desliga a destilação automática de memória do turno (`chat.rs:2119-2129`). |
| `KEYVAULT_MASTER_KEY` | — | Segredo mestre do cofre; sem ele, `JWT_SECRET`; sem nenhum com 16+ caracteres, as escritas do cofre dão 503. |
| `JWT_SECRET` | — | Fallback do segredo mestre do cofre. |
| `PIPER_BIN_PATH` | vazio | Só decide `piperConfigured` em `GET /voice/local-models`. |
| `DATABASE_URL`, `PGHOST`, `BRAIN_DB_ENGINE` | vazio | Prontidão do Postgres/pgvector reportada em `GET /usage/pgvector-schema`. |
| `COMPUTERNAME` / `HOSTNAME` | `unknown` | Hostname devolvido por `/remote/status` no Windows/Unix. |
| `OBJECT_STORAGE_PROVIDER`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_REGION`, `OBJECT_STORAGE_ACCESS_KEY_ID`, `OBJECT_STORAGE_SECRET_ACCESS_KEY` | vazio | **Não são lidas pelo Rust.** O adaptador S3/MinIO/GCS é do Node (`server/infra/storageAdapter.ts:500`); aqui só existe o object storage local confinado. |
| `CALMON_TEST_CRASH_IN_TX` | — | Gancho de teste (`1` aborta no meio da transação de escrita de skills). |
| `CALMON_WRITER_LEASE_CHILD_DIR`, `CALMON_RECOVERY_WRITER_DB` | — | Usados só por testes/exemplos do `calmon-storage`. |
| `CALMON_PYTHON_HOME`, `PYTHON_BIN` | — | Lidos pelo shell Tauri/Node (ADR-007), não pelo `calmon-api`. |

---

## 8. Funções e módulos centrais

### 8.1 Control plane

| Módulo | Peças principais | O que faz |
|---|---|---|
| `registry.rs` | `CapabilityRegistry::embedded`, `CapabilityDescriptor`, `ToolDeclaration`, `invert_tool_map` | Lê `control_plane_manifest.json` uma vez (`OnceLock`), preserva a ordem do manifesto, sanitiza nomes de ferramenta (`[^a-zA-Z0-9_]+` → `_`, corte 64, colisão com sufixo hex) e monta declarações neutras para o modelo. |
| `policy.rs` | `normalize_scopes`, `has_scope`, `evaluate_policy`, `PolicyInput`, `PolicyOptions`, `PolicyDecision` | Política determinística: kill switch por parâmetro, escopo ausente nega, leitura permite, escrita reversível permite, destrutiva/externa/sem undo exige aprovação, ator `read_only` nunca escreve. |
| `gateway.rs` | `ToolGateway`, `CapabilityContext`, `UndoRegistration`, `DecideApprovalResult` | Único caminho de execução: valida schema, valida aprovação, aplica política, consome aprovação atomicamente, executa handler, grava undo, auditoria e métrica; mantém kill switch, autonomia, aprovações, ledger e métricas em memória. |
| `executor.rs` | `GatewayExecutor` | Adapter `ToolExecutor`: nome da ferramenta → capability, parse do JSON de argumentos, chamada ao gateway; devolve ao modelo `{status, capabilityId, undoId?, approvalId?, error?, output?}`. |
| `approvals.rs` | `ApprovalStore`, `CreateApproval`, `DecisionAction` | Aprovação humana com TTL de 30 min, uso único, vínculo capacidade+hash+dono e decisão. |
| `undo.rs` | `UndoLedger`, `UndoOutcome` | Ledger em memória com teto 100, ação `Fn` executada no máximo uma vez por entrada (retry após falha). |
| `audit.rs` | `AuditLog`, `AuditSink`, `MemoryAuditSink` | Auditoria em memória com teto 2.000 e `id aud_<base36(ms)>_<4 hex>`. |
| `hash.rs` | `canonicalize`, `hash_tool_input`, `stringify_like_js` | Canonicalização com ordem de chaves do JS e SHA-256 hexadecimal da entrada. |
| `schema.rs` | `validate`, `format_issues`, `SchemaIssue` | Valida o subconjunto de JSON Schema do catálogo com as mensagens do zod v4. |

### 8.2 Runtime do assistente e contexto

| Módulo | Peças principais | O que faz |
|---|---|---|
| `assistant_loop.rs` | `AssistantRuntime`, `AssistantLoopOptions`, `AssistantInstructionInput`, `run_assistant_turn`, `build_system_instruction`, `normalize_history`, `tool_specs`, `AssistantEvent`, `AssistantTurnResult` | Monta a instrução de sistema, normaliza o histórico, converte o registro em `ToolSpec`, roda `run_tool_loop` com o `GatewayExecutor` e emite eventos (`tool_start`, `tool_output`, `approval_required`, `token`, `done`, `error`). O provedor é OpenAI-compatible injetado. |
| `turn_context.rs` | `resolve_turn_agent`, `build_turn_context`, `BuildTurnContextInput`, `BuiltTurnContext`, `TurnAgent`, `AgentCoreSummary`, `BrainMemory`, `ContextSet`, `WorkspaceProject`, `HistoryMessage`, `AGENT_CONTEXT_LIMITS` | Resolve o agente do turno e monta o pacote: skills ativas, memórias do agente/Segundo Cérebro, referências, contexto de projeto, histórico normalizado e orçamento de contexto com truncamento por seção. |
| `chat_guard.rs` | `validate_multimodal_attachments`, `check_chat_rate_and_quota`, `estimate_inference_telemetry`, `ChatActivityStore`, `InMemoryChatActivityStore` | Allowlist de MIME, 10 MB por anexo, 6 anexos; rate limit de 60 msg/min por usuário e cota diária/mensal via `user_quotas` + `usage_ledger`; estimativa de telemetria de tokens. |
| `orchestration.rs` | `plan_multi_agent_execution`, `detect_invoked_agents`, `resolve_master_agent`, `resolve_session_agent`, `select_secondary_agents`, `IterationBudget`, `detect_deliverable_kind`, `detect_natural_media_intent`, `resolve_assistant_intent`, `is_maestro_owned_intent` | Orquestração multiagente determinística do chat (sem estado global), com orçamento de passos/tokens e detecção de intenções. |
| `commands.rs` | `normalize_utterance`, `match_commands`, `resolve_latest_refs`, `command_help`, `list_commands`, `ArgsContext`, `LatestRefs` | Motor de comandos: normaliza a fala (NFD aproximado), casa contra 45 comandos, pontua confiança, desambigua e monta argumentos. |

### 8.3 Execução, artefatos e persistência de chat

| Módulo | Peças principais | O que faz |
|---|---|---|
| `durable_runs.rs` | `start_run`, `record_step`, `save_artifact`, `complete_run`, `fail_run`, `list_runs`, `get_run_detail`, `prepare_resume`, `finish_resume`, `finish_resume_without_continuation` | Motor de runs duráveis sobre `DurableRunsRepository`: checkpoints, replay, retomada em duas fases (plano gravado, inferência na rota, passos finais). |
| `artifact_engine.rs` | `generate_structured_artifact`, `StructuredArtifactPayload`, `ArtifactKind` | Gera `pptx`/`pdf`/`png` estruturados com uma chamada ao modelo (timeout 10 s) e prompts idênticos ao Node; falha/JSON inválido cai no template local. |
| `artifact_storage.rs` | `LocalConfinedStorage`, `StoredObjectReceipt`, `resolve_safe_storage_path`, `sanitize_segment`, `sha256_hex` | Grava/le artefatos em `{dataDir}/artifacts` com chave sanitizada e recibo (`driver`, `storageKey`, `sizeBytes`, `sha256`, `mimeType`). |
| `sandbox.rs` | `SandboxConfig`, `SandboxDriver`, `validate_sandbox_command`, `execute_command`, `ProcessRunner`, `StdProcessRunner`, `SandboxExecution` | Allowlist de binários, limite de 24 argumentos, bloqueio de path traversal/NUL/caminhos protegidos, execução local confinada ou Docker efêmero; devolve rascunho da sessão para a rota persistir sob lease. |
| `redaction.rs` | `redact_secrets`, `redact_deep` | Remove chaves prefixadas, `Bearer`, `api_key=`, `password:`, `authorization` de logs/erros/conteúdo. |
| `mcp.rs` | `handle_mcp_request` | JSON-RPC 2.0 mínimo (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`) sobre o gateway, com códigos -32600/-32601/-32602. |
| `observability.rs` | `summarize_metrics`, `read_trace`, `detect_loops`, `recommend_autonomy`, `autonomy_name` | Agrega métricas do gateway, lê a trilha, detecta loops e recomenda autonomia. |

### 8.4 Domínios de capacidade

`domains::register` (`domains/mod.rs:41-50`) registra seis namespaces inteiros no
gateway:

| Arquivo | Capacidades |
|---|---|
| `domains/navigation.rs` | `studio.navigation.list`, `open`, `focus`, `close`, `back`, `deep_link` |
| `domains/system.rs` | `studio.system.status`, `kill_switch`, `undo`, `set_mode` |
| `domains/context.rs` | `context.snapshot`, `context.describe`, `context.redact` |
| `domains/memory.rs` | `memory.*` (ler/gravar memórias de sessão e resumos) |
| `domains/live.rs` | Sessões de voz do Modo Live (abrir/retomar, interrupt, mute, modo) |
| `domains/proactivity.rs` | Preferências, fila e tick de sugestões proativas |

### 8.5 `calmon-storage`: repositórios

| Repositório (módulo) | Principais tabelas/namespaces | Uso |
|---|---|---|
| `agents::AgentsRepository` | `agents`, `agent_references`, `agent_conversation_history`, `agent_skills`; snapshots `agent_memories`, `agent_routes`, `agent_versions` | Catálogo de agentes, referências, histórico e memórias/rotas/versões. |
| `assistant::AssistantRepository` | `assistant_sessions`, `assistant_session_messages`, `assistant_governance_prefs`, `assistant_privacy_audit`, `assistant_intent_notifications`, `assistant_automations`, `assistant_automation_runs`, `assistant_automation_outbox`, `offline_semantic_cache`, `offline_sync_queue` | Sessões, governança, cérebro offline, fila offline, notificações e automações do assistente. |
| `brain::BrainRepository` | `brain_identity`, `brain_profiles`, `mcp_servers`, `mcp_tool_logs`, `audit_logs` | Identidade, perfis e registro MCP do Cérebro. |
| `chat::ChatRepository` | `chat_sessions`, `chat_messages`, `chat_messages_fts`, `app_tasks`, `usage_ledger` | Sessões/mensagens, busca FTS, tarefas e consumo do chat. |
| `durable_runs::DurableRunsRepository` | `agent_runs`, `agent_run_steps`, `run_artifacts`, `sandbox_sessions` | Runs duráveis, passos, artefatos e sessões de sandbox. |
| `integrations::IntegrationsRepository` | `app_state_snapshots` (`integration_connectors`, `context_sets`) | Conectores e context sets. |
| `knowledge::KnowledgeRepository` | `knowledge_documents`; `app_state_snapshots` (`knowledge_docs`, `brain_memories`, `security_flags`) | Documentos e busca semântica; memórias do Cérebro e flags. |
| `maestro::MaestroRepository` | `offline_semantic_cache`, `offline_sync_queue` | Cache semântica e fila offline do Maestro. |
| `models::ModelsRepository` | `provider_vault_keys` | Metadados do cofre de provedores (a chave cifrada não é lida na listagem). |
| `notebooks::NotebooksRepository` | `assistant_folders`, `assistant_folder_sources`, `assistant_folder_deliverables` | Pastas, fontes e entregas dos notebooks. |
| `packs::PacksRepository` | `custom_packs`, `installed_packs`, `audit_logs`, `app_state_snapshots` (`agents_list`) | Pacotes customizados/instalados e provisão de agentes. |
| `security::SecurityRepository` | `app_state_snapshots` (`permissions_matrix`, `sentinel_incidents`, `security_flags`), `audit_logs` | Matriz de permissões, incidentes da Sentinela e flags. |
| `skills::SkillsRepository` | `skills`, `agents`, `agent_skills`, `app_state_snapshots` | Catálogo de skills e vínculo com agentes. |
| `studios::StudiosRepository` | `coding_session_messages`, `mcp_servers`, `app_state_snapshots` (`mock_endpoints`, `approvals`) | Mensagens do coding studio, servidores MCP e endpoints mock. |
| `studio_extensions::StudioExtensionsRepository` | `chat_folders`, `chat_sessions`/`chat_messages`, `studio_projects`, `studio_project_documents`, `studio_project_chunks`, `prompt_templates`, `prompt_versions`, `artifact_versions`, `user_quotas`, `usage_ledger`, `studio_module_usage` | Pastas de chat, projetos/documentos/chunks, prompts/versões, artefatos, cotas e preferências de módulos. |
| `sync::SyncRepository` | `chat_sessions`, `chat_messages` | Delta de sincronização das sessões/mensagens. |
| `vault::VaultRepository` | `provider_vault_keys`, `audit_logs` | Escrita/remoção do cofre com auditoria. |
| `voice::VoiceRepository` | `paired_devices`, `app_state_snapshots` (`push_bridge_config`) | Dispositivos pareados e configuração de push. |
| `workflows::WorkflowsRepository` | `workflows`, `workflow_runs`, `app_state_snapshots` (`saved_workflows`, `workflow_runs`, `brain_memories`) | Fluxos salvos, espelho relacional e execuções (o `persist_run` grava o fim de `executeSavedWorkflow`: datas/status do fluxo, run, espelho e memórias). |
| `workspace::WorkspaceRepository` | `app_state_snapshots` (`workspace_projects`, `ide_files`, `ide_checkpoints`, `project_memories`) | Projetos, arquivos da IDE, checkpoints e memórias de projeto. |
| `writer_lease` | arquivos `writer.lock`, `writer.json`, `writer-audit.jsonl` | Coordenação de escrita (nenhuma conexão de banco). |
| `query`, `path`, `recovery`, `vault_crypto`, `write_support` | — | Validação de SQL read-only, resolução do caminho do banco, integridade/backup/quarentena, criptografia do cofre e helpers de escrita. |

### 8.6 `calmon-services`: runtime do provedor

`src-rust/crates/calmon-services/src/provider/`:

| Módulo | Peças principais | O que faz |
|---|---|---|
| `client.rs` | `OpenAiClient`, `OpenAiClientBuilder`, `ChatRequest`, `ChatMessage`, `ToolSpec`, `ChatStream` | Cliente OpenAI-compatible: `POST {base}/chat/completions` com `stream:true`; builder com modelo, timeout, idle timeout e headers; mensagens system/user/assistant/tool, imagens como `image_url` data URL; stream com `recv()` e `cancel()`. |
| `sse.rs` | `SseDecoder`, `SseFrame` | Decodifica SSE com frames partidos, CRLF, `data:` multi-linha, keep-alive, `[DONE]`, `event: error`. |
| `tool_loop.rs` | `run_tool_loop`, `ToolExecutor`, `ToolOutcome`, `ToolLoopOptions`, `ToolLoopError`, `CancelToken`, `ToolLoopResult` | Loop de ferramentas genérico: consome cada rodada, acumula texto e tool calls, executa pelo executor injetado, anexa mensagens `assistant`(tool_calls) e `tool`, limita `max_steps` (a última rodada vai sem `tools`). |
| `events.rs` | `StreamEvent`, `Completion`, `ToolCall`, `ToolCallDelta`, `Usage` | Eventos tipados do stream. |
| `error.rs` | `ProviderError` | Erros do provedor. |

`calmon-services` não lê variáveis de ambiente: a configuração entra pelo
`OpenAiClientBuilder`/`AssistantRuntime`.

---

## 8b. Lease e concorrência

Dois níveis, ambos do ADR-008:

1. **`calmon_storage::WriterCoordinator`** (`writer_lease.rs`) — o dono da
   escrita por diretório de dados. Não abre o banco: manipula três arquivos no
   diretório do `brain.db` (`writer.lock`, `writer.json`, `writer-audit.jsonl`).
   - exclusão mútua cross-process por lock de arquivo do SO (`File::try_lock`;
     `LockFileEx` no Windows, `flock` no Unix) — o SO libera o lock se o
     processo morrer, então não existe lease fantasma após crash;
   - `writer.json` guarda `schema`, `epoch` monotônico (nunca regride nem é
     reutilizado), `owner` (`mode`, `pid`, `started_at_ms`, `heartbeat_at_ms`),
     `released`, `next_mode` e `updated_at_ms`;
   - `writer-audit.jsonl` registra aquisição, release e handoff;
   - modos `WriterMode::Node` (escritor legado do Express) e `WriterMode::Rust`;
   - `acquire(mode)` toma o lock e publica o dono; `heartbeat()` mantém o lease
     vivo; `release()` libera; `handoff(next, checkpoint)` faz quiesce →
     checkpoint WAL do chamador → incremento de epoch → publicação →
     unlock;
   - `WriteGuard` (`check`/`run`) recusa operações quando o epoch da guarda não
     é mais o do lease (`StaleEpoch`) ou quando o lease foi quiescido.
   - `stale_after` default 10 s: lease sem heartbeat por mais que isso pode
     ser assumido.
2. **`calmon_api::writer::DomainWriter`** (`writer.rs`) — um escritor por
   domínio, todos compartilhando o mesmo `WriterCoordinator` (um epoch por
   processo/diretório). Cada operação executa, numa única tarefa bloqueante:
   adquire o lease (retry de 25 ms até `CALMON_WRITER_LEASE_TIMEOUT_MS`,
   default 5 s) → `guard.check()` → abre a conexão gravável do repositório →
   executa em `BEGIN IMMEDIATE` → fecha a conexão → `release()`. A conexão
   gravável nunca sobrevive ao lease.

O lease protege o domínio entre instâncias/sessões; a serialização efetiva das
escritas entre processos é do WAL + `busy_timeout` do SQLite (o lease não é
global do app). Mapeamento de erro para HTTP (`writer.rs:146-175`):

| `WriteError` | HTTP | Código |
|---|---|---|
| `Busy` | 503 | `writer_busy` |
| `StaleEpoch` | 409 | `stale_epoch` |
| `Lease(...)` | 503 | `writer_lease_error` |
| `Storage(DatabaseMissing)` | 503 | `service_unavailable` |
| `Storage(...)` | 500 | `internal_error` |

---

## 9. Persistência

| Recurso | Caminho/local | Quem lê | Quem escreve |
|---|---|---|---|
| SQLite compartilhado | `CALMON_SQLITE_PATH` ou `SQLITE_DATA_DIR/brain.db` (fallback `./.calmon-brain/brain.db`) | `calmon-api` (pool read-only de 4 conexões, `busy_timeout` 5 s), repositórios do `calmon-storage` | Express por padrão; `calmon-api` só sob lease e flag, em conexões curtas |
| WAL do SQLite | ao lado do banco | ambos | ambos (o Node configura o journal; o runtime Rust não altera) |
| Controle de escrita | `{dataDir}/writer.lock`, `writer.json`, `writer-audit.jsonl` | `WriterCoordinator` | `WriterCoordinator` |
| Artefatos de run | `{dataDir}/artifacts/` | `LocalConfinedStorage` | rota do chat sob lease |
| Workspaces de sandbox | `{dataDir}/sandbox_workspaces/` | executor de sandbox | executor de sandbox |

Regra de leitura: toda query passa por `validate_read_query` (uma única
instrução `SELECT`, sem palavras de escrita) e pela conexão
`read_only(true)` + `pragma query_only=true` (`calmon-storage/src/query.rs:29-60`,
`lib.rs:186-206`).

Por crate: `calmon-api` lê pelo `ReadOnlyDb` e escreve só via `DomainWriter`;
`calmon-storage` concentra todo o SQL (leitura e escrita); `calmon-services` e
`calmon-contracts` não acessam o SQLite.

---

## 10. Integrações

| Integração | Como funciona | O que falta |
|---|---|---|
| **Axum ↔ Express (proxy)** | Com frontdoor, requisições sem rota local caem em `frontdoor::proxy::fallback`; método, path+query, headers, corpo, status e streaming são preservados; `/ws` vira túnel TCP após o 101. O `dispatch` só refaz no Express respostas locais 503 de GET/HEAD/OPTIONS; 401/403/400/404 locais são autoritativos (`frontdoor/proxy.rs:61-102`). O proxy anexa `X-Forwarded-For` do socket e `X-Forwarded-Proto/Host` quando ausentes (`proxy.rs:291-337`). | Roteamento completo de tudo que ainda está no Express (§12). |
| **Axum ↔ Express (ponte de eventos)** | Rotas migradas cujo efeito é WS enviam `{type,payload,target?}` para `POST /internal/realtime/broadcast` do Express com `X-Calmon-Internal-Token`; token e URL loopback validados, corpo ≤16 KB, timeout curto (`event_bridge.rs:1-43`). | Eventos que dependem de estado efêmero do Node. |
| **Axum ↔ Express (estado por header)** | O proxy injeta o estado que o handler Express leria da memória em headers `X-Calmon-*` (ex.: `X-Calmon-Agents-List`, `X-Calmon-Workspace-Projects`, `X-Calmon-Tasks-List`, `X-Calmon-Auth-Users`, `X-Calmon-Kill-Switch`). Ausente → 503; inválido/acima do teto → 400; o proxy **omite** estado grande (nunca trunca). | Persistência própria desse estado no lado Rust. |
| **Axum ↔ Express (auth)** | Os dois lados validam a mesma sessão em `auth_sessions`/`auth_users` do SQLite; o Axum espelha `requireAuth`, CSRF/Origin e `must_change_password` (`auth.rs:1-16`). | Emissão de sessão/credenciais (§12). |
| **Axum → Python** | **Nada direto.** O worker de ML/modelos (ADR-007) é iniciado e usado pelo Node; o shell Tauri injeta `CALMON_PYTHON_HOME` no processo Node (`src-tauri/src/runtime/python.rs:1-9`). Rotas do Cérebro que dependem do worker Python seguem no Express. O sandbox do Rust executa binários do SO/Docker, não Python. | Chamadas ao worker Python de memória/reindexação/busca (43 rotas do `brain` adiadas). |
| **Axum → provedor de IA** | `reqwest` com rustls puro em Rust fala OpenAI-compatible (`POST {base}/chat/completions`, SSE); o `AssistantRuntime` lê `CALMON_ASSISTANT_BASE_URL/API_KEY/MODEL/MAX_STEPS`, o `GatewayExecutor` executa ferramentas no gateway e o `artifact_engine` usa o mesmo cliente. | Provedores Gemini/Ollama nativos, geração de mídia e grounding web do Node. |
| **Axum → SQLite** | Leitura pelo pool `sqlx` read-only; escrita por `rusqlite` (feature `writer`) em conexão curta sob lease. | Persistência dos estados em memória do control plane. |

---

## 11. Testes

| Tipo | Onde | Como rodar |
|---|---|---|
| Unitários Rust | módulos `#[cfg(test)]` dentro dos próprios arquivos de `src-rust/crates/*/src` | `cargo test --manifest-path src-rust/Cargo.toml` (atalho `npm run axum:test`) |
| Por crate | idem | `cargo test -p calmon-api`, `-p calmon-storage`, `-p calmon-services`, `-p calmon-contracts` |
| Integração do runtime de IA | `src-rust/crates/calmon-services/tests/openai_streaming.rs`, `tool_loop.rs` (provedor SSE falso em porta efêmera) | `cargo test -p calmon-services --test openai_streaming` |
| Golden files | `src-rust/crates/calmon-api/tests/golden/*.json` (política, schema, comandos, hash de entrada, declarações de ferramenta, nomes de ferramenta, turn context, domínios, chat guard), lidos com `include_str!` | junto do `cargo test -p calmon-api` |
| Equivalência Node × Rust | `src-rust/crates/calmon-storage/examples/` (`skills`, `notebooks`, `workflows`, `workspace`, `knowledge`, `packs`, `maestro`, `studios`, `studio-extensions`, `chat`, `security`, `models`, `voice`, `assistant`, `brain`, `integrations`), feature `test-writable`, rodando em cópias do banco | `cargo run -p calmon-storage --example chat-equivalence --features test-writable` |
| Lease (segundo escritor) | `src-rust/crates/calmon-storage/examples/writer-lease-hold.rs` | `cargo run -p calmon-storage --example writer-lease-hold` |
| Contratos HTTP Express × Axum | `scripts/contract/axum-*.mjs` e `scripts/contract/rust-writes-*.mjs` | `npm run contract:axum:chat`, `npm run contract:rust-writes:chat`, etc. (lista completa em `package.json`) |
| Shell desktop | `#[cfg(test)]` em `src-tauri/src/lib.rs` e módulos | `cargo test --manifest-path src-tauri/Cargo.toml` |

Nenhum teste do runtime de IA sai da máquina: o servidor SSE é falso e roda em
porta efêmera.

---

## 12. Pendências

### 12.1 Rotas ainda no Express

Das 465 rotas declaradas nos domínios, 183 estão adiadas (tabela do §5),
agrupadas pelo motivo:

| Motivo | Exemplos (domínio · rota) | Bloqueio |
|---|---|---|
| IA/SSE/inferência | `assistant · POST /assistant/command[/stream]`, `agents · POST /agents/:role/playground`, `voice · POST /voice/converse`, `studio-extensions · POST /artifacts/inline-edit`, `coding · POST /coding/run/stream` | Runtime de IA completo, streaming e seleção de provedor do Node. |
| Cofre/PIN/credenciais | `auth · POST /auth/*` (login, senha, usuários), `models · /settings/provider-keys*`, `security · POST /security/sentinel/vault` | Contrato de credenciais/cofre próprio; o PIN é verificado no Express com `node:crypto`. |
| Estado insubstituível do Node | `chat · DELETE /tasks/:id`, `sync · POST /sync/delta`, `assistant · /mobile/pair*`, `voice · /companion/*`, `brain · /scheduler/*`, `brain · /channels/*`, `packs · GET /packs*` | Memória do processo Express, WebSocket ou provisionamento de estado. |
| Worker Python | `brain · /memory/*`, `/python/*`, `voice · GET /voice/engines` | Worker de ML/modelos do ADR-007. |
| Binários/ZIP | `agents · package/export e package/import`, `brain · /backup`, `/bundle.zip`, `media · arquivos de vídeo/xlsx`, `voice · /android-app/package.zip` | Buffers binários e geração de arquivo. |
| Rede externa/OAuth | `integrations · /github/*`, `/figma/sync`, `/oauth/*`, `maestro · /domains/*`, `models · /huggingface/search` | Chamadas externas, OAuth em memória, SSRF guard. |
| Disco/`cwd` do processo Node | `security · POST /security/scan-cves/:projectId` | Leitura do disco do processo Express com o mesmo path guard. |
| WebSocket | `security · sentinel/scan e sentinel/playbook`, `remote-control · /remote/ring e /remote/battery`, `voice · /push/test`, `assistant · companion/*` | Servidor WS vive no Express; o Axum só tunela `/ws` no frontdoor. |

### 12.2 Limites conhecidos

- **Control plane em memória:** aprovações, undo, auditoria e métricas não são persistidos no SQLite; `GET /control-plane/metrics/export` devolve `persistenceEnabled:false` e `GET /control-plane/metrics/cost` devolve tudo zero (telemetria no Node) (`routes/control_plane.rs:1078-1130`).
- **Divergência de cabeçalho:** `control_plane.rs` marca `metrics/export` e `metrics/cost` como “adiada”, mas ambos estão registrados no router (`control_plane.rs:190-191`).
- **Chat:** o runtime Rust é OpenAI-compatible; Gemini/Ollama nativos, geração de mídia, busca web e quarentena/pausa por agente seguem no Express (`chat.rs:40-71`). `POST /chat` e `/chat/stream` dependem de `CALMON_RUST_ASSISTANT_LOOP`; `run_sandbox`/`resume` respondem 503 sem `CALMON_RUST_WRITES=chat`.
- **Cofre:** `POST/DELETE /models/vault` só existem com `CALMON_RUST_WRITES=models`, exigem segredo mestre e a fiação do proxy Express ainda estava pendente no cabeçalho (`models.rs:57-65`).
- **Auth:** nenhuma escrita de credencial foi migrada; `auth` não é domínio escritor.
- **Frontdoor:** o fallback automático do `dispatch` cobre só 503 em GET/HEAD/OPTIONS; 405 é tratado por `method_not_allowed_fallback`, e 401/403/400/404 nunca caem no Express (`frontdoor/proxy.rs:61-102`).
- **Bind:** o processo sempre escuta `127.0.0.1` (`main.rs:34`); “porta pública” do frontdoor é a porta lógica da API no desktop, não uma interface de rede aberta.
- **Ponte de eventos:** depende do Express ser dono dos clientes WS; sem `CALMON_INTERNAL_EVENT_TOKEN` as rotas de `remote-control` que emitem evento não são registradas.
- **Object storage:** só o adaptador local confinado existe no Rust; `OBJECT_STORAGE_*` (S3/MinIO/GCS) é do Node.
- **Python:** o worker de ML/modelos continua em Python por decisão do ADR-017 (exceção declarada), e o `calmon-api` não fala com ele diretamente.
- **Rota transitória:** `POST /control-plane/assistant/stream` existe só com o runtime ligado e é o único ponto do control plane fora do manifesto de 41 rotas.
- **Ganchos de teste:** `CALMON_TEST_CRASH_IN_TX` é lido pelo código de escrita de skills em runtime (só tem efeito no teste de crash); `CALMON_WRITER_LEASE_CHILD_DIR` e `CALMON_RECOVERY_WRITER_DB` são exclusivos de testes/exemplos do `calmon-storage`.
