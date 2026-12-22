# Desenvolvimento & Workspace · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar paridade Node × Axum × SQLite do workspace e da IDE. |
| **Dono / arquivos** | `scripts/contract/`. |
| **Entradas/saídas** | `pass`/`fail` por rota. |
| **Depende de / é consumido por** | Runtimes do 7. |
| **Evidência de pronto** | Todos em `pass` por 72 h. |
| **Status** | `migrando` · `contract:axum:workspace` cobre 21/21 rotas (0 adiadas) · 2026-12-22 |

| Script | Cobre |
|---|---|
| `contract:axum:workspace` | 21 rotas (401 em todas; 200 nas leituras e aberturas; `export-zip` com entradas e conteúdo nos 3 backends) |
| `contract:sqlite:workspace` | leitura SQLite equivalente |
| `contract:rust-writes:workspace` | escrita Rust sob lease |

Flags: `CALMON_USE_AXUM`, `CALMON_RUST_WRITES` (workspace), `SANDBOX_DRIVER`.
