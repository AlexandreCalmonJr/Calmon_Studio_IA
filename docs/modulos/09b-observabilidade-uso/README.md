# 9b · Observabilidade & Uso

**Camada:** L4 (Borda) · **Status:** rascunho acordado · **Depende de:** 1 Núcleo (observa os demais por evento) · **É usado por:** 10 Shell (exibe).
**Atualizado:** 2026-12-21

## Ficha-mãe

| Campo | Conteúdo |
|---|---|
| **Propósito** | Medir e mostrar: uso, quotas, métricas, logs, monitoramento e relatórios executivos. |
| **Fronteira** | Não decide permissão (9a), não agenda (9c) e não escreve dado de outro módulo. Lê por evento e registra. |
| **API pública** | Parte de `systemRouter` (`/system/health`, `/system/metrics`, `/system/server-logs`, `/system/inference-telemetry`, `/system/diagnostics-bundle`); `metricsStore`, `observability`; no Rust `system.rs` (parte). |
| **Dados** | `usage_ledger`, `user_quotas`, `studio_module_usage`. Detalhe em [`dados.md`](./dados.md). |
| **Eventos** | Publica `metrics.snapshot`, `quota.exceeded`. Consome todos os eventos do sistema. |
| **Dependências** | 1 Núcleo. |
| **Pronto** | Uso registrado por evento; quota aplicada com teste de esgotamento; métricas texto/Prometheus; logs sanitizados; relatório executivo derivado dos dados. |

## Subfichas

| Subficha | Escopo | Status |
|---|---|---|
| [`regras.md`](./regras.md) | Regras (RN-OBS-*) | rascunho |
| [`node.md`](./node.md) | Express: metrics, logs, uso | rascunho |
| [`rust.md`](./rust.md) | parte de system no Rust | rascunho |
| [`dados.md`](./dados.md) | 3 tabelas | rascunho |
| [`frontend.md`](./frontend.md) | features usage/logs/monitoring/executive | rascunho |
| [`contratos.md`](./contratos.md) | `contract:axum:system*` | rascunho |
| [`testes.md`](./testes.md) | Gates e matriz regra × prova | rascunho |

## Decisões

- `metricsStore` mora em `server/control-plane/` mas é do 9b (pasta ≠ dono).
- O `intelligenceRouter` (relatório executivo, ROI, dívida técnica) é daqui, não do Cérebro.

## Aberto

- Corte de `/system/*` entre Núcleo (settings/auth), 9a (approvals/audit/kill switch) e 9b (health/metrics/logs).
