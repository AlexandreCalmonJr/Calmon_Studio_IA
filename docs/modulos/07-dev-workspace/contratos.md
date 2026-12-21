# Desenvolvimento & Workspace · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar paridade Node × Axum × SQLite do workspace e da IDE. |
| **Dono / arquivos** | `scripts/contract/`. |
| **Entradas/saídas** | `pass`/`fail` por rota. |
| **Depende de / é consumido por** | Runtimes do 7. |
| **Evidência de pronto** | Todos em `pass` por 72 h. |
| **Status** | `migrando` · 2026-12-21 |

| Script | Cobre |
|---|---|
| `contract:axum:workspace` | projetos, arquivos, IDE, preview, export |
| `contract:sqlite:workspace` | leitura SQLite equivalente |
| `contract:rust-writes:workspace` | escrita Rust sob lease |

Flags: `CALMON_USE_AXUM`, `CALMON_RUST_WRITES` (workspace), `SANDBOX_DRIVER`.
