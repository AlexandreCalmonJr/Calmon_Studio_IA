# Backend Node/Express — mapa completo do runtime

> Documento de referência do backend Node/Express do Calmon Studio IA.
> Fontes: `server.ts`, `server/**` e os documentos `ADR-017`, `PLANO_FASE4_AXUM` e
> `ARCHITECTURE.md`. **O código manda**: quando a documentação e o código divergem,
> vale o que está implementado.

---

## 1. Papel no sistema

O backend Node/Express (`server.ts` + `server/`) é o **backend de aplicação padrão**
do produto hoje:

- **Porta pública por padrão.** Sem flags, o Express escuta em `PORT` (3000) e
  serve a API `/api/v1/*`, o WebSocket `/ws`, os probes de borda e o frontend
  (Vite em middleware no dev; `dist/` em produção). O Axum só assume a porta
  pública quando `CALMON_AXUM_FRONTDOOR=1` **e** `CALMON_EXPRESS_INTERNAL_PORT`
  está definido (`server.ts:561-588`); nesse modo o Express vira backend interno
  no loopback.
- **Fonte da verdade do estado em memória.** `serverState`
  (`server/state/serverState.ts`) guarda catálogo de agentes/skills, sessões de
  chat, cofre de integrações, flags de segurança, mídia gerada, pareamento etc.
  O Axum não tem essa memória: quando precisa de estado do Node, ele é enviado
  por headers internos nos proxies de leitura (`X-Calmon-*`) ou por
  `POST /internal/realtime/broadcast`.
- **Dono dos clientes WebSocket.** `realtimeClients` vive no processo Express
  (`server/state/telemetryLogger.ts:8`), por isso o Axum envia eventos para o
  Node em vez de manter um segundo estado.
- **Runtime de IA/SSE, áudio, mídia, sandbox, MCP e execução no SO.** É o que
  ainda não foi migrado para o Axum (ver §10).
- **Executor de inferência multi-provedor**: Gemini (`GEMINI_API_KEY`), Ollama
  local e provedores externos BYOK (OpenAI-compatíveis/Anthropic) via
  `server/providers/hybridAiEngine.ts` e `providerEngine.ts`.

Como convive com os outros runtimes:

| Runtime | Relação com o Node |
| --- | --- |
| **Axum** (`src-rust/`) | Convive por domínio. Três modos: (a) leitura proxiada com `CALMON_USE_AXUM=1` (fallback transparente para o Express em erro/5xx/timeout); (b) escrita proxiada com `CALMON_RUST_WRITES=<domínios>` (sem fallback, para não violar o ADR-008); (c) frontdoor (`CALMON_AXUM_FRONTDOOR=1`), em que o Axum atende a porta pública e o Express fica interno. |
| **Python** (`services/python-worker` ou `server/python_sidecar`) | Sidecar opcional. O supervisor Node sobe o uvicorn em `127.0.0.1:8001` (ou reutiliza um já ativo), com reinício/backoff e token interno compartilhado. Sem Python, o Node continua e usa fallbacks (trigramas, Edge Neural etc.). |
| **Go Gateway** (`services/go-gateway`) | Fora do processo Node; usado na stack Docker. |
| **Frontend** | Servido pelo próprio Express (Vite middleware no dev, `dist/` em produção) e conectado por SSE (`/chat/stream`, `/assistant/command/stream`, `/agents/:role/stream`) e WS (`/ws`). |

---

## 2. Processos e pontos de entrada

### 2.1 Entrada

| Item | Como funciona |
| --- | --- |
| `server.ts` | Exporta `buildApiRouter()` e `startServer()`. Só inicia sozinho quando executado diretamente (`isDirectRun()`, `server.ts:3976-4008`); em `NODE_ENV=test` nunca inicia. |
| `npm run dev` / `npm start` | `tsx server.ts`. |
| `npm run build` | `tsc && vite build` (frontend + typecheck). |
| `npm run build:server:standalone` | Gera `dist-server/server.standalone.mjs`, recurso usado pelo sidecar Node no bundle Tauri enquanto existem rotas pendentes. |
| `npm run build:server:standalone` | Idem, empacotando dependências → `dist-server/server.standalone.mjs`. |
| `npm run sidecar:python` / `sidecar:worker` | Sobe o FastAPI/uvicorn manualmente em `127.0.0.1:8001`. |
| `npm run sidecar:install` / `sidecar:check` | Instala/checa dependências Python do worker. |
| `npm run axum:dev` | `cargo run -p calmon-api` (porta padrão 4310). |
| `desktop:dev` | Shell Tauri com Axum como porta pública e Express interno de compatibilidade. |
| Contratos | `contract:*` comparam Node × Axum × SQLite por domínio (ver `package.json`). |

### 2.2 Portas e binds

| Porta | Quem usa | Padrão | Como muda |
| --- | --- | --- | --- |
| HTTP pública | Express (padrão) ou Axum (frontdoor) | `3000` | `PORT`, CLI `--port`; no frontdoor a pública é a do Axum e o Express usa `CALMON_EXPRESS_INTERNAL_PORT`. |
| HTTP Axum | Proxy de leitura/escrita e frontdoor | `4310` | `CALMON_AXUM_PORT`. |
| HTTP Python | Sidecar FastAPI/uvicorn | `8001` | `PYTHON_SIDECAR_URL` / `PYTHON_WORKER_URL`. |
| UDP descoberta | Beacon de descoberta mobile | `41234` | Fixo (`DISCOVERY_UDP_PORT`, `server/mobile/remoteDiscovery.ts`). |
| Postgres / Redis / Ollama / Go | Serviços externos opcionais | 5432 / 6379 / 11434 / 8080 | `DATABASE_URL`, `REDIS_URL`, `OLLAMA_*`, `GO_GATEWAY_PORT`. |

Bind: `--host` > `HOST` > `0.0.0.0` se `calmon_ALLOW_LAN=1` > `127.0.0.1`
(`server.ts:3860-3863`). No frontdoor o bind é sempre `127.0.0.1`.

### 2.3 Flags de convivência com o Axum

| Flag | Padrão | Efeito |
| --- | --- | --- |
| `CALMON_USE_AXUM` | desligada | Registra proxies de **leitura** para as rotas já migradas. 4xx do Axum são contrato; só 5xx/erro/timeout caem no handler Express. |
| `CALMON_RUST_WRITES` | vazio | Lista CSV de domínios cujas **escritas** vão para o Axum. Domínios válidos: `skills, notebooks, workflows, workspace, knowledge, packs, maestro, remote-control, studios, studio-extensions, agents, chat, security, voice, assistant, brain, integrations` (`server.ts:112`). Entrada desconhecida é ignorada com log. Sem fallback. |
| `CALMON_AXUM_FRONTDOOR` | desligada no Express isolado; ligada pelo launcher padrão | Axum na porta pública; Express interno. Exige `CALMON_EXPRESS_INTERNAL_PORT` válido. Desliga `CALMON_USE_AXUM` e `CALMON_RUST_WRITES` no processo Express (`server.ts:575-588`). |
| `CALMON_EXPRESS_INTERNAL_PORT` | vazio | Porta interna do Express no frontdoor. |
| `CALMON_AXUM_WRITER_TIMEOUT_MS` | `15000` | Timeout das escritas proxiadas. |
| `CALMON_INTERNAL_EVENT_TOKEN` | vazio | Habilita `POST /internal/realtime/broadcast` e o proxy de `remote/notification`, `remote/upload`, `remote/clipboard` e `remote/status`. |
| `CALMON_RUST_ASSISTANT_LOOP` | desligada | Flag **do lado Rust** (ADR-017) que liga o runtime de IA do Axum (`/control-plane/assistant/stream`, `/chat/stream`, `/agents/:role/stream` equivalentes). O Node não a lê. |

### 2.4 Sequência de boot (`startServer`)

1. `import './server/loadEnv.ts'` carrega `.env` antes de qualquer módulo (fora de `NODE_ENV=test`).
2. Cria o Express, desliga `x-powered-by`, configura `trust proxy`.
3. Registra o validador de sessão dos clientes WS (`setRealtimeClientValidator`).
4. Hardening: `securityHeaders()` → `corsAllowlist()` → `jsonGzip()`.
5. Resolve o modo frontdoor e desliga proxies incompatíveis.
6. Middleware de shutdown gracioso (503 exceto `/livez`).
7. Registra `/livez`, `/readyz` e a ponte interna `/internal/realtime/broadcast`.
8. Se `CALMON_USE_AXUM=1`, registra todos os proxies de leitura.
9. Se houver domínios em `CALMON_RUST_WRITES`, registra os proxies de escrita (sem fallback) para cada domínio habilitado.
10. `app.use('/api/v1', buildApiRouter(...))`:
    - abre o `LocalSqliteBrainStore` (SQLite WAL), anexa métricas/resumos do Control Plane;
    - hidrata `serverState` do SQLite (`hydrateServerStateFromSqlite`);
    - semeia uma vez os namespaces que o Axum precisa e não tem como derivar da memória do Node (skills, notebooks, workflows, workspace, studios, agents, security, integrations);
    - semeia dispositivos pareados e sincroniza o snapshot de workspace;
    - monta os 24 routers.
11. Frontend: `dist/` (produção) ou Vite em middleware (dev).
12. Error handler global padronizado.
13. Cria o `http.Server`, o `WebSocketServer` (`noServer`) e o upgrade handler de `/ws`.
14. Escuta na porta resolvida (CLI > frontdoor > `PORT`).
15. Inicia beacon UDP de descoberta, scheduler de proatividade, scheduler de notificações do assistente e supervisor do sidecar Python (todos desligados em `NODE_ENV=test`).

### 2.5 Encerramento gracioso (`close()`)

1. `isShuttingDown = true` → `/readyz` responde 503 e novas requisições recebem 503.
2. Limpa timers (checkpoint de 5 min, retenção diária), para schedulers e beacon, fecha o WSS.
3. Espera conexões ativas por até 10 s; depois destrói os sockets restantes.
4. Checkpoint final e `close()` do SQLite.
5. Encerra o worker PowerShell persistente (`disposePersistentPsWorker`) e o sidecar Python (`sidecarSupervisor.stop()`). O processo sai após isso; há um hard stop de 12 s.

---

## 3. Diretórios e arquivos

| Caminho | Responsabilidade |
| --- | --- |
| `server.ts` | Composição do Express, proxies/frontdoor, WS, probes, estáticos/Vite, shutdown. |
| `server/loadEnv.ts` | Carrega `.env` antes de qualquer import estático. |
| **`server/state/`** | |
| `server/state/serverState.ts` | `serverState` completo (seed em memória), helpers de escopo por dono, log, hardware, detecção de agente, payloads do cofre/hardware/push/companion, hidratação do SQLite. |
| `server/state/types.ts` | Tipos do estado (`UserAccount`, `SessionRecord`, `AgentServerRecord`, `StoredChatSession`, …). |
| `server/state/authSessionManager.ts` | Contas, senhas (scrypt), sessões em memória + SQLite, cookies, CSRF/Origin, `requireAuth`, RBAC. |
| `server/state/statePersistence.ts` | Hidratação do estado do SQLite e persistência dos namespaces de `app_state_snapshots`. |
| `server/state/telemetryLogger.ts` | `realtimeClients`, broadcast/target WS, métricas por rota, criação de log. |
| `server/state/deploymentMode.ts` | Modo `local` × `server` (`CALMON_DEPLOYMENT_MODE`). |
| `server/state/providerVaultHelpers.ts` | Resolução de credencial de provedor por requisição (SQLite → cookie HttpOnly → env), dono e cookie do cofre. |
| `server/state/tokenQuotaManager.ts` | Cota diária de tokens por chave, rate-limit de chave e balanceamento entre chaves. |
| `server/state/hardwareDetector.ts` | Detecta CPU/RAM/GPU reais para o perfil de hardware. |
| **`server/brain/`** | |
| `sqliteBrainStore.ts` | Classe `LocalSqliteBrainStore` (driver `node:sqlite`, WAL, prepared statements em LRU, saúde, checkpoint, retenção, migração de usuários). |
| `brainStoreFacade.ts` | API pública do store delegando aos repositórios de domínio. |
| `sqliteBrainSchema.ts` | Abertura do banco, recuperação de corrupção, seeds de identidade/perfis. |
| `models.ts` | DDL/tipos do Cérebro: 47 tabelas (43 núcleo + 4 do workspace), 2 FTS5, índices, migrações versionadas. |
| `migrations/` | Sistema único de migrações (`registry.ts`, `runner.ts`, `inspect.ts`, `types.ts`). |
| `repos/` | Repositórios SQLite por domínio: auth, chat, vault, packs, agents, agent packages, runs duráveis, studio extensions, brain profiles, transferência, workspace/MCP, manutenção. |
| `workspaceMemoryStore.ts` | Workspace isolado por agente em disco (`state.db` WAL + FTS5 + vetores, `SOUL.md`, `MEMORY.md`, `USER.md`). |
| `sessionLaneQueue.ts` | Fila serial por sessão + escritor único do SQLite. |
| `pythonWorkerBridge.ts` | Ponte Node → Python por stdio JSON-RPC (fallback local). |
| `pythonWorkerHttpClient.ts` | Cliente HTTP do worker FastAPI (`/rag`, `/tts`, `/embeddings`, …) com token interno. |
| `python_worker.py` | Worker Python embutido (ping, chunk/vectorize, hybrid search, extract facts, analyze workspace). |
| `brainRouter.ts` | Router `/api/v1/brain/*` (perfis, memória, lanes, MCP, export/import, scheduler, canais). |
| `brainServer.ts` | Probes de saúde e geração do bundle dual-mode. |
| `offlineBrainEngine.ts` | Cérebro offline: cache semântica, fila de sync, governança/privacidade do assistente. |
| `projectSemanticRag.ts` | Extração de PDF/DOCX, chunking semântico, embeddings e ranking híbrido do RAG de projetos. |
| `architectureAnalyzer.ts` | Análise real de arquitetura do projeto (camadas, padrões, sugestões). |
| `hermesDaemon.ts` | Destilação assíncrona pós-conversa (fatos/preferências). |
| `pgvectorSchema.ts` | DDL PostgreSQL/pgvector e verificação de prontidão. |
| **`server/routes/`** | 22 routers + helpers (ver §4). `index.ts` reexporta os 16 principais. |
| **`server/agents/`** | Runtime dos agentes: contexto e orçamento (`agentRuntime`, `contextBudget`, `iterationBudget`), ferramentas (`agentToolLoop`, `agentToolPolicy`, `nativeToolCalling`), execução durável (`durableRunEngine`), pacotes/skills (`agentPackagePrompt`, `skillPackage`, `skillActivation`), contenção (`killSwitchGuard`), escopo por dono (`agentOwnerScope`). |
| **`server/control-plane/`** | Gateway de capacidades e governança: `toolGateway`, `capabilityRegistry` + `capabilities/`, `commandRegistry`, `assistantBridge`, `liveTransport`/`liveSessionManager`, `policyEngine`, `proactivity*`, `memorySummarizer`, `metricsStore`, `observability`, `undoLedger`, `contextService`, `mcpServer`, `state.ts`. |
| **`server/providers/`** | `hybridAiEngine.ts` (roteamento Gemini/Ollama/externo, fallback, tool calling), `providerEngine.ts` (cofre AES-256-GCM, cookie HttpOnly, anti-SSRF, ping, SSE OpenAI), `modelRouting`, `modelCapabilities`, `providerCapabilities`, `providerHttpHelpers`. |
| **`server/services/`** | Serviços do turno: `streamOrchestrator` (SSE completo), `chatCompletionService` (`/chat`, `/chat/compare`), `chatSessionPersistence` (dono, rate/quota, persistência do turno), `chatMediaService`, `chatArtifactService`, `modelsInventoryService`. |
| **`server/infra/`** | Adaptadores plugáveis: `databaseAdapter` (SQLite/Postgres pgvector), `storageAdapter` (disco confinado/S3/GCS/MinIO), `queueAdapter` (SQLite/Redis RESP2), `sandboxRunner` (local/docker), `mcpSupervisor` (JSON-RPC stdio/HTTP), `channelsAndScheduler` (cron 24/7 + canais), `infraRegistry`. |
| **`server/security/`** | Headers, CORS/allowlist, compressão gzip, limites de corpo, rate limit, métricas/limites do assistente, CSRF/upgrade WS (`serverHardening`), redaction, circuit breaker/retry (`resilience`), cotas de equipe, PIN do cofre, validação zod (`routeSchemas`, `validateRequest`), OpenAPI do Node. |
| **`server/studios/`** | Motores de artefatos (`artifactEngine`), lógica pura do chat (`chatStudioLogic`), planilhas, app builder, projeto Android, importador GitHub. |
| **`server/media/`** | Geração de imagem/vídeo (`mediaEngine`), resolução de música YouTube (`musicResolver`) e prévia Deezer (`musicPreview`). |
| **`server/voice/`** | Catálogo/formatação TTS, cascata de síntese, transcrição (Groq/OpenAI/Gemini/worker), PCM do Live, parciais e intenção de navegação. |
| **`server/maestro/`** | Maestro: roteamento de comandos, playbooks, dashboards Excel, LLM do assistente, sessões do HUD e executor de automações. |
| **`server/notebooks/`** | Motor de pastas de estudo: fontes (PDF/texto/planilha/link/áudio/código), busca híbrida, consultas com citações e entregáveis. |
| **`server/integrations/`** | Conectores GitHub/Figma e integrações de domínio (BCB, OpenAlex, PubMed, YouTube, Spotify, Home Assistant, Telegram, WhatsApp, e-mail etc.). |
| **`server/mobile/`** | Pareamento/tokens de companion, identidade restrita, store SQLite e beacon UDP de descoberta. |
| **`server/python_sidecar/`** | Supervisor do sidecar, resolução da URL, token compartilhado e app FastAPI mínimo (`main.py`). |
| **`server/system/`** | `itTechEngine.ts`: allowlist de apps, winget, volume, trava de ação sistêmica, PIN selado, DPAPI, diagnósticos do Windows. |
| `server/voice`, `server/media`, `server/studios` | Motores de domínio puros/reais descritos acima. |

---

## 4. Rotas

### 4.1 Legenda e contagem

**Camada de auth** (a que aparece nas tabelas):

| Valor | Significado |
| --- | --- |
| `pública` | Sem sessão (pode ter rate limit, assinatura ou restrição de loopback). |
| `requireAuth` | Sessão válida (`calmon_session` por cookie, `X-calmon-Session` ou Bearer) + guarda CSRF/Origin + conta ativa + senha inicial trocada (`server/state/authSessionManager.ts:484`). |
| `requireRole(admin)` | `requireAuth` + papel exigido (`server/security/serverHardening.ts:212`). |
| `requireAuthOrCompanion` | Sessão humana **ou** token de companion (menor privilégio, `server/routes/assistantRouter.ts:228`). |
| `pairExchangeLimit` | Rate limit dedicado da troca de bilhete de pareamento. |

**Coluna "Axum"**:

| Valor | Significado |
| --- | --- |
| `R` | Leitura proxiada ao Axum quando `CALMON_USE_AXUM=1` (fallback Express em 5xx/erro/timeout). |
| `W:<domínio>` | Escrita proxiada quando `CALMON_RUST_WRITES` contém o domínio (sem fallback). |
| `R (cond.)` | Proxy só com `CALMON_INTERNAL_EVENT_TOKEN` configurado. |
| `Axum*` | Tem equivalente no Axum (frontdoor/domínio já migrado), mas o Express não registra proxy para ela aqui. |
| `Node` | Sem equivalente Axum registrado neste processo; atende no Express (muitas são "adiadas" declaradas no `PLANO_FASE4_AXUM`). |

O inventário cobre os 24 routers montados e as rotas de borda (§4.2). Os totais
de declarações divergiram entre documentos e incluem padrões diferentes
(`router.all`/`router.use`); não use uma soma manual como métrica. A cobertura
executável é a dos scripts `contract:*` em `package.json`.

### 4.2 Borda (fora dos routers de domínio)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/livez` | pública | Node | Liveness: sempre 200 com uptime, nunca toca o banco (`server.ts:600`). |
| GET | `/readyz` | pública | Node | Readiness: 503 em shutdown ou banco degradado; `quick_check` em worker thread (`server.ts:603`). |
| POST | `/internal/realtime/broadcast` | loopback + `X-Calmon-Internal-Token` | Node | Ponte Axum → Express: `{type, payload, target?}`, corpo ≤ 16 KB, token obrigatório (`CALMON_INTERNAL_EVENT_TOKEN`), comparado em tempo constante (`server.ts:628-693`). |
| GET | `/ws` (upgrade) | sessão por cookie/header/Bearer + Origin allowlist | Node | WebSocket de eventos em tempo real (`server.ts:3789`). Não aceita token em query string. |
| — | Estáticos / SPA | pública | Node | `dist/` em produção (`STATIC_DIST_DIR` opcional) ou Vite middleware no dev (`server.ts:3646-3683`). |
| — | `/api/v1/*` não mapeado | `requireAuth` | — | 404 estruturado `{error, detail, status}` (`server.ts:517`). |
| — | Erros de body parser | — | — | `payloadErrorHandler` responde 413/400 em JSON (`server.ts:526`). |

### 4.3 Protocolo WebSocket `/ws`

Handshake: `verifyWebSocketUpgrade()` valida Origin contra a allowlist e exige
sessão válida; a sessão é anexada ao socket (`ws.calmonSession`). O servidor envia
`{"type":"connected","payload":{"status":"ready"}}` ao conectar.

Mensagens **recebidas** do cliente:

| Tipo | O que faz |
| --- | --- |
| `live.ping` | Mantém a sessão Live. |
| `live.start` | Abre/reusa sessão Live (`openLiveSession`). |
| `live.audio.begin` / `live.audio.chunk` / `live.audio.end` / `live.audio.cancel` | Turno de áudio PCM16 (transcrição final/parcial, barge-in). |
| `live.audio` | Áudio bruto do turno. |
| `live.text` | Turno de texto do assistente com streaming pelo mesmo pipeline do HUD. |
| `live.barge_in` | Interrompe a turno em andamento. |
| `live.mute` / `live.mode` | Muta/desmuta e troca o modo (`live`, `discreet`, `focus`). |
| `live.stop` | Encerra a sessão. |
| `remote_input` | Mouse/teclado no host; exige sessão de **admin**. |
| `terminal_exec` | Executa comando no host via sandbox allowlist; exige **admin**. |

Eventos **enviados** pelo servidor (via `broadcastRealtimeEvent` /
`sendRealtimeEventToTarget` / `DurableRunEngine`): `connected`, `server_log`,
`office_agent_event`, `brain_memory_updated`, `approval_requested`,
`assistant_message`, `assistant_notification`, `push_notification`,
`sentinel_incident`, `workflow_run_progress`, `roundtable_started`,
`roundtable_turn`, `roundtable_verdict`, `companion_update`,
`mobile_notification`, `mobile_battery_updated`, `ring_phone`,
`shared_asset_received`, `sync_delta_applied`, `voice_calibration_synced`,
`hermes_fact_distilled`, `ide_checkpoint_created`, `run:started`, `run:step`,
`run:artifact`, `run:completed`, `run:failed`.

### 4.4 `authRouter` → `/api/v1` (`server/routes/authRouter.ts`, 24 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/auth/mode` | pública | `R` | Modo de implantação + `local_login_available` (loopback). |
| GET | `/auth/me` | pública | `R` | 401 se não autenticado; devolve usuário, papel e permissões. |
| POST | `/auth/password-login` | pública | Node | Login usuário/senha (scrypt), rate limit `authLogin`. |
| POST | `/auth/login` | pública | Node | Login por token de admin (`calmon_ADMIN_TOKEN`); 503 se desabilitado. |
| POST | `/auth/bootstrap/exchange` | pública | Node | Troca token de bootstrap por sessão; token gerado só aceita loopback. |
| POST | `/auth/local` | pública (loopback) | Node | Auto-login local como admin; bloqueado se a segurança local estiver ativa. |
| GET | `/auth/profiles` | pública | `R` | Cards de perfil sem credenciais/PII. |
| POST | `/auth/register-personal` | pública | Node | Cria conta pessoal. |
| POST | `/auth/firebase-session` | pública | Node | Ponte de sessão Firebase. |
| POST | `/auth/logout` | pública | Node | Revoga a sessão atual. |
| POST | `/auth/change-password` | requireAuth | Node | Troca de senha (revoga sessões antigas). |
| GET | `/auth/users` | requireAuth | `R` | Lista usuários. |
| POST | `/auth/users` | requireAuth | Node | Cria usuário. |
| PUT | `/auth/users/:username/password` | requireAuth | Node | Redefine senha. |
| PATCH | `/auth/users/:username/status` | requireAuth | Node | Ativa/desativa conta. |
| POST | `/mobile/pair` | requireAuth | Node | Pareamento mobile. |
| GET | `/auth/local-security` | pública | Node | Estado da segurança local (PIN/biometria). |
| GET | `/auth/local-security/challenge` | pública | Node | Desafio de desbloqueio. |
| POST | `/auth/local-security/setup` | requireAuth | Node | Configura segurança local. |
| POST | `/auth/local-security/unlock` | pública | Node | Desbloqueio local. |
| GET | `/user/profile` | requireAuth | `R` | Perfil do usuário. |
| POST | `/user/profile` | requireAuth | Node | Atualiza perfil. |
| GET | `/learning/progress` | requireAuth | `R` | Progresso de aprendizagem. |
| POST | `/learning/progress` | requireAuth | Node | Salva progresso. |

### 4.5 `systemRouter` → `/api/v1` (`server/routes/systemRouter.ts`, 31 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/system/health` | pública | `R` | Saúde do gateway; kill switch repassado ao Axum por header. |
| GET | `/system/health/details` | requireAuth | Node | Detalhes de saúde. |
| GET | `/system/metrics` | requireAuth | Node | Métricas do processo. |
| GET | `/system/sidecar` | requireAuth | `R` | Estado do sidecar Python. |
| POST | `/system/sidecar/start` | requireRole(admin, developer) | Node | Inicia sidecar sob demanda. |
| POST | `/system/sidecar/stop` | requireRole(admin, developer) | Node | Para sidecar. |
| GET | `/system/resources` | requireAuth | Node | CPU/RAM/GPU reais. |
| GET | `/system/onboarding` | requireAuth | `R` | Estado do onboarding. |
| POST | `/system/onboarding/complete` | requireAuth | Node | Conclui onboarding e persiste `security_flags`. |
| GET | `/system/discovery` | requireAuth | Node | Dados do beacon de descoberta. |
| GET | `/system/inference-telemetry` | requireAuth | Node | Telemetria agregada de inferência. |
| POST | `/system/inference-feedback` | requireAuth | Node | Feedback por modelo/tarefa. |
| GET | `/system/server-logs` | requireAuth | Node | Logs em memória (máx. 250). |
| POST | `/system/server-logs/clear` | requireRole(admin) | Node | Limpa logs. |
| GET | `/system/server-logs/stream` | requireAuth | Node | Stream SSE de logs. |
| POST | `/system/backup` | requireRole(admin, developer) | Node | Backup do SQLite em `backups/`. |
| POST | `/system/kill-switch` | requireRole(admin) | Node | Liga/desliga o Kill Switch Global. |
| GET | `/system/webhooks` | requireAuth | Node | Config de webhooks. |
| POST | `/system/webhooks` | requireAuth | Node | Salva webhooks (`webhooks_config`). |
| POST | `/system/webhooks/test` | requireAuth | Node | Testa webhooks. |
| GET | `/system/hardware-profile` | requireAuth | Node | Perfil de hardware ativo. |
| POST | `/system/apply-hardware-optimizations` | requireAuth | Node | Aplica otimizações. |
| GET | `/hardware/performance-mode` | requireAuth | Node | Modo de performance. |
| POST | `/hardware/performance-mode` | requireAuth | Node | Altera modo (persiste `performance_mode`). |
| GET | `/approvals` | requireAuth | Node | Lista aprovações (memória + SQLite). |
| POST | `/approvals/:id/decide` | requireRole(admin) | Node | Decide aprovação (persiste `approvals`). |
| GET | `/audit/logs` | requireAuth | Node | Logs de auditoria (memória limitada + SQLite). |
| GET | `/system/diagnostics-bundle` | requireAuth | Node | Bundle de diagnóstico. |
| GET | `/system/check-release` | requireAuth | Node | Consulta releases no GitHub. |
| GET | `/system/update-check` | pública | `R` | Verificação de atualização. |
| POST | `/system/client-errors` | requireAuth | Node | Recebe erros do cliente com redaction. |

### 4.6 `chatRouter` → `/api/v1` (`server/routes/chatRouter.ts`, 21 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/chat/preflight` | requireAuth | Node | Provedores prontos (Gemini/Ollama/cofre externo). |
| POST | `/chat/compare` | requireAuth | Node | Inferência lado a lado de 2 modelos. |
| GET | `/chat/sessions` | requireAuth | `R` | Lista sessões do dono (filtros `folder_id`, `project_id`, `pinned`). |
| GET | `/chat/sessions/:id` | requireAuth | `R` | Sessão + mensagens + tasks (header `X-Calmon-Chat-Tasks`). |
| PATCH | `/chat/sessions/:id` | requireAuth | `W:chat` | Atualiza título/pin/pasta/projeto/settings. |
| DELETE | `/chat/sessions/:id` | requireAuth | `W:chat` | Remove sessão (e memória). |
| POST | `/chat/sessions/:id/fork` | requireAuth | `W:chat` | Fork até uma mensagem. |
| POST | `/chat/sessions/:id/branch` | requireAuth | `W:chat` | Troca o ramo ativo. |
| GET | `/chat/search` | requireAuth | `R` | Busca FTS5 (+ fallback LIKE). |
| GET | `/chat/sessions/:id/export` | requireAuth | `R` | Export Markdown da conversa. |
| POST | `/chat` | requireAuth | Node | Inferência síncrona + persistência do turno. |
| POST | `/chat/stream` | requireAuth | Node | Inferência SSE completa (`runChatStream`). |
| GET | `/chat/runs` | requireAuth | Node | Lista runs duráveis. |
| GET | `/chat/runs/stats` | requireAuth | Node | Estatísticas de runs/artefatos. |
| GET | `/chat/runs/:runId` | requireAuth | Node | Detalhe de run + passos + artefatos. |
| POST | `/chat/runs/:runId/sandbox` | requireAuth | Node | Executa comando no sandbox do run. |
| POST | `/chat/runs/:runId/resume` | requireAuth | Node | Retoma do checkpoint (com re-execução IA). |
| GET | `/chat/runs/:runId/artifacts/:artifactId/download` | requireAuth | Node | Download binário de artefato. |
| GET | `/tasks` | requireAuth | `R` | Lista `tasksList` (header `X-Calmon-Tasks-List`). |
| DELETE | `/tasks/:id` | requireAuth | Node | Remove task da memória + `app_tasks`. |
| POST | `/tasks/purge` | requireAuth | Node | Purga tasks antigas (memória + banco). |

**Migração do domínio (Lote O):** 5 leituras `R` e 4 escritas `W:chat` proxiadas;
12 adiadas por dependerem de IA/SSE, sandbox, binário, motor de runs ou memória do Node.

### 4.7 `studioExtensionsRouter` → `/api/v1` (`server/routes/studioExtensionsRouter.ts`, 28 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/chat/folders` | requireAuth | `R` | Pastas de conversas. |
| POST | `/chat/folders` | requireAuth | `W:studio-extensions` | Cria pasta. |
| PATCH | `/chat/folders/:id` | requireAuth | `W:studio-extensions` | Renomeia/edita pasta. |
| DELETE | `/chat/folders/:id` | requireAuth | `W:studio-extensions` | Remove pasta. |
| GET | `/studio-projects` | requireAuth | `R` | Projetos do Estúdio. |
| GET | `/studio-projects/:id` | requireAuth | `R` | Detalhe do projeto. |
| POST | `/studio-projects` | requireAuth | `W:studio-extensions` | Cria projeto. |
| PATCH | `/studio-projects/:id` | requireAuth | `W:studio-extensions` | Atualiza projeto. |
| DELETE | `/studio-projects/:id` | requireAuth | `W:studio-extensions` | Remove projeto. |
| POST | `/studio-projects/:id/documents` | requireAuth | Node | Adiciona documento (extração + RAG). |
| POST | `/studio-projects/:id/documents/upload` | requireAuth | Node | Upload de documento. |
| DELETE | `/studio-projects/:id/documents/:docId` | requireAuth | `W:studio-extensions` | Remove documento. |
| GET | `/prompts` | requireAuth | `R` | Biblioteca de prompts. |
| POST | `/prompts` | requireAuth | `W:studio-extensions` | Cria prompt. |
| PATCH | `/prompts/:id` | requireAuth | `W:studio-extensions` | Edita prompt. |
| DELETE | `/prompts/:id` | requireAuth | `W:studio-extensions` | Remove prompt. |
| GET | `/prompts/:id/versions` | requireAuth | `R` | Versões do prompt. |
| POST | `/prompts/:id/use` | requireAuth | `W:studio-extensions` | Registra uso. |
| GET | `/artifacts/:id/versions` | requireAuth | `R` | Versões de artefato. |
| POST | `/artifacts/:id/versions` | requireAuth | `W:studio-extensions` | Cria versão. |
| POST | `/artifacts/inline-edit` | requireAuth | Node | Edição inline com IA + diff. |
| POST | `/system/provider-diagnostics` | requireAuth | Node | Diagnóstico dos provedores. |
| GET | `/usage/quotas` | requireAuth | `R` | Cotas do usuário. |
| PUT | `/usage/quotas` | requireAuth | `W:studio-extensions` | Atualiza cotas. |
| GET | `/usage/pgvector-schema` | requireAuth | `R` | DDL/estado pgvector. |
| GET | `/studios/preferences` | requireAuth | `R` | Preferências dos estádios. |
| POST | `/studios/preferences/visit` | requireAuth | `W:studio-extensions` | Registra visita. |
| POST | `/studios/preferences/favorite` | requireAuth | `W:studio-extensions` | Favorita módulo. |

**Migração do domínio (Lote M):** 9 leituras `R` e 15 escritas `W`; 4 adiadas
(documentos com extração, upload, inline-edit com IA e diagnóstico de provedores).

### 4.8 `packsRouter` → `/api/v1` (`server/routes/packsRouter.ts`, 10 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/packs` | requireAuth | Node | Catálogo de módulos + instalados. |
| GET | `/packs/updates` | requireAuth | Node | Atualizações disponíveis. |
| GET | `/packs/registry` | requireAuth | Node | Consulta o registro remoto (`PACK_REGISTRY_URL`, cache `pack_registry_cache`). |
| POST | `/packs/:packId/install` | requireAuth | Node | Instala pacote (agentes/skills). |
| DELETE | `/packs/:packId` | requireAuth | Node | Desinstala pacote. |
| POST | `/admin/packs/updates/apply` | requireAuth + requirePackStudioRole | Node | Aplica atualização. |
| GET | `/admin/packs` | requireAuth + requirePackStudioRole | `R` | Lista pacotes do Estúdio de Pacotes. |
| POST | `/admin/packs` | requireAuth + requirePackStudioRole | `W:packs` | Cria pacote. |
| PUT | `/admin/packs/:packId` | requireAuth + requirePackStudioRole | `W:packs` | Atualiza pacote. |
| DELETE | `/admin/packs/:packId` | requireAuth + requirePackStudioRole | `W:packs` | Remove pacote. |

**Migração do domínio (Lote H):** 1 leitura `R` e 3 escritas `W`; 6 adiadas
(provisionamento/versionamento dependem da memória do Node).

### 4.9 `agentsRouter` → `/api/v1` (`server/routes/agentsRouter.ts`, 32 rotas)

Todas com `requireAuth`.

| Método | Caminho | Axum | Observação |
| --- | --- | --- | --- |
| GET | `/agents` | Node | Lista agentes (provisão/semeadura escrevem) — adiada. |
| GET | `/agents/cores` | Node | Núcleos (provisão/semeadura) — adiada; nunca proxiada por `:role`. |
| GET | `/agents/:role/core` | Node | Núcleo + readiness (semeia se ausente). |
| PUT | `/agents/:role/core` | Node | Atualiza núcleo (multi-namespace + disco). |
| POST | `/agents` | Node | Cria agente (3 namespaces). |
| GET | `/agents/:role` | `R` | Detalhe do agente. |
| PUT | `/agents/:role/config` | Node | Config (multi-namespace). |
| PUT | `/agents/:role/skills` | Node | Vincula skills. |
| DELETE | `/agents/:role` | Node | Remove agente. |
| GET | `/agents/:role/versions` | `R` | Histórico de versões. |
| POST | `/agents/:role/rollback` | Node | Rollback de versão. |
| GET | `/agent-routes` | `R` | Rotas de modelo por dono. |
| PUT | `/agent-routes/:role` | `W:agents` | Define rota (recebe `X-Calmon-Hybrid-Config`). |
| DELETE | `/agent-routes/:role` | `W:agents` | Remove rota. |
| GET | `/agents/:role/memories` | `R` | Memórias do agente (por dono). |
| POST | `/agents/:role/memories` | `W:agents` | Salva memória. |
| DELETE | `/agents/:role/memories/:memoryId` | `W:agents` | Remove memória. |
| GET | `/agents/:role/package` | Node | Pacote SOUL/MEMORY/SKILL + referências. |
| PUT | `/agents/:role/package` | Node | Grava pacote. |
| POST | `/agents/:role/package/restore` | Node | Restaura pacote. |
| GET | `/agents/:role/references` | `R` | Lista referências. |
| GET | `/agents/:role/references/:referencePath` | `R` | Lê referência. |
| PUT | `/agents/:role/references/:referencePath` | Node | Grava referência (disco + auditoria). |
| DELETE | `/agents/:role/references/:referencePath` | Node | Remove referência. |
| GET | `/agents/:role/package/export` | Node | Exporta ZIP. |
| POST | `/agents/:role/package/import` | Node | Importa ZIP. |
| POST | `/agents/:role/playground` | Node | Teste com IA. |
| POST | `/agents/:role/task` | Node | Tarefa com IA. |
| POST | `/agents/:role/stream` | Node¹ | SSE do agente. |
| POST | `/agents/apply-model-recommendations` | `W:agents` | Aplica recomendações de modelo. |
| GET | `/agents/:role/history` | `R` | Histórico da conversa (por dono). |
| GET | `/tools` | `R` | Manifesto de capacidades (estático). |

¹ O ADR-017 registra o equivalente em Axum sob `CALMON_RUST_ASSISTANT_LOOP` (lease `agents`).

**Migração do domínio (Lote N):** 8 leituras `R` e 5 escritas `W`; 19 adiadas.

### 4.10 `modelsRouter` → `/api/v1` (`server/routes/modelsRouter.ts`, 26 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/models` | requireAuth | Node | Inventário consolidado (Ollama + online + cofre). |
| GET | `/models/hardware` | requireAuth | Node | Perfis de hardware + recomendações. |
| POST | `/models/detect-provider` | requireAuth | `R` | Detecta provedor pelo modelo (puro). |
| PUT | `/models/hardware` | requireAuth | Node | Altera perfil de hardware ativo. |
| PUT | `/models/providers` | requireRole(admin) | Node | Atualiza conectividade dos provedores. |
| POST | `/models/recommendations/apply` | requireAuth | Node | Aplica recomendações. |
| POST | `/models/arena` | requireAuth | Node | Compara modelos. |
| GET | `/models/hybrid-config` | requireAuth | Node | Config híbrida. |
| POST | `/models/hybrid-config` | requireAuth | Node | Salva config híbrida. |
| POST | `/models/hybrid-config/test` | requireAuth | Node | Testa config. |
| GET | `/models/huggingface/curated` | requireAuth | `R` | Catálogo curado para o hardware. |
| GET | `/models/huggingface/search` | requireAuth | Node | Busca no Hugging Face. |
| POST | `/models/huggingface/install` | requireRole(admin) | Node | Instala modelo GGUF. |
| GET | `/models/agent-recommendations` | requireAuth | `R` | Recomendações por agente (usa probe Ollama). |
| GET | `/settings/provider-keys` | requireAuth | Node | Payload do cofre por provedor. |
| PUT | `/settings/provider-keys/:provider` | requireAuth | Node | Grava chave (AES-256-GCM + cookie HttpOnly). |
| POST | `/settings/provider-keys/:provider/test` | requireAuth | Node | Pinga o provedor. |
| POST | `/settings/provider-keys/health` | requireAuth | Node | Saúde de todos os provedores + Gemini. |
| POST | `/settings/provider-keys/:provider/default` | requireAuth | Node | Define chave padrão. |
| DELETE | `/settings/provider-keys/:provider` | requireAuth | Node | Remove chave. |
| GET | `/models/vault` | requireAuth | `R` | Lista metadados do cofre (SQLite). |
| POST | `/models/vault` | requireAuth | Node | Adiciona chave ao cofre. |
| DELETE | `/models/vault/:keyId` | requireAuth | Node | Remove chave. |
| POST | `/models/vault/:keyId/default` | requireAuth | Node | Define padrão. |
| POST | `/models/vault/:keyId/test` | requireAuth | Node | Testa chave. |
| POST | `/models/calmon-ia/provision` | requireRole(admin) | Node | Provisiona modelo local. |

**Migração do domínio (Lote Q):** 4 leituras `R`; 22 adiadas (cofre/criptografia,
rede externa, IA e estado do Node). O domínio `models` **não** está em `CALMON_RUST_WRITES`.

### 4.11 `workspaceRouter` → `/api/v1` (`server/routes/workspaceRouter.ts`, 21 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/workspace/projects` | requireAuth | `R` | Projetos do workspace. |
| DELETE | `/workspace/projects/:id` | requireAuth | `W:workspace` | Remove projeto e memórias. |
| POST | `/workspace/import` | requireAuth | Node | Importa projeto do disco. |
| GET | `/workspace/projects/:id/file` | requireAuth | Node | Lê arquivo do projeto. |
| POST | `/workspace/projects/:id/files/write` | requireAuth | `W:workspace` | Grava arquivo (vault lock repassado). |
| GET | `/workspace/projects/:id/memory` | requireAuth | `R` | Memórias do projeto. |
| POST | `/workspace/projects/:id/memory` | requireAuth | `W:workspace` | Adiciona memória. |
| GET | `/workspace/projects/:id/git-history` | requireAuth | `R` | Histórico de checkpoints. |
| POST | `/workspace/projects/:id/rollback` | requireAuth | `W:workspace` | Rollback de checkpoint. |
| GET | `/workspace/projects/:id/preview` | requireAuth | `R` | Prévia do projeto. |
| GET | `/workspace/projects/:id/export-zip` | requireAuth | Node | Exporta ZIP. |
| POST | `/workspace/projects/:id/dockerize` | requireAuth | `W:workspace` | Gera Dockerfile/compose. |
| POST | `/workspace/open-root` | requireAuth | `R` | Abre raiz no SO (POST sem efeito no Axum). |
| POST | `/workspace/projects/:id/open-folder` | requireAuth | `R` | Abre pasta no SO. |
| POST | `/workspace/projects/:id/open-code` | requireAuth | `R` | Abre no editor. |
| GET | `/architecture/analyze` | requireAuth | Node | Analisa arquitetura do projeto. |
| GET | `/ide/workspace` | requireAuth | `R` | Workspace da IDE (arquivos/checkpoints/vault). |
| POST | `/ide/propose` | requireAuth | Node | Propõe alteração com IA + diff. |
| POST | `/ide/apply` | requireAuth | Node | Aplica alteração e cria checkpoint. |
| POST | `/ide/checkpoints/:id/restore` | requireAuth | Node | Restaura checkpoint. |
| POST | `/workspace/symbols` | requireAuth | Node | Extrai símbolos de código. |

**Migração do domínio (Lote E):** 8 leituras `R` e 5 escritas `W`; 8 adiadas
(IA, WebSocket, binários e disco).

### 4.12 `intelligenceRouter` → `/api/v1` (`server/routes/intelligenceRouter.ts`, 3 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/intelligence/productivity-roi` | requireRole(admin) | `R` | ROI a partir de tarefas concluídas + telemetria real. |
| GET | `/intelligence/tech-debt/:projectId` | requireAuth | `R` | Dívida técnica lendo arquivos do projeto (fallback IDE). |
| GET | `/intelligence/executive-report` | requireAuth | `R` | Relatório executivo Markdown consolidado. |

**Migração do domínio (Lote X):** 3 de 3 leituras `R`.

### 4.13 `skillsRouter` → `/api/v1` (`server/routes/skillsRouter.ts`, 8 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/skills` | requireAuth | `R` | Lista skills (`X-Calmon-Skills-List`). |
| POST | `/skills/:id/toggle` | requireAuth | `W:skills` | Aprova/revoga skill. |
| POST | `/skills/:id/assign-agents` | requireAuth | `W:skills` | Vincula agentes. |
| GET | `/skills/ponytail` | requireAuth | `R` | Estado do Ponytail (`X-Calmon-Ponytail-State`). |
| POST | `/skills/ponytail` | requireAuth | `W:skills` | Atualiza Ponytail. |
| POST | `/skills/create` | requireAuth | `W:skills` | Cria skill. |
| POST | `/skills/import-ecc` | requireAuth | `W:skills` | Importa pacote ECC. |
| DELETE | `/skills/:id` | requireAuth | `W:skills` | Remove skill. |

**Migração do domínio (Lote A + G9):** 2 leituras `R` e 6 escritas `W`.

### 4.14 `knowledgeRouter` → `/api/v1` (`server/routes/knowledgeRouter.ts`, 17 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/knowledge/documents` | requireAuth | `R` | Lista documentos indexados. |
| POST | `/knowledge/index-text` | requireAuth | `W:knowledge` | Indexa texto. |
| POST | `/knowledge/upload` | requireAuth | `W:knowledge` | Upload/indexação de arquivo. |
| POST | `/knowledge/index-folder` | requireAuth | `W:knowledge` | Indexa pasta (path guard). |
| POST | `/knowledge/search` | requireAuth | `R` | Busca híbrida (somente leitura). |
| DELETE | `/knowledge/documents/:name` | requireAuth | `W:knowledge` | Remove documento. |
| GET | `/brain/memories` | requireAuth | `R` | Memórias do Segundo Cérebro. |
| POST | `/brain/memories` | requireAuth | `W:knowledge` | Cria memória (proxy reemite evento WS). |
| POST | `/brain/distill` | requireAuth | `W:knowledge` | Destila conversa em memória. |
| PUT | `/brain/memories/:id` | requireAuth | `W:knowledge` | Atualiza memória. |
| DELETE | `/brain/memories/:id` | requireAuth | `W:knowledge` | Remove memória. |
| PUT | `/brain/settings` | requireAuth | `W:knowledge` | Ajusta `brainAutoDistill` (flags de segurança por header). |
| GET | `/assistants/federation` | requireAuth | `R` | Estado da federação de assistentes. |
| PUT | `/assistants/peers/:id` | requireAuth | Node | Atualiza peer. |
| POST | `/assistants/relay` | requireAuth | Node | Envia mensagem de relay. |
| POST | `/assistants/share-asset` | requireAuth | Node | Compartilha ativo. |
| POST | `/assistants/shared-assets/:id/accept` | requireAuth | Node | Aceita ativo compartilhado. |

**Migração do domínio (Lote G):** 4 leituras `R` e 9 escritas `W`; 4 adiadas
(estado em memória dos assistentes).

### 4.15 `integrationsRouter` → `/api/v1` (`server/routes/integrationsRouter.ts`, 15 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/integrations` | requireAuth | `R` | Conectores + `X-Calmon-Hf-Connected`. |
| PUT | `/integrations/:id` | requireAuth | `W:integrations` | Atualiza conector (segredo espelhado na memória). |
| POST | `/integrations/github/inspect` | requireAuth | Node | Inspeciona repositório. |
| POST | `/integrations/github/import-skill` | requireAuth | Node | Importa skill do GitHub. |
| POST | `/integrations/figma/sync` | requireAuth | Node | Sincroniza tokens do Figma. |
| POST | `/integrations/context-sets` | requireAuth | `W:integrations` | Cria context set. |
| PUT | `/integrations/context-sets/:id/agents` | requireAuth | `W:integrations` | Define agentes do context set. |
| DELETE | `/integrations/context-sets/:id` | requireAuth | `W:integrations` | Remove context set. |
| GET | `/github/history` | requireAuth | `R` | Histórico de inspeções GitHub. |
| POST | `/github/inspect` | requireAuth | Node | Inspeção detalhada (cache em memória). |
| POST | `/github/incorporate` | requireAuth | Node | Incorpora repo (agentes/skills/conhecimento). |
| GET | `/integrations/oauth/github/start` | requireAuth | Node | Inicia OAuth GitHub. |
| GET | `/integrations/oauth/github/callback` | pública | Node | Callback OAuth GitHub. |
| GET | `/integrations/oauth/google/start` | requireAuth | Node | Inicia OAuth Google. |
| GET | `/integrations/oauth/google/callback` | pública | Node | Callback OAuth Google. |

**Migração do domínio (Lote U):** 2 leituras `R` e 4 escritas `W`; 9 adiadas
(rede externa, IA, OAuth e multi-namespace).

### 4.16 `workflowsRouter` → `/api/v1` (`server/routes/workflowsRouter.ts`, 9 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/office/state` | requireAuth | `R` | Estado do Escritório (agentes por zona, roundtable ativa/recentes). |
| POST | `/office/roundtable` | requireAuth | Node | Mesa-redonda multi-agente (IA). |
| GET | `/workflows` | requireAuth | `R` | Lista fluxos salvos + runs. |
| POST | `/workflows/generate` | requireAuth | `W:workflows` | Gera grafo a partir de prompt. |
| POST | `/workflows` | requireAuth | `W:workflows` | Cria fluxo. |
| PUT | `/workflows/:id` | requireAuth | `W:workflows` | Atualiza fluxo. |
| DELETE | `/workflows/:id` | requireAuth | `W:workflows` | Remove fluxo. |
| POST | `/workflows/:id/run` | requireAuth | Node | Executa fluxo (IA/streaming). |
| POST | `/artifacts/generate` | requireAuth | Node | Gera artefato estruturado. |

**Migração do domínio (Lote D + F):** 2 leituras `R` e 4 escritas `W`; 3 adiadas
(`workflows/:id/run`, `office/roundtable`, `artifacts/generate`).

### 4.17 `securityRouter` → `/api/v1` (`server/routes/securityRouter.ts`, 12 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/security/cyber-shield-status` | requireAuth | `R` | Status do escudo (isolamento, kill switch, aprovações pendentes). |
| POST | `/security/network-isolation` | requireRole(admin) | `W:security` | Alterna isolamento de rede (persiste `security_flags`). |
| GET | `/security/policy-templates` | requireAuth | `R` | Templates de política. |
| POST | `/security/scan-cves/:projectId` | requireAuth | Node | Escaneia CVEs do projeto. |
| POST | `/security/red-team/:projectId` | requireAuth | `R` | Red-team (POST puro, proxiado como leitura). |
| POST | `/security/apply-policy` | requireRole(admin, developer) | `W:security` | Aplica política de segurança. |
| GET | `/security/permissions-matrix` | requireAuth | `R` | Matriz de permissões. |
| PUT | `/security/permissions-matrix/:agentRole` | requireRole(admin) | `W:security` | Atualiza linha da matriz. |
| GET | `/security/sentinel` | requireAuth | `R` | Estado do Sentinela + incidentes. |
| POST | `/security/sentinel/scan` | requireAuth | Node | Escaneia conteúdo (threat scan). |
| POST | `/security/sentinel/incidents/:id/playbook` | requireAuth | Node | Aplica playbook ao incidente. |
| POST | `/security/sentinel/vault` | requireRole(admin) + rate limit | Node | Desbloqueia o cofre com PIN (lockout de 5 falhas/15 min). |

**Migração do domínio (Lote P):** 5 leituras `R` e 3 escritas `W`; 4 adiadas
(CVEs, scan do Sentinela, playbook e cofre/PIN).

### 4.18 `voiceCompanionRouter` → `/api/v1` (`server/routes/voiceCompanionRouter.ts`, 22 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/voice/briefing` | requireAuth | `R` | Briefing falado do dia. |
| POST | `/voice/converse` | requireAuth | Node | Conversa por voz (STT → intenção → resposta). |
| GET | `/voice/engines` | requireAuth | Node | Catálogo/estado dos motores de voz. |
| GET | `/voice/local-models` | requireAuth | `R` | Modelos locais de voz. |
| POST | `/voice/tts/sentences` | requireAuth | `R` | Divide texto em sentenças (puro). |
| POST | `/voice/tts` | requireAuth | Node | Sintetiza áudio (cascata de motores). |
| POST | `/voice/transcribe` | requireAuth + rate limit | Node | Transcreve áudio (Groq/OpenAI/Gemini/worker). |
| GET | `/push/config` | requireAuth | `R` | Configuração de push. |
| PUT | `/push/config` | requireAuth | `W:voice` | Salva config (persiste `push_bridge_config`). |
| POST | `/push/test` | requireAuth | Node | Envia push de teste. |
| GET | `/companion/state` | requireAuth | `R` | Estado do companion (código, QR, devices). |
| POST | `/companion/pair` | requireAuth | Node | Pareia companion. |
| POST | `/companion/heartbeat` | pública | Node | Heartbeat de dispositivo companion. |
| POST | `/companion/commands` | requireAuth | Node | Enfileira comando remoto. |
| POST | `/companion/commands/:id/decide` | requireAuth | Node | Aprova/recusa comando. |
| GET | `/companion/script` | requireAuth | `R` | Script do bridge companion. |
| GET | `/devices` | requireAuth | `R` | Dispositivos pareados (só com sessão de pareamento válida no Axum). |
| POST | `/devices/pair/init` | requireAuth | Node | Inicia pareamento. |
| POST | `/devices/pair/confirm` | requireAuth | Node | Confirma pareamento. |
| DELETE | `/devices/:id` | requireAuth | `W:voice` | Revoga dispositivo. |
| POST | `/android-app/preview` | requireAuth | Node | Prévia do app Android. |
| POST | `/android-app/package.zip` | requireAuth | Node | Gera ZIP do projeto Android. |

**Migração do domínio (Lote R):** 7 leituras `R` e 2 escritas `W`; 13 adiadas
(IA/TTS/STT, áudio, WS, estado efêmero e ZIP).

### 4.19 `studiosRouter` → `/api/v1` (`server/routes/studiosRouter.ts`, 25 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/coding/tools` | requireAuth | `R` | Ferramentas de código disponíveis. |
| POST | `/mcp/reload` | requireAuth | `R` | Recarrega servidores MCP (POST sem efeito no Axum). |
| GET | `/coding/sessions/:id/messages` | requireAuth | `R` | Mensagens da sessão de código. |
| POST | `/coding/sessions/:id/messages` | requireAuth | `W:studios` | Grava mensagem. |
| DELETE | `/coding/sessions/:id/messages` | requireAuth | `W:studios` | Limpa mensagens. |
| POST | `/coding/approvals/:id/decide` | requireAuth | `W:studios` | Decide aprovação de código. |
| POST | `/coding/run/stream` | requireAuth | Node | Executa coding agent em SSE (IA). |
| GET | `/mock-server/endpoints` | requireAuth | `R` | Endpoints do mock server (estado do Node). |
| POST | `/mock-server/endpoints` | requireAuth | `W:studios` | Cria endpoint. |
| DELETE | `/mock-server/endpoints/:id` | requireAuth | `W:studios` | Remove endpoint. |
| GET | `/backend-studio/databases/:projectId` | requireAuth | `R` | Bancos do projeto. |
| POST | `/backend-studio/sql/inspect` | requireAuth | `R` | Inspeciona schema SQL. |
| POST | `/backend-studio/sql/query` | requireAuth | `R` | Executa consulta. |
| POST | `/backend-studio/sql/audit` | requireAuth | `R` | Audita SQL. |
| GET | `/quality-studio/tests/:projectId` | requireAuth | `R` | Testes do projeto. |
| POST | `/quality-studio/run` | requireAuth | `R` | Roda suíte. |
| POST | `/quality-studio/generate-playwright` | requireAuth | `R` | Gera testes Playwright. |
| GET | `/quality-studio/chaos-edge-cases` | requireAuth | `R` | Casos de caos/borda. |
| POST | `/design-studio/palette` | requireAuth | `R` | Gera paleta. |
| POST | `/design-studio/audit-wcag` | requireAuth | `R` | Audita contraste WCAG. |
| GET | `/design-studio/components/:type` | requireAuth | `R` | Componentes de design por tipo. |
| GET | `/apps` | requireAuth | Node | Lista apps gerados (memória). |
| POST | `/apps/scaffold` | requireAuth | Node | Gera projeto de app (IA + ZIP). |
| GET | `/apps/:id/download` | requireAuth | Node | Download binário do app. |
| DELETE | `/apps/:id` | requireAuth | Node | Remove app. |

**Migração do domínio (Lote L):** 15 leituras `R` e 5 escritas `W`; 5 adiadas
(`coding/run/stream`, `apps` GET/scaffold/download/delete).

### 4.20 `mediaRouter` → `/api/v1` (`server/routes/mediaRouter.ts`, 11 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/spreadsheets` | requireAuth | `R` | Planilhas geradas (`X-Calmon-Spreadsheet-Items`) + presets. |
| POST | `/spreadsheets/generate` | requireAuth | Node | Gera planilha XLSX. |
| GET | `/spreadsheets/:id/download` | requireAuth | Node | Download do XLSX. |
| DELETE | `/spreadsheets/:id` | requireAuth | Node | Remove planilha. |
| GET | `/media/youtube/search` | requireAuth | Node | Busca YouTube. |
| GET | `/media/assets` | requireAuth | Node | Lista imagens/vídeos gerados. |
| POST | `/media/images` | requireAuth | Node | Gera imagem. |
| POST | `/media/videos` | requireAuth | Node | Inicia job de vídeo. |
| GET | `/media/videos/:jobId` | requireAuth | `R` | Estado do job (`X-Calmon-Video-Job` ou overflow). |
| GET | `/media/videos/:jobId/file` | requireAuth | Node | Arquivo do vídeo. |
| DELETE | `/media/assets/:id` | requireAuth | Node | Remove ativo. |

**Migração do domínio (Lote C):** 2 leituras `R`; 9 no Node (geração/binários/memória).

### 4.21 `remoteControlRouter` → `/api/v1` (`server/routes/remoteControlRouter.ts`, 13 rotas + 1 `router.use`)

`router.use('/remote', requireAuth, requireRole('admin'))` em `server/routes/remoteControlRouter.ts:188`.

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/remote/status` | requireRole(admin) | `R (cond.)` | Status do host; proxy só com ponte de eventos. |
| POST | `/remote/media` | requireRole(admin) | `W:remote-control` | Controle de mídia do SO. |
| POST | `/remote/input` | requireRole(admin) | `W:remote-control` | Mouse/teclado. |
| GET | `/remote/clipboard` | requireRole(admin) | `R (cond.)` | Lê clipboard. |
| POST | `/remote/clipboard` | requireRole(admin) | `W (cond.)` | Escreve clipboard. |
| POST | `/remote/system-action` | requireRole(admin) + rate limit | Node | Ação sistêmica com aprovação + WS. |
| POST | `/remote/notification` | requireRole(admin) | `W (cond.)` | Notificação no host. |
| POST | `/remote/upload` | requireRole(admin) + rate limit | `W (cond.)` | Upload para o host. |
| GET | `/remote/screen-peek` | requireRole(admin) + rate limit | `R` | Captura de tela. |
| POST | `/remote/slides` | requireRole(admin) | `W:remote-control` | Controle de slides. |
| POST | `/remote/wol` | requireRole(admin) | `W:remote-control` | Wake-on-LAN. |
| POST | `/remote/ring` | requireRole(admin) | Node | Toca o celular (WS). |
| POST | `/remote/battery` | requireRole(admin) | Node | Estado da bateria (WS). |

**Migração (Lote K + execução no SO):** 10 rotas proxiadas (5 incondicionais + 5
condicionais ao token interno); `system-action`, `ring` e `battery` seguem no
Express (aprovação em memória + WS).

### 4.22 `syncRouter` → `/api/v1` (`server/routes/syncRouter.ts`, 2 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/sync/delta` | requireAuth | `R` | Estado sincronizável (agentes, sessões, mídia, skills, provedores, chat fallback). |
| POST | `/sync/delta` | requireAuth | Node | Aplica delta vindo do mobile (memória + SQLite). |

**Migração do domínio (Lote J):** 1 leitura `R`; 1 adiada.

### 4.23 `notebooksRouter` → `/api/v1` (`server/routes/notebooksRouter.ts`, 11 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/notebooks/folders` | requireAuth | `R` | Lista pastas. |
| POST | `/notebooks/folders` | requireAuth | `W:notebooks` | Cria pasta. |
| DELETE | `/notebooks/folders/:id` | requireAuth | `W:notebooks` | Remove pasta. |
| GET | `/notebooks/folders/:id/sources` | requireAuth | `R` | Lista fontes. |
| POST | `/notebooks/folders/:id/sources` | requireAuth | `W:notebooks` | Adiciona fonte (link é pré-processado no Node). |
| POST | `/notebooks/folders/:id/sources/upload` | requireAuth | `W:notebooks` | Upload (extração do arquivo acontece no Node). |
| PATCH | `/notebooks/folders/:id/sources/:sourceId` | requireAuth | `W:notebooks` | Atualiza fonte. |
| DELETE | `/notebooks/folders/:id/sources/:sourceId` | requireAuth | `W:notebooks` | Remove fonte. |
| POST | `/notebooks/folders/:id/query` | requireAuth | `R` | Consulta RAG com citações (somente leitura no Axum). |
| GET | `/notebooks/folders/:id/deliverables` | requireAuth | `R` | Lista entregáveis. |
| POST | `/notebooks/folders/:id/deliverables` | requireAuth | `W:notebooks` | Gera entregável. |

**Migração do domínio (Lotes B e E):** 4 leituras `R` e 7 escritas `W`; 0 adiadas.

### 4.24 `maestroRouter` → `/api/v1` (`server/routes/maestroRouter.ts`, 11 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/maestro/playbooks` | requireAuth | `R` | Catálogo de playbooks por especialista. |
| POST | `/maestro/route` | requireAuth | Node | Roteia comando do Maestro (motor + conectores). |
| POST | `/maestro/excel-dashboard` | requireAuth | `R` | Dashboard Excel puro. |
| POST | `/offline-brain/cache` | requireAuth | `W:maestro` | Grava cache semântica offline. |
| POST | `/offline-brain/query` | requireAuth | `R` | Consulta cache offline. |
| GET | `/offline-brain/queue` | requireAuth | `R` | Fila de sincronização offline. |
| POST | `/offline-brain/queue` | requireAuth | `W:maestro` | Enfileira item. |
| POST | `/offline-brain/sync` | requireAuth | `W:maestro` | Sincroniza fila. |
| GET | `/domains/economy/selic` | requireAuth | Node | Selic (rede externa). |
| GET | `/domains/science/search` | requireAuth | Node | OpenAlex (rede externa). |
| GET | `/domains/health/product/:barcode` | requireAuth | Node | OpenFoodFacts (rede externa). |

**Migração do domínio (Lote I):** 4 leituras `R` e 3 escritas `W`; 4 adiadas.

### 4.25 `assistantRouter` → `/api/v1` (`server/routes/assistantRouter.ts` + `assistantAutomationRoutes.ts`, 46 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/assistant/playbooks` | requireAuth | `R` | Playbooks do assistente. |
| GET | `/assistant/metrics` | requireRole(admin) | Node | Métricas (JSON/Prometheus) do assistente. |
| POST | `/assistant/command` | requireAuthOrCompanion | Node | Comando do HUD: intenção → capability → LLM. |
| POST | `/assistant/command/stream` | requireAuthOrCompanion | Node | Versão SSE do comando. |
| GET | `/assistant/sessions` | requireAuth | `R` | Sessões do HUD. |
| GET | `/assistant/sessions/:sessionId` | requireAuth | `R` | Detalhe da sessão. |
| DELETE | `/assistant/sessions/:sessionId` | requireAuth | `W:assistant` | Remove sessão. |
| POST | `/assistant/excel-dashboard` | requireAuth | Node | Dashboard Excel. |
| GET | `/assistant/governance` | requireAuth | `R` | Preferências de governança. |
| PUT | `/assistant/governance` | requireAuth | `W:assistant` | Salva governança. |
| GET | `/assistant/brain/memories` | requireAuth | `R` | Memórias do assistente. |
| DELETE | `/assistant/brain/memories` | requireAuth | `W:assistant` | Limpa memórias. |
| GET | `/assistant/brain/audit` | requireAuth | `R` | Auditoria de privacidade. |
| GET | `/assistant/brain/backup` | requireAuth | `R` | Backup do cérebro do assistente. |
| POST | `/assistant/brain/restore` | requireAuth | `W:assistant` | Restaura backup. |
| GET | `/assistant/offline/queue` | requireAuth | `R` | Fila offline. |
| POST | `/assistant/offline/queue` | requireAuth | `W:assistant` | Enfileira. |
| POST | `/assistant/offline/sync` | requireAuth | `W:assistant` | Sincroniza. |
| GET | `/assistant/meta/support` | requireAuth | `R` | Suporte de canais Meta. |
| POST | `/assistant/connectors/home-assistant` | requireAuth | Node | Ação no Home Assistant. |
| POST | `/assistant/connectors/youtube-search` | requireAuth | Node | Busca YouTube. |
| POST | `/assistant/system/app-check` | requireAuth | `R` | Verifica app permitido (puro). |
| POST | `/assistant/system/volume-clamp` | requireAuth | `R` | Limita volume (puro). |
| POST | `/assistant/system/winget-validate` | requireAuth | Node | Valida pacote winget. |
| GET | `/assistant/system/lock-command` | requireAuth | `R` | Comando de bloqueio do SO (puro). |
| GET | `/assistant/system/diagnostics` | requireAuthOrCompanion | Node | Diagnóstico do Windows. |
| GET | `/assistant/system/winget-search` | requireAuth | Node | Busca winget. |
| GET | `/assistant/briefing/live` | requireAuth | Node | Briefing ao vivo. |
| POST | `/assistant/security/pin` | requireAuth | Node | Sela o PIN do cofre (DPAPI). |
| POST | `/assistant/security/pin/verify` | requireAuth | Node | Verifica o PIN. |
| GET | `/assistant/notifications` | requireAuth | `R` | Notificações. |
| POST | `/assistant/notifications/ack` | requireAuth | `W:assistant` | Marca uma como lida. |
| POST | `/assistant/notifications/ack-all` | requireAuth | `W:assistant` | Marca todas. |
| POST | `/assistant/mobile/pair/ticket` | requireAuth | Node | Cria bilhete de pareamento. |
| POST | `/assistant/mobile/pair/exchange` | pairExchangeLimit | Node | Troca bilhete por token de dispositivo. |
| GET | `/assistant/mobile/devices` | requireAuth | `R` | Lista dispositivos companion. |
| POST | `/assistant/mobile/devices/revoke` | requireAuth | Node | Revoga dispositivo. |
| POST | `/assistant/mobile/upload-to-folder` | requireAuthOrCompanion | Node | Upload do companion para pasta. |
| POST | `/assistant/mobile/action-card` | requireAuth | `R` | Monta card de ação mobile (puro). |
| POST | `/assistant/automations/webhook/:id` | pública | Node | Webhook de automação (HMAC `X-Calmon-Signature` quando `CALMON_WEBHOOK_SECRET`). |
| GET | `/assistant/automations` | requireAuth | `R` | Lista automações. |
| GET | `/assistant/automations/runs` | requireAuth | `R` | Histórico de execuções. |
| POST | `/assistant/automations/:id/run` | requireAuth | Node | Executa automação manualmente. |
| GET | `/assistant/automations/outbox` | requireAuth | `R` | Outbox de ações de dispositivo. |
| POST | `/assistant/automations/outbox/:id/ack` | requireAuth | `W:assistant` | Confirma ação do outbox. |
| POST | `/assistant/automations/decide` | requireAuthOrCompanion | `W:assistant` | Aprova/recusa automação. |

**Migração do domínio (Lote S):** 17 leituras `R` e 10 escritas `W`; 19 adiadas
(IA/SSE, xlsx, rede, SO, cofre/PIN, estado do Node, companion e executor).

### 4.26 `controlPlaneRouter` → `/api/v1` (`server/control-plane/controlPlaneRouter.ts`, 41 rotas)

Todas com `requireAuth`.

| Método | Caminho | Axum | Observação |
| --- | --- | --- | --- |
| GET | `/control-plane/health` | `R` | Saúde + nº de capacidades/comandos + kill switch. |
| GET | `/control-plane/capabilities` | `R` | Manifesto de capacidades (filtro `namespace`). |
| GET | `/control-plane/commands` | `R` | Catálogo de comandos (filtro). |
| GET | `/control-plane/commands/help` | `R` | Ajuda agrupada. |
| POST | `/control-plane/commands/resolve` | Axum* | Resolve fala em comando. |
| POST | `/control-plane/commands/execute` | Axum* | Executa comando pelo gateway. |
| POST | `/control-plane/invoke` | Axum* | Invoca capacidade pelo Tool Gateway. |
| GET | `/control-plane/undo` | `R` | Ledger de undo. |
| POST | `/control-plane/undo/latest` | Axum* | Desfaz o último. |
| POST | `/control-plane/undo/:id` | Axum* | Desfaz por id. |
| GET | `/control-plane/approvals` | `R` | Aprovações pendentes. |
| POST | `/control-plane/approvals/:id/decide` | Axum* | Decide aprovação (admin). |
| POST | `/control-plane/live/session` | Axum* | Abre sessão Live. |
| GET | `/control-plane/live/sessions` | Axum* | Lista sessões Live. |
| GET | `/control-plane/live/session/:id` | Axum* | Detalhe. |
| DELETE | `/control-plane/live/session/:id` | Axum* | Encerra. |
| POST | `/control-plane/live/session/:id/interrupt` | Axum* | Interrompe turno. |
| POST | `/control-plane/live/session/:id/mute` | Axum* | Muta. |
| POST | `/control-plane/live/session/:id/mode` | Axum* | Troca modo. |
| POST | `/control-plane/context/snapshot` | Axum* | Captura recorte de tela com redaction. |
| GET | `/control-plane/context` | Axum* | Último contexto. |
| POST | `/control-plane/context/redact` | `R` | Redige PII de texto. |
| GET | `/control-plane/proactivity` | Axum* | Estado de proatividade. |
| POST | `/control-plane/proactivity/suggest` | Axum* | Cria sugestão. |
| POST | `/control-plane/proactivity/snooze` | Axum* | Soneca. |
| POST | `/control-plane/proactivity/configure` | Axum* | Configura. |
| GET | `/control-plane/proactivity/queue` | Axum* | Fila. |
| POST | `/control-plane/proactivity/queue` | Axum* | Enfileira. |
| POST | `/control-plane/proactivity/tick` | Axum* | Roda tick manual. |
| GET | `/control-plane/memory/summaries` | Axum* | Lista resumos. |
| GET | `/control-plane/memory/summaries/:sessionId` | Axum* | Resumo por sessão. |
| POST | `/control-plane/memory/summarize` | Axum* | Sumariza. |
| GET | `/control-plane/metrics/summary` | Axum* | Resumo de métricas. |
| GET | `/control-plane/metrics/trace` | Axum* | Trace. |
| GET | `/control-plane/metrics/loops` | Axum* | Detecção de loops. |
| GET | `/control-plane/metrics/export` | Axum* | Exportação. |
| GET | `/control-plane/metrics/cost` | Axum* | Custo. |
| GET | `/control-plane/autonomy` | Axum* | Overrides de autonomia. |
| POST | `/control-plane/autonomy` | Axum* | Define override. |
| GET | `/control-plane/mcp` | `R` | Manifesto MCP. |
| POST | `/control-plane/mcp` | Axum* | JSON-RPC 2.0 do MCP. |

**Migração (Lote V → fatias 3e/3f do ADR-017):** o `server.ts` registra 8 proxies
`R`; o ADR-017 registra que, com a evolução das fatias, **todas as 41** ganharam
equivalente no Axum (as 33 restantes são `Axum*` aqui, atendidas na porta pública
no modo frontdoor). O ADR também registra que o `control-plane` do Node segue
como dono da proatividade e da persistência de métricas no SQLite.

### 4.27 `brainRouter` → `/api/v1/brain` (`server/brain/brainRouter.ts`, 51 rotas)

| Método | Caminho | Auth | Axum | Observação |
| --- | --- | --- | --- | --- |
| GET | `/health` | pública | Node | Saúde do Cérebro (SQLite, perfil ativo, workspace). |
| GET | `/info` | requireAuth | Node | Informações completas + diagnósticos dos adaptadores. |
| PATCH | `/identity` | requireAuth | `W:brain` | Nome do cérebro/assistente. |
| GET | `/schema` | requireAuth | Node | Estatísticas das tabelas. |
| GET | `/profiles` | requireAuth | `R` | Perfis de cérebro. |
| POST | `/profiles` | requireAuth | `W:brain` | Cria perfil. |
| POST | `/profiles/:id/activate` | requireAuth | Node | Ativa perfil. |
| POST | `/profiles/:id/ping` | requireAuth | Node | Mede latência do perfil. |
| DELETE | `/profiles/:id` | requireAuth | `W:brain` | Remove perfil. |
| GET | `/workspaces` | requireAuth | Node | Workspaces do agente. |
| POST | `/workspaces` | requireAuth | Node | Cria workspace. |
| POST | `/workspaces/:slug/activate` | requireAuth | Node | Ativa workspace. |
| GET | `/memory/markdown` | requireAuth | Node | Lista MEMORY/SOUL/USER.md. |
| PUT | `/memory/markdown/:filename` | requireAuth | Node | Grava Markdown (path guard). |
| GET | `/memory/entries` | requireAuth | Node | Entradas de memória. |
| POST | `/memory/entries` | requireAuth | Node | Cria entrada + chunks/vetores. |
| DELETE | `/memory/entries/:id` | requireAuth | Node | Remove entrada. |
| POST | `/memory/search` | requireAuth | Node | Busca híbrida FTS5 + vetores. |
| GET | `/python/status` | requireAuth | Node | Estado do worker Python. |
| POST | `/python/reindex` | requireAuth | Node | Reindexa via worker. |
| POST | `/python/extract-facts` | requireAuth | Node | Extrai fatos via worker. |
| GET | `/lanes` | requireAuth | Node | Snapshot das filas por sessão. |
| GET | `/mcp/servers` | requireAuth | `R` | Servidores MCP. |
| POST | `/mcp/servers` | requireRole(admin) | `W:brain` | Registra servidor. |
| PATCH | `/mcp/servers/:id/approval` | requireRole(admin) | `W:brain` | Aprova/revoga. |
| POST | `/mcp/servers/:id/discover` | requireRole(admin) | Node | Descobre ferramentas (JSON-RPC real). |
| POST | `/mcp/servers/:id/invoke` | requireRole(admin) | Node | Invoca ferramenta MCP. |
| DELETE | `/mcp/servers/:id` | requireRole(admin) | `W:brain` | Remove servidor. |
| POST | `/export` | requireAuth | Node | Exporta `.calmon-pack`. |
| POST | `/import` | requireAuth | Node | Importa `.calmon-pack`. |
| GET | `/backups` | requireAuth | Node | Lista backups. |
| POST | `/backup` | requireAuth | Node | Cria backup SQLite. |
| POST | `/bundle/preview` | requireAuth | Node | Prévia do bundle dual-mode. |
| POST | `/bundle.zip` | requireAuth | Node | Bundle ZIP. |
| GET | `/infra/diagnostics` | requireAuth | Node | Diagnóstico de Postgres/Redis/S3/sandbox. |
| POST | `/infra/postgres/migrate` | requireAuth | Node | Aplica schema pgvector. |
| GET | `/sandbox/sessions` | requireAuth | Node | Sessões de sandbox. |
| POST | `/sandbox/exec` | requireRole(admin) | Node | Executa comando no sandbox. |
| GET | `/mcp/runtime` | requireAuth | Node | Runtime MCP supervisionado. |
| GET | `/scheduler/status` | requireAuth | Node | Estado do agendador 24/7. |
| POST | `/scheduler/tick` | requireAuth | Node | Tick manual. |
| POST | `/scheduler/toggle` | requireAuth | Node | Liga/desliga daemon. |
| GET | `/scheduler/jobs` | requireAuth | Node | Lista jobs. |
| POST | `/scheduler/jobs` | requireAuth | Node | Cria job. |
| POST | `/scheduler/jobs/:id/run` | requireAuth | Node | Executa job. |
| DELETE | `/scheduler/jobs/:id` | requireAuth | Node | Remove job. |
| GET | `/channels/bindings` | requireAuth | Node | Bindings de canais. |
| POST | `/channels/bindings` | requireAuth | Node | Cria binding. |
| POST | `/channels/bindings/:id/test-reply` | requireAuth | Node | Testa resposta no canal. |
| DELETE | `/channels/bindings/:id` | requireAuth | Node | Remove binding. |
| POST | `/channels/webhook/:provider` | pública | Node | Webhook do canal (assinatura por `CHANNEL_<PROV>_WEBHOOK_SECRET`). |

**Migração do domínio (Lote T):** 2 leituras `R` e 6 escritas `W`; 43 adiadas
(worker Python, MCP em runtime, scheduler/canais em memória, ZIP/binário,
sandbox e cofre).

---

## 5. Estado em memória

### 5.1 `serverState` (`server/state/serverState.ts:157`)

O objeto é um singleton do processo. Ele nasce com dados de exemplo (agentes,
skills, projetos, sessões, mídia etc.) e é sobrescrito parcialmente pela
hidratação do SQLite no boot (`hydrateServerStateFromSqlite`,
`server/state/serverState.ts:1743`). Tipos dos campos em `server/state/types.ts`.

| Campo | Tipo | Lê / escreve | Persiste em |
| --- | --- | --- | --- |
| `killSwitchActive`, `networkIsolated`, `vaultLocked`, `piiShieldEnabled`, `onboardingCompleted`, `brainAutoDistill` | `boolean` | `systemRouter` (kill switch/onboarding/webhooks), `securityRouter`, `knowledgeRouter` (`brain/settings`), `toolGateway`, `killSwitchGuard` | `security_flags` (snapshot) |
| `quarantinedAgents` | `string[]` | `securityRouter`, `killSwitchGuard` | `security_flags.quarantinedAgents` |
| `performanceModeState` | `{mode, cpu_threads, eco_model, active_profile}` | `systemRouter` (`/hardware/performance-mode`) | `performance_mode` |
| `ponytailState` | `{level, active, description}` | `skillsRouter` (`/skills/ponytail`) | Memória apenas |
| `localSecurity` | `{enabled, method, hashes, webauthn, challenge}` | `authRouter` (setup/unlock) | `local_security` |
| `webhooksConfig` | `{enabled, discord_url, slack_url, custom_url, notify_on_*}` | `systemRouter` (`/system/webhooks`) | `webhooks_config` |
| `hybridConfig` | `{provider_name, enabled, base_url, default_model, max_budget_usd, current_spend_usd, has_api_key}` | `modelsRouter`, `chatCompletionService`, `streamOrchestrator` | Memória apenas |
| `hardwareProfiles`, `activeHardwareProfileId` | `NotebookHardwareProfile[]`, `string` | `modelsRouter`, `systemRouter`, serviços de chat/stream (`getActiveHardwareProfile`) | Memória apenas (detectado no boot) |
| `providerConnectivity` | `{ollama_connected, huggingface_connected, gemini_connected}` | `modelsRouter`, `integrationsRouter`, inventário de modelos | Memória apenas |
| `approvals` | `Array<Record<string, unknown>>` (teto 500) | `toolGateway`, `controlPlaneRouter`, `systemRouter`, `studiosRouter`, `proactivityScheduler` | `approvals` |
| `serverLogs` | `Array<{id,timestamp,level,source,message}>` (teto 250) | `appendServerLog` (todos os módulos), `systemRouter` | Memória apenas |
| `auditLogs` | `Array<…>` (teto 2.000) | `recordAuditEntry`, `toolGateway`, `systemRouter` | `audit_logs` |
| `telemetryRecords` | `RealTelemetryRecord[]` (teto 500) | chat/stream, `systemRouter` | `telemetry_records` |
| `agentsList` | `AgentServerRecord[]` | `agentsRouter`, `packsRouter`, `integrationsRouter`, `brainRouter` | `agents_list` + tabela `agents` |
| `agentVersions` | `Map<role, versões[]>` (máx. 20 por papel) | `recordAgentVersion`, `agentsRouter` | `agent_versions` |
| `agentRoutes` | `Array<Record<string, unknown>>` | `agentsRouter`, `streamOrchestrator`, `chatSessionPersistence` | `agent_routes` |
| `agentMemories` | `Map<"dono\0papel", memórias[]>` | `agentsRouter`, `streamOrchestrator`, `chatCompletionService` | `agent_memories` |
| `workspaceProjects` | `Array<{id,name,type,path,mode,description,file_count,files,updated_at}>` | `workspaceRouter`, `intelligenceRouter`, `chatSessionPersistence` | `workspace_projects` |
| `projectMemories` | `Map<projectId, memórias[]>` | `workspaceRouter` | `project_memories` |
| `skillsList` | `Array<any>` | `skillsRouter`, `agentsRouter`, `packsRouter`, `integrationsRouter` | `skills_list` + tabela `skills` |
| `knowledgeDocs` | `Array<any>` | `knowledgeRouter`, `integrationsRouter` | `knowledge_docs` + tabela `knowledge_documents` |
| `chatSessions` | `Map<sessionId, StoredChatSession>` | `chatRouter`, `streamOrchestrator`, `syncRouter`, `chatCompletionService` | Tabelas relacionais `chat_sessions`/`chat_messages` (+ `app_tasks`) |
| `chatSessionOwners` | `Map<sessionId, username>` | `getChatSessionForOwner`/`setChatSessionForOwner` | Derivado de `chat_sessions.user_id` |
| `tasksList` | `Array<Record<string, unknown>>` | `chatRouter`, `streamOrchestrator`, `chatCompletionService` | `app_tasks` |
| `lastGeminiHealth` | `GeminiServerHealthResult \| null` | `modelsRouter` | Memória apenas |
| `brainMemories` | `BrainMemoryItem[]` (limite prático 250-300) | `knowledgeRouter`, `workflowsRouter`, `streamOrchestrator`, `chatCompletionService` | `brain_memories` |
| `assistantPeers`, `assistantRelayMessages`, `sharedAssetTransfers` | peers/mensagens/ativos | `knowledgeRouter` (federação) | Memória apenas |
| `integrationSecrets` | `Map<provider, token em claro>` | `integrationsRouter` | Memória apenas (o snapshot guarda `masked_token`) |
| `integrationConnectors` | `IntegrationConnectorRecord[]` | `integrationsRouter` | `integration_connectors` |
| `contextSets` | `ContextSetRecord[]` | `integrationsRouter`, `streamOrchestrator` | `context_sets` |
| `officeAgentStatuses` | `Map<role, {zone, activity, mood, updated_at}>` | `workflowsRouter`, `streamOrchestrator` | Memória apenas |
| `activeRoundtable`, `recentRoundtables` | `RoundtableSession \| null`, `RoundtableSession[]` | `workflowsRouter` | Memória apenas |
| `savedWorkflows` | `Array<any>` | `workflowsRouter` | `saved_workflows` + tabela `workflows` |
| `workflowRuns` | `Array<…>` (60 persistidos) | `workflowsRouter` | `workflow_runs` + tabela `workflow_runs` |
| `ideFiles` | `IdeWorkspaceFileServer[]` | `workspaceRouter`, `intelligenceRouter` | `ide_files` |
| `ideCheckpoints` | `IdeCheckpointServer[]` (60 persistidos) | `workspaceRouter` | `ide_checkpoints` |
| `permissionsMatrix` | `AgentPermissionRule[]` | `securityRouter` | `permissions_matrix` |
| `sentinelIncidents` | `SentinelIncidentServer[]` (100 persistidos) | `securityRouter` | `sentinel_incidents` |
| `pushBridgeConfig`, `recentPushNotifications` | config e notificações | `voiceCompanionRouter` | `push_bridge_config` (as notificações ficam em memória) |
| `companionDevices`, `remoteCommands` | dispositivos e comandos | `voiceCompanionRouter` | Memória apenas |
| `currentPairingCode`, `pairingExpiresAt`, `pairedDevicesList`, `activePairingSession` | pareamento | `voiceCompanionRouter`, `server.ts` | `paired_devices` (lista) |
| `mockEndpoints` | `MockEndpointRecord[]` | `studiosRouter` | `mock_endpoints` |
| `spreadsheetStore` | `Map<id, {spec, xlsxBuffer}>` (máx. 25) | `mediaRouter` | Memória apenas |
| `imageGallery` | `GeneratedImageAsset[]` | `mediaRouter`, `chatMediaService` | Memória apenas |
| `videoJobStore` | `Map<jobId, VideoJobStoreEntry>` (máx. 12) | `mediaRouter`, `chatMediaService` | Memória apenas |
| `appProjectStore` | `Map<id, {blueprint, files, zipBuffer}>` (máx. 15) | `studiosRouter`, `control-plane` | Memória apenas |
| `githubInspectionStore` | `Map<id, GitHubRepoInspection>` (máx. 25) | `integrationsRouter` | Memória apenas |

Limites de memória declarados: `MAX_MEMORY_AUDIT_LOGS = 2000` e
`MAX_MEMORY_APPROVALS = 500` (`server/state/serverState.ts:1747-1748`).

### 5.2 Outros estados em memória

| Estrutura | Onde | O que guarda | Persiste? |
| --- | --- | --- | --- |
| `users`, `sessions`, `userProfiles`, `learningProgress` | `server/state/authSessionManager.ts` | Contas, sessões vivas (TTL 24 h), perfis e progresso | `auth_users`, `auth_sessions`, `user_profiles`, `learning_progress` |
| `VALID_ADMIN_TOKENS`, `VALID_BOOTSTRAP_TOKENS`, `generatedBootstrapToken` | `authSessionManager.ts` | Tokens de admin/bootstrap (o gerado expira em 15 min e é uso único) | Não |
| `controlPlaneState` | `server/control-plane/state.ts:121` | `navigation`, `creativeJobs`, `artifacts`, `designTokens`, `knowledge`, `sessionMemory`, `media`, `proactivity`, `qaRuns`, `appBuilds`, `metrics` (teto 2.000), `liveSessions` | Métricas e resumos em `control_plane_metrics`/`control_plane_session_summaries` |
| `realtimeClients` | `server/state/telemetryLogger.ts:8` | Sockets WS abertos | Não |
| `routeMetricsMap` | `telemetryLogger.ts` | Até 150 rotas normalizadas com contagem/erros/latência | Não |
| `capabilities`, `ephemeralCapabilities` | `control-plane/capabilityRegistry.ts` | Catálogo declarativo + capacidades efêmeras (TTL 30 min) | Não |
| Ledger de undo | `control-plane/undoLedger.ts` | Últimas 100 operações reversíveis | Não |
| `pending` (intenções) | `control-plane/pendingIntentStore.ts` | Comando desambiguado aguardando slot | Não |
| `claims` (idempotência) | `control-plane/idempotency.ts` | Janela deslizante de 2 s / 500 chaves | Não |
| `_buckets` (rate limit) | `server/security/rateLimiter.ts` | Janelas por `rota::chave` | Não |
| Buckets de cota de tokens | `server/state/tokenQuotaManager.ts` | Consumo diário por chave e rate-limit | `token_quota_buckets` |
| `vaultFailuresByActor` | `securityRouter.ts` | Falhas de PIN do cofre (lockout 15 min) | Não |
| `oauthStates` | `integrationsRouter.ts` | Estado OAuth temporário | Não |
| `latestClipboardText`, `persistentPsWorker` | `remoteControlRouter.ts` | Clipboard e worker PowerShell persistente | Não |
| `assetOwners` | `mediaRouter.ts` | Dono de cada ativo de mídia | Não |
| Cache de música | `media/musicResolver.ts` | Resultados YouTube por curto período | Não |
| `pending` (RPC) | `brain/pythonWorkerBridge.ts` | Chamadas stdio aguardando resposta | Não |
| Cadeias de lane | `brain/sessionLaneQueue.ts` | Promises por sessão + escritor único | `session_lane_jobs` (registro dos jobs) |
| Slots e contadores do assistente | `security/assistantRateLimit.ts`, `assistantMetrics.ts` | Streams simultâneos, últimas 500 durações, contadores | Não |

---

## 6. Variáveis de ambiente

### 6.1 Processo, porta e frontend

| Nome | Padrão | Efeito |
| --- | --- | --- |
| `NODE_ENV` | (vazio) | `production`: serve `dist/` estático; `test`: desliga schedulers, sidecar, beacon e auto-start. |
| `PORT` | `3000` | Porta HTTP padrão (`server/state/serverState.ts:146`); CLI `--port` vence. |
| `HOST` | `127.0.0.1` | Bind; `calmon_ALLOW_LAN=1` muda o padrão para `0.0.0.0`; CLI `--host` vence. |
| `calmon_ALLOW_LAN` | `0` | `1` = escuta em todas as interfaces. |
| `calmon_TRUST_PROXY` | `loopback` | Valor de `app.set('trust proxy')`; `false` desliga. |
| `calmon_TRUSTED_PROXIES` | (vazio) | IPs extras confiáveis para ler `X-Forwarded-For`. |
| `STATIC_DIST_DIR` | `dist` | Diretório do build servido em produção. |
| `CALMON_APP_ROOT` | `process.cwd()` | Raiz para localizar o sidecar Python e o token do worker. |
| `CALMON_APP_VERSION` | `3.1.0`/`3.0.1` (varia por rota) | Versão exibida no beacon, `/system/check-release` e `/system/update-check`. |
| `CALMON_GITHUB_REPO` | `AlexandreCalmonJr/Frontend_calmonHub` | Repositório usado no check de release. |
| `CALMON_DEPLOYMENT_MODE` | `local` | `local` (single-user, login local por loopback) ou `server` (contas/RBAC). |

### 6.2 SQLite, dados e retenção

| Nome | Padrão | Efeito |
| --- | --- | --- |
| `SQLITE_DATA_DIR` | `.calmon-brain` (cwd) | Diretório de dados: `brain.db`, `backups/`, `workspaces/`, `media/`, `spreadsheets/`, `sandbox_workspaces/`, `vault-pin.secret`, `python-worker/.worker-token`. Aceita `~`. |
| `CALMON_SQLITE_PATH` | (não lido pelo Node) | Override do caminho do arquivo SQLite no lado Rust (`src-rust/crates/calmon-storage/src/path.rs`) e nos scripts de contrato. O Node usa `SQLITE_DATA_DIR` + `brain.db`. |
| `SQLITE_RETENTION_DAYS` | `90` | Retenção do job diário de limpeza (1–3650 dias). |
| `BRAIN_NAME` | `Esta Máquina · Local (Sem Docker)` | Nome inicial do cérebro em `brain_identity`. |
| `ASSISTANT_NAME` | `Calmon IA` (schema) / `Calmon` (store em `server.ts`) | Nome do assistente. |

### 6.3 Flags do Axum / frontdoor

| Nome | Padrão | Efeito |
| --- | --- | --- |
| `CALMON_USE_AXUM` | desligada | Proxy de leitura ao Axum com fallback. |
| `CALMON_RUST_WRITES` | vazio | CSV de domínios com escrita no Axum (sem fallback). |
| `CALMON_AXUM_FRONTDOOR` | desligada | Axum na porta pública (exige porta interna do Express). |
| `CALMON_EXPRESS_INTERNAL_PORT` | vazio | Porta interna do Express no frontdoor. |
| `CALMON_AXUM_PORT` | `4310` | Porta do Axum usada pelos proxies. |
| `CALMON_AXUM_WRITER_TIMEOUT_MS` | `15000` | Timeout das escritas proxiadas. |
| `CALMON_INTERNAL_EVENT_TOKEN` | vazio | Liga a ponte de eventos (`/internal/realtime/broadcast`) e os proxies de remote condicionais. |

### 6.4 Autenticação, cofre e segurança

| Nome | Padrão | Efeito |
| --- | --- | --- |
| `ADMIN_PASSWORD` | vazio | Senha inicial do admin; ausente = senha aleatória gerada + troca obrigatória. |
| `DEV_PASSWORD` | vazio | Senha inicial do usuário `dev`; idem. |
| `calmon_ADMIN_TOKEN` | vazio | Lista CSV de tokens de administrador (login por token). Sem ela, `/auth/login` responde 503. |
| `calmon_BOOTSTRAP_TOKEN` | vazio | Lista CSV de tokens de bootstrap reutilizáveis; ausente = token único de 15 min impresso no log. |
| `BOOTSTRAP_ADMIN_EMAIL` | `alexandrecalmonjunior@gmail.com` | E-mail reconhecido como admin de bootstrap. |
| `JWT_SECRET` | vazio | Fallback da chave do cofre de provedores. |
| `KEYVAULT_MASTER_KEY` | vazio | Chave preferida do cofre AES-256-GCM (`KEYVAULT_MASTER_KEY` > `JWT_SECRET`). |
| `KEYVAULT_DAILY_TOKEN_LIMIT` | `500000` | Cota diária de tokens por chave. |
| `calmon_VAULT_PIN` | arquivo `vault-pin.secret` | PIN do cofre; ausente = lê/gera o arquivo em `SQLITE_DATA_DIR`. |
| `calmon_ALLOWED_ORIGINS` | vazio | Origens extras de CORS/WS/CSRF além do shell Tauri e do loopback em dev. |
| `calmon_ALLOWED_MCP_PACKAGES` | vazio | Allowlist de pacotes MCP stdio. |
| `calmon_ALLOWED_OLLAMA_HOSTS` | vazio | Hosts Ollama extras aceitos além de localhost/127.0.0.1/::1. |
| `MCP_ALLOW_LOCAL_HTTP` | `false` | `true` permite servidores MCP HTTP locais. |
| `CALMON_WEBHOOK_SECRET` | vazio | Segredo HMAC dos webhooks de automação (`X-Calmon-Signature`). |
| `CHANNEL_<PROVIDER>_WEBHOOK_SECRET` | vazio | Segredo por canal (`CHANNEL_TELEGRAM_WEBHOOK_SECRET`, `…_DISCORD_…`, `…_SLACK_…`, `…_WHATSAPP_…`). |

### 6.5 Limites e orçamentos

| Nome | Padrão | Efeito |
| --- | --- | --- |
| `CHAT_MAX_TOKENS_PER_RUN` | `160000` (mínimo 10.000) | Teto estimado de tokens por execução do `/chat/stream`. |
| `ASSISTANT_CMD_LIMIT_PER_MIN` | `20` | Comandos/min do assistente (1–120). |
| `ASSISTANT_STREAM_LIMIT_PER_MIN` | `10` | Streams/min (1–60). |
| `ASSISTANT_MAX_CONCURRENT_STREAMS` | `2` | Streams simultâneos por chave (1–8). |
| `PROACTIVITY_TICK_MS` | `60000` | Intervalo do scheduler de proatividade. |
| `ASSISTANT_NOTIFICATION_INTERVAL_MS` | `60000` | Intervalo do scheduler de notificações. |
| `COMPANION_TOKEN_TTL_DAYS` | `90` | Validade (1–3650 dias) do token de companion. |

### 6.6 Provedores de IA e integrações

| Nome | Padrão | Efeito |
| --- | --- | --- |
| `GEMINI_API_KEY` | vazio | Habilita Gemini (texto, imagem, vídeo, embeddings, grounding). |
| `GOOGLE_API_KEY` | vazio | Fallback de transcrição quando não há `GEMINI_API_KEY`. |
| `GOOGLE_TTS_API_KEY` | vazio | TTS Google Chirp 3 (fallback: `GEMINI_API_KEY`). |
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | URL do Ollama lida por intenções/artefatos/retomada. |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | URL do perfil de hardware detectado. |
| `OLLAMA_TIMEOUT_MS` | `240000` (mínimo 30.000) | Timeout das chamadas ao Ollama. |
| `OPENAI_API_KEY` | vazio | Provedor externo OpenAI (e TTS/transcrição quando aplicável). |
| `ANTHROPIC_API_KEY` | vazio | Provedor externo Anthropic. |
| `DEEPSEEK_API_KEY` | vazio | Provedor externo DeepSeek. |
| `NVIDIA_API_KEY` | vazio | Provedor externo NVIDIA NIM. |
| `GROQ_API_KEY` | vazio | Provedor externo Groq (Whisper na transcrição). |
| `OPENROUTER_API_KEY` | vazio | Provedor externo OpenRouter. |
| `XAI_API_KEY` | vazio | Provedor externo xAI. |
| `CUSTOM_LLM_API_KEY` / `CUSTOM_LLM_BASE_URL` / `CUSTOM_LLM_MODEL` | vazio | Provedor OpenAI-compatível customizado. |
| `GITHUB_TOKEN` | vazio | Amplia limite de leitura do GitHub. |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | vazio | OAuth GitHub. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | vazio | OAuth Google. |
| `APP_BASE_URL` | (deriva de `req.protocol` + host) | Base dos callbacks OAuth. |
| `PACK_REGISTRY_URL` | vazio | Registro remoto de pacotes. |
| `YOUTUBE_API_KEY` | vazio | Busca YouTube. |
| `SPOTIFY_ACCESS_TOKEN` | vazio | Controle do Spotify. |
| `GOOGLE_ACCESS_TOKEN` | vazio | Gmail/Calendar/YouTube. |
| `HOME_ASSISTANT_URL` / `HOME_ASSISTANT_TOKEN` | vazio | Home Assistant. |
| `TELEGRAM_BOT_TOKEN` | vazio | Respostas no Telegram. |
| `WHATSAPP_ACCESS_TOKEN` / `WHATSAPP_PHONE_NUMBER_ID` | vazio | Envio no WhatsApp. |
| `ASSISTANT_EXTERNAL_TOOLS` | `0` | `1` libera ferramentas nativas em provedores externos. |

### 6.7 Voz e Python

| Nome | Padrão | Efeito |
| --- | --- | --- |
| `KOKORO_TTS_URL` | `http://127.0.0.1:8880` | Runtime OpenAI-compatível do Kokoro. |
| `PIPER_BIN_PATH` | vazio | Binário do Piper (TTS local). |
| `ELEVENLABS_API_KEY` / `ELEVENLABS_VOICE_ID` | vazio / `21m00Tcm4TlvDq8ikWAM` | TTS ElevenLabs. |
| `CARTESIA_API_KEY` / `CARTESIA_VOICE_ID` | vazio / voz padrão | TTS Cartesia. |
| `PYTHON_SIDECAR_URL` | `http://127.0.0.1:8001` | URL do worker Python (precedência sobre `PYTHON_WORKER_URL`). |
| `PYTHON_WORKER_URL` | `http://127.0.0.1:8001` | Alias histórico da URL do worker. |
| `PYTHON_BIN` / `PYTHON_PATH` | vazio | Runtime Python do supervisor e da ponte stdio. |
| `CALMON_PYTHON_HOME` | vazio | Prefixo/venv do runtime Python (prioridade máxima na resolução). |
| `CALMON_ENABLE_PYTHON_WORKER` | `1` | `0` desliga o autostart do sidecar (start manual continua possível). |
| `INTERNAL_WORKER_TOKEN` | arquivo `.calmon-brain/python-worker/.worker-token` | Token compartilhado Node ↔ Python (gerado se ausente). |

### 6.8 Infraestrutura plugável

| Nome | Padrão | Efeito |
| --- | --- | --- |
| `DATABASE_URL` | vazio | Ausente = SQLite WAL; definido = adaptador PostgreSQL + pgvector. |
| `REDIS_URL` | vazio | Ausente = fila SQLite durável; definido = fila Redis RESP2. |
| `OBJECT_STORAGE_PROVIDER` | vazio (`local_confined`) | `s3`, `gcs` ou `minio` ativam assinatura SigV4. |
| `OBJECT_STORAGE_BUCKET` | vazio | Bucket/recipiente. |
| `OBJECT_STORAGE_ENDPOINT` | vazio | Endpoint do serviço. |
| `OBJECT_STORAGE_REGION` | `us-east-1` | Região SigV4. |
| `OBJECT_STORAGE_ACCESS_KEY_ID` / `OBJECT_STORAGE_SECRET_ACCESS_KEY` | vazio | Credenciais SigV4. |
| `SANDBOX_DRIVER` | `local_confined` | `docker_ephemeral` (ou `docker`) usa container Linux descartável. |
| `SANDBOX_DOCKER_IMAGE` | `node:22-alpine` | Imagem do sandbox Docker (validada). |
| `SANDBOX_DOCKER_FALLBACK_LOCAL` | `false` | `true` cai para o sandbox local se o Docker não existir. |
| `PATH` | do sistema | Usado pelo sandbox, MCP stdio e supervisor Python. |
| `HOME` | do sistema | `HOME` do processo MCP stdio/sandbox. |

### 6.9 Variáveis do stack que o Node **não** lê

`BRAIN_MODE`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`,
`GO_GATEWAY_PORT`, `INTERNAL_GATEWAY_TOKEN` são consumidas pelo Docker Compose,
pelos serviços Go/Python ou pelo gerador de arquitetura do frontend
(`src/services/brain/brainArchitectureEngine.ts`), não pelo runtime Node.

---

## 7. Funções e módulos centrais

### 7.1 Bootstrap HTTP

| Módulo | Export | O que faz |
| --- | --- | --- |
| `server.ts` | `buildApiRouter(options)` (`server.ts:127`) | Cria o router `/api/v1`: parsers com limite por rota, envelope de erro, telemetria, store SQLite, hidratação, seeds de namespaces para o Axum e montagem dos 24 routers. |
| `server.ts` | `startServer()` (`server.ts:533`) | Sobe o processo completo (hardening, proxies, frontdoor, estáticos, WS, listen, schedulers, sidecar) e devolve `{server, port, internalPort, close}`. |
| `server.ts` | `isDirectRun()` (`server.ts:3976`) | Detecta execução direta (normaliza `\\?\` no Windows) para não iniciar em imports/testes. |

### 7.2 Estado, autenticação e sessões

| Módulo | Export | O que faz |
| --- | --- | --- |
| `state/serverState.ts` | `serverState`, `nowIso`, `PORT`, `BOOT_TIME`, `protectedPaths` | Estado global, relógio ISO e constantes do processo. |
| | `recordAgentVersion(agent, summary)` | Empilha versão do agente (máx. 20). |
| | `getAgentMemoriesForOwner` / `setAgentMemoriesForOwner` | Memória do agente escopada por dono (chave `dono\0papel`). |
| | `getChatSessionForOwner` / `setChatSessionForOwner` | Sessão de chat só para o dono (legado = admin local). |
| | `appendServerLog(level, source, message)` | Log em memória (250) com redaction e broadcast WS. |
| | `getActiveHardwareProfile()` | Perfil de hardware ativo. |
| | `detectInvokedAgent(prompt, sessionId)` | Especialista citado por handle/nome, por sessão `agent_*`, ou fallback Maestro. |
| | `buildSessionProviderKeysPayload(req, store, owner)` | Inventário do cofre (DB + cookie + env) por provedor com cotas. |
| | `buildHardwareAdvisorPayload()` | Perfis + conectividade + recomendações (probe Ollama). |
| | `getSentinelStatePayload`, `getPushConfigPayload`, `getCompanionStatePayload` | Payloads de segurança/push/companion. |
| | `createFreshPairingSession(opts)` | Gera código/QR de pareamento (10 min). |
| | `hydrateServerStateFromSqlite(store)` | Delega a `hydrateStateFromSqlite`. |
| | `recordAuditEntry(entry, store?)` / `recordApprovalEntry(approval, store?)` | Trilha de auditoria (2.000) e aprovações (500) com persistência opcional. |
| `state/authSessionManager.ts` | `getSessionFromReq(req)` | Lê `X-calmon-Session`, Bearer ou cookie, com TTL de 24 h e reparo do SQLite. |
| | `requireAuth` (`authSessionManager.ts:484`) | Guarda de sessão + CSRF/Origin + conta ativa + troca de senha pendente. |
| | `passesCsrfOriginGuard(req)` | Double-submit `calmon_csrf` + allowlist de origem para writes cookie-only. |
| | `createSessionForUser`, `setSessionCookie`, `clearSessionCookie` | Cria sessão (32 bytes), persiste e define cookie HttpOnly + CSRF. |
| | `hashPassword` / `verifyPassword` | scrypt (64 bytes) + comparação em tempo constante. |
| | `permissionsForRole(role)` | Escopos por papel (`*` para admin). |
| | `validateBootstrapToken` / `consumeBootstrapToken` / `isBootstrapRequestFromLoopback` | Token inicial (env ou gerado, 15 min, uso único, loopback obrigatório para o gerado). |
| `state/statePersistence.ts` | `persistStateNamespace(store, ns, value)` | Grava um namespace em `app_state_snapshots`. |
| | `persistAllUsersAndProfiles(store)` | Persiste usuários, perfis e progresso. |
| | `hydrateStateFromSqlite(store, state, onLog)` (`statePersistence.ts:152`) | Restaura usuários/sessões, tasks, chat relacional, arrays, mapas, objetos mesclados, cotas e flags. |
| `state/telemetryLogger.ts` | `broadcastRealtimeEvent(type, payload)` | Envia evento a todos os WS válidos (revalida sessão a cada envio). |
| | `sendRealtimeEventToTarget(target, type, payload)` | Envia só à sessão ou ao usuário alvo. |
| | `setRealtimeClientValidator`, `recordRouteMetric`, `getRouteMetricsSnapshot` | Validação de clientes e métricas por rota. |
| `state/deploymentMode.ts` | `getDeploymentMode`, `isServerDeploymentMode`, `resolveDeploymentMode` | Modo local × servidor. |
| `state/providerVaultHelpers.ts` | `getOwnerUserId`, `resolveExternalCredentialForRequest`, `readVaultCookieEnvelope`, `syncVaultHttpOnlyCookie` | Resolve credencial por requisição: SQLite → cookie HttpOnly → env, e mantém o cookie selado. |
| `state/tokenQuotaManager.ts` | `recordKeyTokenUsage`, `selectLeastUsedKeyCandidate`, `markKeyRateLimited`, `getKeyTokenUsageSnapshot`, `hydrateQuotaBucketsSnapshot` | Cota e balanceamento de chaves. |

### 7.2.1 Persistência do Cérebro (`server/brain/`)

| Módulo | Export | O que faz |
| --- | --- | --- |
| `sqliteBrainStore.ts` | `resolveSafeSqliteStorageDir(rawDir)` | Resolve/expande `SQLITE_DATA_DIR` com `~` (default `.calmon-brain`). |
| | `createLocalSqliteBrainStore(options)` | Abre o banco, roda migrações, seeds, migra relatórios legados e devolve o store. |
| | `LocalSqliteBrainStore` | `getDatabaseHandle`, `getIdentity`, `updateIdentity`, `getDatabaseHealth`/`getDatabaseHealthAsync`, `getTableStats`, `appendAuditLog`, `listApprovalsPaginated`, `checkpointPassive`, `runRetentionCleanup`, `close`, `migrateUsersSnapshotIfNeeded`. |
| `brainStoreFacade.ts` | `BrainStoreFacade` | API histórica do store delegando aos repositórios (`saveStateNamespace`/`loadStateNamespace`, chat, tasks, auth, runs duráveis, cofre, packs, agentes, perfis, MCP, workspace). |
| `repos/maintenanceRepo.ts` | `saveStateNamespace`, `loadStateNamespace`, `runRetentionCleanup` | Snapshots de estado e limpeza de retenção (90 dias padrão). |
| `workspaceMemoryStore.ts` | `WorkspaceMemoryStore` | Workspace isolado por agente: Markdown editável, FTS5, chunks e vetores em `state.db` próprio. |
| `sessionLaneQueue.ts` | `SessionLaneQueue.enqueue` | Serializa mutações por sessão e pelo escritor único do SQLite. |
| `pythonWorkerBridge.ts` | `createPythonWorkerBridge` | JSON-RPC NDJSON via stdio para `python_worker.py` (fallback sem FastAPI). |
| `pythonWorkerHttpClient.ts` | `callPythonWorkerRoute` | Cliente HTTP do worker FastAPI com token e métricas de falha. |
| `brainRouter.ts` | `createBrainRouter(deps)` | Monta `/api/v1/brain/*` (perfis, memória, MCP, scheduler, canais, export/import). |

### 7.3 Inferência e provedores

| Módulo | Export | O que faz |
| --- | --- | --- |
| `providers/hybridAiEngine.ts` | `runHybridInference(req)` (`hybridAiEngine.ts:1324`) | Núcleo do roteamento: externo → Ollama local → Gemini, com fallback seguro, tool calling e streaming. |
| | `planFallbackTarget(input)` (`:1173`) | Decide o próximo provedor/modelo do fallback sem repetir o que falhou. |
| | `createAttemptGuard` / `assertFallbackSafe` (`:1127`/`:1151`) | Impede fallback depois de emitir texto ou executar ferramenta (evita stream duplicado). |
| | `classifyPromptComplexity` / `resolveAutoTierModel` | Model tiering determinístico (flash-lite/hydrogen/carbon). |
| | `resolveGeminiModelChoice`, `resolveSafeGeminiModel`, `isGeminiModelId`, `isGeminiApiConfigured` | Catálogo e validação de modelos Gemini. |
| | `buildGeminiContents`, `runOllamaChat`, `fetchOllamaLocalModels`, `reasoningEffortForComplexity` | Montagem do payload Gemini, chat local, modelos instalados e esforço de raciocínio. |
| `providers/providerEngine.ts` | `encryptProviderSecret` / `decryptProviderSecret` | Cofre AES-256-GCM (`v1:iv:tag:ciphertext`). |
| | `sealVaultCookieEnvelope` / `unsealVaultCookieEnvelope` | Envelope do cookie HttpOnly (`calmon_provider_vault`). |
| | `validateProviderBaseUrl` | Anti-SSRF: HTTPS, sem credenciais na URL, bloqueia loopback/privado/metadata. |
| | `inferExternalProviderFromModel`, `getEnvProviderCredential`, `maskApiKey` | Inferência de provedor, credencial de ambiente e máscara. |
| | `runExternalProviderChat`, `consumeOpenAiSseStream`, `probeProviderModelSupport`, `resolveProviderTtftTimeoutMs` | Chat OpenAI-compatible/Anthropic, parser SSE, probe de modelos e timeout de TTFT. |
| | `testExternalProviderConnection`, `testGeminiServerConnection` | Ping/health de provedores. |
| `providers/modelRouting.ts` | `isGeminiModelName`, `shouldFallbackFromImplicitGemini` | Regras de roteamento. |
| `providers/modelCapabilities.ts` | `resolveModelCapabilities`, `isDeprecatedModelName`, predicados de imagem/vídeo | Capacidades por modelo. |
| `providers/providerCapabilities.ts` | `externalToolsEnabled` | Flag `ASSISTANT_EXTERNAL_TOOLS`. |

### 7.4 Runtime de agentes e orquestração do turno

| Módulo | Export | O que faz |
| --- | --- | --- |
| `agents/agentRuntime.ts` | `resolveAgentTargetModel(input)` | Precedência de modelo em 5 níveis: override do chat → rota do agente → núcleo → preferido → padrão do sistema. |
| | `buildAgentRuntimeContext(input)` | Monta a instrução de sistema com orçamento por seção (persona, missão, SOUL/MEMORY/SKILL, skills ativas, memórias, context sets, projeto, histórico). |
| | `normalizeConversationHistory`, `resolveActiveSkillsForAgent`, `extractSkillEssentials` | Compactação de histórico e seleção de skills. |
| `agents/contextBudget.ts` | `compactHistory`, `fitSectionsToBudget`, `truncateSection`, `buildProgressRecitation`, `AGENT_CONTEXT_LIMITS` | Compressão em 2 estágios, orçamento de seções e recitação de progresso. |
| `agents/iterationBudget.ts` | `IterationBudget` | Teto de passos, profundidade de delegação e tokens estimados por execução. |
| `agents/agentToolPolicy.ts` | `buildAgentToolPolicy`, `evaluateAgentToolAccess`, `classifySandboxCommandRisk`, `classifyMcpToolRisk` | Lista fechada de ferramentas, `is_read_only`, autonomia do agente e risco. |
| `agents/nativeToolCalling.ts` | `buildGeminiFunctionDeclarations`, `buildOpenAiToolDeclarations`, `toNeutralToolDeclarations`, `executeNativeToolCall` | Declarações e execução de ferramentas nativas (arquivos, RAG, memória, referências) confinadas ao workspace. |
| `agents/agentToolLoop.ts` | `planAutonomousToolActions(prompt, servidores)` | Planeja ações `/sandbox`, `/mcp` e intenções seguras. |
| | `executeAutonomousToolLoop(params)` (`agentToolLoop.ts:338`) | Executa cada ação pelo Tool Gateway, grava passos duráveis, emite eventos e devolve evidências para a síntese. |
| | `computeRunObservabilityStats(store, user)` | Agrega runs, passos, artefatos e latência. |
| `agents/durableRunEngine.ts` | `DurableRunEngine` | `startRun`, `recordStep`, `saveArtifact`, `completeRun`, `failRun`, `listRuns`, `getRunDetail`, `resumeRunFromCheckpoint`. |
| `agents/killSwitchGuard.ts` | `assertContainment`, `respondIfContained`, `containmentForAgent`, `evaluateContainment` | Bloqueia inferência/handoff/roundtable/sandbox/MCP com kill switch ou agente em quarentena/pausado. |
| `agents/turnContext.ts` | `buildTurnContext` | Monta o contexto de turno único a partir de store/estado (usado pelo HUD e pelo Playground). |
| `agents/agentOwnerScope.ts` | `normalizeOwnerUserId`, `agentMemoryKey`, normalizadores | Escopo por dono e idempotência de legado. |
| `agents/agentPackagePrompt.ts` | `buildAgentPackagePrompt` | Disclosure progressivo SOUL/MEMORY/SKILL/referências. |
| `agents/skillPackage.ts` | `parseSkillPackage`, `extractSkillSections`, `normalizeReferencePath` | Parser/validador do `SKILL.md` e referências. |
| `agents/skillActivation.ts` | `activateSkills` | Seleção determinística de skills por termos do pedido. |
| `services/streamOrchestrator.ts` | `runChatStream(params)` (`:93`) | Turno SSE completo: contenção → orçamento → plano multi-agente → contexto → tool loop → inferência → mídia/artefato → persistência → eventos `run_*`/`done`/`error`. |
| `services/chatCompletionService.ts` | `runChatCompletion`, `runChatCompare` | Inferência síncrona e comparação lado a lado com persistência e telemetria. |
| `services/chatSessionPersistence.ts` | `checkChatRateAndQuota`, `getRequestOwner`, `getRequestUser`, `persistChatTurnRelational` | Rate limit + cota, dono da requisição e gravação do turno em `chat_sessions`/`chat_messages`. |
| `services/chatMediaService.ts` | `resolveNaturalChatMedia(input)` | Detecta intenção e gera imagem/vídeo/planilha no turno. |
| `services/chatArtifactService.ts` | `listDurableRuns`, `getDurableRunStats`, `executeRunSandboxCommand`, `resumeDurableRun`, `getRunArtifactDownload` | Serviços das rotas de runs. |
| `services/modelsInventoryService.ts` | `buildModelsInventoryPayload(req, store)` | Inventário de modelos locais/online para `/models`. |

### 7.5 Control Plane e Tool Gateway

| Módulo | Export | O que faz |
| --- | --- | --- |
| `control-plane/toolGateway.ts` | `invokeCapability(options)` (`:198`) | Pipeline único: capacidade → schema zod → aprovação (existência, decisão, hash, dono, TTL, uso único) → política → execução → undo → auditoria → métrica. |
| | `decideApproval(input)` (`:464`) | Aprova/recusa e reexecuta com o contexto **original** do solicitante. |
| | `hashToolInput(input)` | Hash canônico SHA-256 da entrada (amarra aprovação à capacidade). |
| `control-plane/capabilityRegistry.ts` | `defineCapability`, `registerCapability`, `getCapability`, `listCapabilities`, `capabilityManifest` | Registro declarativo de capacidades (o manifesto tem ~81 entradas; 60 com id `studio.*` nos arquivos de domínio + live/memory/efêmeras). |
| | `registerEphemeralCapability`, `unregisterEphemeralCapability` | Capacidades temporárias (TTL 30 min) usadas pelo tool loop. |
| `control-plane/policyEngine.ts` | `normalizeScopes(role)`, `hasScope(ctx, scopes)`, `evaluatePolicy(input, options)` | Decide `allow` / `review` / `deny` por risco, autonomia, escopos, kill switch e aprovação validada. |
| `control-plane/commandRegistry.ts` | `matchCommand(s)`, `listCommands`, `commandHelp`, `normalizeUtterance`, `resolveModuleId` | 45 comandos de voz/texto com aliases de módulo, pontuação e desambiguação. |
| `control-plane/assistantBridge.ts` | `buildAssistantOrchestration`, `summarizeOrchestration`, `orchestrationInstruction`, `describeOutput`, `tryHandleAssistantControlCommand` | Liga o Modo Assistente ao mesmo plano multi-agente e ao gateway, com intenção pendente/idempotência. |
| `control-plane/liveTransport.ts` | `handleLiveMessage(ws, msg, ctx)` | Protocolo Live do WS: sessão, texto, áudio PCM, barge-in, mute, modo. |
| `control-plane/liveSessionManager.ts` | `openLiveSession`, `getLiveSession`, `listLiveSessions`, `closeLiveSession`, `interruptLiveSession`, `setLiveMuted`, `setLiveMode` | Ciclo de vida da sessão Live (TTL 60 s, token efêmero). |
| `control-plane/contextService.ts` | `captureContext`, `describeContext`, `redactPii` | Contexto de tela sob demanda com redaction de PII. |
| `control-plane/proactivityService.ts` | `suggest`, `configure`, `snooze`, `status` | Decide se pode interromper (quiet hours, snooze, intervalo mínimo). |
| `control-plane/proactivityScheduler.ts` | `startProactivityScheduler`, `runProactivityTick`, `queueProactiveCandidate`, `previewProactivity`, `listProactiveCandidates` | Relógio que transforma aprovações antigas/incidentes em sugestões. |
| `control-plane/memorySummarizer.ts` | `attachSummaryStore`, `summarizeSession`, `getSessionSummary`, `listSessionSummaries` | Resumos duráveis por sessão (`control_plane_session_summaries`). |
| `control-plane/metricsStore.ts` | `attachMetricsStore`, `persistMetric`, `loadPersistedMetrics`, `countPersistedMetrics` | Métricas quentes em memória + histórico SQLite (`control_plane_metrics`). |
| `control-plane/observability.ts` | `summarizeMetrics`, `readTrace`, `detectLoops`, `readCostSummary`, `recordMetric` | Agregação, trace, loops e custo. |
| `control-plane/undoLedger.ts` | `registerUndo`, `performUndo`, `undoLatest`, `listUndo` | Ledger de undo (máx. 100). |
| `control-plane/autonomyGovernor.ts` | `setAutonomyOverride`, `recommendAutonomy`, `listAutonomyOverrides` | Promoção de autonomia baseada em evidência. |
| `control-plane/idempotency.ts` | `claimIdempotencyKey`, `releaseIdempotencyKey`, `stableIdempotencyKey` | Evita executar duas vezes o mesmo comando. |
| `control-plane/pendingIntentStore.ts` | `setPendingIntent`, `resolvePendingValue`, `clearPendingIntent` | Comando aguardando slot de desambiguação. |
| `control-plane/mcpServer.ts` | `handleMcpRequest(payload, ctx)` | JSON-RPC 2.0 mínimo sobre o manifesto, passando pelo gateway. |
| `control-plane/controlPlaneRouter.ts` | `createControlPlaneRouter(deps)`, `buildToolContext(req, options)` | 41 rotas do Control Plane + contexto de ferramenta do usuário. |

### 7.6 Infraestrutura plugável

| Módulo | Export | O que faz |
| --- | --- | --- |
| `infra/infraRegistry.ts` | `createHubInfraRegistry(store, env)` | Instancia e compartilha DB, storage, fila, sandbox e MCP. |
| `infra/databaseAdapter.ts` | `createHubRepositoryAdapter(store, env)` | SQLite WAL por padrão; Postgres + pgvector quando `DATABASE_URL`, com fallback resiliente. |
| `infra/storageAdapter.ts` | `createArtifactStorageAdapter(dataDir, env)` | Disco local confinado (SHA-256) ou S3/GCS/MinIO com SigV4. |
| `infra/queueAdapter.ts` | `createDurableQueueAdapter(store, env)` | Fila durável SQLite ou Redis RESP2. |
| `infra/sandboxRunner.ts` | `validateSandboxCommand(cmd, args)` (`:166`) | Allowlist (`node`, `python3`, `git`, `ls`, `cat`, `wc`, `pwd`), bloqueio de path absoluto/traversal/NUL/`.git`/`.env`/chaves, git só leitura, interpretadores só versão. |
| | `PluggableSandboxRunner.execute(req)` (`:429`) | Executa no workspace confinado por usuário, grava `sandbox_sessions`, aplica timeout (máx. 12 s) e driver Docker/local. |
| | `buildDockerRunArgs`, `probeDockerDaemon`, `HARDENED_DOCKER_ISOLATION_FLAGS` | Args endurecidos do container e probe do daemon. |
| `infra/mcpSupervisor.ts` | `createMcpRuntimeSupervisor(store)` | Handshake/invocação JSON-RPC 2.0 em servidores MCP stdio/HTTP com SSRF guard, allowlist, backoff e logs. |
| `infra/channelsAndScheduler.ts` | `PersistentSchedulerService`, `ChannelGatewayService`, `isValidChannelProvider`, `verifyChannelWebhookToken` | Cron 24/7 (`scheduled_jobs`) e gateway de canais (`channel_bindings`). |

### 7.7 Serviços de domínio

| Módulo | Export | O que faz |
| --- | --- | --- |
| `studios/artifactEngine.ts` | `generateStructuredArtifact`, `runRoundtableDeliberation` | Gera payloads de slides/PDF/pôster e conduz mesa-redonda de agentes. |
| `studios/chatStudioLogic.ts` | `validateMultimodalAttachments`, `estimateInferenceTelemetry`, `buildProjectRagContext`, `extractPromptVariables`, `renderPromptTemplate`, `computeSimpleLineDiff` | Lógica pura do chat (anexos, telemetria, RAG, templates e diff). |
| `studios/spreadsheetServer.ts` | `generateSpreadsheetSpec`, `renderSpreadsheetToXlsxBuffer` | Especificação e renderização XLSX (ExcelJS). |
| `studios/appBuilderServer.ts` | `generateAppBlueprint`, `packageProjectToZipBuffer` | Blueprint de app e empacotamento ZIP. |
| `studios/androidAppServer.ts` | `resolveAndroidMobileConfig`, `packageAndroidProjectToZip` | Config e ZIP do app Android. |
| `studios/githubImporterServer.ts` | `inspectGitHubRepository` | Inspeção real de repo GitHub (API + README). |
| `notebooks/notebookEngine.ts` | `NotebookEngine` (`listFolders`, `createFolder`, `deleteFolder`, `listSources`, `addSource`, `toggleSourceSelected`, `deleteSource`, `searchSourcesHybrid`, `queryFolderWithCitations`, `listDeliverables`, `generateDeliverable`), `ensureNotebookSchema`, `extractTextFromUploadedFile`, `extractReadableTextFromHtml`, `isSafePublicWebUrl` | Pastas de estudo com fontes, busca híbrida, consulta citada e entregáveis. |
| `media/mediaEngine.ts` | `generateStudioImage`, `startStudioVideoJob`, `formatGeminiMediaError` | Imagem (Gemini/OpenAI-compatible) e job assíncrono de vídeo. |
| `media/musicResolver.ts` / `musicPreview.ts` | `resolveYouTubeTrack`, `searchDeezerPreviews` | Resolve música no YouTube e prévia de 30 s no Deezer. |
| `voice/audioSynthesis.ts` | `synthesizeSpeech` | Cascata TTS (Kokoro → Python → Google → ElevenLabs → Cartesia → OpenAI → Edge). |
| `voice/audioTranscription.ts` | `transcribeAudio`, `normalizeAudioMimeType`, `isSupportedAudioMimeType` | Cascata STT (Groq → OpenAI → Gemini → worker) com limite de 10 MB. |
| `voice/ttsEngine.ts` | `splitSpeechSentences`, `formatTextForNaturalSpeech`, `normalizeTtsAudioPayload`, `resolveVoiceFallbackChain` | Catálogo de vozes e utilidades de fala. |
| `voice/liveAudioPcm.ts` / `livePartialTranscription.ts` | `pcmChunksToWav`, `pcmRecentWindow`, `resolvePcmSampleRate`, `transcribePartialWithWorker` | Áudio PCM do Live e transcrição parcial local. |
| `voice/navigationIntent.ts` | `resolveVoiceNavigationAction` | "abre o chat" → ação de navegação. |
| `maestro/maestroEngine.ts` | `routeMaestroCommand`, `buildExcelGenUiDashboard`, `parseAutomationRule`, `shouldCronRuleFireNow`, `selectCascadeTier`, `adaptMaestroPlanOnFailure`, `reflectBeforeDelivery`, `evaluateQuickMathOrConversion` | Roteamento determinístico do Maestro e utilidades de plano/automação. |
| `maestro/assistantLlm.ts` | `generateAssistantReply`, `buildAssistantSystemInstruction`, `normalizeAssistantHistory`, `isAssistantLlmAvailable` | LLM real do HUD quando nenhuma intenção determinística casa. |
| `maestro/assistantSessions.ts` | `ensureAssistantSessionsSchema`, `recordAssistantTurn`, `listAssistantSessions`, `getAssistantSession`, `deleteAssistantSession`, `loadAssistantHistory` | Sessões/mensagens do HUD em tabelas dedicadas. |
| `maestro/automationExecutor.ts` | `ensureAutomationExecutorSchema`, `classifyAutomationAction`, `executeAutomationRule`, `listAutomationOutbox`, `ackAutomationOutboxItem` | Executa regras aprovadas (dados no servidor; ações de dispositivo no outbox). |
| `integrations/integrationsEngine.ts` | `inspectGitHubRepository`, `buildImportedSkillFromGitHub`, `syncFigmaDesignTokens` | Conectores GitHub/Figma. |
| `integrations/domainConnectors.ts` | `fetchBcbSelicSnapshot`, `fetchOpenAlexWorks`, `fetchOpenFoodFactsProduct`, `fetchIbgeIpcaSnapshot`, `fetchArxivPapers`, `fetchPubMedSummary`, `searchYouTubeVideos`, `fetchSpotifyPlaybackState`, `controlSpotifyPlayback`, `fetchTelegramUpdates`, `callHomeAssistantService`, `fetchGmailRecentMessages`, `fetchGoogleCalendarEvents`, `sendDiscordWebhookMessage`, `sendSlackWebhookMessage`, `sendWhatsAppMessage24h`, `verifyWhatsAppSignature`, `ProactivityEngine` | Integrações externas usadas por assistente/Maestro. |
| `mobile/companionPairingEngine.ts` | `createCompanionPairingTicket`, `exchangePairingTicketForDeviceToken`, `authenticateCompanionDevice`, `verifyPersistentDeviceToken`, `listPairedCompanionDevices`, `revokePersistentDeviceByDeviceId`, `buildActionableMobileNotification` | Pareamento e tokens de companion (TTL 90 dias). |
| `mobile/sqliteCompanionTokenStore.ts` | `ensureCompanionDevicesSchema`, `createSqliteCompanionTokenStore` | Persiste tokens só como hash SHA-256. |
| `mobile/companionIdentity.ts` | `attachCompanionIdentity`, `getCompanionCaller` | Identidade restrita do companion (nunca herda o papel do dono). |
| `mobile/remoteDiscovery.ts` | `startRemoteDiscoveryBeacon(httpPort)` | Beacon UDP 41234 com serviço/porta/versão. |
| `system/itTechEngine.ts` | `resolveAllowedAppLaunch`, `resolveSafeOpenPath`, `clampSystemVolume`, `acquireSystemActionLock`/`releaseSystemActionLock`, `sealCalmonVaultPin`/`verifyCalmonVaultPin`, `protectSecretWithWindowsDpapi`/`unprotectSecretWithWindowsDpapi`, `searchWingetPackages`, `runUserModeWindowsDiagnostics`, `buildLockWorkstationCommand` | Operações no SO Windows sempre via allowlist/validação. |
| `python_sidecar/pythonSidecarSupervisor.ts` | `startPythonSidecarSupervisor(options)` (`:293`), `getRegisteredSidecarStatus`, `getRegisteredSidecarSupervisor` | Sobe/reutiliza/reinicia o sidecar com backoff e o encerra no shutdown. |
| `python_sidecar/workerEndpoint.ts` | `resolvePythonWorkerUrl`, `resolvePythonWorkerPort`, `normalizeWorkerUrl` | URL efetiva do worker. |
| `python_sidecar/workerToken.ts` | `ensureWorkerToken`, `readWorkerToken` | Token compartilhado Node ↔ Python. |

---

## 8. Persistência

### 8.1 Onde os dados vivem

| Caminho | Conteúdo |
| --- | --- |
| `SQLITE_DATA_DIR/brain.db` (default `.calmon-brain/brain.db`) | Banco principal SQLite WAL do Cérebro. |
| `brain.db-wal`, `brain.db-shm` | Sidecars do WAL (quarentenados em `backups/` se houver corrupção). |
| `SQLITE_DATA_DIR/backups/` | Backups reais do SQLite e arquivos corrompidos isolados. |
| `SQLITE_DATA_DIR/workspaces/<slug>/` | Workspace por agente: `state.db` (WAL + FTS5 + vetores), `SOUL.md`, `MEMORY.md`, `USER.md`. |
| `SQLITE_DATA_DIR/media/` | Diretório criado pelo store (reservado; os motores atuais mantêm os buffers em memória). |
| `SQLITE_DATA_DIR/spreadsheets/` | Diretório criado pelo store (reservado; o XLSX é mantido em memória até o download). |
| `SQLITE_DATA_DIR/sandbox_workspaces/<usuario>/` | Workspace confinado de execução. |
| `SQLITE_DATA_DIR/vault-pin.secret` | PIN do cofre quando não vem de `calmon_VAULT_PIN`. |
| `SQLITE_DATA_DIR/python-worker/.worker-token` | Token interno Node ↔ Python. |
| `dist/`, `dist-server/` | Build do frontend e bundle do servidor. |

PRAGMAs aplicados na abertura (`server/brain/models.ts:706-716`): `journal_mode=WAL`,
`foreign_keys=ON`, `synchronous=NORMAL`, `busy_timeout=5000`,
`cache_size=-64000`, `temp_store=MEMORY`, `mmap_size=268435456`,
`journal_size_limit=67108864`, `wal_autocheckpoint=1000`.

### 8.2 Tabelas SQLite

As 43 tabelas núcleo (`CORE_SQLITE_TABLES`, `server/brain/models.ts:1101`), as 4
tabelas do workspace (`WORKSPACE_SQLITE_TABLES`) e as 2 tabelas virtuais FTS5
(`memory_chunks_fts`, `chat_messages_fts`) somam os 49 objetos do schema
(47 tabelas + 2 FTS5).

| Grupo | Tabelas |
| --- | --- |
| Identidade & perfis | `brain_identity`, `brain_profiles`, `paired_devices` |
| Agentes & skills | `agents`, `skills`, `agent_skills`, `agent_references`, `agent_cores` |
| Chat | `chat_sessions`, `chat_messages`, `chat_messages_fts` (FTS5), `chat_folders` |
| Conhecimento & workspace | `knowledge_documents`, `agent_workspaces`, `agent_conversation_history` |
| Memória híbrida (workspace) | `memory_entries`, `markdown_memory_files`, `memory_chunks`, `memory_chunks_fts` (FTS5), `memory_embeddings` |
| MCP & filas | `session_lane_jobs`, `mcp_servers`, `mcp_tool_logs` |
| Cofre | `provider_vault_keys` |
| Packs | `installed_packs`, `custom_packs` |
| Estado & tarefas | `app_state_snapshots`, `app_tasks`, `coding_session_messages` |
| Auth | `auth_users`, `auth_sessions` |
| Execução durável | `agent_runs`, `agent_run_steps`, `run_artifacts`, `sandbox_sessions` |
| Agendamento & canais | `scheduled_jobs`, `channel_bindings` |
| Studio extensions | `studio_projects`, `studio_project_documents`, `studio_project_chunks`, `prompt_templates`, `prompt_versions`, `artifact_versions`, `user_quotas`, `usage_ledger`, `studio_module_usage` |
| Workflows & auditoria | `workflows`, `workflow_runs`, `audit_logs` |

Tabelas auxiliares criadas por módulos (idempotentes, fora do DDL núcleo):
`control_plane_metrics`, `control_plane_session_summaries`,
`assistant_sessions`, `assistant_session_messages`,
`assistant_companion_devices`, `assistant_automations`,
`assistant_automation_runs`, `assistant_automation_outbox`,
`assistant_pin_vault`, `assistant_lists`, `assistant_entity_graph`,
`assistant_folders`, `assistant_folder_sources`,
`assistant_folder_deliverables`, `offline_semantic_cache`,
`offline_sync_queue`, `assistant_governance_prefs`, `assistant_privacy_audit`,
`assistant_durable_checkpoints`.

Repositórios × tabelas:

| Repositório | Tabelas que toca |
| --- | --- |
| `repos/authRepo.ts` | `auth_users`, `auth_sessions` |
| `repos/chatRepo.ts` | `chat_sessions`, `chat_messages`, `chat_messages_fts`, `app_tasks`, `coding_session_messages`, `agent_conversation_history` |
| `repos/vaultRepo.ts` | `provider_vault_keys` |
| `repos/agentsRepo.ts` | `agent_cores` |
| `repos/agentPackagesRepo.ts` | `agent_references` |
| `repos/brainProfilesRepo.ts` | `brain_profiles`, `paired_devices` |
| `repos/workspaceMcpRepo.ts` | `agent_workspaces`, `mcp_servers`, `mcp_tool_logs`, `session_lane_jobs` |
| `repos/durableRunsRepo.ts` | `agent_runs`, `agent_run_steps`, `run_artifacts`, `sandbox_sessions`, `scheduled_jobs`, `channel_bindings` |
| `repos/packsRepo.ts` | `installed_packs`, `custom_packs`, `knowledge_documents` |
| `repos/studioExtensionsRepo.ts` | `chat_folders`, `studio_projects`, `studio_project_documents`, `studio_project_chunks`, `prompt_templates`, `prompt_versions`, `artifact_versions`, `user_quotas`, `usage_ledger`, `studio_module_usage`, `chat_sessions` |
| `repos/brainTransferRepo.ts` | `agents`, `skills`, `workflows`, `knowledge_documents`, `audit_logs`, `agent_skills` |
| `repos/maintenanceRepo.ts` | `app_state_snapshots`, `audit_logs`, `chat_messages`, `agent_runs`, `mcp_tool_logs`, `auth_sessions` |

### 8.3 `app_state_snapshots` (namespaces)

Uma linha por namespace (`namespace TEXT PRIMARY KEY`, `payload_json`, `updated_at`),
gravada por `MaintenanceRepository.saveStateNamespace` (`server/brain/repos/maintenanceRepo.ts:28`).

| Namespace | Conteúdo | Quem grava |
| --- | --- | --- |
| `security_flags` | `networkIsolated`, `killSwitchActive`, `vaultLocked`, `piiShieldEnabled`, `quarantinedAgents`, `onboardingCompleted`, `brainAutoDistill` | `systemRouter`, `securityRouter`, `knowledgeRouter`, proxy de escrita |
| `approvals` | Aprovações (teto 500) | `toolGateway`, `systemRouter`, `studiosRouter`, `recordApprovalEntry` |
| `agents_list` | Catálogo de agentes | `agentsRouter`, `packsRouter` |
| `agent_versions` | `Map` de versões serializado | `agentsRouter` |
| `agent_routes` | Rotas de modelo por dono | `agentsRouter` |
| `agent_memories` | Memórias por dono/agente | `agentsRouter` |
| `skills_list` | Catálogo de skills | `skillsRouter`, `packsRouter`, `integrationsRouter` |
| `knowledge_docs` | Documentos de conhecimento | `knowledgeRouter`, `integrationsRouter` |
| `brain_memories` | Segundo Cérebro (250-300 recentes) | `knowledgeRouter`, `workflowsRouter`, `streamOrchestrator` |
| `saved_workflows` / `workflow_runs` | Fluxos e execuções | `workflowsRouter` |
| `workspace_projects` | Projetos | `workspaceRouter` |
| `ide_files` / `ide_checkpoints` | Arquivos e checkpoints da IDE | `workspaceRouter` |
| `project_memories` | Memórias por projeto | `workspaceRouter` |
| `telemetry_records` | Telemetria de inferência (500) | serviços de chat/stream, `systemRouter` |
| `integration_connectors` / `context_sets` | Conectores e context sets | `integrationsRouter` |
| `mock_endpoints` | Mock server | `studiosRouter` |
| `push_bridge_config` | Config de push | `voiceCompanionRouter` |
| `permissions_matrix` / `sentinel_incidents` | Matriz e incidentes | `securityRouter` |
| `performance_mode` | Modo de performance | `systemRouter` |
| `webhooks_config` | Webhooks | `systemRouter` |
| `local_security` | PIN/biometria local | `authRouter` |
| `user_profiles` / `learning_progress` | Perfis e progresso | `persistAllUsersAndProfiles` |
| `token_quota_buckets` | Consumo de tokens por chave | `tokenQuotaManager` |
| `pack_registry_cache` | Cache do registro de pacotes | `packsRouter` |
| `users` | Formato legado (migrado para `auth_users`) | `migrateUsersSnapshotIfNeeded` |

### 8.4 Backups e retenção

- **Backups**: `POST /system/backup` e `POST /brain/backup` geram backup do SQLite em
  `backups/`; arquivos corrompidos também são quarentenados ali.
- **Checkpoint**: `checkpointPassive()` a cada 5 min (PASSIVE) e `wal_checkpoint(TRUNCATE)`
  no shutdown/limpeza.
- **Retenção**: job diário (`SQLITE_RETENTION_DAYS`, default 90) remove `audit_logs`,
  `chat_messages` (preservando sessões `pinned = 1`), `agent_runs` finalizados,
  `mcp_tool_logs` e `auth_sessions` expiradas, seguido de `PRAGMA optimize` e checkpoint.

---

## 9. Integrações (quem chama quem)

| Direção | Mecanismo | Arquivos/rotas |
| --- | --- | --- |
| **Node → Axum** | Proxy HTTP em `127.0.0.1:CALMON_AXUM_PORT` com credencial e headers `X-Calmon-*` | `server.ts` (reads com `CALMON_USE_AXUM`, writes com `CALMON_RUST_WRITES`) |
| **Axum → Node** | `POST /internal/realtime/broadcast` (loopback + token) para entregar eventos aos WS; o Axum também lê os snapshots SQLite | `server.ts:628-693` |
| **Node → Python** | Supervisor uvicorn (processo) + HTTP `/health`, `/rag`, `/tts`, `/embeddings` com `X-Worker-Token`; fallback stdio JSON-RPC com `python_worker.py` | `python_sidecar/*`, `brain/pythonWorkerHttpClient.ts`, `brain/pythonWorkerBridge.ts` |
| **Node → provedores de IA** | Gemini (`@google/genai`), Ollama (HTTP local), provedores externos OpenAI-compatible/Anthropic com credencial do cofre | `providers/hybridAiEngine.ts`, `providers/providerEngine.ts` |
| **Node → SO** | PowerShell/execFile com allowlist (winget, volume, clipboard, DPAPI, lock) | `system/itTechEngine.ts`, `routes/remoteControlRouter.ts` |
| **Node → frontend** | HTTP JSON, SSE (`text/event-stream`) e WS `/ws` | `server.ts`, `services/streamOrchestrator.ts` |
| **Node → Postgres/Redis/S3/Docker** | Adaptadores plugáveis quando as envs existem | `server/infra/*` |
| **Node → GitHub/Figma/YouTube/Spotify/Home Assistant/Telegram/WhatsApp/BCB/OpenAlex/PubMed/OpenFoodFacts** | HTTP externo | `server/integrations/*`, `server/media/*` |

---

## 10. Pendências (o que ainda só existe no Node)

Segundo `ADR-017` e `PLANO_FASE4_AXUM` (o código confirma o estado):

1. **Runtime de IA/streaming** — o grupo maior: `/chat`, `/chat/stream`, `/chat/compare`,
   `/chat/runs/:runId/resume`, `/assistant/command(/stream)`, `/agents/:role/task`,
   `/playground`, `/workflows/:id/run`, `/office/roundtable`, `/artifacts/generate`,
   `/coding/run/stream`. Existem equivalentes Axum sob flags (`CALMON_RUST_ASSISTANT_LOOP`,
   `/chat/stream` do Axum), mas o `/chat/stream` do Express segue como caminho de produção
   por padrão.
2. **Binários/multipart** — export/import de pacotes de agente (ZIP), download de artefatos,
   export ZIP de workspace, `apps/:id/download`, `android-app/package.zip`, geração XLSX,
   uploads e PDFs.
3. **Execução no SO (`remote-control`)** — `system-action`, `ring`, `battery` (aprovação em
   memória + WS) permanecem no Express.
4. **Criptografia do cofre** (`models`, `auth/local-security`) — AES-256-GCM, cookie
   HttpOnly, PIN selado por DPAPI.
5. **Voz real** — TTS/STT em cascata, áudio PCM do Live, parciais, ZIP do app Android.
6. **Mídia gerativa** — imagem/vídeo/planilha e seus stores em memória.
7. **Memória viva do processo** que o Axum não tem: `serverState` (agentes, chat, mídia,
   pareamento), `controlPlaneState`, clientes WS, ledger de undo, aprovações, métricas
   quentes, sessões Live.
8. **Schedulers em processo** — proatividade, notificações do assistente, daemon do
   scheduler 24/7 e gateway de canais.
9. **Worker Python** (ADR-007): continua em Python por ecossistema de modelos; o Node é
   quem o supervisiona hoje.
10. **Shell desktop** — Tauri 2 é o único shell suportado; Axum é a porta pública
    e Express permanece como fallback interno durante a migração de domínios.

Critério de retirada do Node (ADR-017): todos os grupos migrados, contratos de
equivalência verdes e 72 h de monitoramento.
