# Control Plane · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | Sem tabela própria hoje; o que precisa persistir está em memória. |
| **Dono / arquivos** | `idempotency.ts`, `pendingIntentStore.ts`, `controlPlaneRouter` (`/undo`). |
| **Entradas/saídas** | Chave de idempotência → resultado; aprovação → decisão; undo → ação reversível. |
| **Depende de / é consumido por** | Núcleo (se usar `app_state_snapshots`) / 4b, 9a. |
| **Evidência de pronto** | Persistência após restart: aprovação, idempotência e undo sobrevivem. |
| **Status** | `só Node` · em memória · 2026-12-21 |

## O que falta persistir

| Item | Hoje | Destino |
|---|---|---|
| Aprovação pendente | memória (`pendingIntentStore`) | tabela própria ou `app_state_snapshots` |
| Chave de idempotência | memória | tabela com TTL |
| Undo ledger | memória | tabela com expiração |

A decisão de onde persistir é aberta: tabela própria do 4c (mais correto) ou `app_state_snapshots` do Núcleo (mais barato).
