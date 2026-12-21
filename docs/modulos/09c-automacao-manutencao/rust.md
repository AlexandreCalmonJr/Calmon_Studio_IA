# Automação & Manutenção · Rust

| Campo | Conteúdo |
|---|---|
| **Escopo** | Backup e manutenção no Axum. |
| **Dono / arquivos** | `calmon-api/src/routes/system.rs` (backup/bundle); `calmon-storage` (leitura de `scheduled_jobs`/`app_tasks` quando migrados). |
| **Entradas/saídas** | Equivalente HTTP de backup e manutenção. |
| **Depende de / é consumido por** | `calmon-contracts`, `calmon-storage` / `calmon-api`. |
| **Evidência de pronto** | `cargo test`; `contract:axum:system`. |
| **Status** | `só Node` na maior parte · 2026-12-21 |
