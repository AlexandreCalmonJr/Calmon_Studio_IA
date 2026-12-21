# Agentes & Skills · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 4a e cobertura de cada `RN-AG-*`. |
| **Dono / arquivos** | `server/agents/*.test.ts`, `server/routes/agent*.test.ts`, `src/services/agents/*.test.ts`. |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 4a. |
| **Evidência de pronto** | Gates verdes; nenhuma regra sem prova. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Comando | Cobre | Status |
|---|---|---|
| `npm run test:agents` | agentes no Node e no front | — |
| `npm run audit:agents` | blueprints gerados | — |
| `cargo test --manifest-path src-rust/Cargo.toml` | agents/skills/packs no Rust | — |
| `contract:axum|sqlite|rust-writes:agents` | paridade | — |
| `contract:axum|sqlite|rust-writes:skills` | paridade | — |
| `contract:axum|sqlite|rust-writes:packs` | paridade | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-AG-001 escopo por dono | `agentOwnerScope.test.ts` | — |
| RN-AG-002 hash/migração do pacote | `agentPackagePrompt`, `agentPackagesMigration` | — |
| RN-AG-003 skill ativada | `skillActivation.test.ts` | — |
| RN-AG-004 orçamentos | `contextBudget`, `iterationBudget` | — |
| RN-AG-005 política de ferramenta | `agentToolPolicy.test.ts` | — |
| RN-AG-006 kill switch | `killSwitchGuard.test.ts` | — |
| RN-AG-007 origem de referência | `agentPackageReferenceOrigin.test.ts` | — |
| RN-AG-008 fallback | `agentFallback.test.ts` | — |
| RN-AG-009 blueprint gerado | `audit:agents` | fora do gate padrão |
| RN-AG-010 pack versionado | `contract:axum:packs` | prova de contrato |
| RN-AG-011 export/restore | `agentPackagesRouter.test.ts` | — |
