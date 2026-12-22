# Desenvolvimento & Workspace · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Rotas Axum e storage de projeto/arquivo/checkpoint do workspace. |
| **Dono / arquivos** | `calmon-api/src/routes/workspace.rs`; `calmon-storage/src/{workspace,workspace_registry}.rs`; `path.rs` e `write_support.rs` (primitivas do Núcleo). |
| **Entradas/saídas** | Equivalente HTTP e persistência de projeto, arquivo e checkpoint. |
| **Depende de / é consumido por** | `calmon-contracts`, `calmon-storage` / `calmon-api`. |
| **Evidência de pronto** | `cargo test`; `contract:axum:workspace`; `contract:sqlite:workspace`; `contract:rust-writes:workspace`. |
| **Status** | `migrando` · `workspace.rs` com as 21 rotas migradas (0 adiadas), `contract:axum:workspace` verde e testes inline de caminho e projeto · 2026-12-22 |
