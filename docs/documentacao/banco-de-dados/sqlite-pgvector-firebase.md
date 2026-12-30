# Banco de Dados, Memória Híbrida e RAG (SQLite local-first)

## 1. `server/brain/` — Núcleo SQLite WAL, Vetores e Repositórios

| Arquivo | Responsabilidade |
| :--- | :--- |
| `models.ts` | DDL completo das tabelas SQLite WAL + índices FTS5 (`BrainIdentityModel`, `BrainProfileModel`, `PairedDeviceModel`, `AgentModel`, `SkillModel`, `WorkflowModel`, `KnowledgeDocumentModel`, `AuditLogModel`, etc.). |
| `sqliteBrainStore.ts` | Fachada concreta do Cérebro (`createLocalSqliteBrainStore`, `LocalSqliteBrainStore`): identidade, saúde/uptime, cache de statements e inicialização dos repositórios. |
| `brainStoreFacade.ts` | Delegações públicas por domínio (perfis, transferência, workspaces/MCP, cofre, pacotes, agentes, auth, chat, runs) para os repositórios SQLite. |
| `sqliteBrainSchema.ts` | DDL/migrations versionadas, recuperação de banco corrompido em `backups/`, abertura WAL e seeds iniciais. |
| `repos/*` | Repositórios SQLite por domínio (`authRepo`, `chatRepo`, `vaultRepo`, `packsRepo`, `agentsRepo`, `brainProfilesRepo`, `brainTransferRepo`, `workspaceMcpRepo`, `maintenanceRepo`, etc.). |
| `brainRouter.ts` | `createBrainRouter`: expõe `/api/v1/brain/*` (perfis, memória Markdown, busca híbrida, lanes, servidores MCP, backups, `.calmon-pack`). |
| `brainServer.ts` | `resolveDeploymentOptions`, `buildDualModeBundleZip`, `probeBrainHealth`. |
| `architectureAnalyzer.ts` | `analyzeProjectArchitecture`: escaneia o repositório, classifica camadas e detecta padrões arquiteturais. |
| `hermesDaemon.ts` | `scheduleHermesDistill`: fila assíncrona pós-conversa que extrai fatos e preferências em segundo plano. |
| `offlineBrainEngine.ts` | `OfflineBrainEngine`, `redactSensitivePiiForCloud`, `evaluateFeatureShedding`, `routeOfflineIntentBySimilarity`: cache semântico offline e fila de sincronização delta. |
| `pgvectorSchema.ts` | `PGVECTOR_MIGRATION_SQL` e `inspectPostgresReadiness`: DDL idempotente PostgreSQL + índice vetorial HNSW. |
| `projectSemanticRag.ts` | Extração segura de `.docx` (JSZip anti zip-bomb) e `.pdf` (`extractTextFromDocxBuffer`, `extractTextFromPdfBuffer`, `extractProjectDocumentText`) + `chunkDocumentForRag`. |
| `pythonWorkerBridge.ts` | `PythonWorkerBridge`: comunicação JSON-RPC NDJSON via `stdio` (`shell: false`) com `python_worker.py`. |
| `pythonWorkerHttpClient.ts` | `callPythonWorkerJson`: cliente HTTP leve para o FastAPI Worker (porta `8001`). |
| `python_worker.py` | Worker Python 3.11 embarcado (tokenização, vetor local, chunking Markdown, FTS5, extração Hermes). |
| `sessionLaneQueue.ts` | `SessionLaneQueue`: fila FIFO por sessão garantindo escritor único no SQLite. |
| `workspaceMemoryStore.ts` | `WorkspaceMemoryStore`: diretório confinado por agente (`state.db`, `SOUL.md`, `MEMORY.md`, `USER.md`) com `resolveConfinedPath`. |
| Testes | `architectureAnalyzer.test.ts`, `offlineBrainEngine.test.ts`, `polyglotBrain.test.ts`, `projectSemanticRag.test.ts`, `sqliteBrainStore.test.ts`. |

---

## 2. `server/brain/repos/` — Repositórios SQLite de Domínio

| Arquivo | Tabelas / Escopo |
| :--- | :--- |
| `agentsRepo.ts` | `AgentsRepository`: `agent_cores` e sincronização de `SOUL.md` / `MEMORY.md`. |
| `authRepo.ts` | `AuthRepository`: `auth_users` e `auth_sessions`. |
| `chatRepo.ts` | `ChatRepository`: sessões de chat, mensagens, tarefas, coding e versões de agentes. |
| `durableRunsRepo.ts` | `DurableRunsRepository`: `agent_runs`, `agent_run_steps`, `run_artifacts`, sandbox, cron jobs e bindings de canais. |
| `packsRepo.ts` | `PacksRepository`: `installed_packs`, `custom_packs` e documentos de conhecimento. |
| `studioExtensionsRepo.ts` | `StudioExtensionsRepository`: pastas de chat, `studio_projects`, documentos RAG, prompts versionados, versões de artefatos e cotas. |
| `vaultRepo.ts` | `VaultRepository`: `provider_vault_keys` e logs de auditoria. |
| `statementCache.ts` | `createStatementCache`: cache de prepared statements por conexão SQLite. |
| `repoUtils.ts` | `nowIso` e `safeJsonParse`. |

---

## 3. Identidade e perfil local (sem Firebase)

O Calmon Studio não utiliza Firebase Auth, Firestore, sincronização familiar em nuvem ou login Google externo.

- `auth_users`: contas locais e hashes de senha.
- `auth_sessions`: sessões locais persistidas.
- `user_profiles` e `learning_progress`: perfil e progresso associados à aplicação local.
- `app_state_snapshots`: estado local versionado, incluindo a configuração de segurança local.

O frontend usa a API local e armazenamento com escopo de perfil. A identidade não depende de um UID Firebase nem de serviços remotos.

