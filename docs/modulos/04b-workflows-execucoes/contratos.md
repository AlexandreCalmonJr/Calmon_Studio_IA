# Workflows & Execuções · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar paridade Node × Axum × SQLite de workflow e run. |
| **Dono / arquivos** | `scripts/contract/`. |
| **Entradas/saídas** | `pass`/`fail` por rota. |
| **Depende de / é consumido por** | Runtimes do 4b. |
| **Evidência de pronto** | Todos em `pass` por 72 h. |
| **Status** | `migrando` · 2026-12-21 |

| Script | Cobre |
|---|---|
| `contract:axum:workflows` | CRUD, run, cancel, office |
| `contract:sqlite:workflows` | leitura SQLite equivalente |
| `contract:rust-writes:workflows` | escrita Rust sob lease |
| `contract:axum:chat` (runs) | rotas de run expostas pelo chat |
| `contract:axum:control-plane` | aprovação/undo do passo |

Flags: `CALMON_USE_AXUM`, `CALMON_RUST_WRITES` (workflows), `CALMON_INTERNAL_EVENT_TOKEN` (evento de run para o WS do 8).
