# calmon AI Hub — Documentação de Arquitetura do Sistema (`v3.2.0`)

> Plataforma full-stack pessoal de orquestração multi-agente, engenharia de software, memória híbrida (FTS5 + vetores + Markdown editável), modelos locais e nuvem (BYOK criptografado), voz e microsserviços poliglotas.

---

## 1. Visão Geral & Stack Tecnológica

O projeto adota uma **arquitetura dual-mode** (roda localmente **sem Docker** com SQLite WAL nativo, ou em **stack completa Docker Compose** com PostgreSQL + `pgvector`, Redis, Ollama, Worker Python e Gateway Go).

| Camada | Tecnologias | Responsabilidade |
| :--- | :--- | :--- |
| **Frontend (SPA)** | React 19, TypeScript 5.7, Vite 6, Lucide Icons, Recharts, QRCode | Interface Obsidian Studio com 32 módulos de domínio (`src/features/`), streaming SSE/fetch e voz. |
| **Design System** | CSS puro com Custom Properties (`src/index.css`) — **Obsidian Studio** | Paleta escura cool-obsidian, acento único laranja calmon (`#f97316`), bordas hairline `1px` e tipografia tabular. |
| **Backend Principal ("Cérebro")** | Node.js 22+, Express 5, `tsx`, WebSockets (`ws`), `@google/genai`, `node:sqlite` | 489 declarações de rota `/api/v1/*` (+1 `router.all`) em ~24 routers, autenticação de sessão, cofre criptografado AES-256-GCM + Cookie `HttpOnly`, roteamento multi-provedor e geração de artefatos (`exceljs`, `jspdf`, `pptxgenjs`, `jszip`). |
| **Banco Local (Padrão)** | SQLite WAL + **FTS5** + vetores (`.calmon-brain/brain.db`) + Markdown (`MEMORY.md`, `SOUL.md`) | 47 tabelas + 2 FTS5 (49 objetos), 38 índices e 3 triggers; busca híbrida lexical + semântica, filas seriais por sessão e backups em disco. |
| **Nuvem / Identidade** | Firebase SDK 13 (`firebase/firebase-blueprint.json`, `firebase/firestore.rules`) | Autenticação Google, identidade do assistente, perfis privados isolados e memórias compartilhadas por família (*households*). |
| **Worker Python (RAG)** | Python 3.11, FastAPI, Uvicorn, SQLAlchemy, LangChain, LangGraph, Sentence-Transformers, ChromaDB | Serviço dedicado (`services/python-worker`, porta `8001`) + ponte local (`server/brain/python_worker.py`) compatível com OpenClaw. |
| **Gateway & Crawler Go** | Go 1.23 (`services/go-gateway`, porta `8080`, stdlib `net/http`) | Proxy reverso de alta concorrência, rate limiting, health checks agregados e crawler web assíncrono. |
| **Testes & Verificação** | `node:test` via `npx tsx --test`, TypeScript (`tsc --noEmit`), Playwright | Testes unitários determinísticos de lógica pura e backend + testes de regras Firestore + E2E. |

> **Estado atual (v3.2.0):** o **Electron** (`electron/main.mjs` + `electron/preload.cjs`) é o shell desktop oficial; o shell **Tauri** (`src-tauri/`) é o alvo do 4.0, em migração gradual (ADR-005 / ADR-006). No backend, o **Express** (`server.ts` + `server/`) convive com a API **Axum** (`src-rust/`) em migração gradual por domínio. A PWA foi removida do frontend (sem `vite-plugin-pwa` nem `src/shared/pwa`).

---

## 2. Estrutura de Pastas e Arquivos

```text
/
├── server.ts                         # Servidor Express + Vite middleware (dev) / dist (prod) + WS (/ws) + 489 declarações de rota /api/v1/*
├── vite.config.ts                    # Vite 6 + React (sem PWA) + proteção HMR/WS desabilitado
├── index.html                        # Entry HTML + meta/OG (fontes locais: src/styles/fonts.css + public/fonts/*.woff2)
├── package.json                      # Scripts dev/start/build/lint/test e dependências (v3.2.0)
├── Dockerfile                        # Multi-stage Node 22 Alpine (build + runner não-root + healthcheck)
├── docker-compose.yml                # Stack completa: Brain API, Postgres pgvector, Redis, Ollama, Python Worker, Go Gateway
├── electron/                         # Shell desktop oficial (main.mjs, preload.cjs)
├── firebase/                         # firebase-blueprint.json (schema Firestore), firestore.rules (RBAC/ownerId), firebase-applet-config.json
├── src-tauri/                        # Shell Tauri 2 (alvo do 4.0, em migração)
├── src-rust/                         # API Axum (Rust) em migração gradual
├── docs/referencia/                  # Documentação: ARCHITECTURE.md, security_spec.md, ADRs e auditorias
├── .env.example                      # Modelo de variáveis de ambiente (sem segredos)
│
├── server/                           # Motores e módulos do Backend Node.js/TypeScript
│   ├── loadEnv.ts                    # Carregamento de variáveis de ambiente
│   ├── providers/                    # providerEngine.ts (AES-256-GCM, Cookie HttpOnly, anti-SSRF, ping), hybridAiEngine.ts, modelRouting.ts, providerCapabilities.ts
│   ├── routes/                       # Routers Express por domínio (~24 routers, 489 declarações de rota)
│   ├── studios/                      # artifactEngine.ts, appBuilderServer.ts, androidAppServer.ts, githubImporterServer.ts, spreadsheetServer.ts
│   ├── media/                        # mediaEngine.ts, musicResolver.ts, musicPreview.ts
│   ├── integrations/                 # integrationsEngine.ts, domainConnectors.ts
│   ├── infra/                        # Adaptadores Postgres, Redis, S3/GCS, sandbox, MCP e canais
│   ├── security/, state/, system/, voice/, agents/, control-plane/, maestro/, notebooks/, mobile/, python_sidecar/, services/
│   └── brain/                        # Núcleo do Cérebro SQLite WAL + OpenClaw/Hermes/GrokBot
│       ├── models.ts                 # DDL completo (47 tabelas + 2 FTS5 + 38 índices + 3 triggers) e tipos do Cérebro
│       ├── sqliteBrainStore.ts       # Fachada concreta do Cérebro (414 linhas): identidade, saúde e delegação
│       ├── brainStoreFacade.ts       # Delegações públicas por domínio para os repositórios SQLite
│       ├── sqliteBrainSchema.ts      # DDL, migrations versionadas, recuperação de corrupção e seeds
│       ├── repos/                    # Repositórios por domínio (auth, chat, vault, packs, agentes, perfis, transferência, MCP, manutenção)
│       ├── workspaceMemoryStore.ts   # Memória editável MEMORY.md / SOUL.md + busca híbrida FTS5 + vetores + confinamento
│       ├── sessionLaneQueue.ts       # Fila serial por sessão (single-writer lane queue)
│       ├── pythonWorkerBridge.ts     # Ponte Node -> Worker Python local/remoto
│       ├── python_worker.py          # Script Python embarcado para fallback local
│       └── brainRouter.ts            # Rotas /api/v1/brain/* (perfis, memória, lanes, MCP)
│
├── services/                         # Microsserviços Poliglotas (Docker / VPS)
│   ├── python-worker/                # FastAPI + LangChain/LangGraph + ChromaDB + SQLAlchemy (porta 8001)
│   │   ├── app/{main,config,rag_graph,vector_store}.py
│   │   ├── requirements.txt
│   │   └── Dockerfile
│   └── go-gateway/                   # Gateway reverso de alta concorrência + Crawler Go 1.23 (porta 8080)
│       ├── main.go
│       ├── go.mod
│       ├── internal/{config,proxy,middleware,crawler}/
│       └── Dockerfile
│
└── src/                              # Frontend React 19 + TypeScript (Feature-Sliced)
    ├── main.tsx, App.tsx, router.ts, api.ts, types.ts, index.css
    ├── context/AssistantIdentityContext.tsx
    ├── hooks/{useChatStream,useWakeWordListener}.ts
    ├── data/agentsCatalog.ts
    ├── styles/                       # Tokens de tema e módulos CSS (fonts.css, tokens.css, design-system.css, ...)
    ├── shared/
    │   ├── layout/{AppTopBar,PageHeader,PageShell,StateFeedback}.tsx
    │   ├── navigation/{PrimaryRail,DynamicIsland,AgentDock,LaunchpadOverlay}.tsx
    │   ├── common/{Modal,ConfirmDialog,CommandPalette,Toast,CodeViewer,DiffViewer,ApprovalPromptHost,UserProfileModal,SetupWizardModal,MascotAvatar}.tsx
    │   └── state/appBus.ts           # Barramento tipado de eventos
    ├── services/
    │   ├── api/                      # 28 módulos tipados de chamada REST (/api/v1/*)
    │   ├── providers/                # providerHealthMetrics.ts, providerPingValidation.ts, hardwareAdvisor.ts
    │   ├── security/                 # secureVaultCrypto.ts, sentinelSecurity.ts, localSecurity.ts, firebase.ts, accountScope.ts
    │   ├── chat/                     # sessionTransport.ts, sessionHelpers.ts, chatModels.ts, chatHistoryPersistence.ts
    │   ├── desktop/                  # desktopBridge.ts, electronAdapter.ts, tauriAdapter.ts
    │   └── assistant/, brain/, agents/, store/, studios/, system/, voice/, mobile/  # Motores puros por domínio (+ *.test.ts)
    └── features/                     # 32 módulos de telas
        ├── auth/                     # AuthGate (login, cadastro, Google)
        ├── overview/                 # Painel inicial + gráficos Recharts
        ├── chat/                     # ChatMaster, streaming, Markdown, ArtifactCanvas, histórico
        ├── settings/                 # SettingsView, ThirdPartyApiKeysCard, ProviderConnectionHealthStrip
        ├── models/                   # Gestor de Modelos, KeyVault, Arena, HuggingFace, Hardware Advisor
        ├── brain/                    # BrainServerHubView, memória Markdown, MCP, lanes Python
        ├── agents/                   # Central de Agentes, criador, templates, playground, rotas
        ├── knowledge/                # Segundo Cérebro, mapa mental, documentos, federação de assistentes
        ├── workflows/                # Editor visual de fluxos multi-agente
        ├── tasks/                    # Gerenciador de tarefas
        ├── coding/                   # Coding Agent + IDE workspace
        ├── workspace/                # Projetos locais, viewer de arquivos, webhooks
        ├── studio/ & studios/        # App Builder, Creative Media, Backend, Design e Quality Studios
        ├── security/ & approvals/    # Sentinel SOC, DevSecOps, matriz de permissões, aprovações humanas
        └── hardware/, companion/, mobile/, github/, office/, skills/, usage/, logs/, executive/, learning/
```

---

## 3. Arquitetura de Banco de Dados

### A. SQLite Local (`node:sqlite` em modo WAL — `.calmon-brain/brain.db`, default do código; o runtime em disco deste checkout ainda usa o legado `.jarvis-brain/brain.db`)
Definido em `server/brain/models.ts` com **47 tabelas + 2 FTS5 (49 objetos), 38 índices e 3 triggers** (contagem: `Select-String -Path server/brain/models.ts -Pattern 'CREATE TABLE'` → 47; `'CREATE VIRTUAL TABLE'` → 2; `'CREATE INDEX'` → 38; `'CREATE TRIGGER'` → 3):

1. **Identidade & Perfis**: `brain_identity`, `brain_profiles`, `paired_devices`
2. **Conversas & Especialistas**: `chat_sessions`, `chat_messages`, `agents`, `skills`, `agent_skills`
3. **Memória Híbrida & Documentos (OpenClaw / Hermes)**:
   - `knowledge_documents`, `agent_workspaces`
   - `markdown_memory_files` (`MEMORY.md`, `SOUL.md` editáveis por workspace)
   - `memory_entries`, `memory_chunks`, `memory_chunks_fts` *(Virtual Table FTS5 para busca lexical BM25)*, `memory_embeddings` *(vetores para busca semântica)*
4. **Orquestração, Filas & Protocolo MCP**: `workflows`, `workflow_runs`, `session_lane_jobs`, `mcp_servers`, `mcp_tool_logs`
5. **Segurança, Auditoria & Cofre**:
   - `audit_logs`
   - `provider_vault_keys` — credenciais criptografadas em **AES-256-GCM** (`encrypted_api_key`), `masked_key`, `base_url`, `default_model`, `is_default`, e telemetria real de saúde (`last_tested_at`, `last_test_status`, `last_test_message`, `last_latency_ms`, `last_status_code`).

### B. Firebase Firestore (`firebase/firebase-blueprint.json` + `firebase/firestore.rules`)
- `/users/{userId}` (`UserIdentity`): nome do assistente, saudação, modo (`simple`/`engineering`), tema.
- `/users/{userId}/private/{docId}` (`UserPrivateProfile`): dados privados (PII) e diretrizes de resposta (restrito ao dono/admin).
- `/households/{householdId}` + `members/{memberId}` + `shared_memories/{memoryId}`: colaboração familiar entre assistentes.
- `/admins/{adminId}`: controle RBAC de administradores.

### C. Stack Docker de Produção (`docker-compose.yml`)
- **PostgreSQL 16 + `pgvector`** (`calmon-brain-db`) + **Redis 7 AOF** (`calmon-brain-redis`) + **ChromaDB** (no Python Worker) + **Ollama** (perfil `local-ai`).

---

## 4. Fluxos Críticos & Principais Funções

### Cofre de Chaves de Terceiros, Ping Pré-Salvamento & Saúde de Conexão
1. **Armazenamento Seguro**:
   - `PUT /api/v1/settings/provider-keys/:provider` valida a URL HTTPS (`validateProviderBaseUrl`, anti-SSRF), criptografa a chave com **AES-256-GCM** (`encryptProviderSecret`), persiste em `provider_vault_keys` e sela o envelope em **Cookie HttpOnly** (`calmon_provider_vault`).
   - No navegador, `scrubLegacyPlaintextApiKeys()` remove qualquer resquício antigo em `localStorage` e `saveEncryptedSessionVaultMeta()` armazena apenas metadados criptografados via **Web Crypto API (AES-GCM 256-bit)**.
   - Google Gemini permanece **100% gerenciado no servidor** via `GEMINI_API_KEY`.
2. **Validação Pré-Salvamento (Ping)**:
   - `POST /api/v1/settings/provider-keys/:provider/test` executa chamada leve `GET .../models` diretamente do backend (`testExternalProviderConnection`), oculta qualquer chave ecoada em mensagens de erro e devolve `ok`, `status_code`, `latency_ms`, `endpoint_host` e `models_detected`.
   - `providerPingValidation.ts` compara um fingerprint não-reversível FNV-1a da chave/URL digitada para impedir salvamento acidental sem ping quando o modo *"Validar (ping) antes de salvar"* está ativo (com opção manual *"Salvar mesmo assim"*).
3. **Monitoramento de Latência & Saúde**:
   - `POST /api/v1/settings/provider-keys/health` executa sondagens reais em paralelo para **todos os provedores configurados** + Google Gemini (`testGeminiServerConnection` usando cabeçalho `x-goog-api-key`), persistindo `last_latency_ms` e `last_status_code` no SQLite.
   - `ProviderInlineHealthBar` (logo abaixo de cada seletor `Modelo Padrão`) e `ProviderConnectionHealthStrip` (matriz consolidada abaixo dos seletores) classificam cada provedor com `classifyProviderHealth()` em 5 níveis (`Excelente ≤ 350 ms`, `Estável ≤ 900 ms`, `Lenta > 900 ms`, `Erro`, `Aguardando medição`) usando 4 barras de sinal + barra proporcional + números tabulares.

---

## 5. Design System — "Obsidian Studio" (`src/index.css`)

- **Superfícies Cool Obsidian**: `#0b0d12` (`--bg-primary`), `#10131a` (`--bg-secondary`), `#141821` (`--bg-tertiary`), `#181d27` (`--bg-surface`).
- **Acento Único**: Laranja calmon `#f97316` (`--accent-color`), `#d9480f` (`--accent-btn`), `#fb923c` (`--accent-light`).
- **Estados Semânticos** *(sempre acompanhados de texto/ícone, nunca apenas cor)*: Verde `#22c55e`/`#4ade80`, Âmbar `#f59e0b`/`#fbbf24`, Vermelho `#ef4444`/`#f87171`.
- **Tipografia**: `Plus Jakarta Sans` (títulos), `DM Sans` (corpo), `JetBrains Mono` + `font-variant-numeric: tabular-nums` (latências, modelos, códigos e tabelas).
- **Layout**: Rail esquerdo (`244px` / `68px`), Topbar/Dynamic Island (`52px`), Dock direito (`56px`), elevação em nível único com bordas hairline `1px rgba(255,255,255,0.08)` e zero clutter de pills estáticos.
