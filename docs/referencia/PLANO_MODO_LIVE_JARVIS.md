# Plano — Modo Live do frontend novo no nível do HUD antigo (e além, estilo Jarvis)

> Data: 18/12/2026 · Superfície: `frontend-server/` · Backend: `server/control-plane/liveTransport.ts`
> Decisão vigente: **o layout/design atual da página Modo Live é preservado**; qualquer
> evolução visual entra só com aprovação explícita.
> Decisões de 18/12: **evolução mínima de layout aprovada** (painel de conversa discreto +
> campo de texto, mantendo a identidade visual) e **paridade primeiro** (F1 → F2 antes de F3/F4).

## 1. Objetivo

Levar o Modo Live do frontend novo a **paridade funcional** com o HUD do app antigo
(`src/features/companion/VoiceLiveHudModal.tsx` + `src/services/assistant/voice/*` +
`src/hooks/useLiveAssistantSession.ts`) e, em seguida, à experiência "Jarvis":
invocação global, conversa contínua com interrupção natural, consciência do app,
execução de ações e proatividade.

## 2. Princípios

1. O backend é a fonte da verdade: `live.*` no `/ws`, `/voice/tts`, `/voice/transcribe`,
   `/assistant/command`. Nada de segunda implementação de intenção/execução no frontend.
2. Não alterar o contrato `live.*` sem versionar (o HUD antigo ainda o usa).
3. Cada fase fecha com `tsc`, `vite build`, testes do transporte Live e e2e com
   microfone falso.
4. Layout atual preservado; mudanças de UI são propostas separadamente.

## 3. Inventário de paridade

Legenda: ✅ feito · ◐ parcial · ✗ falta

| # | Recurso | Antigo (referência) | Novo hoje | Alvo |
|---|---|---|---|---|
| 1 | Sessão Live por WS (`live.start/text/mute/mode/barge_in/stop`) | `liveSessionClient.ts` + hook | ✅ `lib/live.ts` + `useLiveMode` | mantém |
| 2 | Captura PCM16 AudioWorklet + VAD + fallback WAV/HTTP | `localVoiceCapture.ts`, `pcmCapture.ts`, `liveAudioStream.ts` | ✅ worklet por turno, VAD, `/voice/transcribe` | mantém |
| 3 | Transcrição parcial em tempo real | exibida no input + logs | ◐ chega ao hook (`live.audio.partial`), sem UI | exibir |
| 4 | Histórico da conversa na tela | balões de turnos | ✗ (estado `turns` existe) | exibir |
| 5 | Entrada de texto / envio manual | input + botão | ◐ `sendText` no hook, sem UI | campo compacto |
| 6 | Controle manual do turno / push-to-talk | botões do HUD | ✗ | botão no dock |
| 7 | Modos `live`/`discreet`/`focus` na UI | botão de discrição | ◐ `cycleMode` no hook, sem UI | chip no HUD |
| 8 | TTS neural em streaming + Web Speech + voz/velocidade | `voiceSpeechOutput.ts` | ✅ `speechOutput.ts`; preferências vêm de Configurações | atalho para ajustar voz |
| 9 | Barge-in por voz com AEC + botão/Esc | `bargeInMonitor.ts` | ✅ voz; ◐ sem botão "Interromper" | botão |
| 10 | Wake word "Ei Calmon" + chime | `useWakeWordListener.ts` | ✗ | portar |
| 11 | Preferências (VAD, barge-in, transporte, saudação) | painel próprio | ✅ `AssistantLivePanel` compartilhado (`lib/livePrefs`) | mantém |
| 12 | Ações do assistente (navegar, abrir chat) e aprovações | `live.reply.action`, avisos | ✗ | executar + avisar |
| 13 | Fila offline de comandos | `useOfflineQueue` | ✗ | portar |
| 14 | Logs/diagnóstico de voz + calibração de microfone | HUD + `VoiceCalibrationModal` | ✗ | painel de diagnóstico |
| 15 | Checagem de capacidade (WS/mic) com motivo claro | `liveCapability.ts` | ◐ erros traduzidos | mensagem de bloqueio |
| 16 | Telemetria (componentes, latência, provider STT/TTS) | parcial | ✗ | card discreto |
| 17 | Widgets reais (sistema, relógio, clima, agenda) | info contextual | ✗ estáticos | sistema/relógio reais |
| 18 | Painel de sessões ao vivo no novo frontend | `OpsLiveSessionsPanel` | ✗ | portar para o novo |

## 4. "Nível Jarvis" (o que é melhor que o antigo)

- **Invocação**: hotkey (`Ctrl+Shift+L`, já feito), wake word, orbe/dock.
- **Conversa**: parciais visíveis, interrupção imediata, retomada de sessão
  (`live.start` com `session_id` já é suportado).
- **Consciência do app**: sabe a rota atual, executa `reply.action`, abre artefatos,
  encaminha aprovações.
- **Proatividade**: resumo do dia, aprovações pendentes, lembretes (via `automation`).
- **Confiabilidade**: reconexão, fila offline, degradação explicada (WS → HTTP).
- **Multimodal (depois)**: vídeo/tela — depende de backend próprio, não só UI.

## 5. Fases para amanhã de manhã (bloco de 4 h)

### F0 · Saneamento (15 min)
- Fixar o e2e atual do Modo Live como spec permanente:
  `tests/e2e/frontend-live-mode.spec.ts` (login local, abrir Live, conferir sessão no
  control plane, mute ida/volta, sem exceções JS, encerrar).
- Rodar `tsc`/`build` do `frontend-server` e `liveTransport.test.ts` como baseline.

### F1 · Paridade visível da conversa (90 min) — evolução mínima aprovada
- Exibir turnos (usuário/assistente) e parcial ("você: …") no HUD, em painel discreto
  que mantém orbe, waveform, dock e cards atuais.
- Especificação do painel discreto:
  - só aparece depois do primeiro turno; sem conversa a página fica como hoje;
  - entre o subtítulo e o dock, mesma linguagem dos cards (`#FDFBF7`, borda existente,
    tipografia 12–13 px), sem cor nova;
  - altura máxima enxuta com scroll e só os últimos turnos;
  - parcial em itálico como linha fantasma;
  - campo de texto de uma linha, compacto, com enviar discreto.
- Campo de texto compacto + enviar (usa `sendText`).
- Botão "Encerrar turno" enquanto escuta / "Interromper" enquanto fala.
- Chip de modo (Live → Discrição → Foco) usando `cycleMode`.
- Logs de voz colapsáveis (últimas 20 linhas).
- Aceite: conversa por voz e por texto aparece na tela; mute/modo/logs operam.

### F2 · Voz completa (60 min)
- Wake word: portar `useWakeWordListener` (Web Speech) + chime de ativação.
- Saudação falada ao abrir (pref `greeting`) e toggle "ler respostas".
- Atalho "Ajustar voz" → Configurações › Assistente & Live.
- Aceite: "Ei Calmon" abre o Live; resposta é falada; barge-in corta.

### F3 · Ações, aprovações e offline (60 min)
- Executar `reply.action` (navegação/abrir chat) e avisar `pendingApproval`.
- Fila offline (`useOfflineQueue`) para comandos sem rede.
- Aceite: com a rede desligada o comando entra na fila; ao voltar, sincroniza.

### F4 · Ops, widgets e telemetria (45 min)
- Painel de sessões ao vivo (porta do `OpsLiveSessionsPanel`).
- Widgets: relógio real + `/system/resources` (CPU/RAM/disco); clima/agenda só se houver ferramenta.
- Telemetria do HUD (provider STT/TTS, latência do turno) atrás da pref `showTelemetry`.
- Aceite: sessão listada no painel; widgets mostram dados reais.

### F5 · Polish Jarvis (depois; backlog)
- Reconexão automática com backoff e retomada.
- Resumo do dia / sugestões proativas / memória entre sessões.
- Vídeo e compartilhamento de tela (backend WebRTC/visão).
- Calibração de microfone e seleção de dispositivo.

## 6. Arquivos de referência

- Antigo: `src/features/companion/VoiceLiveHudModal.tsx`, `voiceSpeechOutput.ts`,
  `src/services/assistant/voice/*`, `src/hooks/useLiveAssistantSession.ts`,
  `src/hooks/useWakeWordListener.ts`, `src/features/ops/OpsLiveSessionsPanel.tsx`.
- Novo: `frontend-server/src/hooks/useLiveMode.ts`,
  `frontend-server/src/lib/{live,pcm,pcmCapture,bargeInMonitor,speechOutput,speechStreamPlayer,livePrefs}.ts`,
  `frontend-server/src/components/{LiveModePage,AssistantLivePanel}.tsx`.
- Backend: `server/control-plane/liveTransport.ts`, `liveSessionManager.ts`,
  `server/routes/voiceCompanionRouter.ts` (`/voice/tts`, `/voice/transcribe`).

## 7. Validação

- `frontend-server`: `tsc --noEmit` + `vite build`.
- Backend: `tsx --test server/control-plane/liveTransport.test.ts`.
- E2E: Chromium headless com `--use-fake-device-for-media-stream`,
  `--use-fake-ui-for-media-stream` e `permissions: ['microphone']`.
- Manual: headset e alto-falante (AEC), mute, modo, wake word, rede caindo.

## 8. Riscos e decisões abertas

1. ~~**Layout**: exibir a conversa exige alguma evolução visual~~ **resolvido**: evolução
   mínima aprovada (painel discreto + campo de texto, identidade mantida).
2. **Wake word** depende de microfone contínuo + Web Speech (Chromium) e permissão.
3. **TTS** hoje usa `data:` URL no `<audio>`; o CSP de produção pode exigir `blob:`.
4. **Duas capturas simultâneas** (barge-in durante TTS) pode falhar em drivers ruins;
   manter o botão de interromper como saída.
5. **Concorrência**: outra sessão de agente pode estar editando o mesmo frontend;
   alinhar antes de mexer nos mesmos arquivos.
6. Sessões Live órfãs no backend (TTL de token 60 s) se o socket cair sem `live.stop`.

## 9. Definition of Done da paridade

- [x] Conversa (turnos + parciais) visível no HUD.
- [x] Texto, mute, modo, interromper e encerrar operando.
- [x] TTS fala e barge-in corta (implementado; validar com dispositivo real).
- [x] Wake word abre o Modo Live (implementado; validar com microfone real).
- [x] Ações/aprovação e fila offline (implementados; fila validar manualmente).
- [x] Widgets com dados reais e painel de sessões no novo frontend.
- [x] e2e permanente verde e nenhum erro JS no console.

## 10. Registro de execução (19/12/2026)

Entregue na ordem paridade primeiro:

- **F0**: spec permanente `tests/e2e/frontend-live-mode.spec.ts`; baseline
  `tsc --noEmit`, `vite build` e `liveTransport.test.ts` (10/10).
- **F1**: painel discreto de conversa (só com conversa), campo de texto sempre
  acessível, botão Encerrar turno/Interromper, chip de modo clicável
  (Live → Discrição → Foco) e logs colapsáveis com diagnóstico.
- **F2**: wake word portado (`useWakeWordListener`) com toggle em
  Assistente & Live, `Ctrl+Shift+L`, comando inicial capturado pelo wake word,
  saudação falada e atalho "Voz" no painel.
- **F3**: execução de `reply.action` (mapa `lib/assistantTabs.ts`), aviso de
  aprovação pendente, fila offline (`lib/offlineQueue.ts`) com sincronização no
  evento `online`.
- **F4**: sessões ao vivo em Servidor & Cérebro (`LiveSessionsCard`), widgets
  reais de sistema (`/system/resources`) e clima (Open-Meteo), telemetria de
  duração do turno nos logs (pref `showTelemetry`).

Pendências conhecidas:

- Card "Próximo evento" segue estático (não há fonte de agenda no backend).
- Vídeo/compartilhamento de tela continuam visuais (dependem de
  WebRTC/visão no backend).
- Wake word, barge-in por voz e fila offline pedem validação manual com
  dispositivo real; o e2e usa microfone falso do Chromium.

### Continuação (19/12) — pendências atacadas por ordem

1. ✅ Fallback de entrada por **Web Speech** quando PCM/AudioWorklet não
   inicia, e turno por HTTP `/voice/converse` quando o WS está indisponível.
2. ✅ **Push-to-talk / escuta automática**: a pref "Escuta contínua" (padrão
   ligado, como o HUD antigo) decide a reabertura; o orbe alterna falar/parar.
3. ✅ **Aprovações no HUD**: card com Aprovar/Rejeitar (control plane) ou
   "Abrir Aprovações".
4. ✅ **Ajustes rápidos de voz** no painel (ler respostas, barge-in, escuta
   contínua) + atalho para Configurações.
5. ✅ **Seleção de microfone** persistida e medidor de nível para calibração;
   barge-in usa o mesmo dispositivo.
6. ✅ Card "Próximo evento" → **"Sessão Live"** com dados reais (modo, estado,
   turnos, id).
8. ✅ **Retomada de sessão**: id guardado em localStorage e reaproveitado
   após reload (`live.start` com `session_id`).

Ainda em aberto:

- 7. ✅ **v1** Vídeo/compartilhar tela: o HUD captura um frame da câmera ou da
  tela e envia como anexo multimodal real para `/voice/converse` (o limite de
  8 MB das rotas `/voice` já existia). Vídeo ao vivo (WebRTC) continua fora do
  escopo e depende de transporte dedicado no backend.
- 9. ✅ Widgets ricos por tipo de card: clima (widget dedicado), notícias,
  agenda, e-mails, sistema, observações e pomodoro ganharam ícone por tipo,
  lista de linhas e link externo quando o backend manda `linkUrl`.

### Paridade Live restante (19/12)

- ✅ `live.audio.processing` e `live.fallback` tratados (aparecem em Logs do HUD).
- ✅ `/voice/tts/sentences`: o TTS usa o fatiamento oficial do servidor
  (split local como reserva).
- ✅ Idioma do áudio configurável em Configurações › Assistente & Live e
  enviado no `live.audio.begin` (STT, Web Speech e fala).
- ✅ `/voice/engines` e modelos locais exibidos em Configurações ›
  Assistente & Live (motores, status local e manifesto ONNX).
- HUD sem mudanças de layout/design; só comportamento e logs.
