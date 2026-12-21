# Integrações & Dispositivos · Regras de negócio

ID: `RN-INT-<n>`. Atualizado 2026-12-21.

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-INT-001 | Pareamento é por ticket e gera token com TTL | Dispositivo pareado → token com validade de 90 dias (`COMPANION_TOKEN_TTL_DAYS`) | `voiceCompanion`, `assistantRouter` (`/mobile/pair/*`) | `contract:axum:assistant` | implementada · prova de contrato |
| RN-INT-002 | Token revogado ou vencido não autentica | Requisição com token revogado/expirado → 401 imediato | `server/mobile/`, `serverState` | `server/mobile/*.test.ts` | implementada · testada |
| RN-INT-003 | Pareamento tem limite | Mais de 10 tentativas/min por IP → 429 | `rateLimiter.ts` (8), `mobile` | `contract:axum:assistant` | implementada · prova de contrato |
| RN-INT-004 | WebSocket valida origem e sessão no upgrade | Upgrade sem token/origem válida → recusado | `server.ts` (`verifyWebSocketUpgrade`) | `serverHardening.test.ts` | implementada · testada |
| RN-INT-005 | Sync é idempotente | Mesmo item sincronizado duas vezes → um único efeito | `syncRouter`, `sync.rs` | `contract:axum:sync`, `contract:sqlite:sync` | implementada · prova de contrato |
| RN-INT-006 | Comando remoto exige dispositivo pareado | Comando sem sessão pareada/aprovada → recusado | `remoteControlRouter` | `contract:axum:remote-control` | implementada · prova de contrato |
| RN-INT-007 | Webhook de canal é autenticado | Webhook sem assinatura/segredo do provedor → recusado | `channelsAndScheduler`, `brainRouter` (`/channels/webhook/:provider`) | `contract:axum:brain` | implementada · prova parcial |
| RN-INT-008 | Binding de canal é escopado por dono | Acessar binding de outro usuário → recusa | `channel_bindings` | `contract:sqlite:integrations` | implementada · prova de contrato |
| RN-INT-009 | Broadcast interno exige token | `/internal/realtime/broadcast` sem `CALMON_INTERNAL_EVENT_TOKEN` → 401 | `server.ts` | `serverHardening.test.ts` | implementada · testada |
| RN-INT-010 | Descoberta na LAN não expõe dado | Beacon de descoberta → só anuncia presença, nada de conteúdo | `remoteDiscovery.ts` | `remoteDiscovery` (teste inline) | implementada · prova parcial |

## Dívidas expostas

- RN-INT-007 e RN-INT-010 têm prova parcial (assinatura de webhook e conteúdo do beacon sem teste dedicado).
- RN-INT-001/003 são rota do 2 com regra do 8: a fronteira física ainda está errada.
