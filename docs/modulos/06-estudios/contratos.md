# Estúdios · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar paridade Node × Axum × SQLite dos estúdios e da mídia. |
| **Dono / arquivos** | `scripts/contract/`. |
| **Entradas/saídas** | `pass`/`fail` por rota. |
| **Depende de / é consumido por** | Runtimes do 6. |
| **Evidência de pronto** | Todos em `pass` por 72 h. |
| **Status** | `migrando` · 2026-12-21 |

| Script | Cobre |
|---|---|
| `contract:axum:studios` | projetos, documentos, extensões, exportação |
| `contract:sqlite:studios` | leitura SQLite equivalente |
| `contract:rust-writes:studios` | escrita Rust sob lease |
| `contract:axum:studio-extensions` | extensões de estúdio |
| `contract:sqlite:studio-extensions` | leitura SQLite das extensões |
| `contract:rust-writes:studio-extensions` | escrita Rust das extensões |
| `contract:axum:media` | geração de mídia |
| `contract:rust-writes:brand-kits` | escrita de brand kits |
| `contract:rust-writes:presentations` | escrita de apresentações |

Flags: `CALMON_USE_AXUM`, `CALMON_RUST_WRITES` (studios, studio-extensions, brand-kits, presentations).
