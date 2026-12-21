# Estúdios · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Rotas Axum e storage dos estúdios, mídia, apresentações e brand kits. |
| **Dono / arquivos** | `calmon-api/src/routes/{studios,studio_extensions,media,presentations,brand_kits}.rs`; `calmon-storage/src/{studios,studio_extensions,presentations,brand_kits}.rs`; storage de artefato. |
| **Entradas/saídas** | Equivalente HTTP e persistência dos projetos/documentos/versões; entrega binária por proxy. |
| **Depende de / é consumido por** | `calmon-contracts`, `calmon-storage` / `calmon-api`. |
| **Evidência de pronto** | `cargo test`; `contract:axum:studios`; `contract:sqlite:studios`; `contract:rust-writes:studios`; `contract:axum:studio-extensions`; `contract:rust-writes:brand-kits`; `contract:rust-writes:presentations`. |
| **Status** | `migrando` · entrega binária já proxiada no Axum · 2026-12-21 |
