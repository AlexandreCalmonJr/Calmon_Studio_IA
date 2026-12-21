# Automação & Manutenção · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar paridade das rotas de agendador, tarefa e backup. |
| **Dono / arquivos** | `scripts/contract/`. |
| **Entradas/saídas** | `pass`/`fail` por rota. |
| **Depende de / é consumido por** | Runtimes do 9c. |
| **Evidência de pronto** | Todos em `pass` por 72 h. |
| **Status** | `migrando` · 2026-12-21 |

| Script | Cobre |
|---|---|
| `contract:axum:system` | backup/bundle |
| `contract:axum:brain` | scheduler (`/scheduler/*`) |
| `contract:sqlite:chat` | tarefas (`/tasks/*`) |
| `contract:axum:workflows` | disparo do workflow |

Flags: `CALMON_USE_AXUM`, `CALMON_RUST_WRITES` (se o domínio migrar).
