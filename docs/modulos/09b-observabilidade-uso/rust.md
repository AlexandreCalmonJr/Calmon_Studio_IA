# Observabilidade & Uso · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Rotas de health/métricas no Axum e leitura das tabelas de uso. |
| **Dono / arquivos** | `calmon-api/src/routes/system.rs` (parte de observabilidade); `calmon-storage/src/system.rs`? Conferir no crate de storage existente. |
| **Entradas/saídas** | Equivalente HTTP de health/métricas e leitura SQLite de uso. |
| **Depende de / é consumido por** | `calmon-contracts`, `calmon-storage` / `calmon-api`. |
| **Evidência de pronto** | `cargo test`; `contract:axum:system:health`. |
| **Status** | `só Node` na maior parte; health compartilhado · 2026-12-21 |

## Notas

- O frontdoor do Axum expõe `/livez` e `/readyz` na borda; a lógica de métricas ainda é do Node.
