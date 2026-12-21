# Control Plane · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 4c e cobertura de cada `RN-CP-*`. |
| **Dono / arquivos** | `server/control-plane/*.test.ts`. |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 4c. |
| **Evidência de pronto** | Gates verdes; nenhuma regra sem prova. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Comando | Cobre | Status |
|---|---|---|
| `npx tsx --test server/control-plane/*.test.ts` | policy, idempotência, comandos, intents golden, contexto, métricas | — |
| `npm run smoke:control-plane` | fluxo ponta a ponta do control plane | — |
| `npm run contract:axum:control-plane` | paridade Node × Rust | — |
| `npm run gen:control-plane-manifest` | manifesto em dia | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-CP-001 capacidade registrada | `commandRegistry.test.ts` | — |
| RN-CP-002 idempotência | `idempotency.test.ts` | só em memória |
| RN-CP-003 aprovação bloqueia | `pendingIntentStore.test.ts` | só em memória |
| RN-CP-004 undo | `contract:axum:control-plane` | prova de contrato |
| RN-CP-005 autonomia | `contract:axum:control-plane` | parcial |
| RN-CP-006 contexto redigido | `contract:axum:control-plane` | prova de contrato |
| RN-CP-007 comando desconhecido | `goldenIntents.test.ts`, `commandRegistry.test.ts` | — |
| RN-CP-008 manifesto | `gen:control-plane-manifest` | manual |
| RN-CP-009 kill switch | `killSwitchRoutes.test.ts` | — |
