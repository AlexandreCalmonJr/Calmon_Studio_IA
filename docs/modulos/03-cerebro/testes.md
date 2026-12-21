# Cérebro · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates que provam o Cérebro e cobertura de cada `RN-CER-*`. |
| **Dono / arquivos** | `server/brain/*.test.ts`, `server/notebooks/notebookEngine.test.ts`, `server/routes/ontologyRouter.test.ts`, `server/infra/infraAdapters.test.ts`, `src/services/brain/*.test.ts`, `src/services/api/brainRealtime.test.ts`. |
| **Entradas/saídas** | Comando → verde/vermelho; rastreabilidade pelo `regras.md`. |
| **Depende de / é consumido por** | Código do Cérebro. |
| **Evidência de pronto** | Gates verdes e nenhuma regra sem prova ou com dívida declarada. |
| **Status** | `paridade` parcial · 2026-12-21 |

## Gates

| Comando | Cobre | Status |
|---|---|---|
| `npx tsx --test server/brain/*.test.ts server/notebooks/*.test.ts server/routes/ontologyRouter.test.ts server/infra/infraAdapters.test.ts` | Cérebro Node | — |
| `npm run test:brain` | subconjunto brain | — |
| `cargo test --manifest-path src-rust/Cargo.toml` | brain, knowledge, notebooks, workspace no Rust | — |
| `npm run contract:axum:brain` / `:knowledge` / `:notebooks` | paridade das rotas | — |
| `npm run contract:sqlite:brain` / `:knowledge` / `:notebooks` | paridade SQLite | — |
| `npm run contract:rust-writes:brain` / `:knowledge` / `:notebooks` | escrita Rust | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-CER-001 escopo por dono | `workspaceOwnerScope`, `ownerScope` | — |
| RN-CER-002 confinamento Markdown | `agentWorkspacePaths.test.ts` | — |
| RN-CER-003 busca híbrida | `projectSemanticRag`, `queryProjectionPagination` | — |
| RN-CER-004 retenção | `retentionCleanup.test.ts` | — |
| RN-CER-005 worker assíncrono | `sqliteAsyncWorker.test.ts` | — |
| RN-CER-006 corrupção | `sqliteBrainMigrations.test.ts` | — |
| RN-CER-007 ingestão segura | `notebookEngine.test.ts` | — |
| RN-CER-008 índice por dono | `contract:sqlite:knowledge` | prova só de contrato |
| RN-CER-009 ontologia | `ontologyRouter.test.ts` | — |
| RN-CER-010 aprovação MCP | `infraAdapters.test.ts` | parcial |
| RN-CER-011 log MCP | `sqliteBrainStore.test.ts` | parcial |
| RN-CER-012 lane serial | `polyglotBrain.test.ts` | — |
| RN-CER-013 endpoint do worker | `polyglotBrain.test.ts` | — |
