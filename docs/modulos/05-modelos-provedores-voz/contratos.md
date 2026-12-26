# Modelos, Provedores & Voz · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar paridade Node × Axum × SQLite de models e voice. |
| **Dono / arquivos** | `scripts/contract/`. |
| **Entradas/saídas** | `pass`/`fail` por rota. |
| **Depende de / é consumido por** | Runtimes do 5. |
| **Evidência de pronto** | Todos em `pass` por 72 h. |
| **Status** | `migrando` · último relatório: models 21/26, voice 17/22 · 2026-12-25 |

| Script | Cobre |
|---|---|
| `contract:axum:models` | rotas de modelos/settings de provedor |
| `contract:sqlite:models` | leitura SQLite equivalente |
| `contract:rust-writes:models-vault` | escrita Rust do cofre |
| `contract:vault-crypto` | paridade da cripto (compartilhado com o 1) |
| `contract:axum:voice` | rotas de voz/companion |
| `contract:sqlite:voice` | leitura SQLite de voz |
| `contract:rust-writes:voice` | escrita Rust de voz |

Flags: `CALMON_USE_AXUM`, `CALMON_RUST_WRITES` (models, voice), `CALMON_RUST_ASSISTANT_LOOP`, `GEMINI_API_KEY`, `calmon_VAULT_PIN`.
