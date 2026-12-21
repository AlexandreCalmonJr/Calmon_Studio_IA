# Automação & Manutenção · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 9c e cobertura de cada `RN-AUT-*`. |
| **Dono / arquivos** | `server/brain/retentionCleanup.test.ts`, `src/features/tasks/*.test.tsx`, scripts de contrato. |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 9c. |
| **Evidência de pronto** | Gates verdes; teste de idempotência do tick. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Comando | Cobre | Status |
|---|---|---|
| `npx tsx --test server/brain/retentionCleanup.test.ts` | retenção | — |
| `npm run test:services` (tasks) | tarefas no front | — |
| `contract:axum:system` / `:brain` / `:workflows` | paridade | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-AUT-001 retomada do job | `contract:sqlite` | prova de contrato |
| RN-AUT-002 só dispara | `contract:axum:workflows` | parcial |
| RN-AUT-003 toggle/run | `contract:axum:brain` | prova de contrato |
| RN-AUT-004 tick idempotente | `contract:sqlite:system` | parcial |
| RN-AUT-005 backup/restore | `contract:axum:system` | prova de contrato |
| RN-AUT-006 tarefa por dono | `contract:sqlite:chat` | prova de contrato |
| RN-AUT-007 retenção | `retentionCleanup.test.ts` | — |
