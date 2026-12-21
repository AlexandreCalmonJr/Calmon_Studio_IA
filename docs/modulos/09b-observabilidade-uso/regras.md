# Observabilidade & Uso · Regras de negócio

ID: `RN-OBS-<n>`. Atualizado 2026-12-21.

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-OBS-001 | Uso é registrado por evento | Chamada de modelo/estúdio → linha em `usage_ledger` com usuário, rota e tokens | `metricsStore.ts`, `systemRouter` | `contract:sqlite:system` | implementada · prova de contrato |
| RN-OBS-002 | Quota é aplicada | Uso acima da quota diária → recusa/reserva | `tokenQuotaManager.ts` | `contract:sqlite:models` | implementada · prova parcial |
| RN-OBS-003 | Métricas incluem latência e rate limit | `GET /system/metrics` → contadores, p50/p95, `rate_limited` por rota e texto Prometheus | `metricsStore.ts`, `assistantMetrics.ts` | `assistantMetrics.test.ts`, `metricsStore.test.ts` | implementada · testada |
| RN-OBS-004 | Log é sanitizado | Linha de log com chave/token → redigida | `redaction.ts`, `systemRouter` | `contract:axum:system` | implementada · prova parcial |
| RN-OBS-005 | Métricas são somente leitura | Chamada de escrita em métrica → 404/405 | `systemRouter` | — | implementada · sem prova |
| RN-OBS-006 | Health separa liveness de readiness | `/livez` e `/readyz` → respostas distintas (processo vivo × dependências prontas) | `server.ts` (borda) | `contract:axum:system:health` | implementada · prova de contrato |
| RN-OBS-007 | Relatório executivo deriva dos dados | Gerar relatório → calculado de uso/execuções, sem número digitado | `intelligenceRouter` | `contract:axum:intelligence` | implementada · prova de contrato |
| RN-OBS-008 | Só o 9b escreve nas tabelas de uso | Outro módulo → publica evento; nunca escreve direto | `usage_ledger`, `user_quotas` | `contract:sqlite:system` | implementada · prova de contrato |
| RN-OBS-009 | Retenção de logs/uso | Dado além da retenção → limpo por job | `retentionCleanup.ts` (Cérebro compartilhado) | `retentionCleanup.test.ts` | implementada · prova parcial |

## Dívidas expostas

- RN-OBS-005 sem prova; RN-OBS-002, 004 e 009 parciais.
