# Observabilidade & Uso · Dados

| Campo | Conteúdo |
|---|---|
| **Escopo** | As 3 tabelas de uso e quota. |
| **Dono / arquivos** | `server/brain/models.ts`, `metricsStore.ts`, `tokenQuotaManager.ts`. |
| **Entradas/saídas** | Registro de uso e quota; leitura para métricas e relatório. |
| **Depende de / é consumido por** | Núcleo (schema/lease) / 10 (exibe). |
| **Evidência de pronto** | `contract:sqlite:system`. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Tabela | Conteúdo | Escritor |
|---|---|---|
| `usage_ledger` | registro de uso por chamada | só o 9b |
| `user_quotas` | quota por usuário | só o 9b |
| `studio_module_usage` | uso por módulo de estúdio | só o 9b |

## Notas

- Nenhum outro módulo escreve nestas tabelas; todos publicam eventos.
