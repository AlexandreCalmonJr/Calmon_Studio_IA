# Chat & Assistente · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 2 e cobertura de cada `RN-CHA-*`. |
| **Dono / arquivos** | `server/routes/assistant*.test.ts`, `server/routes/mediaRouter.test.ts`, `src/services/chat/*.test.ts`, `src/services/assistant/__tests__/*`, `src/features/chat/*.test.tsx`. |
| **Entradas/saídas** | Comando → verde/vermelho; rastreabilidade no `regras.md`. |
| **Depende de / é consumido por** | Código do 2. |
| **Evidência de pronto** | Gates verdes; nenhuma regra sem prova. |
| **Status** | `paridade` parcial · 2026-12-21 |

## Gates

| Comando | Cobre | Status |
|---|---|---|
| `npx tsx --test server/routes/assistant*.test.ts` | intents, limites, air-gapped | — |
| `npm run test:services` | chat e assistant no frontend | — |
| `cargo test --manifest-path src-rust/Cargo.toml` | chat/assistant/maestro no Rust | — |
| `npm run contract:axum:chat` / `:assistant` / `:maestro` | paridade das rotas | — |
| `npm run contract:sqlite:chat` / `:assistant` / `:maestro` | paridade SQLite | — |
| `npm run contract:rust-writes:chat` / `:assistant` / `:maestro` | escrita Rust | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-CHA-001 escopo por dono | `contract:sqlite:chat` | prova só de contrato |
| RN-CHA-002 stream cancelável | `sessionTransport.test.ts`, `assistantStream.test.ts` | — |
| RN-CHA-003 run durável | `contract:axum:chat` | prova só de contrato |
| RN-CHA-004 artefato por dono | `contract:axum:chat` | prova só de contrato |
| RN-CHA-005 histórico + FTS | `chatHistoryPersistence.test.ts` | — |
| RN-CHA-006 fork/branch | `contract:sqlite:chat` | prova só de contrato |
| RN-CHA-007 intents golden | golden + contrato de intents | — |
| RN-CHA-008 air-gapped | `assistantAirGapped.test.ts` | — |
| RN-CHA-009 limites | `assistantRateLimit`, `assistantRouteLimits` | — |
| RN-CHA-010 PIN | `contract:axum:assistant` | prova só de contrato |
| RN-CHA-011 ferramentas externas | `assistantIntentMeta.test.ts` | parcial |
| RN-CHA-012 Live com fallback | `liveSessionClient`, `liveVoiceFlow` | — |
| RN-CHA-013 barge-in | `bargeInController`, `bargeInMonitor` | — |
| RN-CHA-014 token do companion | `contract:axum:assistant` | prova só de contrato |
