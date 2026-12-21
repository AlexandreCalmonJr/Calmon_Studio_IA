# Segurança & Aprovações · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Rotas Axum e storage de segurança e system. |
| **Dono / arquivos** | `calmon-api/src/routes/{security,system}.rs`; `calmon-storage/src/security.rs`. |
| **Entradas/saídas** | Equivalente HTTP de segurança/aprovação/auditoria e persistência de auditoria. |
| **Depende de / é consumido por** | `calmon-contracts`, `calmon-storage` / `calmon-api`. |
| **Evidência de pronto** | `cargo test`; `contract:axum:security`; `contract:sqlite:security`; `contract:rust-writes:security`; `contract:axum:system`. |
| **Status** | `migrando` · 2026-12-21 |
