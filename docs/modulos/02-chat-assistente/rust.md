# Chat & Assistente · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Rotas Axum e storage de chat, assistente e maestro. |
| **Dono / arquivos** | `calmon-api/src/routes/{chat,assistant}.rs`; `calmon-storage/src/{chat,assistant,maestro}.rs` + `maestro_playbooks.json`; runtime do assistente em `calmon-services` (provider). |
| **Entradas/saídas** | Equivalente HTTP do Node para chat/assistente/maestro e persistência SQLite correspondente. |
| **Depende de / é consumido por** | `calmon-contracts`, `calmon-storage`, `calmon-services` / `calmon-api`. |
| **Evidência de pronto** | `cargo test`; `contract:axum:chat`; `contract:sqlite:chat`; `contract:rust-writes:chat`; idem assistant e maestro. |
| **Status** | `migrando` · chat/assistant/maestro com contratos; diferenças declaradas no `/chat/stream` · 2026-12-21 |

## Diferenças declaradas do `/chat/stream` (backend-map)

- Busca web (grounding do Gemini) sem provedor no runtime Rust.
- Mídia (imagem/vídeo/planilha) sem provedor no runtime Rust.
- Renderização binária de artefatos no grupo de binários.
- Quarentena/pausa por agente existe no Node e não no Rust.

O runtime de IA do Axum fica sob `CALMON_RUST_ASSISTANT_LOOP`.
