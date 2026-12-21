# Integrações & Dispositivos · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 8 e cobertura de cada `RN-INT-*`. |
| **Dono / arquivos** | `server/integrations/*.test.ts`, `server/mobile/*.test.ts`, `server/security/serverHardening.test.ts`. |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 8. |
| **Evidência de pronto** | Gates verdes; nenhuma regra sem prova. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Comando | Cobre | Status |
|---|---|---|
| `npx tsx --test server/integrations/*.test.ts server/mobile/*.test.ts` | integrações e mobile | — |
| `npx tsx --test server/security/serverHardening.test.ts` | WS e broadcast interno | — |
| `cargo test --manifest-path src-rust/Cargo.toml` | integrations/sync/remote no Rust | — |
| `contract:axum|sqlite|rust-writes:integrations` | paridade | — |
| `contract:axum|sqlite:sync` | paridade | — |
| `contract:axum|rust-writes:remote-control` | paridade | — |
| `contract:axum:ws-bridge` | ponte WS | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-INT-001 token com TTL | `contract:axum:assistant` | prova de contrato |
| RN-INT-002 revogação | `server/mobile/*.test.ts` | — |
| RN-INT-003 limite de pareamento | `contract:axum:assistant` | prova de contrato |
| RN-INT-004 upgrade do WS | `serverHardening.test.ts` | — |
| RN-INT-005 sync idempotente | `contract:axum:sync` | prova de contrato |
| RN-INT-006 comando remoto pareado | `contract:axum:remote-control` | prova de contrato |
| RN-INT-007 webhook autenticado | `contract:axum:brain` | parcial |
| RN-INT-008 binding por dono | `contract:sqlite:integrations` | prova de contrato |
| RN-INT-009 token interno | `serverHardening.test.ts` | — |
| RN-INT-010 beacon | teste inline | parcial |
