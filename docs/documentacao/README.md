# Calmon Studio (calmon AI Hub) — Documentação Modular (`v3.2.0`)

Documentação completa do projeto dividida por camada, pasta e arquivo.

## Índice de Pastas

| Pasta | Arquivo | Conteúdo |
| :--- | :--- | :--- |
| `fluxos/` | [fluxos-principais.md](./fluxos/fluxos-principais.md) | Fluxos de Boot, Auth/Cofre/RBAC, Chat/RAG/Tool Loop, Voz/Maestro e Mobile/Remote (com diagramas Mermaid). |
| `servidor/` | [servidor-e-rotas.md](./servidor/servidor-e-rotas.md) | `server.ts`, configs raiz (`package.json`, `Dockerfile`, `docker-compose.yml`), `server/routes/`, `server/state/` e `server/services/`. |
| `backend/` | [agentes-provedores-seguranca.md](./backend/agentes-provedores-seguranca.md) | `server/agents/`, `providers/`, `security/`, `maestro/`, `media/`, `mobile/`, `notebooks/`, `studios/`, `integrations/`, `system/`, `voice/`. |
| `banco-de-dados/` | [sqlite-pgvector-firebase.md](./banco-de-dados/sqlite-pgvector-firebase.md) | `server/brain/` (`models.ts`, `sqliteBrainStore.ts`, `repos/*`, `workspaceMemoryStore.ts`, `pgvectorSchema.ts`) e Firestore (`firestore.rules`). |
| `infra/` | [infraestrutura-e-microsservicos.md](./infra/infraestrutura-e-microsservicos.md) | `server/infra/` (DB, Redis, S3, Docker Sandbox, MCP, Cron/Canais), `server/python_sidecar/`, `services/python-worker/` e `services/go-gateway/`. |
| `frontend/` | [shell-shared-e-hooks.md](./frontend/shell-shared-e-hooks.md) | `src/main.tsx`, `App.tsx`, `router.ts`, `types/`, `context/`, `data/`, `hooks/`, `styles/` e `src/shared/`. |
| `frontend/` | [features-telas.md](./frontend/features-telas.md) | Todas as telas e componentes de domínio em `src/features/`. |
| `funcoes/` | [motores-e-clientes-api.md](./funcoes/motores-e-clientes-api.md) | Motores puros e clientes REST em `src/services/` (12 subpastas por domínio). |
| `mobile-desktop/` | [electron-android-e2e.md](./mobile-desktop/electron-android-e2e.md) | `electron/`, `android/` (Capacitor + JNI + Java), `tests/e2e/` e scripts do `package.json`. |
| `../guias/` | [arquitetura-api.md](../guias/arquitetura-api.md), [guia-instalacao.md](../guias/guia-instalacao.md), [release.md](../guias/release.md), [seguranca-e-admin.md](../guias/seguranca-e-admin.md) | Guias operacionais, instalação, release e segurança/admin. |
| `../referencia/` + `../arquivo/` | [ADR-004-RAG.md](../referencia/ADR-004-RAG.md) + [PLANNING_NODE_PYTHON_EVOLUTION.md](../arquivo/PLANNING_NODE_PYTHON_EVOLUTION.md) + [PLANNING_ASSISTANT_STUDIO_LIVE.md](../arquivo/PLANNING_ASSISTANT_STUDIO_LIVE.md) + [assistant-studio-agents.json](../referencia/assistant-studio-agents.json) + [AUDITORIA_MODO_ASSISTENTE_2026-12-11.md](../arquivo/AUDITORIA_MODO_ASSISTENTE_2026-12-11.md) + [PLANO_TRATATIVA_ASSISTENTE_2026-12-11.md](../arquivo/PLANO_TRATATIVA_ASSISTENTE_2026-12-11.md) + [PLANO_PACOTES_AGENTES_2026-12-12.md](../arquivo/PLANO_PACOTES_AGENTES_2026-12-12.md) + [PROVEDORES_E_TOOLS.md](../referencia/PROVEDORES_E_TOOLS.md) | Decisão do RAG, planos de evolução (Node/Python, Modo Live, comandos de voz e agentes), decomposição em 17 agentes, auditoria e plano de tratativa do Modo Assistente, plano de pacotes de agente (SOUL/MEMORY/SKILL + referências) e matriz de ferramentas por provedor. |

