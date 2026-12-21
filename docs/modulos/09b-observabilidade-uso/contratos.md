# Observabilidade & Uso · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar paridade das rotas de system que pertencem ao 9b. |
| **Dono / arquivos** | `scripts/contract/`. |
| **Entradas/saídas** | `pass`/`fail` por rota. |
| **Depende de / é consumido por** | Runtimes do 9b. |
| **Evidência de pronto** | Todos em `pass` por 72 h. |
| **Status** | `migrando` · 2026-12-21 |

| Script | Cobre |
|---|---|
| `contract:axum:system` | rotas de system (health, logs, métricas) |
| `contract:axum:system:health` | health/readiness |
| `contract:sqlite:*` do domínio de uso | leitura das tabelas de uso |

Flags: `CALMON_USE_AXUM`.
