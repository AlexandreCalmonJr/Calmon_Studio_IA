# Auditoria do projeto — 04/12/2026

Auditoria técnica do repositório `Frontend_calmonHub` cobrindo build, tipagem,
testes Node/Python, E2E, contratos, segurança e pendências documentadas.

## 1. Escopo executado

| Verificação | Comando | Resultado |
| :--- | :--- | :--- |
| Tipagem do cliente | `npm run typecheck` | ✅ |
| Tipagem do servidor | `npm run typecheck:server` | ✅ |
| Lint (TS + CSS + a11y) | `npm run lint` | ✅ 0 `!important`, ESLint sem erros |
| Build de produção | `npm run build` | ✅ |
| Testes de servidor | `npm run test:server` | ✅ 224/224 |
| Testes de cliente | `npm run test:services` | ✅ 171/171 |
| Testes Python | `npm run test:python` | ✅ 48/48 |
| E2E Playwright | `npm run test:e2e` | ✅ 8/8 (após correção do locator) |
| Contratos Node ↔ Python | `npm run contract:check` | ✅ (após correção do comparador) |
| Smoke do Control Plane | `npm run smoke:control-plane` | ✅ 11/11 (execução anterior) |

## 2. Correções aplicadas

| ID | Severidade | Achado | Correção |
| :--- | :--- | :--- | :--- |
| A-01 | Alta | `/health` do worker Python perdeu `python_version`, `data_dir`, `storage` e `sidecar` em refatoração anterior; 4 testes pytest falhavam. | Campos restaurados em `services/python-worker/app/main.py`, mantendo `/health` sem segredos. |
| A-02 | Alta (segurança) | Upgrade WebSocket aceitava sessão via `?session_token=`/`?token=`, que vaza em logs, histórico e proxies. | Removido o fallback de query string em `server/security/serverHardening.ts`; autenticação agora só por cookie, `x-calmon-session` ou `Bearer`. Teste atualizado para exigir rejeição. |
| A-03 | Média | `npm run contract:check` falhava no Windows apenas por CRLF vs LF nos tipos gerados. | `scripts/contract-gen.mjs` normaliza EOL antes de comparar; o contrato real continua idêntico. |
| A-04 | Média | E2E de música/voz procurava placeholder antigo (`Digite um comando`), que não existe mais no HUD. | Teste passou a usar o `aria-label` real (`Mensagem para …`), mais estável a mudanças de texto. |
| A-05 | Média | Startup do worker poluía o log com `LangChainPendingDeprecationWarning` e `Failed to send telemetry event ... capture() takes 1 positional argument`; o ChromaDB ainda enviava telemetria por padrão, contrariando a promessa de worker offline. | `posthog==3.25.0` fixado (API posicional exigida pelo chromadb 0.5.23), telemetria do ChromaDB desligada explicitamente e aviso do LangGraph filtrado apenas na importação. |
| A-06 | Média | Job `rag_ingest` chamava `store.ingest_document(...)` com argumentos posicionais, mas a assinatura é keyword-only; o job falhava com `TypeError` em runtime. | Chamada convertida para argumentos nomeados e coberta por teste de integração em `tests/test_jobs.py`. |
| A-07 | Baixa | Os endpoints `/system/metrics` e `/system/health/details` existiam, mas nenhum componente do cliente os consumia: não havia superfície visual para latência/erros. | Adicionado `RuntimeMetricsPanel` em Servidor & Cérebro → Diagnóstico, com KPIs (uptime, latência média, erros HTTP, sidecar/worker) e tabela de rotas mais chamadas; atualiza a cada 15s sem sair da instância. |
| A-08 | Baixa | A meta de p95 de leitura do SQLite (< 20 ms) não tinha benchmark reprodutível nem medição contínua, então não havia como detectar regressão. | Criado `npm run bench:sqlite` (banco temporário, 120 sessões/1.800 mensagens/2.000 logs/500 tarefas) e amostra cacheada de leitura exposta em `/system/metrics` como `sqlite_read_latency`; p95 publicado no painel de diagnóstico com orçamento explícito. Medição atual: p95 geral ≈ 1,3 ms. |
| A-09 | Baixa | A fila de jobs do worker Python não era visível ao Node: o painel não mostrava profundidade nem jobs em execução. | `JobQueueManager.stats()` + `GET /jobs/stats` no worker (protegido pelo token interno), proxy cacheado por 5 s em `/system/metrics` (`python_worker_queue`) e KPI "Fila do Worker" no painel de diagnóstico. |
| A-10 | Média | Não havia ADR formal do RAG: a decisão existia apenas como bullet do planejamento e a P-02 tratava `/rag/query` como se fosse o único RAG, ignorando o RAG nativo já ligado ao chat. | Registrado [`ADR-004-RAG.md`](./ADR-004-RAG.md): RAG nativo Node/SQLite é o oficial do chat (com citações e fallback offline); `/rag/query` do worker permanece opt-in, com critérios objetivos de qualidade/latência/testes e prazo de remoção em 2027-06-30. Planejamento e índice de documentação atualizados. |
| A-11 | Baixa | Os bancos de runtime `.calmon-brain/brain.db` e dois `workspaces/*/state.db` estavam versionados: apareciam como modificados a cada execução e podiam ser commitados por acidente. | `.gitignore` passou a cobrir `*.db` na raiz e nos workspaces; os três arquivos foram removidos do índice com `git rm --cached` (continuam no disco) e são recriados pelo store no boot. |
| A-12 | Baixa | `npm audit --omit=dev` acusava 2 moderadas: `exceljs@4.4.0` → `uuid < 11.1.1` (GHSA-w5hq-g745-h8pq, buffer bounds em v3/v5/v6). O ExcelJS usa apenas `uuid.v4`, mas o advisory seguia no relatório. | Adicionado `overrides` no `package.json` fixando `uuid ^11.1.1` sob `exceljs`; lockfile atualizado, `npm audit --omit=dev` passou a 0 vulnerabilidades e o round-trip de `.xlsx` foi validado (geração/leitura) além dos testes focados. |
| A-13 | Baixa | `capabilities.ts` tinha 2.262 linhas e 80 capacidades em um único arquivo, concentrando navegação, mídia, agentes, governança e sistema; qualquer mudança de domínio gerava conflito de merge e revisão ampla. | Registro e helpers extraídos para `capabilityRegistry.ts` (77 linhas) e as 80 definições divididas em `capabilities/*.ts` por domínio (12 arquivos, todos < 550 linhas). `capabilities.ts` virou fachada de 29 linhas que preserva a API pública e a ordem do manifesto. Ordem e IDs conferidos contra o HEAD, `typecheck:server`, 224 testes e `contract:check` verdes. |
| A-14 | Baixa | `assistantRouter.ts` tinha 1.764 linhas: pipeline do Maestro (`handleAssistantCommand`), rotas de automações/webhook/outbox e rotas de sessões, segurança e mobile no mesmo arquivo. | Pipeline extraído para `assistantCommandHandler.ts` (782 linhas) com contexto injetado (`db`, `offlineBrain`, `store`); mídia para `assistantMediaCommand.ts` (123); automações, webhook assinado, outbox e aprovação para `assistantAutomationRoutes.ts` (243). O router ficou com 621 linhas; as 40 rotas foram conferidas por conjunto contra o HEAD, com `typecheck:server`, 224 testes e `contract:check` verdes. |
| A-15 | Baixa | `sqliteBrainStore.ts` tinha 2.294 linhas e misturava schema/migrações, perfis multi-brain, dispositivos pareados, transferência/backup, workspaces/MCP, estado operacional, chat, auth e runs duráveis, dificultando revisão e teste por domínio. | Schema, migrations e abertura extraídos para `sqliteBrainSchema.ts` (362 linhas); perfis/dispositivos para `repos/brainProfilesRepo.ts` (284); sync/exportação/backup/auditoria para `repos/brainTransferRepo.ts` (577); workspaces/filas/MCP para `repos/workspaceMcpRepo.ts` (448); estado/retenção para `repos/maintenanceRepo.ts` (113). As delegações públicas foram para `brainStoreFacade.ts` (539) e o store concreto ficou com 374 linhas. `typecheck` (cliente+servidor), 224 testes, `contract:check` e `bench:sqlite` (p95 0,81 ms) verdes. |

| A-16 | Baixa | O áudio do Modo Live dependia do par HTTP `POST /voice/transcribe` + TTS e de um único blob ao final da fala; transcrição e streaming viviam dentro de `voiceCompanionRouter.ts` e do componente, sem teste isolado. | Transcrição extraída para `server/voice/audioTranscription.ts` (193 linhas, cascata Groq → OpenAI → Gemini → worker com credencial injetável) e reutilizada pelo endpoint. Transporte ganhou `live.audio.begin/chunk/end/cancel` com buffer por sessão, limites de 8 MB/2 min, descarte em barge-in/stop e evento `live.audio.transcript`; cliente ganhou `beginAudioTurn/pushAudioChunk/endAudioTurn/cancelAudioTurn`; MediaRecorder do HUD envia chunks de 250 ms e só cai no `/voice/transcribe` quando o WS falha. Glue do cliente isolada em `liveAudioStream.ts` com testes. A rota local evoluiu para full-duplex: `audio/pcm;rate=16000` via AudioWorklet (`pcmCapture.ts`), parciais do faster-whisper a cada ~500 ms (`live.audio.partial`), turno convertido para WAV no servidor (`liveAudioPcm.ts`) e TTS Kokoro em streaming por sentença (`speechStreamPlayer.ts`, janela de 2). O barge-in automático roda em `bargeInMonitor.ts`: 3 frames de 100 ms acima do limiar de RMS durante o TTS, com gate de AEC (desligado quando o navegador reporta `echoCancellation: false`) e botão/Esc como interrupção manual. `typecheck` (cliente+servidor), 513 testes, 49 testes Python e `contract:check` verdes. WebRTC continua descartado para loopback; LiveKit só se houver acesso remoto/multi-dispositivo. |

| A-17 | Baixa | `voiceCompanionRouter.ts` tinha 1.116 linhas; o handler `/voice/tts` ocupava ~370 delas e repetia o mesmo bloco de Google/ElevenLabs/Cartesia duas vezes (retry com chaves e vozes padrão divergentes). | A cascata Kokoro → worker → Google Chirp 3 → ElevenLabs → Cartesia → OpenAI → Edge foi para `server/voice/audioSynthesis.ts` (335 linhas), com credencial da OpenAI e worker injetáveis, cooldown de 503 preservado e um motor por tentativa. O router ficou com 703 linhas (abaixo do limite de 800), mantendo o contrato `{ audioBase64, audio_base64, mimeType, mime_type, provider, fallback }`; 5 testes novos cobrem Kokoro, worker, Google, ElevenLabs/Cartesia/OpenAI e fallback. |

## 3. Pendências confirmadas (não bloqueantes)

| ID | Severidade | Pendência | Observação |
| :--- | :--- | :--- | :--- |
| P-01 | Média | 50 arquivos-fonte acima de 800 linhas no código commitado (51 no working tree porque `Overview.tsx` local passou de 800); ex.: `AssistantHudView.tsx` 2.463, `serverState.ts` 1.719. | Refatoração incremental; não é regressão desta auditoria. `capabilities.ts` (A-13), `assistantRouter.ts` (A-14), `sqliteBrainStore.ts` (A-15) e `voiceCompanionRouter.ts` (A-17) já foram fatiados. A-16 impede que o áudio do Live entre no componente como mais um bloco de 70 linhas. |
| P-06 | Resolvida (local) | Áudio do Live tem streaming por WebSocket com PCM16 (`audio/pcm`), parciais do faster-whisper e transcrição final no worker; TTS em streaming por sentença. WebRTC full-duplex nativo foi descartado para loopback (NAT/TURN/jitter não se aplicam) e só volta se houver acesso remoto/multi-dispositivo via LiveKit self-hosted. | Ver A-16 e `PLANNING_ASSISTANT_STUDIO_LIVE.md` (P4). |

## 4. Pontos fortes verificados

- Segurança de autenticação: senhas com `scrypt`, comparações com
  `timingSafeEqual`, rate limit em login/registro/bootstrap, CSRF para escrita
  por cookie e sessão obrigatória em todas as envs.
- Nenhum `.env` ou segredo versionado; `.gitignore` cobre runtime, `dist`,
  `release`, `test-results` e modelos.
- Nenhum `eval`/`new Function` no cliente. O único `dangerouslySetInnerHTML`
  usa SVG estático do servidor (`buildProfessorLesson`), sem interpolação de
  entrada do usuário.
- Execução de comandos administrativos remotos é allowlistada e ações de nível
  2 exigem aprovação consumida no servidor.
- Contratos Node ↔ Python são gerados e verificados no CI local.
- Diagnóstico cobre latência/erros por rota, p95 de leitura do SQLite e
  profundidade/estado da fila do worker Python, sem expor segredos.
- Worker Python não envia telemetria externa: ChromaDB configurado com
  `anonymized_telemetry=False` e sem warnings de dependência no startup.
- E2E cobre acessibilidade (axe-core), assistente, mobile companion, Studio,
  31 rotas e smoke.

## 5. Recomendações de próximo ciclo

1. Continuar a quebra dos god files de maior risco de merge: `AssistantHudView`
   e `serverState`; `capabilities`, `assistantRouter`, `sqliteBrainStore` e
   `voiceCompanionRouter` já foram fatiados (A-13/A-14/A-15/A-17).
2. Seguir o [`ADR-004-RAG.md`](./ADR-004-RAG.md): manter o RAG nativo como padrão do chat
   e só ligar `/rag/query` se os critérios de corpus, nDCG@5/MRR, latência e testes
   forem cumpridos; caso contrário, remover o caminho experimental até 2027-06-30.
3. Rodar `npm run bench:sqlite` no CI ou em cada release para detectar regressões
   de leitura do SQLite (p95 atual ≈ 1,3 ms, orçamento 20 ms).
4. Manter o `overrides` de `uuid` sob `exceljs` até o ExcelJS adotar uma versão
   corrigida; ao atualizar, remover o override e confirmar `npm audit --omit=dev`
   e o round-trip de `.xlsx`. Nunca usar `npm audit fix --force` às cegas.
5. Manter o smoke e o E2E no CI para evitar regressões como as corrigidas aqui.
