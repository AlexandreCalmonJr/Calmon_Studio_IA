# Chat & Assistente · Node

| Campo | Conteúdo |
|---|---|
| **Escopo** | Express de chat, assistente, maestro e transporte do Live. |
| **Dono / arquivos** | `server/routes/{chatRouter,assistantRouter,maestroRouter}.ts`; `server/routes/assistantIntents/`; `server/maestro/{maestroEngine,assistantLlm,assistantSessions,automationExecutor}.ts`; `server/control-plane/liveTransport.ts`. |
| **Entradas/saídas** | `/chat/*` (chat, stream, compare, preflight, search, sessões, runs, fork/branch, export); `/assistant/*` (sessões, governo, métricas, notificações, playbooks, offline, conectores, PIN, system, mobile); `/maestro/*` (playbooks, route). |
| **Depende de / é consumido por** | 1, 3, 5 / 8 (canal e companion), 10 (UI). |
| **Evidência de pronto** | `npm run test:server` (routes); `contract:axum:chat`, `contract:axum:assistant`, `contract:axum:maestro`. |
| **Status** | `migrando` · chat com escrita Rust sob flag · 2026-12-21 |

## Notas de fronteira

- Rotas de outros donos dentro destes routers: `/tasks/*` (9c), `/assistant/mobile/*` (8), `/assistant/system/*` (11/7).
- O `liveTransport.ts` mora em `server/control-plane/`, mas é do 2 (pasta ≠ dono).
- O `maestroEngine` roteia comando para playbook; `assistantLlm` é o cliente de modelo do assistente (usa o 5).
