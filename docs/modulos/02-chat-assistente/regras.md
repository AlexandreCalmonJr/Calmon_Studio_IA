# Chat & Assistente · Regras de negócio

Fontes: código, testes e o contrato declarado no `README.md` do repositório. ID: `RN-CHA-<n>`. Atualizado 2026-12-21.

## Chat & sessões

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-CHA-001 | Sessão de chat é escopada por dono | Ler/apagar sessão de outro usuário → 404/403 | `server/routes/chatRouter.ts`, `server/brain/repos/chatRepo.ts` | `contract:sqlite:chat` | implementada · prova de contrato |
| RN-CHA-002 | Streaming é incremental e cancelável | `POST /chat/stream` → SSE em deltas; desconexão do cliente encerra a geração | `chatRouter.ts`, `src/services/chat/sessionTransport.ts` | `sessionTransport.test.ts`, `assistantStream.test.ts` | implementada · testada |
| RN-CHA-003 | Run é durável | Queda no meio → `GET /chat/runs/:runId` e `POST /chat/runs/:runId/resume` retomam do checkpoint | `chatRouter.ts`, `durable_runs` | `contract:axum:chat` | implementada · prova de contrato |
| RN-CHA-004 | Artefato de run só é acessível pelo dono | Download de `/chat/runs/:runId/artifacts/:id` → valida dono | `chatRouter.ts` | `contract:axum:chat` | implementada · prova de contrato |
| RN-CHA-005 | Histórico persiste e é pesquisável | Mensagem salva → também indexada em `chat_messages_fts`; `GET /chat/search` busca | `repos/chatRepo.ts`, `chatRouter.ts` | `chatHistoryPersistence.test.ts` | implementada · testada |
| RN-CHA-006 | Fork/branch não altera a sessão original | `fork`/`branch` → cria nova sessão copiando até o ponto; original intacta | `chatRouter.ts` | `contract:sqlite:chat` | implementada · prova de contrato |

## Assistente & intents

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-CHA-007 | Intenção do assistente é contrato golden | Frase de entrada → intenção esperada do catálogo | `server/routes/assistantIntents/`, `src/services/assistant/intents` | `assistantIntentsGolden.test.ts`, `assistantIntentContract.test.ts` | implementada · testada |
| RN-CHA-008 | Modo air-gapped não faz chamada externa | Execução com rede isolada → nenhuma saída para host externo | `server/routes/assistantAirGapped.test.ts` | `assistantAirGapped.test.ts` | implementada · testada |
| RN-CHA-009 | Limites do assistente | 20 comandos/min e 10 streams/min por usuário; 2 streams simultâneos → 429 `RATE_LIMITED`/`STREAM_LIMIT` + `Retry-After` | `server/security/assistantRateLimit.ts` | `assistantRateLimit.test.ts`, `assistantRouteLimits.test.ts` | implementada · testada |
| RN-CHA-010 | PIN do cofre do assistente | Cadastro → 4 a 12 dígitos numéricos; verificação aceita PIN antigo mais longo | `assistantRouter` (`/assistant/security/pin`) | `contract:axum:assistant` | implementada · prova de contrato |
| RN-CHA-011 | Ferramentas externas só com opt-in | Provedor externo → ferramentas apenas com `ASSISTANT_EXTERNAL_TOOLS=1`; sem isso só texto | `server/state/serverState.ts`, `assistantRouter` | `assistantIntentMeta.test.ts` | implementada · prova parcial |

## Live & voz

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-CHA-012 | Live por WebSocket com fallback | Navegador suporta Live → WS; senão → Web Speech; indicador `Voz: Live`/`Voz: Navegador`; preferência `calmon_live_voice_enabled` | `liveTransport.ts`, `src/services/assistant/voice`, `hud` | `liveSessionClient.test.ts`, `liveVoiceFlow.test.ts` | implementada · testada |
| RN-CHA-013 | Barge-in interrompe a fala | Usuário fala durante a resposta → áudio do assistente para | `src/services/assistant/` (`bargeInController`) | `bargeInController.test.ts`, `bargeInMonitor.test.ts` | implementada · testada |

## Companion (rota aqui, dono no 8)

| ID | Regra | Gatilho → Saída | Onde | Prova | Status |
|---|---|---|---|---|---|
| RN-CHA-014 | Token do companion | Token com TTL de 90 dias (`COMPANION_TOKEN_TTL_DAYS`); vencido/revogado não autentica; pareamento 10 tentativas/min/IP | `assistantRouter` (`/assistant/mobile/*`) | `contract:axum:assistant` | implementada · prova de contrato |

## Dívidas expostas

- RN-CHA-011 tem prova parcial (não há teste específico do modo sem `ASSISTANT_EXTERNAL_TOOLS`).
- Várias regras do 2 vivem em rotas de outros módulos (`/assistant/mobile/*` pertence ao 8).
