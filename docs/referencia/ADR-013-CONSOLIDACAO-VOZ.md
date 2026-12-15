# ADR-013 — Consolidação da voz

**Status:** Proposto · 2026-12-15
**Grupo:** Voz/TTS ([`MAPA_ROTAS_DECISAO.md`](./MAPA_ROTAS_DECISAO.md), §"Sobreposições funcionais")
**Regra desta decisão:** nenhuma rota é removida antes de fachada publicada + confirmação do dono do contrato mobile/companion.

---

## 1. Contexto e evidência

O grupo mistura **três camadas**: conversa (texto/áudio), síntese (TTS) e catálogo. Hoje há dois caminhos conversacionais e dois catálogos.

| Camada | Superfície | Declaração | Implementação |
|---|---|---|---|
| **Conversa HTTP** | `POST /voice/converse` | `server/routes/voiceCompanionRouter.ts:100-212` | `detectWakeWord` + `resolveVoiceNavigationAction` + `runHybridInference`; devolve `reply`, `action`, `model_used` |
| **Conversa WS Live** | `live.start`, `live.text`, `live.audio.begin/chunk/end/cancel`, `live.barge_in`, `live.mute`, `live.mode`, `live.stop` | `server/control-plane/liveTransport.ts:237-517` (`live.text` em `:419`; áudio em `:266-413`) | Mesma navegação/resposta do `/voice/converse`; teste afirma "live.reply entrega a navegação com a mesma forma de /voice/converse" (`liveTransport.test.ts:50`) |
| **TTS** | `POST /voice/tts` | `voiceCompanionRouter.ts:275-303` | `synthesizeSpeech` (`server/voice/audioSynthesis.ts:1-12`): Kokoro → sidecar Python → Google → ElevenLabs → Cartesia → OpenAI → Edge → fallback do navegador |
| **TTS auxiliar** | `POST /voice/tts/sentences` | `voiceCompanionRouter.ts:268-272` | `splitSpeechSentences` (local, sem motor) |
| **STT** | `POST /voice/transcribe` | `voiceCompanionRouter.ts:306-324` | `transcribeAudio` (`server/voice/audioTranscription.ts:1-10`): Groq → OpenAI → Gemini → worker Python |
| **Catálogo** | `GET /voice/engines` | `voiceCompanionRouter.ts:215-257` | Sonda Kokoro e sidecar; devolve `engines`, `voices`, `localStatus`, `manifest` |
| **Catálogo** | `GET /voice/local-models` | `voiceCompanionRouter.ts:260-265` | Devolve apenas `manifest` e `piperConfigured` |
| **Briefing** | `GET /voice/briefing` | `voiceCompanionRouter.ts:64-98` | Saudação e contadores; sem motor de voz |

**Chamadores reais:**

- `/voice/converse`: `src/services/api/companionPhase6.ts:103`.
- `/voice/tts`: `companionPhase6.ts:133` e `src/services/assistant/voice/speechStreamPlayer.ts` (streaming por sentença).
- `/voice/tts/sentences` e `/voice/local-models`: `src/services/api/opsCenter.ts:772,776`.
- WS `live.*`: `src/services/assistant/voice/liveSessionClient.ts` (`live.start/text/audio/barge_in/mute/mode/stop`) e `useLiveAssistantSession.ts`.
- `/voice/transcribe`: chamado pelo fallback do Live (`liveTransport.ts:503-509` devolve `transcribe_endpoint`) e pelo frontend desktop.

**Achados relevantes:**

- `/voice/converse` e `live.text` duplicam a lógica conversacional (navegação + resposta). O teste do Live já exige equivalência de forma.
- `/voice/local-models` é subconjunto de `/voice/engines` (que já devolve `manifest` em `:255`).
- TTS e STT são **primitivas de transporte** reutilizadas pelo Live e pelo HTTP; não são duplicatas da conversa.
- O Live faz fallback explícito para `/voice/transcribe` quando o áudio não é suportado (`liveTransport.ts:503-509`).

## 2. Opções

| Opção | Descrição | Prós | Contras |
|---|---|---|---|
| **A. Manter APIs paralelas como aliases** | `/voice/converse` e Live continuam independentes; dois catálogos | Zero risco imediato | Duas implementações da mesma conversa; catálogo duplicado |
| **B. Unificar em uma API canônica** | Só o WS Live para conversa; remover `/voice/converse` e `/voice/local-models` | Uma implementação | Quebra o companion PWA que usa HTTP |
| **C. Fachada de compatibilidade** | Live é canônico; `/voice/converse` delega ao mesmo serviço; catálogo único | Consistência sem quebrar cliente | Exige extrair o serviço de conversa do transporte WS |

## 3. Decisão proposta

**Adotar a Opção C, com o pipeline conversacional do WS `live.*` como canônico; `/voice/converse` vira fachada HTTP; TTS/STT permanecem primitivas de transporte.**

Justificativa pela propriedade dos dados e uso real:

- O Live é o único caminho que cobre **texto e áudio**, turnos, barge-in, mute, modo e sessão (`liveTransport.ts:237-517`); `/voice/converse` cobre apenas um turno de texto.
- O teste do Live já trata `/voice/converse` como contrato de referência (`liveTransport.test.ts:50`), o que evidencia a duplicação.
- TTS (`/voice/tts`) e STT (`/voice/transcribe`) têm donos claros e são usados por ambos os caminhos; consolidá-los na conversa criaria acoplamento indevido.
- `/voice/engines` deve ser o catálogo único: já inclui o manifesto de `/voice/local-models`.

## 4. Plano de migração seguro

1. **Fase 0 — testes de contrato:** capturar respostas de `/voice/converse`, `live.text`, `/voice/tts`, `/voice/transcribe`, `/voice/engines` e `/voice/local-models`; fixtures versionadas.
2. **Fase 1 — serviço de conversa:** extrair a lógica de navegação/resposta hoje em `voiceCompanionRouter.ts:100-212` e `liveTransport.ts:419-465` para um único serviço; ambos os transportes chamam o serviço. Nenhum payload muda.
3. **Fase 2 — catálogo:** `/voice/local-models` passa a delegar a `/voice/engines` (mesmo `manifest`); manter resposta atual.
4. **Fase 3 — depreciação:** após uma release sem chamadas diretas, marcar `/voice/converse` e `/voice/local-models` como `Deprecated` no OpenAPI; remoção só após a seção 5.
5. **Testes de contrato obrigatórios:**
   - mesma entrada em `/voice/converse` e `live.text` → mesma `reply`, `action` de navegação e `model_used`;
   - `/voice/tts` mantém a cascata e o fallback `{ fallback: true }`;
   - `/voice/transcribe` e `live.audio.end` usam o mesmo pipeline de provedores;
   - `/voice/local-models` e `/voice/engines` devolvem o mesmo `manifest`;
   - nenhuma sessão Live duplicada ao usar a fachada HTTP.

## 5. Confirmação externa necessária antes de remover

- **Companion PWA/mobile:** `companionPhase6.ts:103,133` usa `/voice/converse` e `/voice/tts`. O dono do contrato mobile/companion precisa confirmar antes de depreciar.
- **HUD/desktop:** `liveSessionClient.ts` e `speechStreamPlayer.ts` são os clientes do Live e do TTS por sentença; confirmar com o dono do frontend de voz.
- **Worker Python/sidecar:** `/voice/transcribe` e `/voice/tts` chamam o worker (`audioTranscription.ts:177`, `audioSynthesis.ts:13`); confirmar o contrato do sidecar antes de mudar a cascata.
- Nenhum webhook ou callback OAuth foi encontrado neste grupo.

## 6. Consequências e riscos

**Positivas:** uma lógica conversacional; Live e HTTP não divergem; catálogo único; TTS/STT permanecem independentes e substituíveis.

**Negativas e riscos:**
- Extrair a conversa do transporte WS pode introduzir regressão de latência. Mitigação: serviço puro, sem I/O, com benchmarks de turno.
- `/voice/converse` devolve um payload específico (`detected_wake_word`, `practice_mode`, `attachment_acknowledged`); a fachada precisa preservá-lo.
- O fallback de áudio do Live depende de `/voice/transcribe`; não remover STT junto com a fachada.
- Motores TTS externos têm credenciais e limites próprios; consolidar catálogo não deve alterar a ordem da cascata sem benchmark.

## 7. Alternativas rejeitadas nesta proposta

| Alternativa | Motivo |
|---|---|
| Manter os dois caminhos (A) | Duas implementações da mesma conversa; teste já exige equivalência. |
| Escolher `/voice/converse` como canônico | Não cobre áudio, barge-in, mute nem sessão. |
| Remover catálogo local agora (B) | `opsCenter.ts:772` ainda consome `/voice/local-models`. |

## 8. Referências

- [`MAPA_ROTAS_DECISAO.md`](./MAPA_ROTAS_DECISAO.md) — grupo Voz/TTS e candidatos `/companion/script`.
- [`ADR-007-PYTHON-RUNTIME.md`](./ADR-007-PYTHON-RUNTIME.md) — worker Python e sidecar.
- Código: `server/routes/voiceCompanionRouter.ts`, `server/control-plane/liveTransport.ts`, `liveTransport.test.ts`, `server/voice/audioSynthesis.ts`, `audioTranscription.ts`, `src/services/assistant/voice/liveSessionClient.ts`, `speechStreamPlayer.ts`, `src/services/api/companionPhase6.ts`, `opsCenter.ts`.
