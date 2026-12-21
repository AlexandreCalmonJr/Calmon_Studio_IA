# Estúdios · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 6 e cobertura de cada `RN-EST-*`. |
| **Dono / arquivos** | `server/routes/mediaRouter.test.ts`, `src/services/studios/*.test.ts`, `tests/e2e/` (módulos). |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 6. |
| **Evidência de pronto** | Gates verdes; teste de geração de binário por tipo de documento. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Comando | Cobre | Status |
|---|---|---|
| `npx tsx --test server/routes/mediaRouter.test.ts` | mídia | — |
| `npm run test:services` (studios) | motores de estúdio no front | — |
| `npm run test:e2e:modules` | fluxos dos módulos no navegador | — |
| `cargo test --manifest-path src-rust/Cargo.toml` | estúdios no Rust | — |
| `contract:*:studios` / `:studio-extensions` / `:media` / `:brand-kits` / `:presentations` | paridade | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-EST-001 escopo por dono | `contract:sqlite:studios` | prova de contrato |
| RN-EST-002 documento versionado | `contract:rust-writes:studios` | prova de contrato |
| RN-EST-003 documento real | `src/services/studios/*.test.ts` | falta teste por tipo (xlsx, pptx, pdf) |
| RN-EST-004 exportação confinada | `contract:axum:studios` | prova de contrato |
| RN-EST-005 mídia multi-provedor | `mediaRouter.test.ts` | — |
| RN-EST-006 extensão registrada | `contract:axum:studio-extensions` | prova de contrato |
| RN-EST-007 brand kit | `contract:rust-writes:brand-kits` | prova de contrato |
| RN-EST-008 apresentação | `contract:rust-writes:presentations` | prova de contrato |
| RN-EST-009 limite de upload | `bodyLimits.test.ts` | testa middleware, não a rota |
| RN-EST-010 sem escrita no Cérebro | `contract:sqlite:studios` | prova de contrato |
