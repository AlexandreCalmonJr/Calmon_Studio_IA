# Auditoria do Modo Assistente (Calmon IA)

> **Data:** 11/12/2026
> **Versão auditada:** `calmon-dashboard@3.2.0` (commit `3b4fa97`)
> **Tratativa:** [PLANO_TRATATIVA_ASSISTENTE_2026-12-11.md](./PLANO_TRATATIVA_ASSISTENTE_2026-12-11.md)
> **Escopo:** Modo Assistente completo — HUD, pipeline de comando, catálogo de intenções, executores por domínio, voz/Live, sessões/memória, governança/privacidade, automações, controle do desktop, companion mobile e APIs `/assistant/*`.
> **Método:** leitura estática do código real (frontend + backend + Electron + testes), sem execução da aplicação. Nenhuma alteração de comportamento foi feita neste trabalho; apenas este documento foi criado.

---

## 0. Sumário executivo

O Modo Assistente é um **control plane conversacional local-first** do Calmon Studio. Ele combina quatro camadas:

1. **HUD** (`src/features/assistant/hud/AssistantHudView.tsx`, ~3.160 linhas) — núcleo visual, voz, cartões, sessões, aprovações, pareamento mobile, onboarding e personalização.
2. **Pipeline unificado** (`server/routes/assistantCommandHandler.ts`) — Maestro → intents pessoais → bloqueio air-gapped → rotas determinísticas → cache semântico → LLM com tools → web fallback.
3. **Executores de intenção** (`server/routes/assistantIntents/`) — 90 intenções de catálogo, 94 handlers reais distribuídos em 12 módulos, com persistência SQLite por usuário.
4. **Governança e integrações** — aprovação humana, autonomia, privacidade, PIN/cofre, automações HMAC, outbox de ações, Home Assistant, YouTube, clima/notícias/economia/ciência/saúde/mercado e MCP.

**Números-chave**

| Métrica | Valor |
| --- | --- |
| Intenções no catálogo JSON | 90 (20 categorias) |
| Regras no detector do cliente | 94 |
| Handlers no executor do servidor | 94 (12 arquivos) |
| Rotas `/assistant/*` | 37 + 7 de automações |
| Capacidades do Control Plane expostas ao assistente | 84 |
| Comandos canônicos do Control Plane | 95 |
| Testes unitários específicos do assistente | 16 arquivos |
| Testes E2E do assistente | 2 (`assistant-hud.spec.ts`, `assistant-companion.spec.ts`) |

**Conclusões principais**

- A arquitetura é sólida: separação clara entre UI, roteamento, execução e governança; intenções com persistência real; aprovação antes de ações sensíveis.
- Há **três fontes de verdade** para intenções (catálogo JSON, detector por regex, executor) que já divergem em pontos concretos (ver §16).
- O modo **Live por WebSocket** existe e é testado, mas está integrado apenas ao modal do Companion — o HUD principal usa Web Speech API + TTS.
- Rotas conversacionais de alto custo (`/assistant/command` e `/assistant/command/stream`) não têm *rate limit* dedicado.
- Ações de dispositivo dependem do bridge Electron (`window.calmonDesktop`); fora dele, degradam para “card informativo”.

---

## 1. Arquitetura geral

```
┌─────────────────────────────────────────────────────────────────────┐
│ Electron / Navegador                                                  │
│  ┌──────────────────────┐   ┌──────────────────────────────────────┐ │
│  │ PrimaryRail / App     │   │ AssistantHudView (HUD)              │ │
│  │ tab /assistente       │   │  • avatar, estados, LED, densidade  │ │
│  └──────────┬───────────┘   │  • voz (wake word, STT, TTS)        │ │
│             │               │  • cards, briefing, música, Excel   │ │
│             │               │  • sessões, aprovações, PIN, mobile │ │
│             │               └──────────────┬───────────────────────┘ │
│             │                              │ SSE / REST              │
└─────────────┼──────────────────────────────┼─────────────────────────┘
              │                              ▼
┌─────────────┴─────────────────────────────────────────────────────────┐
│ server.ts → /api/v1                                                    │
│  createAssistantRouter ──► assistantCommandHandler                     │
│    │                        ├─ sanitização de PIN                      │
│    │                        ├─ redação de PII (hybrid_redacted)        │
│    │                        ├─ Maestro (rota + cascata)                │
│    │                        ├─ sessão/histórico + memória longa        │
│    │                        ├─ Control Plane (comandos de Studio)      │
│    │                        ├─ intents pessoais (SQLite)              │
│    │                        ├─ bloqueio air-gapped                     │
│    │                        ├─ rotas determinísticas                  │
│    │                        ├─ cache semântico                         │
│    │                        ├─ LLM + tool-calling                      │
│    │                        └─ web search / fallback                   │
│    ├─ automações (HMAC, runs, outbox, decide)                          │
│    ├─ governança (privacyMode, autonomyLevel)                          │
│    ├─ brain (memórias, auditoria, backup/restore)                      │
│    ├─ offline queue                                                   │
│    ├─ sistema/TI (volume, winget, lock, diagnostics)                   │
│    ├─ PIN/cofre, notificações, briefing                               │
│    └─ mobile (pairing, upload, action-card)                            │
│                                                                        │
│  /ws ──► liveTransport (Live por WebSocket, usado pelo Companion)      │
│  /api/v1/voice/tts ──► TTS do HUD                                     │
└───────────────────────────────────────────────────────────────────────┘
```

### Camadas e responsabilidades

| Camada | Arquivos principais | Responsabilidade |
| --- | --- | --- |
| Shell/rota | `src/App.tsx`, `src/router.ts`, `electron/main.mjs` | Rota `assistant: '/assistente'`; menu “Modo Assistente (Calmon)” abre `http://127.0.0.1:<port>/assistente`. |
| HUD | `AssistantHudView.tsx`, `assistantHudEngine.ts`, `CalmonCoreHero`, `HolographicCoreC`, `HolographicOrb`, `CalmonSlimeSvg` | Estado visual, cartões, voz, sessões, onboarding, personalização e aprovações. |
| Cliente de dados | `assistantSessions.ts`, `assistantStream.ts`, `offlineQueue.ts`, `automationOutbox.ts`, `musicIntent.ts`, `assistantWeather.ts` | Persistência local, SSE, fila offline, outbox e intenções auxiliares. |
| Roteamento | `maestroEngine.ts` | `routeMaestroCommand`, `selectCascadeTier`, playbooks, professor, Excel, automação, quick math. |
| Pipeline | `assistantCommandHandler.ts` | Orquestra tudo e produz `MaestroHudResponse`. |
| Execução | `assistantIntents/*.ts` | Handlers com efeitos reais (SQLite, HTTP, LLM, ações de desktop). |
| Control Plane | `assistantBridge.ts`, `assistantTools.ts`, `commandRegistry.ts`, `capabilities/*` | Comandos de Studio, multi-agente, tool-calling, aprovação e undo. |
| Voz | `voice/*`, `liveTransport.ts`, `browserSpeech.ts`, `voiceCompanion.ts` | Wake word, STT, TTS, VAD, barge-in, Live WS. |
| Governança | `offlineBrainEngine.ts`, `itTechEngine.ts`, `redaction.ts` | Privacidade, autonomia, PIN/DPAPI, redação, ações de sistema. |

---

## 2. Superfície do HUD (o que o usuário vê e faz)

Arquivo central: `src/features/assistant/hud/AssistantHudView.tsx`.

### 2.1 Cabeçalho e estado

- Nome e identidade do assistente (`useAssistantIdentity`, `AssistantIdentityContext`), com presets e normalização (`assistantIdentity.ts`).
- Pílula de estado com rótulos PT-BR (`ASSISTANT_STATE_LABELS_PT`): idle, ouvindo, pensando, falando, sucesso, erro, dormindo.
- Seletor de **densidade** (`focus` / `full`) e de **estilo do anel LED** (`semantic`, `cyan_hud`, `rgb_fluid`), persistido em `localStorage`.
- Amostra de voz, “ler todos os cartões” e botão para alternar ao **Modo Studio**.
- Botão de **sessões recentes** (lista, seleção, exclusão).

### 2.2 Núcleo visual / avatar

- `CalmonCoreHero` + `HolographicCoreC` + `HolographicOrb` + `CalmonSlimeSvg`.
- Estado derivado por `resolveCalmonCoreState` (`calmonStateMachine.ts`), com `CALMON_SUCCESS_HOLD_MS = 2400` e `CALMON_IDLE_SLEEP_MS = 5 min`.
- Avatar configurável em `calmonAvatarEngine.ts`: cor (`blue`, `cyan`, `purple`, `green`), acessório (`none`, `crown`, `wizard_hat`, `glasses`, `backpack`), roupa (`assistant`, `mage`, `warrior`, `explorer`) e personalidade (`cheerful`, `calm`, `focused`, `curious`, `formal`).
- Catálogo de mascotes em `mascots.ts` (`MASCOT_CATALOG`, humores, acessórios e `getDefaultMascotForRole`).

### 2.3 Entrada e voz no HUD

- Campo de texto, botão de enviar, botão de microfone, mute e “interromper fala”.
- **Wake word** “Ei Calmon” via `detectWakeWord` (`services/voice/voiceCompanion`), com modo contínuo opcional.
- **STT**: `SpeechRecognition` do navegador.
- **TTS**: `speakWithBrowserSynthesis` ou áudio retornado por `POST /api/v1/voice/tts` (`extractTtsAudio`, `playAudioBase64`), com `cancelBrowserSpeech`/`stopAudioPlayback`.
- Legendas do usuário e do assistente em tempo real.
- Trava de privacidade do microfone (`micPrivacyLocked`) e cofre por PIN.
- Anexo de **CSV/JSON** no dock de entrada: o HUD lê o arquivo, monta `rows` (máx. 50) e chama `POST /assistant/excel-dashboard`; para binários envia `fileBase64`.

### 2.4 Painéis laterais e cartões

- **Telemetria rápida**: CPU, memória, disco livre e modo offline.
- **Atalhos de conhecimento**: pastas de notebooks (`fetchNotebookFolders`) e navegação.
- **Barra de briefing**: etapas `agenda`, `emails`, `noticias`, `clima`, `proatividade`, `metas`, `aprendizado`, com avanço por `advanceBriefingStep`.
- **Cartões multimodais** (`MultimodalHudCard`): spotlight central + grade docked, com ações “ler em voz alta” e “abrir em destaque”.
- **Cartão de música** (`MusicPlayerCard`): resolve faixa via `resolveMusicTrack`, mostra prévias e player; comandos reconhecidos por `extractMusicQuery`/`isMusicStopCommand`.
- **Cartão Excel GenUI** (`ExcelGenUiCard`): dashboard com `recharts` a partir de linhas CSV/JSON ou comando “relatório”.
- **Aula do professor**: `professorLesson` com diagrama SVG, quiz e seleção de resposta (`quizSelectedIdx`).
- **Barra de agentes**: lista via `fetchAgents`, execução via `runAgentPlayground` e log de interações.
- **Cartão de aprovação**: `pendingApproval`/`controlAction`, com decisão em `POST /assistant/automations/decide` (ou endpoint do Control Plane, conforme origem).
- **Cofre PIN**: setup (`POST /assistant/security/pin`) e verificação (`POST /assistant/security/pin/verify`), com mensagens de status.
- **Pareamento mobile**: `POST /assistant/mobile/pair/ticket`, QR gerado sob demanda (`qrcode` importado dinamicamente), validade de 90 s.
- **Notificações**: leitura de não lidas (`GET /assistant/notifications?status=unread`) e ack (`/notifications/ack`, `/ack-all`).
- **Fila offline**: leitura/escrita em `/assistant/offline/queue` e sincronização em `/assistant/offline/sync`, espelhada em `localStorage` (`calmon_offline_pending_queue`).
- **Outbox de automações**: `drainAutomationOutbox` executa ações pendentes via bridge desktop.
- **Onboarding em 3 etapas**: nome do assistente, teste de voz e conclusão (`isAssistantOnboardingDone` / `markAssistantOnboardingDone`).
- **Pomodoro** local (`formatPomodoroClock`, 25 min por padrão).

### 2.5 Serviços de apoio do HUD

| Serviço | Funções |
| --- | --- |
| `assistantHudEngine.ts` | estados, rótulos PT, estilos de LED, briefing, troca de modo, onboarding, paletas de anel. |
| `assistantWeather.ts` | clima do HUD (cidade configurável, cache). |
| `assistantSessions.ts` (client) | ID de sessão em `localStorage`, listar/obter/excluir sessões. |
| `assistantStream.ts` | consumo de SSE com eventos `token`, `final`, `error`. |
| `musicIntent.ts` | extração de consulta musical e detecção de “parar música”. |
| `offlineQueue.ts` | fila local com `enqueueOfflinePrompt`, `flushOfflineQueue`, `readOfflineQueue`. |
| `automationOutbox.ts` | `listAutomationOutbox`, `ackAutomationOutbox`, `drainAutomationOutbox`, bridge `calmonDesktop`. |

### 2.6 Componentes de voz em `src/services/assistant/voice/`

| Arquivo | Funções/classes |
| --- | --- |
| `liveSessionClient.ts` | `LiveSessionClient`, `LiveSessionError`; modos `live`, `discreet`, `focus`; transporte WebSocket (`/ws`), fallback HTTP. |
| `liveAudioStream.ts` | `LiveAudioStream`, `pickRecorderMimeType`, `blobToBase64`. |
| `pcmCapture.ts` | `buildPcmWorkletSource`, `PcmCapture` (AudioWorklet PCM 16 kHz). |
| `localVoiceCapture.ts` | `evaluateVoiceActivity`, `LocalVoiceCapture`, threshold RMS `0.018`. |
| `bargeInMonitor.ts` | `evaluateBargeIn`, `BargeInMonitor`; RMS `0.12`, 3 frames. |
| `speechStreamPlayer.ts` | `splitSpeechChunks` (240 caracteres), `SpeechStreamPlayer`. |

> O HUD principal **não** usa `useLiveAssistantSession`; esse hook é consumido por `src/features/companion/VoiceLiveHudModal.tsx`. No HUD, a voz é Web Speech API + TTS.

---

## 3. Pipeline do comando

Arquivo: `server/routes/assistantCommandHandler.ts` (chamado por `POST /assistant/command` e reutilizado pelo SSE `POST /assistant/command/stream`).

Ordem efetiva:

1. **Validação/sanitização** — `AssistantCommandSchema` (`prompt` 1–32.000; `rows` até 500; `history` até 50; `sessionId`; `assistantName`; opcional `spotifyToken`). PIN é removido/tratado antes de qualquer log.
2. **Redação de PII** no modo `hybrid_redacted`.
3. **Maestro** — `routeMaestroCommand` escolhe domínio/agente e `selectCascadeTier` define `local_fast`, `hybrid_specialist` ou `cloud_reasoning`.
4. **Sessão/histórico** — com `sessionId` válido, carrega histórico persistido e grava o turno. Falha de persistência não derruba a resposta.
5. **Memória longa** — a partir de 8 turnos consolida resumo durável (local, best-effort).
6. **Plano multi-agente** — `buildAssistantOrchestration` com o mesmo catálogo do Chat.
7. **Comandos de Studio** — `tryHandleAssistantControlCommand` resolve o registry e executa via Gateway; rota `alexa_app` só permite navegação.
8. **Intenções pessoais** — `tryExecuteAssistantIntent` executa handlers reais, respeitando `MAESTRO_OWNED_INTENTS` (clima, notícias, mídia, cálculo, casa etc. ficam com o Maestro quando a rota não é `chat`).
9. **Bloqueio air-gapped** — se `privacyMode === 'air_gapped'`, só passa a allowlist `AIR_GAPPED_SAFE_INTENTS`; demais retornam bloqueio explícito.
10. **Rotas determinísticas** (nesta ordem): economia (AwesomeAPI/BCB/IBGE), ciência (arXiv/PubMed/OpenAlex), saúde/nutrição (Open Food Facts + disclaimer), notícias (RSS G1), clima (Open-Meteo), casa inteligente (Home Assistant), cache semântico offline.
11. **Contexto pessoal** — lembretes, tarefas, notificações não lidas e fatos guardados entram no system prompt.
12. **LLM** — `generateAssistantReply` (25 s de timeout), com tools nativas quando o provedor é Gemini; respeita air-gapped e cai para regras se não houver provedor.
13. **Cache** — gravação best-effort.
14. **Web search fallback** — Wikipedia PT-BR + DuckDuckGo quando não há evidência local.
15. **Fallback final** — resposta determinística com card.

### Roteamento do Maestro

`maestroEngine.ts` expõe:

- `ENRICHED_AGENT_PLAYBOOKS` (18+ playbooks) e `routeMaestroCommand`.
- Domínios/ações: `chat`, `dados_excel`, `automacao_rascunho`, `professor`, `noticias_voz`, `economia`, `ciencia`, `saude`, `alexa_volume`, `alexa_midia`, `ti_sistema`, `alexa_app`, `offline`.
- `requiresApproval` para automação e TI; `actionKind` orienta o pipeline.
- `buildExcelGenUiDashboard`, `buildProfessorLesson`, `parseAutomationRule`, `extractScheduledHourMinute`, `shouldCronRuleFireNow`, `selectCascadeTier`, `adaptMaestroPlanOnFailure`, `reflectBeforeDelivery`, `evaluateQuickMathOrConversion`.
- `shouldAgentTriggerWebFallback` e o disclaimer de saúde (`HEALTH_INFO_DISCLAIMER_PT`).

---

## 4. Catálogo de intenções

### 4.1 Fontes

| Fonte | Arquivo | Conteúdo |
| --- | --- | --- |
| Catálogo JSON | `src/services/assistant/intents/assistantIntents.json` | 44 intenções base. |
| Catálogo JSON | `additionalAssistantIntents.json` | 22 intenções adicionais. |
| Catálogo JSON | `specializedAssistantIntents.json` | 24 intenções especializadas. |
| Detector | `intentDetector.ts` | 94 regras regex + `detectIntent` + `DETECTABLE_INTENT_NAMES`. |
| Executor | `server/routes/assistantIntents/index.ts` | 94 handlers reais, exclusões de Maestro e allowlist air-gapped. |

Total do catálogo: **90 intenções** em 20 categorias.

### 4.2 Intenções por categoria (catálogo)

| Categoria | Qtd. | Intenções |
| --- | ---: | --- |
| Produtividade e Organização | 7 | `create_reminder`, `set_alarm`, `manage_calendar`, `manage_tasks`, `todo_list`, `take_note`, `search_notes` |
| Comunicação | 5 | `send_message`, `send_email`, `read_notifications`, `summarize_messages`, `make_call` |
| Pesquisa, Conhecimento e Informação | 6 | `web_search`, `get_answer`, `get_weather`, `get_news`, `calculate`, `convert_units` |
| Multimédia e Entretenimento | 3 | `play_media`, `control_media`, `identify_media` |
| Navegação e Mobilidade | 3 | `get_directions`, `find_places`, `check_transit` |
| Automação Residencial e Dispositivos | 4 | `control_device`, `run_routine`, `trigger_scene`, `check_device_status` |
| Sistema, Rede e Automação Técnica | 6 | `execute_command`, `run_script`, `system_monitoring`, `network_diagnostics`, `code_helper`, `debug_assistant` |
| Conversação e Meta-Intents | 10 | `greeting`, `farewell`, `small_talk`, `help`, `list_capabilities`, `cancel`, `stop`, `undo`, `fallback`, `unknown` |
| Finanças Pessoais e Orçamento | 4 | `log_expense`, `log_income`, `check_budget`, `track_bill` |
| Saúde, Bem-Estar e Hábitos | 3 | `log_health_metric`, `track_habit`, `manage_medication` |
| Estudo, Aprendizagem e Foco | 3 | `start_focus_session`, `generate_flashcards`, `explain_concept` |
| Trabalho, Projetos e Documentos | 4 | `manage_project_task`, `summarize_content`, `draft_content`, `search_files` |
| Compras, Alimentação e Casa | 3 | `track_pantry_inventory`, `get_recipe`, `compare_products` |
| Viagens e Reservas | 2 | `check_booking`, `plan_itinerary` |
| Segurança, Privacidade e Memória | 3 | `manage_memory`, `toggle_privacy_mode`, `confirm_action` |
| Trader e Economia | 7 | `check_market_price`, `analyze_chart_or_setup`, `calculate_position_size`, `set_price_alert`, `check_economic_calendar`, `track_portfolio`, `explain_macro_or_market_event` |
| Saúde (especializada) | 4 | `log_symptom_or_vital`, `query_health_history`, `manage_health_appointment`, `general_health_info` |
| Bem-Estar | 3 | `log_mood_and_energy`, `start_wellbeing_exercise`, `suggest_wind_down_routine` |
| Localização | 5 | `get_current_location`, `save_place`, `set_location_reminder`, `check_distance_and_eta`, `share_location` |
| Estudos (especializada) | 5 | `plan_study_schedule`, `log_study_session`, `quiz_me`, `review_spaced_repetition`, `build_study_guide` |

### 4.3 Handlers por módulo do executor

| Módulo | Qtd. | Intenções |
| --- | ---: | --- |
| `communication.ts` | 5 | `make_call`, `read_notifications`, `send_email`, `send_message`, `summarize_messages` |
| `connectors.ts` | 6 | `mcp_add_server`, `mcp_approve`, `mcp_call_tool`, `mcp_list_tools`, `mcp_status`, `studio_status` |
| `finance.ts` | 4 | `check_budget`, `log_expense`, `log_income`, `track_bill` |
| `health.ts` | 10 | `general_health_info`, `log_health_metric`, `log_mood_and_energy`, `log_symptom_or_vital`, `manage_health_appointment`, `manage_medication`, `query_health_history`, `start_wellbeing_exercise`, `suggest_wind_down_routine`, `track_habit` |
| `knowledge.ts` | 6 | `calculate`, `convert_units`, `get_answer`, `get_news`, `get_weather`, `web_search` |
| `market.ts` | 7 | `analyze_chart_or_setup`, `calculate_position_size`, `check_economic_calendar`, `check_market_price`, `explain_macro_or_market_event`, `set_price_alert`, `track_portfolio` |
| `meta.ts` | 10 | `cancel`, `confirm_action`, `fallback`, `help`, `list_capabilities`, `small_talk`, `stop`, `toggle_privacy_mode`, `undo`, `unknown` |
| `places.ts` | 13 | `check_booking`, `check_distance_and_eta`, `check_transit`, `compare_products`, `find_places`, `get_current_location`, `get_directions`, `get_recipe`, `plan_itinerary`, `save_place`, `set_location_reminder`, `share_location`, `track_pantry_inventory` |
| `productivity.ts` | 9 | `create_reminder`, `manage_calendar`, `manage_memory`, `manage_project_task`, `manage_tasks`, `search_notes`, `set_alarm`, `take_note`, `todo_list` |
| `study.ts` | 10 | `build_study_guide`, `draft_content`, `explain_concept`, `generate_flashcards`, `log_study_session`, `plan_study_schedule`, `quiz_me`, `review_spaced_repetition`, `start_focus_session`, `summarize_content` |
| `system.ts` | 14 | `check_device_status`, `code_helper`, `control_device`, `control_media`, `debug_assistant`, `execute_command`, `identify_media`, `network_diagnostics`, `play_media`, `run_routine`, `run_script`, `search_files`, `system_monitoring`, `trigger_scene` |
| `info.ts` | 0 | Utilitários de busca HTTP (`fetchText`, `webSearch`); não registra handlers. |

> `index.ts` monta os 94 handlers, exclui `greeting`, `farewell`, `small_talk`, `unknown` e `fallback` da interceptação determinística, e bloqueia intenções fora da allowlist quando o modo é `air_gapped`.

---

## 5. Funções por domínio (comportamento real dos handlers)

### 5.1 Finanças pessoais — `finance.ts`

- `log_expense` / `log_income`: registram lançamento com valor, categoria inferida por regras (Alimentação, Transporte, Saúde, Lazer, Moradia, Educação, Compras), data e descrição; suportam desfazer (`pushUndo`).
- `check_budget`: calcula gastos por categoria/período e compara com limite.
- `track_bill`: cadastra/consulta contas a pagar e vencimentos.
- Parsing em `parsing.ts`: `extractMoney`, `resolveDateTime`, `humanizeDate`, `formatMoney`.

### 5.2 Saúde e bem-estar — `health.ts`

- Métricas (`log_health_metric`), hábitos (`track_habit`), medicamentos (`manage_medication`), sintomas/sinais vitais (`log_symptom_or_vital`), histórico (`query_health_history`), consultas (`manage_health_appointment`).
- Humor/energia (`log_mood_and_energy`), exercícios de bem-estar (`start_wellbeing_exercise`) e rotina de desaceleração (`suggest_wind_down_routine`).
- Informação geral (`general_health_info`) com disclaimer — não é diagnóstico.

### 5.3 Produtividade — `productivity.ts`

- Lembretes (`create_reminder`), alarmes (`set_alarm`), agenda (`manage_calendar`), tarefas (`manage_tasks`, `todo_list`), notas (`take_note`, `search_notes`).
- Memória do assistente (`manage_memory`) e projetos (`manage_project_task`).
- Persistência em tabelas SQLite; conclusão com `updateRow`/`insertRow`.

### 5.4 Estudos — `study.ts`

- Sessões de foco (`start_focus_session`), plano de estudos (`plan_study_schedule`), registro (`log_study_session`), repetição espaçada (`review_spaced_repetition`).
- Flashcards (`generate_flashcards`), quiz (`quiz_me`), guia (`build_study_guide`).
- Explicação de conceitos (`explain_concept`), resumo de conteúdo/URL (`summarize_content`) e redação (`draft_content`).
- Extração de HTML para texto, limite de 8.000 caracteres e uso de `webSearch` como apoio.

### 5.5 Mercado/trader — `market.ts`

- Cotação (`check_market_price`), alerta de preço (`set_price_alert`), portfólio (`track_portfolio`), dimensionamento de posição (`calculate_position_size`).
- Calendário econômico (`check_economic_calendar`), leitura de gráfico/setup (`analyze_chart_or_setup`) e explicação macro (`explain_macro_or_market_event`).

### 5.6 Locais, viagem e compras — `places.ts`

- Localização atual (`get_current_location`), lugares salvos (`save_place`), lembrete por local (`set_location_reminder`), distância/ETA (`check_distance_and_eta`), compartilhar localização (`share_location`).
- Busca de lugares (`find_places`), rotas (`get_directions`), transporte público (`check_transit`), reservas (`check_booking`), itinerário (`plan_itinerary`).
- Receitas (`get_recipe`), despensa (`track_pantry_inventory`) e comparação de produtos (`compare_products`).

### 5.7 Comunicação — `communication.ts`

- `send_message`: detecta canal (`telegram`, `whatsapp`, `discord`, `slack`), verifica prontidão (`getOutboundChannelsReadiness`) e envia via `sendChannelOutboundReply`; sem configuração, devolve card `pending_configuration`.
- `send_email`: extrai destinatário/assunto/corpo e envia pelo conector Gmail quando disponível.
- `read_notifications` / `summarize_messages`: agregam notificações locais, Telegram e Gmail; sem token, orientam configuração.
- `make_call`: monta link `tel:` e registra a intenção de chamada.

### 5.8 Conhecimento e informação — `knowledge.ts` + `info.ts`

- `web_search`, `get_answer`, `get_weather`, `get_news`, `calculate`, `convert_units`.
- Busca HTTP com extração de texto e fallback; clima e notícias também têm rotas determinísticas no pipeline.

### 5.9 Sistema, rede, mídia e casa — `system.ts`

- `system_monitoring` (CPU/RAM/disco/offline), `network_diagnostics`, `debug_assistant`, `code_helper`.
- `execute_command` e `run_script`: **não executam direto**; enfileiram em `pending_actions` e exigem confirmação (“confirmo a execução”). Scripts ficam restritos ao workspace e a `.js/.mjs/.cjs`.
- `search_files`: busca local de arquivos.
- `control_media` / `play_media` / `identify_media`: volume, teclas multimídia, Spotify/YouTube.
- `control_device`, `run_routine`, `trigger_scene`, `check_device_status`: Home Assistant (`HOME_ASSISTANT_URL`, `HOME_ASSISTANT_TOKEN`), com mensagens claras quando não configurado.

### 5.10 Conectores — `connectors.ts`

- `mcp_status`, `mcp_list_tools`, `mcp_add_server`, `mcp_approve`, `mcp_call_tool`: gerenciamento/catálogo MCP.
- `studio_status`: estado do Studio/Control Plane.

### 5.11 Meta-intenções — `meta.ts`

- `help`, `list_capabilities`, `cancel`, `stop`, `undo`, `confirm_action`, `small_talk`, `fallback`, `unknown`.
- `toggle_privacy_mode`: alterna o modo de privacidade no cérebro offline.

---

## 6. Voz, Live e avatar

### 6.1 Fluxo do HUD

```
wake word ("Ei Calmon") → SpeechRecognition → texto
  → POST /assistant/command/stream (SSE)
  → tokens/cartões
  → TTS (browser ou /voice/tts)
```

- o HUD mantém `micPrivacyLocked` e `muted`; o botão de interromper fala chama `stopAudioPlayback`.
- há detecção de troca de modo por voz (`detectModeSwitchIntent`).

### 6.2 Live por WebSocket

- Endpoint: `/ws`; cliente `LiveSessionClient` com modos `live`, `discreet`, `focus`.
- Protocolo (servidor em `server/control-plane/liveTransport.ts`):
  - Sessão: `live.start` → `live.started`; `live.stop` → `live.stopped`.
  - Áudio: `live.audio.begin` → `live.audio.started`; `live.audio.chunk`; `live.audio.end` → `live.audio.processing` → `live.audio.transcript`; `live.audio.cancel` → `live.audio.cancelled`; parciais `live.audio.partial`.
  - Texto: `live.text` → `live.thinking` → `live.reply` (com ação de navegação opcional).
  - Controles: `live.barge_in` → `live.interrupted`; `live.mute` → `live.muted`; `live.mode` → `live.mode_changed`; `live.ping` → `live.pong`.
  - Erros: `live.error`; fallback HTTP: `live.fallback`.
- VAD local: `evaluateVoiceActivity` com RMS `0.018`; barge-in: RMS `0.12` por 3 frames.
- Captura PCM via AudioWorklet (`PcmCapture`) e streaming de áudio (`LiveAudioStream`).
- Reprodução: `SpeechStreamPlayer` divide texto em blocos de 240 caracteres.

### 6.3 Onde o Live está plugado

- `src/hooks/useLiveAssistantSession.ts` encapsula `start`, `stop`, `sendText`, `bargeIn`, `setMuted`, `setMode`.
- Consumidor atual: `src/features/companion/VoiceLiveHudModal.tsx`.
- O HUD principal (`AssistantHudView`) **não** usa esse hook — usa Web Speech API.

### 6.4 Avatar e mascotes

- `calmonAvatarEngine.ts`: configuração persistida em `calmon_calmon_avatar_v1`, sanitização e paletas.
- `calmonStateMachine.ts`: `resolveCalmonCoreState`, `getCalmonStateMeta`, `createCalmonStateSnapshot`.
- `mascots.ts`: catálogo de mascotes, humores, acessórios e papel padrão.
- Componentes: `CalmonSlimeSvg` (slime), `HolographicOrb`, `CalmonCoreHero`, `HolographicCoreC`.

---

## 7. Sessões, histórico e memória

### 7.1 Persistência

- Tabelas: `assistant_sessions` e `assistant_session_messages` (`server/maestro/assistantSessions.ts`).
- Sessões isoladas por `user_id`.
- Gravação do turno (prompt + resposta) antes de responder; falha de persistência é logada e não interrompe.
- A partir de 8 turnos, resumo durável consolidado (memória longa).
- Contexto pessoal injetado no prompt: lembretes, tarefas, notificações não lidas e fatos guardados (`personalContext.ts`).

### 7.2 Cliente

- `assistantSessions.ts` (client): valida ID, gera ID, guarda/limpa em `localStorage`, lista (limite 30), obtém e exclui.
- `assistantStream.ts`: consome SSE, emite `token`, `final` e `error`; usado por `App.tsx` no `onSendToMaestro`.

### 7.3 Briefing ao vivo

- `GET /assistant/briefing/live` retorna agenda, e-mails, notícias, clima e indicadores.
- `GET /assistant/playbooks` expõe `ENRICHED_AGENT_PLAYBOOKS` (18+ playbooks).

### 7.4 Cérebro (memórias/auditoria/backup)

- `GET/DELETE /assistant/brain/memories`
- `GET /assistant/brain/audit`
- `GET /assistant/brain/backup`
- `POST /assistant/brain/restore`

---

## 8. Governança, privacidade e segurança

### 8.1 Modos de privacidade (`privacyMode`)

| Modo | Comportamento |
| --- | --- |
| `hybrid_redacted` (padrão) | Redige PII/segredos antes de qualquer chamada externa (`hybrid_redacted`). |
| `air_gapped` | Bloqueia LLM e chamadas externas; só executa `AIR_GAPPED_SAFE_INTENTS`; responde de forma explícita quando bloqueia. |
| `cloud_full` | Permite envio sem redação (uso consciente). |

### 8.2 Autonomia (`autonomyLevel`)

- `assisted`: aprovação humana em ações sensíveis.
- `semi_autonomous` (padrão): aprovação para risco `write/destructive/external`.
- `policy_autonomous`: política mais permissiva, ainda com kill switch e auditoria.

### 8.3 Aprovação e execução

- O Control Plane classifica risco (`read`, `write`, `destructive`, `external`), pede aprovação e registra undo/auditoria.
- `assistantBridge.ts`: plano multi-agente, idempotência para escritas, desambiguação e `describeOutput`.
- `assistantTools.ts`: tool-calling nativo; o modelo apenas **propõe**; o `toolGateway` valida schema, política, aprovação, undo, auditoria e métricas.
- **Excluídas do catálogo do modelo**: `studio.system.kill_switch`, `studio.governance.set_autonomy`, `studio.agents.update_tools` — só humano aciona.
- Ações de `execute_command`/`run_script` exigem confirmação explícita e ficam em `pending_actions`.

### 8.4 PIN/cofre

- `POST /assistant/security/pin` (4–32 caracteres; HUD sugere 4–12 dígitos) e `/pin/verify`.
- Hash + salt (`sealCalmonVaultPin`/`verifyCalmonVaultPin`) e selo opcional com DPAPI do Windows (`protectSecretWithWindowsDpapi`).
- Tabela `assistant_pin_vault` (migração adiciona `dpapi_blob`).

### 8.5 Sistema/TI

- `itTechEngine.ts`: `resolveAllowedAppLaunch`, `clampSystemVolume`, `sanitizeWingetPackageId`, `searchWingetPackages`, `runUserModeWindowsDiagnostics`, `buildLockWorkstationCommand`, `acquireSystemActionLock`/`releaseSystemActionLock`.
- Rotas: `/system/app-check`, `/volume-clamp`, `/winget-validate`, `/lock-command`, `/diagnostics`, `/winget-search`.

### 8.6 Electron bridge (`window.calmonDesktop`)

`electron/preload.cjs` expõe:

| Método | IPC |
| --- | --- |
| `lockWorkstation` | `calmon:lock-workstation` |
| `openAllowedApp` | `calmon:open-allowed-app` |
| `revealInExplorer` | `calmon:reveal-in-explorer` |
| `openValidatedFile` | `calmon:open-validated-file` |
| `runUacUpdate` | `calmon:run-uac-update` |
| `setSystemVolume` | `calmon:set-system-volume` |
| `setAudioDucking` | `calmon:set-audio-ducking` |
| `sendMediaKey` | `calmon:media-key` |
| `readClipboard` | `calmon:read-clipboard` |
| `runWingetInstall` | `calmon:run-winget-install` |

Fora do Electron, o HUD recebe a ação (`electronAction`) mas não há executor — vira card/instrução.

### 8.7 Outras proteções

- Webhook de automação com HMAC.
- Sessões por usuário; `requireAuth` ou token de companion persistido (`x-companion-device-token`).
- `redactSecrets` em resumos de automação.
- Limite de payload por rota (`server/security/bodyLimits.ts`): 2 MB padrão, 8 MB em `/voice`, `/media`, `/assistant/excel-dashboard`; concorrência máxima de 4 requisições grandes.
- Schemas Zod estritos para comandos, governança, PIN, YouTube e volume.

---

## 9. Automações

Arquivo: `server/routes/assistantAutomationRoutes.ts` + `server/maestro/automationExecutor.ts`.

| Rota | Função |
| --- | --- |
| `POST /assistant/automations/webhook/:id` | Dispara automação por webhook com validação HMAC. |
| `GET /assistant/automations` | Lista automações do usuário. |
| `GET /assistant/automations/runs` | Histórico de execuções. |
| `POST /assistant/automations/:id/run` | Executa manualmente. |
| `GET /assistant/automations/outbox` | Lista ações de dispositivo pendentes. |
| `POST /assistant/automations/outbox/:id/ack` | Confirma entrega/execução. |
| `POST /assistant/automations/decide` | Aprova/rejeita ação pendente. |

- Regras são interpretadas por `parseAutomationRule` (horário, ação, entidade).
- Execução sem shell: dados vão para a fila local; ações de dispositivo (volume, tecla de mídia, lock) vão para `assistant_automation_outbox`.
- `classifyAutomationAction` reconhece lembrete, tarefa, nota, memória, volume, mídia, lock etc.
- O HUD drena a outbox via bridge Electron (`drainAutomationOutbox`).
- Verificação de cron usa `shouldCronRuleFireNow`/`extractScheduledHourMinute`.

---

## 10. Companion mobile

- Pareamento: `POST /assistant/mobile/pair/ticket` (autenticado) gera ticket com TTL de **90 s**, código `XXXX-XXXX` e token de 24 bytes.
- Troca: `POST /assistant/mobile/pair/exchange` (não autenticado, por design) valida ticket **single-use** e emite `deviceToken` de 32 bytes; persiste em `assistant_companion_devices`.
- Autenticação de companion: `requireAuthOrCompanion` aceita `x-companion-device-token` (memória ou SQLite).
- `POST /assistant/mobile/upload-to-folder`: grava conteúdo em pasta de notebooks (cria “Capturas do Celular” se necessário; limite de 100.000 caracteres).
- `POST /assistant/mobile/action-card`: monta notificação acionável (`buildActionableMobileNotification`).
- QR no HUD é gerado sob demanda (`import('qrcode')`).

---

## 11. API do assistente

### 11.1 Rotas do `assistantRouter`

| Método | Rota | Observação |
| --- | --- | --- |
| GET | `/assistant/playbooks` | Catálogo de playbooks. |
| POST | `/assistant/command` | Pipeline completo; auth ou companion. |
| POST | `/assistant/command/stream` | Mesmo pipeline via SSE (`token`, `final`, `error`). |
| GET | `/assistant/sessions` | Lista sessões. |
| GET | `/assistant/sessions/:sessionId` | Detalhe/histórico. |
| DELETE | `/assistant/sessions/:sessionId` | Exclui sessão. |
| POST | `/assistant/excel-dashboard` | Gera dashboard GenUI a partir de `rows` ou `fileBase64`. |
| GET | `/assistant/governance` | Lê `privacyMode`/`autonomyLevel`. |
| PUT | `/assistant/governance` | Atualiza governança. |
| GET/DELETE | `/assistant/brain/memories` | Lista/limpa memórias. |
| GET | `/assistant/brain/audit` | Auditoria. |
| GET | `/assistant/brain/backup` | Backup. |
| POST | `/assistant/brain/restore` | Restaura backup. |
| GET/POST | `/assistant/offline/queue` | Fila offline. |
| POST | `/assistant/offline/sync` | Sincroniza fila. |
| GET | `/assistant/meta/support` | Suporte de conta/meta. |
| POST | `/assistant/connectors/home-assistant` | Chamada ao Home Assistant. |
| POST | `/assistant/connectors/youtube-search` | Busca YouTube. |
| POST | `/assistant/system/app-check` | Valida app permitido. |
| POST | `/assistant/system/volume-clamp` | Limita volume. |
| POST | `/assistant/system/winget-validate` | Valida pacote. |
| GET | `/assistant/system/lock-command` | Comando de lock. |
| GET | `/assistant/system/diagnostics` | Diagnóstico local. |
| GET | `/assistant/system/winget-search` | Busca winget. |
| GET | `/assistant/briefing/live` | Briefing ao vivo. |
| POST | `/assistant/security/pin` | Define PIN. |
| POST | `/assistant/security/pin/verify` | Verifica PIN. |
| GET | `/assistant/notifications` | Lista notificações. |
| POST | `/assistant/notifications/ack` | Confirma uma. |
| POST | `/assistant/notifications/ack-all` | Confirma todas. |
| POST | `/assistant/mobile/pair/ticket` | Gera ticket. |
| POST | `/assistant/mobile/pair/exchange` | Troca por device token. |
| POST | `/assistant/mobile/upload-to-folder` | Upload para notebook. |
| POST | `/assistant/mobile/action-card` | Notificação acionável. |

### 11.2 Rotas de automação

Ver §9.

### 11.3 Rotas correlatas usadas pelo HUD

- `POST /api/v1/voice/tts` — síntese de voz.
- `GET /api/v1/control-plane/commands/help` — ajuda de comandos de Studio.
- `GET /api/v1/assistant/notifications?status=unread&limit=50`.

---

## 12. Integrações externas

| Domínio | Fonte/Config | Uso |
| --- | --- | --- |
| Clima | Open-Meteo | Rota determinística + cartão. |
| Notícias | RSS G1 (Tecnologia/Economia) | Notícias com fallback de cache. |
| Economia | AwesomeAPI (USD/EUR), BCB Selic, IBGE IPCA | Cotações e indicadores. |
| Ciência | arXiv, PubMed, OpenAlex | Busca acadêmica. |
| Saúde/nutrição | Open Food Facts | Informação nutricional + disclaimer. |
| Casa | Home Assistant (`HOME_ASSISTANT_URL`, `HOME_ASSISTANT_TOKEN`) | Dispositivos, cenas, rotinas, status. |
| YouTube | API key opcional / `YOUTUBE_API_KEY` | Busca e reprodução. |
| Gmail/Calendar | `GOOGLE_ACCESS_TOKEN` | E-mails e agenda. |
| Telegram | `TELEGRAM_BOT_TOKEN` | Mensagens/notificações. |
| Canais | Discord/Slack/WhatsApp readiness | Envio outbound. |
| MCP | Servidores MCP cadastrados | Ferramentas externas. |
| LLM | Gemini/Ollama/provedor externo do cofre | Resposta conversacional e tool-calling. |
| Web | Wikipedia PT-BR + DuckDuckGo | Fallback de pesquisa. |

---

## 13. Testes e cobertura

### 13.1 Unitários do assistente (`src/services/assistant/__tests__`)

`assistantHudEngine.test.ts`, `assistantIdentity.test.ts`, `assistantSessions.test.ts`, `assistantStream.test.ts`, `automationOutbox.test.ts`, `bargeInMonitor.test.ts`, `calmonCore.test.tsx`, `hudView.test.tsx`, `liveAudioStream.test.ts`, `liveSessionClient.test.ts`, `localVoiceCapture.test.ts`, `musicIntent.test.ts`, `offlineQueue.test.ts`, `pcmCapture.test.ts`, `speechStreamPlayer.test.ts`.

### 13.2 Backend

- `assistantMediaCommand.test.ts` cobre extração de Spotify/YouTube.
- `server/control-plane/liveTransport.test.ts` cobre o protocolo Live.
- Existem testes de intenções/serviços no backend (não exaustivos por domínio).

### 13.3 E2E

- `tests/e2e/assistant-hud.spec.ts`
- `tests/e2e/assistant-companion.spec.ts`

**Lacunas de cobertura observadas:** não há testes dedicados por handler de domínio (finanças, saúde, estudos, mercado, locais) nem teste de contrato garantindo que catálogo × detector × executor permaneçam sincronizados.

---

## 14. Achados da auditoria

> Classificação: **A** = risco funcional/segurança; **B** = inconsistência/manutenção; **C** = melhoria.

### A1. Rotas conversacionais sem rate limit dedicado

`/assistant/command` e `/assistant/command/stream` exigem autenticação, mas não têm `expressRateLimit` próprio. O custo de LLM e o streaming SSE podem ser abusados por um cliente autenticado. **Recomendação:** limite por usuário/IP (ex.: 20 req/min) e limite de concorrência de SSE.

### A2. “Air-gapped” não significa “ação inofensiva”

`AIR_GAPPED_SAFE_INTENTS` inclui `execute_command`, `run_script`, `control_media` e `system_monitoring`. São locais, mas poderosos. Hoje `execute_command`/`run_script` exigem confirmação em `pending_actions`; ainda assim, vale separar “local sem rede” de “local sensível” na política.

### A3. Live voice fora do HUD principal

O HUD usa Web Speech API (qualidade e disponibilidade dependem do navegador/idioma) e TTS HTTP. O stack Live por WebSocket (VAD, barge-in, PCM, streaming) só é usado no modal do Companion. **Recomendação:** integrar `useLiveAssistantSession` ao HUD como caminho preferencial com fallback para Web Speech.

### B1. Três fontes de verdade para intenções

- Catálogo JSON: 90.
- Detector: 94 regras.
- Executor: 94 handlers.

Divergências concretas:

| Divergência | Detalhe |
| --- | --- |
| Catálogo sem regra no detector | `fallback`, `unknown` |
| Catálogo sem handler | `greeting`, `farewell` |
| Regra no detector sem item no catálogo | `mcp_call_tool`, `mcp_add_server`, `mcp_approve`, `mcp_list_tools`, `mcp_status`, `studio_status` |
| Handler sem regra no detector | `fallback`, `unknown` |

Risco: UI/help/documentação prometem capacidades que não são determinísticas; novas intenções podem ser detectadas mas não catalogadas. **Recomendação:** gerar catálogo/help a partir de uma fonte única (ex.: `capabilityManifest` ou um registry de intents) e adicionar teste de contrato.

### B2. `greeting` e `farewell` não têm handler determinístico

Ficam para o LLM/Maestro. Funciona, mas o catálogo sugere execução garantida. Ajustar documentação ou implementar respostas locais.

### B3. Tool-calling só no Gemini

`assistantLlm.ts` habilita o loop nativo de function calling apenas quando Gemini está configurado. Com Ollama ou provedor externo, as tools do Control Plane não são oferecidas ao modelo. **Recomendação:** documentar a limitação ou implementar adaptador de tools para os demais provedores.

### B4. Ações de desktop dependem do Electron

`electronAction` (volume, mídia, lock) só executa com `window.calmonDesktop`. No navegador, o assistente responde como se tivesse agido, mas apenas exibe o card. **Recomendação:** sinalizar explicitamente “disponível apenas no app desktop” na resposta/cartão.

### B5. Tokens de companion em memória

`persistentDeviceTokens` é um `Map` em memória; o SQLite guarda os dispositivos, mas `verifyPersistentDeviceToken` só consulta o Map e o fallback SQLite está no middleware da rota. Após reinício, a verificação depende do fallback. **Recomendação:** unificar a verificação no engine com leitura SQLite e revogação persistida.

### B6. Schemas e limites divergentes

- `AssistantCommandSchema.rows` aceita 500, mas o HUD envia no máximo 50.
- HUD sugere PIN de 4–12 dígitos; schema aceita 4–32.
- `AssistantPinSchema` aceita qualquer string de 4–32, não apenas dígitos.
  
**Recomendação:** alinhar UI, schema e documentação.

### C1. Sem rate limit/observabilidade específica por intenção

Métricas existem por rota, mas não por intenção/domínio. Um contador `intent_detected`/`intent_handled`/`intent_failed` ajudaria a identificar regras mortas e falhas silenciosas.

### C2. Cache semântico e memória longa são best-effort

Falhas são engolidas. Para auditoria, vale expor contadores de hit/miss e de consolidação.

### C3. Dependência de configuração externa silenciosa

Home Assistant, Telegram, Gmail, YouTube e canais retornam mensagens de “não configurado”, mas não há painel único de prontidão no HUD. **Recomendação:** um “Diagnóstico de conectores” no HUD usando `getOutboundChannelsReadiness` e `/assistant/system/diagnostics`.

---

## 15. Recomendações priorizadas

| Prioridade | Ação | Impacto |
| --- | --- | --- |
| P0 | Rate limit e limite de concorrência em `/assistant/command` e `/command/stream`. | Custo/abuso. |
| P0 | Teste de contrato catálogo × detector × executor. | Evita regressões silenciosas. |
| P1 | Integrar Live WS ao HUD com fallback Web Speech. | Qualidade de voz e barge-in. |
| P1 | Painel de prontidão de conectores no HUD. | Reduz suporte e falhas percebidas. |
| P1 | Sinalizar ações que exigem Electron. | Evita expectativa falsa no navegador. |
| P2 | Unificar verificação/revogação de device tokens no SQLite. | Consistência pós-restart. |
| P2 | Alinhar limites de `rows`, PIN e documentação. | Previsibilidade. |
| P2 | Métricas por intenção e por conector. | Observabilidade. |
| P3 | Adaptador de tool-calling para provedores não-Gemini. | Paridade de recursos. |

---

## 16. Anexo — mapa rápido de arquivos

| Área | Arquivo |
| --- | --- |
| HUD | `src/features/assistant/hud/AssistantHudView.tsx` |
| Estado do HUD | `src/services/assistant/hud/assistantHudEngine.ts` |
| Avatar/estado | `src/services/assistant/core/calmonAvatarEngine.ts`, `calmonStateMachine.ts`, `mascots.ts` |
| Sessões (client) | `src/services/assistant/sessions/assistantSessions.ts` |
| SSE | `src/services/assistant/sessions/assistantStream.ts` |
| Fila offline | `src/services/assistant/offline/offlineQueue.ts` |
| Outbox | `src/services/assistant/automation/automationOutbox.ts` |
| Live client | `src/services/assistant/voice/liveSessionClient.ts` |
| Hook Live | `src/hooks/useLiveAssistantSession.ts` |
| Hook no companion | `src/features/companion/VoiceLiveHudModal.tsx` |
| Pipeline | `server/routes/assistantCommandHandler.ts` |
| Rotas | `server/routes/assistantRouter.ts` |
| Automações | `server/routes/assistantAutomationRoutes.ts`, `server/maestro/automationExecutor.ts` |
| Intents | `server/routes/assistantIntents/*.ts` |
| Detector | `src/services/assistant/intents/intentDetector.ts` |
| Catálogo | `src/services/assistant/intents/*Intents.json`, `intentCatalog.ts` |
| Maestro | `server/maestro/maestroEngine.ts` |
| LLM | `server/maestro/assistantLlm.ts` |
| Sessões (server) | `server/maestro/assistantSessions.ts` |
| Control Plane | `server/control-plane/assistantBridge.ts`, `assistantTools.ts`, `commandRegistry.ts`, `capabilities/*` |
| Live server | `server/control-plane/liveTransport.ts` |
| Governança | `server/brain/offlineBrainEngine.ts` |
| PIN/TI | `server/system/itTechEngine.ts` |
| Mobile | `server/mobile/companionPairingEngine.ts` |
| Desktop | `electron/main.mjs`, `electron/preload.cjs` |

---

## 17. Conclusão

O Modo Assistente já entrega um conjunto amplo e coerente de funções: conversa com LLM e tools, 90 intenções com persistência real, voz com wake word/TTS, cartões ricos, sessões, memória, governança, aprovação humana, automações, controle do PC, casa inteligente e companion mobile. A base é boa e testável.

Os principais riscos não estão na ausência de funções, mas na **consistência entre as três camadas de intenções**, na **ausência de limites de uso nas rotas de comando**, na **experiência de voz fragmentada** (Live no Companion, Web Speech no HUD) e na **dependência silenciosa de configuração/Electron**. Corrigir esses pontos eleva o assistente de “amplo” para “confiável e previsível”.
