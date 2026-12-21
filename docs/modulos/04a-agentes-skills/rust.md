# Agentes & Skills · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Rotas Axum e storage de agentes, skills e packs. |
| **Dono / arquivos** | `calmon-api/src/routes/{agents,skills,packs}.rs`; `calmon-storage/src/{agents,skills,packs}.rs` + `packs_catalog.json`. |
| **Entradas/saídas** | Equivalente HTTP e persistência SQLite dos domínios migrados. |
| **Depende de / é consumido por** | `calmon-contracts`, `calmon-storage` / `calmon-api`, `calmon-services`. |
| **Evidência de pronto** | `cargo test`; `contract:axum:agents`; `contract:sqlite:agents`; `contract:rust-writes:agents`; idem skills e packs. |
| **Status** | `migrando` · 2026-12-21 |
