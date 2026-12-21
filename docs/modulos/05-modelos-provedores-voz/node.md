# Modelos, Provedores & Voz · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Express de modelos/provedores e motores de voz. |
| **Dono / arquivos** | `server/routes/modelsRouter.ts`; `server/providers/{providerEngine,hybridAiEngine,modelRouting,providerCapabilities}.ts`; `server/routes/voiceCompanionRouter.ts`; `server/voice/`; `server/state/{tokenQuotaManager,providerVaultHelpers,hardwareDetector}.ts`. |
| **Entradas/saídas** | `/models/*` e rotas de settings de provedor (chaves, ping, health); rotas de voz/companion; catálogo e capacidades. |
| **Depende de / é consumido por** | 1 / 2, 3, 4, 6, 7. |
| **Evidência de pronto** | `npm run test:server` (providers, voice); `contract:axum:models`; `contract:axum:voice`. |
| **Status** | `migrando` · 2026-12-21 |

## Notas

- `providerEngine` faz validação anti-SSRF, cripto, ping e telemetria de saúde.
- Rotas de pareamento/push do companion estão em `voiceCompanionRouter` mas pertencem ao 8.
