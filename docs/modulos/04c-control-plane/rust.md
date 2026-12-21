# Control Plane · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Rota Axum e manifesto do control plane. |
| **Dono / arquivos** | `calmon-api/src/routes/control_plane.rs`, `control_plane/` (registry, policy, gateway, executor, aprovações, undo, auditoria, MCP JSON-RPC), `control_plane_manifest.json`. |
| **Entradas/saídas** | Equivalente HTTP e manifesto de capacidades/comandos. |
| **Depende de / é consumido por** | `calmon-contracts` / todos os executores. |
| **Evidência de pronto** | `cargo test`; `contract:axum:control-plane`; manifesto conferido. |
| **Status** | `migrando` · 2026-12-21 |
