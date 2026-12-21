# Agentes & Skills · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar paridade Node × Axum × SQLite de agents, skills e packs. |
| **Dono / arquivos** | `scripts/contract/`; OpenAPI em `docs/openapi/node.json`. |
| **Entradas/saídas** | `pass`/`fail` por rota. |
| **Depende de / é consumido por** | Runtimes do 4a. |
| **Evidência de pronto** | Todos em `pass` por 72 h. |
| **Status** | `migrando` · 2026-12-21 |

| Script | Cobre |
|---|---|
| `contract:axum:agents` | rotas de agentes e rotas de agente |
| `contract:sqlite:agents` | leitura SQLite equivalente |
| `contract:rust-writes:agents` | escrita Rust sob lease |
| `contract:axum:skills` | rotas de skills |
| `contract:sqlite:skills` | leitura SQLite de skills |
| `contract:rust-writes:skills` | escrita Rust de skills |
| `contract:axum:packs` | catálogo e instalação de packs |
| `contract:sqlite:packs` | leitura SQLite de packs |
| `contract:rust-writes:packs` | escrita Rust de packs |

Flags: `CALMON_USE_AXUM`, `CALMON_RUST_WRITES` (agents, skills), `PACK_REGISTRY_URL`.
