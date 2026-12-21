# Cérebro · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Storage e rotas Axum de memória, conhecimento e notebooks. |
| **Dono / arquivos** | `calmon-storage/src/{brain,knowledge,notebooks,workspace_memory,workspace_registry}.rs`; `calmon-api/src/routes/{brain,knowledge,notebooks}.rs`; ponte Python em `calmon-services/src/python_worker.rs`. |
| **Entradas/saídas** | Leituras SQLite dos domínios migrados, escrita sob lease, busca em memória e API HTTP equivalente ao Node. |
| **Depende de / é consumido por** | `calmon-contracts`, `calmon-storage` / `calmon-api`, `calmon-services`. |
| **Evidência de pronto** | `cargo test --manifest-path src-rust/Cargo.toml`; `contract:axum:brain`; `contract:sqlite:brain`; `contract:rust-writes:brain`; idem knowledge e notebooks. |
| **Status** | `migrando` · leitura migrada, escrita sob `CALMON_RUST_WRITES` · 2026-12-21 |

## Notas

- A ponte Python tem dois caminhos: HTTP (`python_worker.rs`) e stdio JSON-RPC (`python_bridge`). A próxima fatia recomendada no backend-map é trocar `POST /memory/search` pela ponte stdio (`hybrid_search`) e migrar `/python/status`, `/python/reindex` e `/python/extract-facts`.
- `workspace_registry.rs` e `workspace_memory.rs` são primitivas compartilhadas com o módulo 7 (workspace), mas a memória é do Cérebro; o 7 usa só o registro de projetos.
