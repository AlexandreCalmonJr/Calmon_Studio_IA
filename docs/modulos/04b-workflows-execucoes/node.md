# Workflows & Execuções · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Express de workflow, motor de run durável e entrega de artefato. |
| **Dono / arquivos** | `server/routes/workflowsRouter.ts`; `server/workflows/`; `server/agents/durableRunEngine.ts`; `server/brain/repos/durableRunsRepo.ts`; `server/infra/storageAdapter.ts`; `server/control-plane/{pendingIntentStore,idempotency}.ts` (interface de aprovação). |
| **Entradas/saídas** | `/workflows` (CRUD, generate, run, cancel), `/office/*`, `/artifacts/generate`; eventos de run consumidos pelo chat e pelo 9b. |
| **Depende de / é consumido por** | 1, 3, 5, 4a, 4c / 7, 8. |
| **Evidência de pronto** | `npm run test:server`; `contract:axum:workflows`; `contract:sqlite:workflows`; `contract:rust-writes:workflows`. |
| **Status** | `migrando` · workflows com escrita Rust sob flag · 2026-12-21 |

## Notas

- O run durável é o mesmo motor usado pelo chat (`/chat/runs/*`) e pelo agente; o chat é só uma interface dele.
- A aprovação passa pelo 4c; o 4b não decide sozinho.
