/**
 * Estado do Modo Live do frontend novo.
 *
 * Amarra o transporte WebSocket (`lib/live`), a captura PCM do microfone
 * (`lib/pcmCapture`), o VAD local, o barge-in e a saída de voz
 * (`lib/speechOutput`) em um ciclo mãos-livres:
 *
 *   ouvir → fim de fala (VAD) → transcrever → responder → falar → ouvir de novo
 *
 * O backend é o mesmo do app antigo: `/ws` com as mensagens `live.*` e os
 * endpoints HTTP `/voice/tts` e `/voice/transcribe` como fallback.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiJson } from '../lib/api';
import { BargeInMonitor } from '../lib/bargeInMonitor';
import {
  LiveSessionClient,
  LiveSessionError,
  type LiveMode,
  type LiveServerMessage,
} from '../lib/live';
import { loadAssistantLivePrefs, type AssistantLivePrefs } from '../lib/livePrefs';
import { PcmCapture } from '../lib/pcmCapture';
import { bytesToBase64 } from '../lib/pcm';
import { speakText, stopSpeaking } from '../lib/speechOutput';

export type LivePhase =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'processing'
  | 'speaking'
  | 'muted'
  | 'error'
  | 'closed';

export interface LiveTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: number;
}

export interface VoiceActivityState {
  speechDetected: boolean;
  lastSpeechAt: number;
  startedAt: number;
}

export type VoiceActivityDecision = 'continue' | 'silence' | 'idle';

/** RMS mínimo para considerar fala (mesmo limiar do HUD antigo). */
export const VOICE_RMS_THRESHOLD = 0.018;
const VAD_INTERVAL_MS = 120;
/** Sem fala nenhuma por 12 s, reinicia o turno para não gravar sem fim. */
const MAX_WAIT_MS = 12_000;
const MAX_TURNS = 24;

/** Decisão pura do VAD, exportada para teste sem AudioContext. */
export function evaluateVoiceActivity(
  state: VoiceActivityState,
  level: number,
  now: number,
  vadPauseMs: number,
  maxWaitMs = MAX_WAIT_MS
): VoiceActivityDecision {
  if (level > VOICE_RMS_THRESHOLD) {
    state.speechDetected = true;
    state.lastSpeechAt = now;
    return 'continue';
  }
  if (state.speechDetected && now - state.lastSpeechAt >= vadPauseMs) return 'silence';
  if (!state.speechDetected && now - state.startedAt > maxWaitMs) return 'idle';
  return 'continue';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? 'erro desconhecido');
}

/** Falha de dispositivo: vale repetir com um stream novo. */
function isDeviceError(err: unknown): boolean {
  const name = err instanceof DOMException ? err.name : '';
  const message = errorMessage(err);
  return (
    name === 'NotFoundError' ||
    name === 'NotReadableError' ||
    name === 'AbortError' ||
    /device (was )?removed|device not found|no device/i.test(message)
  );
}

/** Traduz o erro do microfone para algo acionável na tela. */
function describeMicError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  const message = errorMessage(err);
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Permissão do microfone negada. Autorize o microfone no navegador e tente novamente.';
  }
  if (name === 'NotFoundError' || /device (was )?removed|device not found/i.test(message)) {
    return 'Microfone não encontrado ou removido. Conecte um dispositivo de áudio e tente novamente.';
  }
  if (name === 'NotReadableError') {
    return 'O microfone está em uso por outro aplicativo.';
  }
  return message || 'Falha ao abrir o microfone.';
}

function stopTracks(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch {
      // track já encerrada
    }
  });
}

async function blobToBase64(blob: Blob): Promise<string> {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

/** Repete a transcrição pelo HTTP quando o turno de áudio do WS falha. */
async function transcribeFallback(capture: PcmCapture | null): Promise<string> {
  if (!capture) return '';
  try {
    const audioBase64 = await blobToBase64(capture.toWavBlob());
    const result = await apiJson<{ transcript?: string; text?: string }>('/voice/transcribe', {
      method: 'POST',
      body: JSON.stringify({ audio_base64: audioBase64, mime_type: 'audio/wav', language: 'pt' }),
    });
    return String(result.transcript || result.text || '').trim();
  } catch {
    return '';
  }
}

export interface UseLiveModeResult {
  phase: LivePhase;
  connected: boolean;
  muted: boolean;
  mode: LiveMode;
  sessionId: string | null;
  turns: LiveTurn[];
  partialTranscript: string;
  level: number;
  startedAt: number | null;
  error: string | null;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  toggleMute: () => Promise<void>;
  finishTurn: () => void;
  bargeIn: () => Promise<void>;
  cycleMode: () => Promise<void>;
  sendText: (text: string) => Promise<void>;
}

export function useLiveMode(): UseLiveModeResult {
  const [phase, setPhaseState] = useState<LivePhase>('idle');
  const [connected, setConnected] = useState(false);
  const [muted, setMutedState] = useState(false);
  const [mode, setModeState] = useState<LiveMode>('live');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [turns, setTurns] = useState<LiveTurn[]>([]);
  const [partialTranscript, setPartialTranscript] = useState('');
  const [level, setLevel] = useState(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const clientRef = useRef<LiveSessionClient | null>(null);
  const captureRef = useRef<PcmCapture | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const bargeMonitorRef = useRef<BargeInMonitor | null>(null);

  const phaseRef = useRef<LivePhase>('idle');
  const mutedRef = useRef(false);
  const modeRef = useRef<LiveMode>('live');
  const prefsRef = useRef<AssistantLivePrefs>(loadAssistantLivePrefs());
  const vadRef = useRef<VoiceActivityState>({
    speechDetected: false,
    lastSpeechAt: 0,
    startedAt: 0,
  });
  const levelRef = useRef(0);
  const generationRef = useRef(0);
  const busyRef = useRef(false);
  const startingRef = useRef(false);

  const setPhase = useCallback((next: LivePhase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const appendTurn = useCallback((role: LiveTurn['role'], text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setTurns((prev) =>
      [
        ...prev,
        {
          id: `${role}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          role,
          text: clean,
          at: Date.now(),
        },
      ].slice(-MAX_TURNS)
    );
  }, []);

  const handleServerEvent = useCallback((message: LiveServerMessage) => {
    const payload = message.payload || {};
    if (message.type === 'live.audio.partial') {
      setPartialTranscript(String(payload.transcript || '').trim());
      return;
    }
    if (message.type === 'live.interrupted') {
      setPartialTranscript('');
      return;
    }
    const session = payload.session as
      | { mode?: LiveMode; status?: string }
      | undefined;
    if (session?.mode) {
      modeRef.current = session.mode;
      setModeState(session.mode);
    }
    if (session?.status === 'muted' || session?.status === 'active') {
      const nextMuted = session.status === 'muted';
      mutedRef.current = nextMuted;
      setMutedState(nextMuted);
    }
    if (message.type === 'live.error') {
      const detail = String(payload.detail || payload.error || '').trim();
      if (detail && detail !== 'session_not_found') setError(detail);
    }
  }, []);

  const ensureClient = useCallback((): LiveSessionClient => {
    if (!clientRef.current) {
      clientRef.current = new LiveSessionClient({
        onStatus: (status) => setConnected(status === 'connected'),
        onServerEvent: (message) => handleServerEvent(message),
      });
    }
    return clientRef.current;
  }, [handleServerEvent]);

  const releaseMic = useCallback(() => {
    const capture = captureRef.current;
    captureRef.current = null;
    if (capture) {
      capture.ondataavailable = null;
      capture.onstop = null;
      try {
        capture.stop();
      } catch {
        // já parada
      }
    }
    bargeMonitorRef.current?.stop();
    bargeMonitorRef.current = null;
    stopTracks(streamRef.current);
    streamRef.current = null;
  }, []);

  /**
   * Abre um microfone novo por turno. Reaproveitar o `MediaStream` de um turno
   * anterior quebra quando o dispositivo muda/some ("Device was removed");
   * as tracks são encerradas no fim de cada turno.
   */
  const acquireMic = useCallback(async (gen: number): Promise<PcmCapture | null> => {
    // Um turno novo nunca herda dispositivo/captura do anterior.
    const previous = captureRef.current;
    captureRef.current = null;
    if (previous) {
      previous.ondataavailable = null;
      try {
        previous.stop();
      } catch {
        // já parada
      }
    }
    stopTracks(streamRef.current);
    streamRef.current = null;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        if (gen !== generationRef.current) {
          stopTracks(stream);
          return null;
        }
        streamRef.current = stream;
        const capture = new PcmCapture(stream, { frameMs: 100 });
        captureRef.current = capture;
        return capture;
      } catch (err) {
        lastError = err;
        if (!isDeviceError(err) || attempt > 0) throw err;
        // Um retry curto cobre o device que oscila (headset, permissão recém-dada).
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    throw lastError ?? new Error('microfone indisponível');
  }, []);

  const startListening = useCallback(
    async (gen: number): Promise<void> => {
      if (gen !== generationRef.current || mutedRef.current || startingRef.current) return;
      const client = clientRef.current;
      if (!client) return;
      startingRef.current = true;
      prefsRef.current = loadAssistantLivePrefs();
      try {
        const capture = await acquireMic(gen);
        if (!capture || gen !== generationRef.current) return;
        await client.beginAudioTurn(capture.mimeType);
        if (gen !== generationRef.current) {
          client.cancelAudioTurn();
          return;
        }
        capture.ondataavailable = (event) => {
          if (phaseRef.current !== 'listening') return;
          try {
            client.pushAudioChunk(PcmCapture.frameToBase64(event.bytes));
          } catch {
            // socket caiu no meio do turno; o fim do turno trata o fallback
          }
        };
        await capture.start();
        if (gen !== generationRef.current) {
          client.cancelAudioTurn();
          return;
        }
        vadRef.current = { speechDetected: false, lastSpeechAt: Date.now(), startedAt: Date.now() };
        setPartialTranscript('');
        setError(null);
        setPhase('listening');
      } catch (err) {
        client.cancelAudioTurn();
        if (gen !== generationRef.current) return;
        setError(describeMicError(err));
        setPhase('error');
      } finally {
        startingRef.current = false;
      }
    },
    [acquireMic, setPhase]
  );

  const playReply = useCallback(
    async (text: string, gen: number): Promise<void> => {
      const prefs = prefsRef.current;
      if (!text.trim() || !prefs.speakReplies || modeRef.current === 'discreet') return;
      setPhase('speaking');
      const monitor = new BargeInMonitor({
        onBargeIn: () => {
          stopSpeaking();
          void clientRef.current?.bargeIn().catch(() => undefined);
        },
      });
      bargeMonitorRef.current = monitor;
      try {
        await monitor.start();
        await speakText(text);
      } finally {
        monitor.stop();
        if (bargeMonitorRef.current === monitor) bargeMonitorRef.current = null;
      }
      if (gen !== generationRef.current) return;
    },
    [setPhase]
  );

  const finishTurn = useCallback(async (): Promise<void> => {
    if (phaseRef.current !== 'listening' || busyRef.current) return;
    busyRef.current = true;
    const gen = generationRef.current;
    const client = clientRef.current;
    const capture = captureRef.current;
    setPhase('processing');
    setPartialTranscript('');
    try {
      if (capture) {
        capture.ondataavailable = null;
        try {
          capture.stop();
        } catch {
          // já parada
        }
        captureRef.current = null;
      }
      // O áudio já está no turno do WS; soltar o dispositivo evita o
      // "Device was removed" ao reabrir o microfone no próximo turno.
      stopTracks(streamRef.current);
      streamRef.current = null;
      let transcript = '';
      if (client) {
        try {
          const result = await client.endAudioTurn();
          transcript = String(result.transcript || '').trim();
        } catch (err) {
          if (err instanceof LiveSessionError && err.code === 'barge_in') throw err;
          transcript = await transcribeFallback(capture);
        }
      } else {
        transcript = await transcribeFallback(capture);
      }
      if (gen !== generationRef.current) return;
      if (!transcript) {
        await startListening(gen);
        return;
      }
      appendTurn('user', transcript);
      const reply = await client!.sendText(transcript);
      if (gen !== generationRef.current) return;
      const replyText = String(reply.reply || '').trim();
      appendTurn('assistant', replyText || '(sem resposta)');
      await playReply(replyText, gen);
      if (gen === generationRef.current) await startListening(gen);
    } catch (err) {
      if (err instanceof LiveSessionError && err.code === 'barge_in') {
        if (gen === generationRef.current) await startListening(gen);
        return;
      }
      if (gen !== generationRef.current) return;
      setError(errorMessage(err));
      setPhase('error');
    } finally {
      busyRef.current = false;
    }
  }, [appendTurn, playReply, setPhase, startListening]);

  /** Turno sem fala: descarta e reabre sem chamar o assistente. */
  const restartIdleTurn = useCallback((): void => {
    if (busyRef.current || phaseRef.current !== 'listening') return;
    const capture = captureRef.current;
    if (capture) {
      capture.ondataavailable = null;
      try {
        capture.stop();
      } catch {
        // já parada
      }
      captureRef.current = null;
    }
    stopTracks(streamRef.current);
    streamRef.current = null;
    clientRef.current?.cancelAudioTurn();
    void startListening(generationRef.current);
  }, [startListening]);

  const finishTurnRef = useRef(finishTurn);
  finishTurnRef.current = finishTurn;
  const restartIdleRef = useRef(restartIdleTurn);
  restartIdleRef.current = restartIdleTurn;

  // VAD contínuo: encerra o turno no silêncio e alimenta o nível do visual.
  useEffect(() => {
    const timer = setInterval(() => {
      const capture = captureRef.current;
      const raw = capture?.state === 'recording' ? capture.getLevel() : 0;
      levelRef.current = levelRef.current * 0.55 + raw * 0.45;
      setLevel(Math.min(1, levelRef.current * 4));
      if (startingRef.current || phaseRef.current !== 'listening' || !capture) return;
      const decision = evaluateVoiceActivity(
        vadRef.current,
        raw,
        Date.now(),
        Math.max(400, Number(prefsRef.current.vadPauseMs) || 1200)
      );
      if (decision === 'silence') void finishTurnRef.current();
      else if (decision === 'idle') restartIdleRef.current();
    }, VAD_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

  const start = useCallback(async (): Promise<void> => {
    if (phaseRef.current === 'connecting' || phaseRef.current === 'listening') return;
    const gen = generationRef.current + 1;
    generationRef.current = gen;
    setError(null);
    setPhase('connecting');
    prefsRef.current = loadAssistantLivePrefs();
    try {
      const client = ensureClient();
      await client.start(modeRef.current);
      if (gen !== generationRef.current) return;
      setSessionId(client.sessionId);
      setStartedAt((prev) => prev ?? Date.now());
      mutedRef.current = false;
      setMutedState(false);
      if (prefsRef.current.greeting.trim() && turns.length === 0) {
        appendTurn('assistant', prefsRef.current.greeting);
      }
      await startListening(gen);
    } catch (err) {
      if (gen !== generationRef.current) return;
      setError(errorMessage(err));
      setPhase('error');
    }
  }, [appendTurn, ensureClient, setPhase, startListening, turns.length]);

  const stop = useCallback(async (): Promise<void> => {
    generationRef.current += 1;
    stopSpeaking();
    releaseMic();
    const client = clientRef.current;
    clientRef.current = null;
    if (client) {
      try {
        await client.stop();
      } catch {
        // encerramento best-effort
      }
    }
    setPhase('closed');
    setSessionId(null);
    setStartedAt(null);
    setPartialTranscript('');
    setConnected(false);
    setLevel(0);
  }, [releaseMic, setPhase]);

  const toggleMute = useCallback(async (): Promise<void> => {
    const client = clientRef.current;
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMutedState(next);
    if (next) {
      stopSpeaking();
      const capture = captureRef.current;
      captureRef.current = null;
      if (capture) {
        capture.ondataavailable = null;
        try {
          capture.stop();
        } catch {
          // já parada
        }
      }
      client?.cancelAudioTurn();
      stopTracks(streamRef.current);
      streamRef.current = null;
      setPhase('muted');
      try {
        await client?.setMuted(true);
      } catch {
        // sessão pode ter caído; o estado local já reflete o mute
      }
    } else {
      try {
        await client?.setMuted(false);
      } catch {
        // segue para a escuta; o WS reconecta no próximo turno
      }
      // Com um turno em andamento o próprio fluxo reabre a escuta no fim.
      if (!busyRef.current) await startListening(generationRef.current);
    }
  }, [setPhase, startListening]);

  const bargeIn = useCallback(async (): Promise<void> => {
    stopSpeaking();
    try {
      await clientRef.current?.bargeIn();
    } catch {
      // barge-in é best-effort
    }
  }, []);

  const cycleMode = useCallback(async (): Promise<void> => {
    const order: LiveMode[] = ['live', 'discreet', 'focus'];
    const next = order[(order.indexOf(modeRef.current) + 1) % order.length];
    modeRef.current = next;
    setModeState(next);
    if (next === 'discreet') stopSpeaking();
    try {
      await clientRef.current?.setMode(next);
    } catch {
      // sessão ainda não aberta: o modo vai junto no próximo start
    }
  }, []);

  const sendText = useCallback(
    async (text: string): Promise<void> => {
      const clean = text.trim();
      if (!clean || busyRef.current) return;
      const gen = generationRef.current;
      const client = ensureClient();
      busyRef.current = true;
      setError(null);
      try {
        const capture = captureRef.current;
        if (capture) {
          capture.ondataavailable = null;
          try {
            capture.stop();
          } catch {
            // já parada
          }
          captureRef.current = null;
          client.cancelAudioTurn();
        }
        stopTracks(streamRef.current);
        streamRef.current = null;
        setPhase('processing');
        appendTurn('user', clean);
        const reply = await client.sendText(clean);
        if (gen !== generationRef.current) return;
        const replyText = String(reply.reply || '').trim();
        appendTurn('assistant', replyText || '(sem resposta)');
        await playReply(replyText, gen);
      } catch (err) {
        if (gen !== generationRef.current) return;
        setError(errorMessage(err));
        setPhase('error');
        return;
      } finally {
        busyRef.current = false;
      }
      if (gen === generationRef.current && !mutedRef.current) await startListening(gen);
    },
    [appendTurn, ensureClient, playReply, setPhase, startListening]
  );

  // Abre sozinho ao entrar na página; o setTimeout evita o duplo efeito do
  // StrictMode (cleanup do primeiro mount cancela o timer antes de disparar).
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    const timer = setTimeout(() => {
      void startRef.current();
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  // Unmount: gera uma nova geração (invalida awaits pendentes) e libera tudo.
  useEffect(() => {
    return () => {
      generationRef.current += 1;
      stopSpeaking();
      const capture = captureRef.current;
      captureRef.current = null;
      if (capture) {
        capture.ondataavailable = null;
        capture.onstop = null;
        try {
          capture.stop();
        } catch {
          // ignore
        }
      }
      bargeMonitorRef.current?.stop();
      bargeMonitorRef.current = null;
      stopTracks(streamRef.current);
      streamRef.current = null;
      void clientRef.current?.stop();
      clientRef.current = null;
    };
  }, []);

  return {
    phase,
    connected,
    muted,
    mode,
    sessionId,
    turns,
    partialTranscript,
    level,
    startedAt,
    error,
    start,
    stop,
    toggleMute,
    finishTurn: () => void finishTurn(),
    bargeIn,
    cycleMode,
    sendText,
  };
}
