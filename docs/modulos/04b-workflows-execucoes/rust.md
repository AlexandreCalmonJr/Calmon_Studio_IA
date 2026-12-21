# Workflows & Execuções · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Rotas Axum e storage de workflow e run durável. |
| **Dono / arquivos** | `calmon-api/src/routes/workflows.rs`; `calmon-storage/src/{workflows,durable_runs}.rs`. |
| **Entradas/saídas** | Equivalente HTTP de workflow e persistência de run/passo/artefato. |
| **Depende de / é consumido por** | `calmon-contracts`, `calmon-storage` / `calmon-api`. |
| **Evidência de pronto** | `cargo test`; `contract:axum:workflows`; `contract:sqlite:workflows`; `contract:rust-writes:workflows`. |
| **Status** | `migrando` · run durável já tem testes de storage · 2026-12-21 |
