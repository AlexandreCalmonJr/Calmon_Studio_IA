# Observabilidade & Uso · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 9b e cobertura de cada `RN-OBS-*`. |
| **Dono / arquivos** | `server/control-plane/metricsStore.test.ts`, `observability.test.ts`, `server/security/assistantMetrics.test.ts`, `src/services/system/*.test.ts`. |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 9b. |
| **Evidência de pronto** | Gates verdes; teste de imutabilidade das métricas. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Comando | Cobre | Status |
|---|---|---|
| `npx tsx --test server/control-plane/metricsStore.test.ts server/control-plane/observability.test.ts` | métricas | — |
| `npx tsx --test server/security/assistantMetrics.test.ts` | métricas do assistente | — |
| `contract:axum:system` | paridade | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-OBS-001 uso por evento | `contract:sqlite` | prova de contrato |
| RN-OBS-002 quota | `contract:sqlite:models` | parcial |
| RN-OBS-003 métricas | `assistantMetrics`, `metricsStore` | — |
| RN-OBS-004 log sanitizado | `contract:axum:system` | parcial |
| RN-OBS-005 métricas somente leitura | — | **sem prova** |
| RN-OBS-006 health/readiness | `contract:axum:system:health` | prova de contrato |
| RN-OBS-007 relatório derivado | `contract:axum:intelligence` | prova de contrato |
| RN-OBS-008 escrita exclusiva | `contract:sqlite:system` | prova de contrato |
| RN-OBS-009 retenção | `retentionCleanup.test.ts` | parcial |
