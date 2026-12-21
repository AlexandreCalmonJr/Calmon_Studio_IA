# Cérebro · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Backend Express de memória, conhecimento, notebooks, MCP e ponte Python. |
| **Dono / arquivos** | `server/brain/{brainRouter,workspaceMemoryStore,sessionLaneQueue,pythonWorkerBridge,pythonWorkerHttpClient,projectSemanticRag}.ts`; `server/routes/{knowledgeRouter,ontologyRouter,notebooksRouter}.ts`; `server/notebooks/notebookEngine.ts`; `server/infra/mcpSupervisor.ts`; `server/python_sidecar/`. |
| **Entradas/saídas** | `/brain/*` (memória, markdown, perfis, workspaces, lanes, MCP, python, schema, export/import, backup/bundle); `/knowledge/*` (documentos, busca, indexação, federação de assistentes); `/ontology/*` (status, extract); `/notebooks/*` (pastas, fontes, entregáveis, query). |
| **Depende de / é consumido por** | 1 Núcleo / 2, 4a, 6, 7, 8. |
| **Evidência de pronto** | `npm run test:server` (brain, notebooks, ontology); `contract:axum:brain`, `contract:axum:knowledge`, `contract:axum:notebooks`. |
| **Status** | `migrando` · domínios brain/knowledge/notebooks com escrita Rust sob flag · 2026-12-21 |

## Notas de fronteira

- O `brainRouter` mistura rotas de outros módulos: `/scheduler/*` (9c), `/channels/*` (8), `/sandbox/*` (7), `/backup*` e `/bundle*` (9c), `/infra/postgres/migrate` (1/9c). Essas rotas devem sair do Cérebro quando os módulos forem abertos.
- O supervisor MCP está em `server/infra/` (infraestrutura compartilhada), mas o **registro e o log** são do Cérebro.
- `infraRegistry.ts` é o ponto de montagem de DB, Redis, fila, storage e sandbox; o Cérebro só usa o adaptador que precisa.
