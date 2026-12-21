# Modelos, Provedores & Voz · Testes

| Campo | Conteúdo |
|---|---|
| **Escopo** | Gates do 5 e cobertura de cada `RN-MOD-*`. |
| **Dono / arquivos** | `server/providers/*.test.ts`, `server/voice/*.test.ts`, `src/services/providers/*.test.ts`, `src/services/voice/*.test.ts`. |
| **Entradas/saídas** | Comando → verde/vermelho. |
| **Depende de / é consumido por** | Código do 5. |
| **Evidência de pronto** | Gates verdes; nenhuma regra sem prova. |
| **Status** | `paridade` parcial · 2026-12-21 |

| Comando | Cobre | Status |
|---|---|---|
| `npm run test:models` | saúde e validação de provedor | — |
| `npx tsx --test server/voice/*.test.ts` | voz no servidor | — |
| `cargo test --manifest-path src-rust/Cargo.toml` | models/voice no Rust | — |
| `contract:axum|sqlite|rust-writes:models*` | paridade | — |
| `contract:axum|sqlite|rust-writes:voice` | paridade | — |
| `contract:vault-crypto` | cripto do cofre | — |

## Cobertura por regra

| Regra | Prova | Lacuna |
|---|---|---|
| RN-MOD-001 chave criptografada | `contract:vault-crypto`, `providerEngine.test.ts` | — |
| RN-MOD-002 URL HTTPS | `providerEngine.test.ts` | — |
| RN-MOD-003 ping antes de salvar | `providerPingValidation.test.ts` | — |
| RN-MOD-004 saúde medida | `providerHealthMetrics.test.ts`, contrato | — |
| RN-MOD-005 rotação de chave | `contract:sqlite:models` | parcial |
| RN-MOD-006 Gemini no servidor | `providerEngine.test.ts` | parcial |
| RN-MOD-007 aguardando medição | `providerHealthMetrics.test.ts` | — |
| RN-MOD-008 fallback de modelo | `contract:axum:models` | prova de contrato |
| RN-MOD-009 limites de voz | `rateLimiter.test.ts` | — |
| RN-MOD-010 Live com fallback | `liveSessionClient`, `liveVoiceFlow` | — |
| RN-MOD-011 preferência de voz | `liveCapability.test.ts` | — |
