# Servidor Principal, Rotas e Estado (`server.ts`, `server/routes/`, `server/state/`, `server/services/`)

## 1. Entrypoint e Configurações na Raiz

| Arquivo | Responsabilidade |
| :--- | :--- |
| `server.ts` | Entrypoint Express 5 + WebSocket `/ws` + Vite middleware (dev) / `dist/` (prod); monta 22 roteadores em `/api/v1/*`, probes `/livez` e `/readyz`, discovery UDP e supervisor do sidecar Python. |
| `package.json` | Manifest (`jarvis-dashboard` v3.2.0), scripts de dev/build/test, dependências e config `electron-builder`. |
| `tsconfig.server.json` | Config TypeScript do backend (`include: ["server.ts", "server/**/*.ts"]`, `exclude: ["server/**/*.test.ts"]`). |
| `Dockerfile` | Build multi-stage Node 22 Alpine para produção com usuário não-root e healthcheck. |
| `docker-compose.yml` | Stack completa: `brain`, `postgres` (`pgvector`), `redis`, `ollama`, `python-worker`, `go-gateway`. |
| `.env.example` | Modelo de variáveis de ambiente suportadas (sem segredos). |

---

## 2. `server/routes/` — Roteadores REST (`/api/v1/*`)

| Arquivo | Rotas e Responsabilidade |
| :--- | :--- |
| `index.ts` | Re-exporta os 15 roteadores centrais. |
| `authRouter.ts` | Login, registro, bootstrap admin, `/auth/me`, troca de senha e logout. |
| `systemRouter.ts` | `/health`, recursos do host, logs do servidor, controle do sidecar Python e análise de arquitetura. |
| `chatRouter.ts` | Streaming SSE de chat, sessões, histórico, comparação de modelos, tool loop e runs duráveis. |
| `agentsRouter.ts` | CRUD de agentes, versões, histórico, skills e rotas de delegação. |
| `modelsRouter.ts` | Inventário de modelos, cofre de chaves, configuração híbrida, diagnósticos, arena e Hugging Face. |
| `workspaceRouter.ts` | Projetos do workspace, leitura/escrita confinada de arquivos, rollback, export ZIP e webhooks. |
| `skillsRouter.ts` | Listagem, criação, toggle, atribuição de skills e importação ECC. |
| `packsRouter.ts` | Pacotes modulares, instalação/desinstalação, Pack Studio Admin e aplicação de updates. |
| `knowledgeRouter.ts` | Documentos do Segundo Cérebro, upload, indexação de pastas, busca semântica e federação. |
| `integrationsRouter.ts` | Conectores GitHub/Figma/HuggingFace e Context Sets. |
| `workflowsRouter.ts` | CRUD e execução de workflows visuais. |
| `securityRouter.ts` | Aprovações humanas, kill switch, auditoria, CyberShield, CVE scan e Red Team. |
| `voiceCompanionRouter.ts` | TTS, STT, briefing diário, conversa por voz, push notifications e companion. |
| `assistantRouter.ts` | API do HUD do Assistente (Maestro, Pomodoro, música, cards). |
| `maestroRouter.ts` | Playbooks, roteamento e GenUI do Maestro. |
| `notebooksRouter.ts` | CRUD de cadernos, fontes e geração de entregáveis. |
| `studiosRouter.ts` | Mock server, SQL playground e runner de testes de projetos. |
| `studioExtensionsRouter.ts` | Pastas de chat, `studio_projects` com RAG PDF/DOCX, biblioteca de prompts e cotas de equipe. |
| `mediaRouter.ts` | Geração de imagens, jobs de vídeo, planilhas Excel e resolução de música. |
| `remoteControlRouter.ts` | Controle remoto (mídia, mouse/teclado, apps permitidos, bloqueio de tela) com `executeRemoteInput`. |
| `syncRouter.ts` | Sincronização delta de estado/offline entre dispositivos. |
| `routes.test.ts` / `backendOptimization.test.ts` / `packageUpdates.test.ts` | Testes de contrato, RBAC, 404 estruturado, persistência pós-restart e updates de pacotes. |

---

## 3. `server/state/` — Estado em Memória, Sessões e Telemetria

| Arquivo | Responsabilidade |
| :--- | :--- |
| `serverState.ts` | Singleton `serverState`, helpers de estado e re-exportação da camada de estado. |
| `authSessionManager.ts` | Contas (`users`), sessões (`sessions`), PBKDF2/scrypt, RBAC (`permissionsForRole`) e guardas CSRF. |
| `hardwareDetector.ts` | `detectRealMachineHardwareProfile`: detecta CPU, RAM, GPU e Ollama do host. |
| `providerVaultHelpers.ts` | `readVaultCookieEnvelope`, `syncVaultHttpOnlyCookie`, `resolveExternalCredentialForRequest`. |
| `statePersistence.ts` | `hydrateStateFromSqlite`, `persistStateNamespace`, `persistAllUsersAndProfiles`. |
| `telemetryLogger.ts` | `realtimeClients`, `broadcastRealtimeEvent`, `createServerLogEntry`. |
| `tokenQuotaManager.ts` | Controle de cota diária por chave de API e rotação automática em rate limit. |
| `types.ts` | Interfaces compartilhadas (`UserAccount`, `SessionRecord`, `AgentServerRecord`, `StoredChatSession`, etc.). |

---

## 4. `server/services/` — Serviços Auxiliares de Domínio

| Arquivo | Responsabilidade |
| :--- | :--- |
| `chatMediaService.ts` | `resolveNaturalChatMedia`: detecta pedidos naturais de imagem/vídeo/planilha no chat e gera o ativo. |
| `modelsInventoryService.ts` | `buildModelsInventoryPayload`: consolida modelos locais (Ollama) + nuvem (Gemini/externos) e chaves da sessão. |

