# Integrações & Dispositivos · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Express de integrações, sync, controle remoto e WebSocket. |
| **Dono / arquivos** | `server/routes/{integrationsRouter,syncRouter,remoteControlRouter,voiceCompanionRouter}.ts`; `server/integrations/{integrationsEngine,domainConnectors}.ts`; `server/infra/channelsAndScheduler.ts`; `server/mobile/remoteDiscovery.ts`; servidor WS em `server.ts`. |
| **Entradas/saídas** | Rotas de integração, webhooks de canal, sync, comandos remotos, pareamento de dispositivo e canal `/ws`. |
| **Depende de / é consumido por** | 1, 2, 4a, 4b / 10 (shell mobile/desktop). |
| **Evidência de pronto** | `npm run test:server` (integrations, mobile); `contract:axum:integrations`; `contract:axum:sync`; `contract:axum:remote-control`; `contract:axum:ws-bridge`. |
| **Status** | `migrando` · 2026-12-21 |

## Notas

- O WS fica no `server.ts` por enquanto; o alvo é transporte nativo no Axum (último bloqueio estrutural da migração).
- Rotas de canal estão no `brainRouter`; pertencem ao 8.
