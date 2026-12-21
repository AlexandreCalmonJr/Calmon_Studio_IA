# Modelos, Provedores & Voz · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Rotas Axum, storage e runtime de provedor/voz. |
| **Dono / arquivos** | `calmon-api/src/routes/{models,voice}.rs`; `calmon-storage/src/{models,voice}.rs`; `calmon-services/src/provider/` (cliente OpenAI-compatible, SSE, tool loop); `calmon-storage/src/vault.rs` (primitiva do 1, usada aqui). |
| **Entradas/saídas** | Equivalente HTTP e persistência de modelos/voz; execução de inferência no runtime. |
| **Depende de / é consumido por** | `calmon-contracts`, `calmon-storage` / `calmon-api`, `calmon-services`. |
| **Evidência de pronto** | `cargo test`; `contract:axum:models`; `contract:sqlite:models`; `contract:rust-writes:models-vault`; `contract:axum:voice`; `contract:sqlite:voice`; `contract:rust-writes:voice`. |
| **Status** | `migrando` · runtime de IA sob `CALMON_RUST_ASSISTANT_LOOP` · 2026-12-21 |
