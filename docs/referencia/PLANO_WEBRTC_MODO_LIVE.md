# Plano — WebRTC no Modo Live (vídeo/áudio ao vivo)

> Data: 19/12/2026 · Frontend: `frontend-server/` · Backend: `server/control-plane/liveTransport.ts`
> Regra de UI vigente: **layout/design do HUD preservados**; vídeo só entra em elemento existente ou com aprovação.

## 1. Objetivo

Transportar áudio e vídeo ao vivo por WebRTC no Modo Live, em vez de PCM por
WebSocket + snapshots da câmera/tela. Ganhos reais: latência menor, cancelamento
de eco nativo, vídeo contínuo (participar de reunião, ver a tela do usuário em
tempo real) e caminho padrão de mercado para intervenção do usuário no meio da
fala.

O que **já existe e funciona** (não deve regredir):

- `/ws` com `live.*` (sessão, texto, áudio PCM, barge-in, mute, modo).
- STT por turno (worker local ou provedor de nuvem) + parciais.
- TTS por `/voice/tts` (streaming por sentença) e Web Speech como fallback.
- Captura sob demanda da câmera/tela enviada ao pipeline multimodal
  (`/voice/converse` com `attachment_base64`).
- Barge-in por voz com AEC (`lib/bargeInMonitor.ts`).

## 2. Estado atual do backend

- `transport: 'webrtc' | 'websocket' | 'fallback'` existe **só como enum**
  (`server/control-plane/types.ts`, `liveSessionManager.ts`, `src-rust/.../live.rs`).
  Não há sinalização, peer connection, nem codecs.
- O canal `/ws` autentica pelo cookie de sessão no upgrade
  (`verifyWebSocketUpgrade`) e já é o lugar natural da sinalização.
- O repo já tem padrão de sidecar (Python) e `docker-compose.yml`, o que
  viabiliza um serviço de mídia local separado.

## 3. Arquitetura proposta

```
Navegador (frontend-server)                Node (server.ts)                 Serviço de mídia
┌─────────────────────────┐   /ws       ┌──────────────────────────┐      ┌─────────────────┐
│ RTCPeerConnection       │◄──offer───►│ live.webrtc.* (sinaliza)  │─────►│ SFU (LiveKit?)  │
│  mic  ──► track audio   │   answer    │ liveSessionManager        │      │  ou             │
│  cam/tela ─► track video│   ice       │ STT / TTS / visão         │◄─────│ werift (puro TS)│
│  <audio> TTS   ◄── track│             └──────────────────────────┘      └─────────────────┘
└─────────────────────────┘
```

### 3.1 Sinalização (dentro do `/ws` existente)

Novas mensagens aditivas `live.webrtc.*` (clientes antigos ignoram):

| Direção | Mensagem | Payload |
|---|---|---|
| cliente → servidor | `live.webrtc.offer` | `{ session_id, sdp, type: 'offer' }` |
| servidor → cliente | `live.webrtc.answer` | `{ session_id, sdp, type: 'answer' }` |
| ambos | `live.webrtc.ice` | `{ session_id, candidate, sdpMid, sdpMLineIndex }` |
| servidor → cliente | `live.webrtc.state` | `{ session_id, state, tracks?: [] }` |
| ambos | `live.webrtc.close` | `{ session_id }` |

A sessão `live.*` já autenticada reusa o mesmo `session_id`; nada de token novo.

### 3.2 Servidor de mídia: três caminhos

| Opção | Prós | Contras |
|---|---|---|
| **A. LiveKit** (SFU Go + `@livekit/rtc-node`) | API pronta de áudio PCM e frames de vídeo, publicação de TTS track, robusto, usado em produção | Binário extra no desktop; mais uma peça para empacotar/gerenciar |
| **B. `werift`** (WebRTC puro TS) | Sem dependência nativa nem serviço; roda no mesmo processo Node | Precisa depacketizar/decodificar Opus e vídeo (ffmpeg/wasm), ICE/TURN manual; mais código de risco |
| **C. Híbrido** | WebRTC só para vídeo (frames), áudio segue PCM/WS que já funciona | Duas pilhas ao mesmo tempo; complexidade sem ganho claro |

**Recomendação: A (LiveKit)** para o produto desktop/server, com **B** como
fallback "sem serviço extra" se o empacotamento do binário pesar. O áudio atual
por WS permanece como fallback (`transport: 'fallback'`) durante toda a migração.

### 3.3 Fluxos de mídia

1. **Entrada de áudio**: track Opus → decodificar PCM16 16 kHz → mesmo buffer do
   `liveTransport` (`live.audio.begin/chunk/end` internos) → STT → `runReplyFlow`.
2. **Entrada de vídeo**: track VP8/H264 → frames JPEG (5–10 fps) → pipeline
   multimodal existente (visão) sob demanda ou a cada N segundos.
3. **Saída de TTS**: `/voice/tts` (MP3/Opus) → publicar track de áudio de volta;
   barge-in interrompe a track como hoje.

## 4. UI (sem mudar o layout)

- Botão **Vídeo** existente alterna: `off` → `preview` → `live` (mesmo elemento, sem novo botão).
- O preview usa um card existente (coluna da direita, acima das respostas) com
  `<video>` mudo em tamanho pequeno; sem preview, o card volta ao conteúdo atual.
- Indicadores de estado usam a pílula central existente ("Modo Live • WebRTC").
- Qualquer elemento além disso exige aprovação explícita.

## 5. Segurança e limites

- Permissão de câmera/tela só com gesto do usuário; encerrar tracks ao sair.
- Limite de bitrate (áudio ~24 kbps, vídeo ~300–800 kbps), 1 track de cada por sessão.
- Frames nunca ficam em disco por padrão; logs sem conteúdo de mídia.
- O upgrade do `/ws` continua exigindo sessão válida; ICE não expõe o backend à rede.
- CSP: `media-src`/`connect-src` já cobrem `ws:`/`blob:`; revisar `data:` do TTS.

## 6. Fases

### F0 · Spike de sinalização (1 dia)
- `live.webrtc.offer/answer/ice/close` no `liveTransport` com peer connection de loopback (sem mídia real).
- Aceite: `liveTransport.test.ts` cobrindo troca de SDP e fechamento; cliente `lib/live.ts` com `startWebrtc()/closeWebrtc()`.

### F1 · Áudio de entrada por WebRTC (1–2 dias)
- Track do microfone → PCM → STT reusando o buffer atual.
- Mute/barge-in funcionando sobre a track.
- Aceite: turno de voz completo pelo WebRTC com STT real; fallback PCM quando o peer falhar.

### F2 · Saída TTS por track (1 dia)
- Publicar o áudio sintetizado; barge-in corta a track.
- Aceite: resposta falada audível no `<audio>` remoto; interrupção < 300 ms.

### F3 · Vídeo ao vivo (2 dias)
- Câmera e tela em frames para visão; botão Vídeo cicla `off/preview/live`.
- Aceite: descrever a cena em tempo real; preview sem quebrar o layout.

### F4 · Empacotamento e robustez (1–2 dias)
- Sidecar/empacotamento do serviço de mídia no Electron/Tauri, reconexão ICE, TURN opcional.
- Aceite: app desktop abre e encerra o serviço junto; sem porta órfã.

Estimativa total: **6–9 dias** de trabalho (caminho A), mais se for B puro.

## 7. Riscos

| Risco | Mitigação |
|---|---|
| Dependência nativa no Windows/Electron/Tauri | Preferir LiveKit (binário) ou `werift` puro TS |
| Codecs (Opus/vídeo) e decodificação | Usar APIs prontas do SDK; fallback PCM/WS |
| Eco do TTS entrando como fala | AEC nativo do WebRTC + `BargeInMonitor` como reserva |
| Duas pilhas de áudio conflitando | `transport` explícito por sessão; WS como fallback |
| Preview de vídeo mudar o layout | Card existente + revisão com o usuário antes |
| Empacotamento do serviço de mídia no desktop | F4 dedicada; sem bloquear F1–F3 em dev |

## 8. Decisões abertas

1. **Servidor de mídia**: LiveKit (recomendado) × `werift` puro TS.
2. **Vídeo no HUD**: card existente com preview × só frames sem preview.
3. **Escopo de vídeo**: câmera, tela ou ambos no primeiro corte.
