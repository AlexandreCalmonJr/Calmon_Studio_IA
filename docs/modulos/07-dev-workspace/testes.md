# Desenvolvimento & Workspace · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 7 e cobertura de cada `RN-DEV-*`. |
| **Dono / arquivos** | `server/infra/infraAdapters.test.ts`, testes inline de `workspace.rs`, `tests/e2e/`, scripts de contrato. |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 7. |
| **Evidência de pronto** | Gates verdes; teste adversarial de escape no sandbox. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Comando | Cobre | Status |
|---|---|---|
| `npx tsx --test server/infra/infraAdapters.test.ts` | sandbox e adaptadores | — |
| `cargo test --manifest-path src-rust/Cargo.toml` | workspace no Rust | — |
| `contract:axum|sqlite|rust-writes:workspace` | paridade | — |
| `npm run test:e2e` | fluxo da IDE no navegador | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-DEV-001 confinamento | `infraAdapters.test.ts` | parcial; falta teste de escape |
| RN-DEV-002 isolamento por usuário | `infraAdapters.test.ts` | parcial |
| RN-DEV-003 driver | `infraAdapters.test.ts` | — |
| RN-DEV-004 escopo por dono | `contract:axum:workspace` | prova de contrato |
| RN-DEV-005 normalização de caminho | testes inline `workspace.rs` | testada no Rust |
| RN-DEV-006 checkpoint | `contract:rust-writes:workspace` | prova de contrato |
| RN-DEV-007 export ZIP | `contract:axum:workspace` | prova de contrato |
| RN-DEV-008 git por projeto | `contract:sqlite:workspace` | prova de contrato |
| RN-DEV-009 IDE apply/restore | `contract:rust-writes:workspace` | prova de contrato |
| RN-DEV-010 histórico próprio | `contract:sqlite:workspace` | prova de contrato |
| RN-DEV-011 timeout | `infraAdapters.test.ts` | parcial |
