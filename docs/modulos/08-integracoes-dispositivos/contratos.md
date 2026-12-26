# Integrações & Dispositivos · Contratos

| Campo | Conteúdo |
|---|---|
| **Escopo** | Provar paridade Node × Axum × SQLite de integrações, sync, remoto e WS. |
| **Dono / arquivos** | `scripts/contract/`. |
| **Entradas/saídas** | `pass`/`fail` por rota. |
| **Depende de / é consumido por** | Runtimes do 8. |
| **Evidência de pronto** | Todos em `pass` por 72 h. |
| **Status** | `migrando` · contratos de sync/remote/integrations/voice em validação contínua · 2026-12-25 |

| Script | Cobre |
|---|---|
| `contract:axum:integrations` | rotas de integração |
| `contract:sqlite:integrations` | leitura SQLite |
| `contract:rust-writes:integrations` | escrita Rust |
| `contract:axum:sync` | sync |
| `contract:sqlite:sync` | leitura SQLite do sync |
| `contract:axum:remote-control` | controle remoto |
| `contract:axum:remote-control-os` | ações de SO do controle remoto (fronteira com o 11) |
| `contract:rust-writes:remote-control` | escrita Rust do controle remoto |
| `contract:axum:ws-bridge` | ponte de eventos WS |

Flags: `CALMON_USE_AXUM`, `CALMON_RUST_WRITES` (integrations, remote-control), `CALMON_INTERNAL_EVENT_TOKEN`.
