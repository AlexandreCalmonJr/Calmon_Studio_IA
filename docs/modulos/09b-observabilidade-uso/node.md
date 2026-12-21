# Observabilidade & Uso · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Express e motores de métricas, logs e uso. |
| **Dono / arquivos** | `server/control-plane/{metricsStore,observability}.ts`; `server/security/assistantMetrics.ts`; rotas de health/metrics/logs/telemetria em `server/routes/systemRouter.ts`; `server/state/{telemetryLogger,tokenQuotaManager}.ts`. |
| **Entradas/saídas** | `/system/health*`, `/system/metrics`, `/system/server-logs*`, `/system/inference-telemetry`, `/system/diagnostics-bundle`; texto Prometheus. |
| **Depende de / é consumido por** | 1 / 10 (exibe). |
| **Evidência de pronto** | `npx tsx --test server/control-plane/metricsStore.test.ts server/control-plane/observability.test.ts`; `contract:axum:system`. |
| **Status** | `migrando` · 2026-12-21 |

## Notas

- O `systemRouter` ainda concentra 9b, 9a, Núcleo e 9c.
- Métricas são de leitura; a escrita vem do evento de cada módulo.
