# Modelos, Provedores & Voz · Regras de negócio

ID: `RN-MOD-<n>`. Fontes: código, testes e contratos declarados no README do repositório. Atualizado 2026-12-21.

## Cofre & provedores

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-MOD-001 | Chave só existe criptografada | Salvar chave → AES-256-GCM no banco + cookie selado; nunca em claro | `server/providers/providerEngine.ts`, `vaultSecret.ts` | `contract:vault-crypto`, `providerEngine.test.ts` | implementada · testada |
| RN-MOD-002 | URL do provedor é HTTPS válida | `base_url` inválida ou não-HTTPS → recusa (anti-SSRF) | `providerEngine.ts` (`validateProviderBaseUrl`) | `providerEngine.test.ts` | implementada · testada |
| RN-MOD-003 | Ping antes de salvar no modo validação | Chave/URL nova sem ping → bloqueia; opção manual "salvar mesmo assim" | `src/services/providers/providerPingValidation.ts` | `providerPingValidation.test.ts` | implementada · testada |
| RN-MOD-004 | Saúde é medida, não estimada | Sondagem de `/models` → latência e status persistidos; classifica em Excelente ≤350 ms, Estável ≤900 ms, Lenta >900 ms, Erro, Aguardando | `providerEngine.ts`, `src/services/providers/providerHealthMetrics.ts` | `providerHealthMetrics.test.ts`, `contract:axum:models` | implementada · testada |
| RN-MOD-005 | Múltiplas chaves por provedor com cota | Chave ativa esgotada ou 429 → rotaciona para a próxima; cota diária persistida | `providerEngine.ts`, `tokenQuotaManager.ts` | `contract:sqlite:models` | implementada · prova parcial |
| RN-MOD-006 | Gemini é do servidor | Chamada Gemini → usa `GEMINI_API_KEY` do servidor, não o cofre do usuário | `hybridAiEngine.ts` | `providerEngine.test.ts` | implementada · prova parcial |
| RN-MOD-007 | Provedor sem medição não é "erro" | Nunca testado → `Aguardando medição`, não erro | `providerHealthMetrics.ts` | `providerHealthMetrics.test.ts` | implementada · testada |
| RN-MOD-008 | Modelo desconhecido cai no fallback | Modelo fora do catálogo → fallback declarado, sem erro silencioso | `modelRouting.ts` | `contract:axum:models` | implementada · prova de contrato |

## Voz

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-MOD-009 | Limites de voz | Transcrição 20/min e TTS 30/min por usuário → 429 | `server/security/rateLimiter.ts` (`RATE_LIMITS`), `voiceCompanionRouter` | `rateLimiter.test.ts` | implementada · testada |
| RN-MOD-010 | Live escolhe motor com fallback | Suporte a Live → WS; senão Web Speech | `liveTransport.ts` (2), `server/voice/` | `liveSessionClient.test.ts`, `liveVoiceFlow.test.ts` | implementada · testada |
| RN-MOD-011 | Preferência de voz persiste | `calmon_live_voice_enabled` gravado → próxima sessão usa o mesmo modo | `src/services/assistant` | `liveCapability.test.ts` | implementada · testada |

## Dívidas expostas

- RN-MOD-005 e 006 têm prova parcial.
- O cofre é do 5 para a regra, mas a cripto e o cookie são do 1: o teste de paridade é compartilhado.
