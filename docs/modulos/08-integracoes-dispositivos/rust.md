# Integrações & Dispositivos · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Rotas Axum e storage de integrações, sync e controle remoto. |
| **Dono / arquivos** | `calmon-api/src/routes/{integrations,sync,remote_control}.rs`; `calmon-storage/src/{integrations,sync}.rs`. |
| **Entradas/saídas** | Equivalente HTTP e persistência de bindings/dispositivos e sync. |
| **Depende de / é consumido por** | `calmon-contracts`, `calmon-storage` / `calmon-api`. |
| **Evidência de pronto** | `cargo test`; `contract:axum:integrations`; `contract:axum:sync`; `contract:axum:remote-control`; `contract:axum:remote-control-os`; `contract:rust-writes:remote-control`; `contract:axum:ws-bridge`. |
| **Status** | `migrando` · WS ainda no Node · 2026-12-21 |
