# Segurança & Aprovações · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 9a e cobertura de cada `RN-SEG-*`. |
| **Dono / arquivos** | `server/security/*.test.ts`, `server/routes/{killSwitchRoutes,systemApprovals}.test.ts`, `src/services/security/sentinelSecurity.test.ts`, `tests/unit/firestore.rules.test.ts`. |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 9a. |
| **Evidência de pronto** | Gates verdes; teste de imutabilidade da auditoria. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Comando | Cobre | Status |
|---|---|---|
| `npm run test:security` | segurança, sentinel, regras Firestore, provedores | — |
| `npx tsx --test server/routes/killSwitchRoutes.test.ts server/routes/systemApprovals.test.ts` | kill switch e aprovação | — |
| `cargo test --manifest-path src-rust/Cargo.toml` | security/system no Rust | — |
| `contract:axum|sqlite|rust-writes:security` | paridade | — |
| `contract:axum:system*` | paridade | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-SEG-001 auditoria exclusiva | `contract:sqlite:security` | prova de contrato |
| RN-SEG-002 aprovação | `systemApprovals.test.ts` | — |
| RN-SEG-003 kill switch | `killSwitchRoutes`, `killSwitchGuard` | — |
| RN-SEG-004 RBAC | `contract:axum:security` | parcial |
| RN-SEG-005 Firestore | `firestore.rules.test.ts` | — |
| RN-SEG-006 quota | `teamQuotas.test.ts` | — |
| RN-SEG-007 diagnóstico sanitizado | `contract:axum:system` | parcial |
| RN-SEG-008 resiliência | `resilience.test.ts` | — |
| RN-SEG-009 dono da aprovação | `systemApprovals.test.ts` | parcial |
| RN-SEG-010 auditoria imutável | — | **sem prova** |
