# Segurança & Aprovações · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar paridade Node × Axum × SQLite de security/system. |
| **Dono / arquivos** | `scripts/contract/`. |
| **Entradas/saídas** | `pass`/`fail` por rota. |
| **Depende de / é consumido por** | Runtimes do 9a. |
| **Evidência de pronto** | Todos em `pass` por 72 h. |
| **Status** | `migrando` · 2026-12-21 |

| Script | Cobre |
|---|---|
| `contract:axum:security` | rotas de segurança e aprovação |
| `contract:sqlite:security` | leitura SQLite equivalente |
| `contract:rust-writes:security` | escrita Rust sob lease |
| `contract:axum:system` | rotas de system (base, auditoria, kill switch) |
| `contract:axum:system:health` | health |
| `contract:axum:system:session` | sessão/onboarding |

Flags: `CALMON_USE_AXUM`, `CALMON_RUST_WRITES` (security), `CALMON_ADMIN_TOKEN`.
