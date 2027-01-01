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
import { executeDesktopAction } from '../lib/desktopActions';
import { BargeInMonitor } from '../lib/bargeInMonitor';
import { micConstraints } from '../lib/micDevices';
import {
  LiveSessionClient,
  LiveSessionError,
  type LiveCard,
  type LiveMode,
  type LiveReply,
  type LiveServerMessage,
} from '../lib/live';
import { loadAssistantLivePrefs, type AssistantLivePrefs } from '../lib/livePrefs';
import {
  enqueueOfflineCommand,
  readOfflineQueue,
  removeOfflineCommand,
} from '../lib/offlineQueue';
import { PcmCapture } from '../lib/pcmCapture';
import { bytesToBase64 } from '../lib/pcm';
import { speakText, stopSpeaking } from '../lib/speechOutput';
import type { CapturedFrame } from '../lib/visionCapture';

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
  /** Card estruturado devolvido pelo backend (widget em vez de texto puro). */
  card?: LiveCard | null;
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

/** Erro de tempo esgotado ao preparar o áudio do turno. */
class LiveSetupTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiveSetupTimeoutError';
  }
}

/**
 * Tetos de espera da abertura do turno. O dispositivo ou o servidor pode nunca
 * responder (permissão pendente, AudioContext suspenso); sem teto a tela fica em
 * "Conectando ao Modo Live…" para sempre.
 */
const MIC_OPEN_TIMEOUT_MS = 12_000;
const AUDIO_START_TIMEOUT_MS = 8_000;

/** Corre a tarefa com teto de tempo; rejeita com LiveSetupTimeoutError. */
function withSetupTimeout<T>(task: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new LiveSetupTimeoutError(message)), ms);
    task.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/** Superfície mínima do SpeechRecognition usada no fallback de voz. */
interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  length: number;
  [index: number]: { transcript?: string } | undefined;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorLike {
  error?: string;
  message?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorLike) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  const candidate = win.SpeechRecognition ?? win.webkitSpeechRecognition;
  return typeof candidate === 'function' ? (candidate as SpeechRecognitionCtor) : null;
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

/** Sessão Live guardada para retomar após reload/crash do HUD. */
const LIVE_SESSION_STORAGE_KEY = 'calmon_new_ui_live_session';

function readStoredLiveSessionId(): string {
  try {
    return localStorage.getItem(LIVE_SESSION_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function storeLiveSessionId(id: string | null): void {
  try {
    if (id) localStorage.setItem(LIVE_SESSION_STORAGE_KEY, id);
    else localStorage.removeItem(LIVE_SESSION_STORAGE_KEY);
  } catch {
    // storage indisponível
  }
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

export interface UseLiveModeOptions {
  /** Executa a navegação pedida pelo assistente (`reply.action`). */
  onNavigate?: (tab: string) => void;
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
  logs: string[];
  /** Comandos aguardando reconexão na fila offline. */
  queueSize: number;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  toggleMute: () => Promise<void>;
  finishTurn: () => void;
  bargeIn: () => Promise<void>;
  cycleMode: () => Promise<void>;
  sendText: (text: string) => Promise<void>;
  /** Envia um frame da câmera/tela como anexo multimodal. */
  sendImage: (frame: CapturedFrame, prompt: string) => Promise<void>;
}

function resolveLiveNavigation(command: string): string | null {
  const normalized = command
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  const rules: Array<[RegExp, string]> = [
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre|novo)\b.*\b(chat|conversa|conversas)\b|\b(chat)\b/, 'chat'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(tarefa|tarefas)\b/, 'tasks'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(fluxo|fluxos|workflow)\b/, 'workflows'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(agente|agentes)\b/, 'agents'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(aprovacao|aprovacoes|approvals?)\b/, 'approvals'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(skills?|habilidades?)\b/, 'skills'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(conhecimento|knowledge|base de conhecimento)\b/, 'knowledge'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(escritorio|office)\b/, 'office'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(estudio de midias?|midias?|imagens?|fotos?)\b/, 'media_studio'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(estudio de videos?|videos?)\b/, 'video_studio'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(estudio de apresentacoes?|apresentacoes?|slides?)\b/, 'presentation_studio'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(estudio de voz|voz e audio|voz|audio)\b/, 'voice_studio'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(estudio de aplicativos?|aplicativos?|app builder)\b/, 'app_builder'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(backend studio|backend)\b/, 'backend_studio'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(estudio de pacotes?|pacotes de marca|brand ?kits?)\b/, 'pack_studio'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(git|repositorios?)\b/, 'git'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(arquivos?|files?)\b/, 'files'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(biblioteca de prompts|prompts?)\b/, 'prompts'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(comparar modelos?|modo comparar|comparar)\b/, 'compare'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(artefatos?|workspace de artefatos)\b/, 'artifacts'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(ajuda|guias?|tutorial)\b/, 'learning'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(configuracao|configuracoes|ajuste|ajustes)\b/, 'settings'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(loja|pacote|pacotes)\b/, 'store'],
    [/\b(abrir?|abra|ir para|vai para|mostrar?|mostre)\b.*\b(projeto|projetos)\b/, 'workspace'],
    [/\b(abrir?|ir para|vai para|voltar para)\b.*\b(inicio|visao geral|home)\b/, 'overview'],
  ];
  for (const [regex, tab] of rules) {
    if (regex.test(normalized)) return tab;
  }
  return null;
}

export function useLiveMode(options: UseLiveModeOptions = {}): UseLiveModeResult {
  const optionsRef = useRef(options);
  optionsRef.current = options;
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
  const [logs, setLogs] = useState<string[]>([]);
  const [queueSize, setQueueSize] = useState(() => readOfflineQueue().length);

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
  const liveChatSessionIdRef = useRef<string>('');
  const busyRef = useRef(false);
  const startingRef = useRef(false);
  /** Transporte de entrada do turno: ÁudioWorklet (PCM) ou Web Speech. */
  const transportRef = useRef<'pcm' | 'webspeech'>('pcm');
  const webSpeechRef = useRef<{ stop: () => void } | null>(null);
  const startWebSpeechRef = useRef<(gen: number) => boolean>(() => false);
  const webSpeechTurnRef = useRef<(text: string, gen: number) => Promise<void>>(
    async () => undefined
  );

  const setPhase = useCallback((next: LivePhase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  /** Últimas linhas de diagnóstico exibidas no painel de logs do HUD. */
  const appendLog = useCallback((entry: string) => {
    const time = new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    setLogs((prev) => [...prev.slice(-29), `[${time}] ${entry}`]);
  }, []);

  const appendTurn = useCallback(
    (role: LiveTurn['role'], text: string, card?: LiveCard | null) => {
      const clean = text.trim();
      if (!clean && !card) return;
      setTurns((prev) =>
        [
          ...prev,
          {
            id: `${role}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            role,
            text: clean,
            at: Date.now(),
            card: card ?? null,
          },
        ].slice(-MAX_TURNS)
      );
    },
    []
  );

  /** Navegação e aprovações pedidas na resposta do assistente. */
  const applyReplyExtras = useCallback(
    (reply: LiveReply) => {
      const orchestration = reply.orchestration;
      if (orchestration?.agents?.length) {
        const specialists = orchestration.agents
          .map((agent) => agent.name || agent.role || agent.handle)
          .filter(Boolean);
        if (specialists.length) {
          appendLog(
            `Maestro · modo ${orchestration.mode || 'single'} · especialistas: ${specialists.join(', ')}.`
          );
        }
      }
      const failedSpecialists = orchestration?.agent_outputs?.filter(
        (agent) => agent.fallback_occurred
      ) || [];
      if (failedSpecialists.length) {
        appendLog(
          `Especialistas indisponíveis: ${failedSpecialists
            .map((agent) => agent.agent_name || agent.agent_role || 'agente')
            .join(', ')}.`
        );
      }
      const action = reply.action;
      if (action?.type === 'navigate' && action.tab) {
        appendLog(`Ação do assistente: abrir ${action.tab}.`);
        optionsRef.current.onNavigate?.(action.tab);
      }
      const approval = reply.pendingApproval as
        | {
            id?: string;
            titlePt?: string;
            dryRunPreviewPt?: string;
            source?: string;
            status?: string;
          }
        | undefined;
      if (approval) {
        const title = approval.titlePt || approval.dryRunPreviewPt || 'ação sensível';
        appendLog(`Aguardando aprovação: ${title}.`);
        appendTurn('assistant', `⏳ Aguardando aprovação: ${title}`, {
          kind: 'approval',
          title: 'Aprovação pendente',
          summary: title,
          data: {
            id: approval.id ?? '',
            source: approval.source ?? '',
            status: approval.status ?? 'pending',
            title,
          },
        });
      }
      if (reply.control) {
        appendLog(`Controle do backend: ${JSON.stringify(reply.control).slice(0, 160)}`);
      }
      const desktopAction = reply.desktopAction;
      if (desktopAction?.type) {
        const target = String(desktopAction.target || '');
        const extras = [
          target,
          desktopAction.key,
          desktopAction.direction,
        ].filter(Boolean).join(' · ');
        appendLog(`Ação do sistema pedida: ${desktopAction.type}${extras ? ` (${extras})` : ''}.`);
        if (!approval && ['openApp', 'volume', 'mediaKey'].includes(desktopAction.type)) {
          void executeDesktopAction(desktopAction)
            .then((result) => {
              if (result.status === 'executed') {
                appendLog('Ação nativa confirmada pelo host Tauri.');
              } else if (result.status === 'unavailable') {
                appendLog('Ação não executada: o host Tauri não está disponível.');
              } else {
                appendLog(`Ação não confirmada pelo host: ${result.reason}`);
              }
            })
            .catch((error: unknown) => appendLog(`Ação nativa falhou: ${errorMessage(error)}`));
        } else {
          appendTurn(
            'assistant',
            `🖥️ Ação do sistema: ${desktopAction.type}${extras ? ` · ${extras}` : ''}.`,
            {
              kind: 'sistema',
              title: 'Ação do sistema',
              summary: 'Ação solicitada; execução depende do host desktop e da aprovação aplicável.',
            }
          );
        }
      }
    },
    [appendLog, appendTurn]
  );

  const handleServerEvent = useCallback(
    (message: LiveServerMessage) => {
      const payload = message.payload || {};
      if (message.type === 'live.audio.partial') {
        const transcript = String(payload.transcript || '').trim();
        setPartialTranscript(transcript);
        if (transcript) appendLog(`Parcial local: "${transcript}"`);
        return;
      }
      if (message.type === 'live.audio.processing') {
        appendLog('Servidor processando o áudio do turno…');
        return;
      }
      if (message.type === 'live.audio.cancelled') {
        appendLog('Turno de áudio cancelado.');
        return;
      }
      if (message.type === 'live.fallback') {
        appendLog(
          `Áudio HTTP: transcrição ${String(payload.transcribe_endpoint || '/voice/transcribe')} · fala ${String(payload.tts_endpoint || '/voice/tts')}.`
        );
        return;
      }
      if (message.type === 'live.interrupted') {
        setPartialTranscript('');
        appendLog('Barge-in confirmado pelo servidor.');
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
        if (detail) appendLog(`Erro do servidor: ${detail}`);
        if (detail && detail !== 'session_not_found') setError(detail);
      }
    },
    [appendLog]
  );

  const ensureClient = useCallback((): LiveSessionClient => {
    if (!clientRef.current) {
      clientRef.current = new LiveSessionClient({
        onStatus: (status) => setConnected(status === 'connected'),
        onServerEvent: (message) => handleServerEvent(message),
      });
    }
    return clientRef.current;
  }, [handleServerEvent]);

  /** Encerra o reconhecedor Web Speech (fallback) sem aguardar o onend. */
  const stopWebSpeech = useCallback(() => {
    const current = webSpeechRef.current;
    webSpeechRef.current = null;
    current?.stop();
  }, []);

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
    stopWebSpeech();
    stopTracks(streamRef.current);
    streamRef.current = null;
  }, [stopWebSpeech]);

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
        const pending = navigator.mediaDevices.getUserMedia({
          audio: micConstraints(),
        });
        // Se o tempo estourar, uma resolução tardia do dispositivo é descartada
        // (sem isso o microfone ficaria aberto sem ninguém escutando).
        let settled = false;
        pending.then(
          (late) => {
            if (settled) stopTracks(late);
          },
          () => undefined
        );
        let stream: MediaStream;
        try {
          stream = await withSetupTimeout(
            pending,
            MIC_OPEN_TIMEOUT_MS,
            'O microfone não respondeu a tempo. Verifique a permissão e o dispositivo de áudio.'
          );
        } finally {
          settled = true;
        }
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

  /**
   * Fallback de entrada por Web Speech (Chromium) quando o AudioWorklet/PCM
   * não está disponível. O texto final é processado no `onend`.
   */
  const startWebSpeechListening = useCallback(
    (gen: number): boolean => {
      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) return false;
      stopWebSpeech();

      const recognition = new Ctor();
      recognition.lang =
        prefsRef.current.audioLanguage === 'en'
          ? 'en-US'
          : prefsRef.current.audioLanguage === 'es'
            ? 'es-ES'
            : 'pt-BR';
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      let finalText = '';
      const handle = {
        stop: () => {
          try {
            recognition.stop();
          } catch {
            // já parado
          }
        },
      };

      recognition.onresult = (event) => {
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index];
          const text = result?.[0]?.transcript || '';
          if (!text.trim()) continue;
          if (result?.isFinal) finalText += ` ${text}`;
          else setPartialTranscript(text.trim());
        }
      };

      recognition.onerror = (event) => {
        const code = event?.error || 'unknown';
        appendLog(`Web Speech: ${code}`);
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setError('Permissão do microfone negada. Autorize o microfone no navegador.');
          setPhase('error');
        }
      };

      recognition.onend = () => {
        if (webSpeechRef.current !== handle) return;
        webSpeechRef.current = null;
        setPartialTranscript('');
        const text = finalText.trim();
        if (text) {
          void webSpeechTurnRef.current(text, gen);
          return;
        }
        // Sem fala: continua escutando se o turno ainda está aberto.
        if (gen === generationRef.current && phaseRef.current === 'listening') {
          startWebSpeechRef.current(gen);
        }
      };

      webSpeechRef.current = handle;
      try {
        recognition.start();
        prefsRef.current = loadAssistantLivePrefs();
        setPartialTranscript('');
        setError(null);
        setPhase('listening');
        appendLog('Escuta via Web Speech (fallback do navegador).');
        return true;
      } catch {
        webSpeechRef.current = null;
        return false;
      }
    },
    [appendLog, setPhase, stopWebSpeech]
  );
  startWebSpeechRef.current = startWebSpeechListening;

  const startListening = useCallback(
    async (gen: number): Promise<void> => {
      if (gen !== generationRef.current || mutedRef.current || startingRef.current) return;
      const client = clientRef.current;
      if (!client) return;
      startingRef.current = true;
      prefsRef.current = loadAssistantLivePrefs();
      try {
        // Sem AudioWorklet (ou após falha de dispositivo) a entrada vai pelo
        // Web Speech do navegador, como no HUD antigo.
        if (transportRef.current === 'webspeech' || !PcmCapture.isSupported()) {
          transportRef.current = 'webspeech';
          if (!startWebSpeechListening(gen)) {
            throw new Error('Reconhecimento de voz indisponível neste navegador.');
          }
          return;
        }
        const capture = await acquireMic(gen);
        if (!capture || gen !== generationRef.current) return;
        try {
          await withSetupTimeout(
            client.beginAudioTurn(capture.mimeType, prefsRef.current.audioLanguage),
            AUDIO_START_TIMEOUT_MS,
            'O servidor não confirmou o turno de áudio a tempo.'
          );
        } catch (err) {
          client.cancelAudioTurn();
          throw err;
        }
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
        await withSetupTimeout(
          capture.start(),
          AUDIO_START_TIMEOUT_MS,
          'O áudio do microfone não iniciou a tempo.'
        );
        if (gen !== generationRef.current) {
          client.cancelAudioTurn();
          return;
        }
        vadRef.current = { speechDetected: false, lastSpeechAt: Date.now(), startedAt: Date.now() };
        setPartialTranscript('');
        setError(null);
        setPhase('listening');
        appendLog(`Escuta ativa (${capture.mimeType}).`);
      } catch (err) {
        client.cancelAudioTurn();
        if (gen !== generationRef.current) return;
        if (err instanceof LiveSetupTimeoutError) {
          // Solta microfone/AudioContext que ficaram pela metade e mostra o motivo.
          releaseMic();
          appendLog(`Tempo esgotado: ${err.message}`);
          setError(err.message);
          setPhase('error');
          return;
        }
        if (
          isDeviceError(err) &&
          transportRef.current !== 'webspeech' &&
          startWebSpeechListening(gen)
        ) {
          transportRef.current = 'webspeech';
          appendLog('Captura PCM indisponível; usando Web Speech.');
          return;
        }
        const message = describeMicError(err);
        appendLog(`Microfone: ${message}`);
        setError(message);
        setPhase('error');
      } finally {
        startingRef.current = false;
      }
    },
    [acquireMic, appendLog, releaseMic, setPhase, startWebSpeechListening]
  );

  const playReply = useCallback(
    async (text: string, gen: number): Promise<void> => {
      const prefs = prefsRef.current;
      if (!text.trim() || !prefs.speakReplies || modeRef.current === 'discreet') return;
      setPhase('speaking');
      appendLog('Reproduzindo a resposta em voz.');
      const monitor = new BargeInMonitor({
        onBargeIn: () => {
          stopSpeaking();
          void clientRef.current?.bargeIn().catch(() => undefined);
        },
      });
      bargeMonitorRef.current = monitor;
      try {
        await monitor.start();
        const language = prefsRef.current.audioLanguage;
        await speakText(
          text,
          language === 'en' ? 'en-US' : language === 'es' ? 'es-ES' : 'pt-BR'
        );
      } finally {
        monitor.stop();
        if (bargeMonitorRef.current === monitor) bargeMonitorRef.current = null;
      }
      if (gen !== generationRef.current) return;
    },
    [appendLog, setPhase]
  );

  /** Envia o texto do turno ao assistente, mostra a resposta e fala. */
  const runReplyFlow = useCallback(
    async (transcript: string, gen: number): Promise<void> => {
      const turnStartedAt = Date.now();
      appendLog(`Transcrição: "${transcript.slice(0, 160)}"`);
      appendTurn('user', transcript);
      // Turno de texto do Modo Live usa o endpoint de chat do Axum (sincrono),
      // em vez da rota adiada /voice/converse, para a resposta da IA funcionar.
      appendLog('Consultando o assistente pelo chat do Axum...');
      if (!liveChatSessionIdRef.current) {
        liveChatSessionIdRef.current = `live_${Date.now().toString(36)}`;
      }
      const chatResponse = await apiJson<Record<string, unknown>>('/chat', {
        method: 'POST',
        body: JSON.stringify({
          prompt: transcript,
          session_id: liveChatSessionIdRef.current,
        }),
      });
      const navTab = resolveLiveNavigation(transcript);
      const agentMeta = (chatResponse.agent_meta ?? {}) as Record<string, unknown>;
      const reply: LiveReply = {
        reply: String(chatResponse.final_summary ?? chatResponse.reply ?? '').trim(),
        action: navTab ? { type: 'navigate', tab: navTab } : null,
        orchestration: {
          mode: 'single',
          agents:
            agentMeta && Object.keys(agentMeta).length
              ? [
                  {
                    role: String(agentMeta.role ?? ''),
                    name: String(agentMeta.proper_name ?? agentMeta.name ?? ''),
                    handle: String(agentMeta.handle ?? ''),
                  },
                ]
              : [],
          agent_outputs: [],
        },
      };
      if (gen !== generationRef.current) return;
      const replyText = String(reply.reply || '').trim();
      appendLog(`Resposta recebida (${replyText.length} caracteres).`);
      appendTurn('assistant', replyText || '(sem resposta)', reply.card);
      await playReply(replyText, gen);
      applyReplyExtras(reply);
      if (prefsRef.current.showTelemetry) {
        appendLog(`Turno completo em ${((Date.now() - turnStartedAt) / 1000).toFixed(1)} s.`);
      }
    },
    [appendLog, appendTurn, applyReplyExtras, playReply]
  );

  /** Turno vindo do Web Speech: processa o texto final e reabre a escuta. */
  const handleWebSpeechTurn = useCallback(
    async (transcript: string, gen: number): Promise<void> => {
      if (busyRef.current) return;
      busyRef.current = true;
      setPhase('processing');
      try {
        await runReplyFlow(transcript, gen);
      } catch (err) {
        if (gen !== generationRef.current) return;
        const message = errorMessage(err);
        appendLog(`Turno falhou: ${message}`);
        setError(message);
        setPhase('error');
        return;
      } finally {
        busyRef.current = false;
      }
      if (gen === generationRef.current && !mutedRef.current) {
        if (!loadAssistantLivePrefs().continuousListening) setPhase('idle');
        else if (transportRef.current === 'webspeech') startWebSpeechRef.current(gen);
        else await startListening(gen);
      }
    },
    [appendLog, runReplyFlow, setPhase, startListening]
  );
  webSpeechTurnRef.current = handleWebSpeechTurn;

  const finishTurn = useCallback(async (): Promise<void> => {
    if (phaseRef.current !== 'listening' || busyRef.current) return;
    // No Web Speech o texto final é processado pelo onend do reconhecedor.
    if (transportRef.current === 'webspeech' || webSpeechRef.current) {
      webSpeechRef.current?.stop();
      return;
    }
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
      await runReplyFlow(transcript, gen);
      if (gen !== generationRef.current) return;
      if (loadAssistantLivePrefs().continuousListening) await startListening(gen);
      else setPhase('idle');
    } catch (err) {
      if (err instanceof LiveSessionError && err.code === 'barge_in') {
        if (gen === generationRef.current) await startListening(gen);
        return;
      }
      if (gen !== generationRef.current) return;
      const message = errorMessage(err);
      appendLog(`Turno falhou: ${message}`);
      setError(message);
      setPhase('error');
    } finally {
      busyRef.current = false;
    }
  }, [appendLog, runReplyFlow, setPhase, startListening]);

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
      const resumeId = readStoredLiveSessionId();
      if (resumeId) {
        appendLog(`Retomando sessão ${resumeId}.`);
        await client.resume(resumeId, modeRef.current);
      } else {
        await client.start(modeRef.current);
      }
      if (gen !== generationRef.current) return;
      setSessionId(client.sessionId);
      storeLiveSessionId(client.sessionId);
      setStartedAt((prev) => prev ?? Date.now());
      mutedRef.current = false;
      setMutedState(false);
      appendLog(`Sessão Live aberta${client.sessionId ? ` (${client.sessionId})` : ''}.`);
      // Declara o caminho do áudio: turno no WS, STT/TTS pelos endpoints HTTP.
      void client
        .requestAudioFallback()
        .then((info) => {
          appendLog(
            `Áudio: transcrição ${info.transcribe_endpoint ?? '/voice/transcribe'} · fala ${info.tts_endpoint ?? '/voice/tts'}.`
          );
        })
        .catch(() => undefined);
      if (prefsRef.current.greeting.trim() && turns.length === 0) {
        appendTurn('assistant', prefsRef.current.greeting);
        await playReply(prefsRef.current.greeting, gen);
        if (gen !== generationRef.current) return;
      }
      await startListening(gen);
    } catch (err) {
      if (gen !== generationRef.current) return;
      // Mesmo sem o WS ainda dá para conversar: Web Speech no microfone e o
      // turno repetido por HTTP (/voice/converse) no runReplyFlow.
      if (getSpeechRecognitionCtor()) {
        appendLog(`Sessão Live indisponível (${errorMessage(err)}); seguindo com Web Speech + HTTP.`);
        transportRef.current = 'webspeech';
        setError(null);
        await startListening(gen);
        return;
      }
      setError(errorMessage(err));
      setPhase('error');
    }
  }, [appendLog, appendTurn, ensureClient, playReply, setPhase, startListening, turns.length]);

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
    storeLiveSessionId(null);
    appendLog('Sessão Live encerrada.');
  }, [appendLog, releaseMic, setPhase]);

  const toggleMute = useCallback(async (): Promise<void> => {
    const client = clientRef.current;
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMutedState(next);
    appendLog(next ? 'Microfone silenciado.' : 'Microfone reativado.');
    if (next) {
      stopSpeaking();
      stopWebSpeech();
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
  }, [appendLog, setPhase, startListening, stopWebSpeech]);

  const bargeIn = useCallback(async (): Promise<void> => {
    stopSpeaking();
    appendLog('Interrupção pedida pelo usuário.');
    try {
      await clientRef.current?.bargeIn();
    } catch {
      // barge-in é best-effort
    }
  }, [appendLog]);

  const cycleMode = useCallback(async (): Promise<void> => {
    const order: LiveMode[] = ['live', 'discreet', 'focus'];
    const next = order[(order.indexOf(modeRef.current) + 1) % order.length];
    modeRef.current = next;
    setModeState(next);
    appendLog(`Modo alterado para ${next}.`);
    if (next === 'discreet') stopSpeaking();
    try {
      await clientRef.current?.setMode(next);
    } catch {
      // sessão ainda não aberta: o modo vai junto no próximo start
    }
  }, [appendLog]);

  const sendText = useCallback(
    async (text: string): Promise<void> => {
      const clean = text.trim();
      if (!clean) return;
      // Turno em andamento: espera terminar em vez de descartar o comando.
      if (busyRef.current) {
        appendLog('Aguardando o turno atual terminar para enviar o comando…');
        const deadline = Date.now() + 180_000;
        while (busyRef.current && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        if (busyRef.current) {
          appendLog('Turno anterior não terminou; comando não enviado.');
          return;
        }
      }
      // Sem rede o comando não chega ao backend: entra na fila e sai do fluxo.
      if (!navigator.onLine) {
        appendTurn('user', clean);
        setQueueSize(enqueueOfflineCommand(clean).length);
        appendLog('Sem conexão: comando salvo na fila offline.');
        setPhase('idle');
        return;
      }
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
        stopWebSpeech();
        setPhase('processing');
        await runReplyFlow(clean, gen);
      } catch (err) {
        if (gen !== generationRef.current) return;
        if (err instanceof LiveSessionError && err.code === 'unavailable') {
          setQueueSize(enqueueOfflineCommand(clean).length);
          appendLog('WS indisponível: comando salvo na fila offline.');
          setPhase('idle');
          return;
        }
        setError(errorMessage(err));
        setPhase('error');
        return;
      } finally {
        busyRef.current = false;
      }
      if (gen !== generationRef.current || mutedRef.current) return;
      if (loadAssistantLivePrefs().continuousListening) await startListening(gen);
      else setPhase('idle');
    },
    [appendLog, appendTurn, ensureClient, runReplyFlow, setPhase, startListening, stopWebSpeech]
  );

  /** Envia uma imagem (câmera/tela) ao assistente pelo pipeline multimodal HTTP. */
  const sendImage = useCallback(
    async (frame: CapturedFrame, prompt: string): Promise<void> => {
      if (busyRef.current) return;
      const gen = generationRef.current;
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
          clientRef.current?.cancelAudioTurn();
        }
        stopTracks(streamRef.current);
        streamRef.current = null;
        stopWebSpeech();
        setPhase('processing');
        appendTurn('user', `📷 ${prompt}`);
        const reply = await apiJson<LiveReply>('/voice/converse', {
          method: 'POST',
          body: JSON.stringify({
            transcript: prompt,
            attachment_name: frame.name,
            attachment_kind: frame.kind,
            attachment_mime_type: frame.mimeType,
            attachment_base64: frame.base64,
          }),
        });
        if (gen !== generationRef.current) return;
        const replyText = String(reply.reply || '').trim();
        appendTurn('assistant', replyText || '(sem resposta)', reply.card);
        await playReply(replyText, gen);
        applyReplyExtras(reply);
      } catch (err) {
        if (gen !== generationRef.current) return;
        const message = errorMessage(err);
        appendLog(`Imagem falhou: ${message}`);
        setError(message);
        setPhase('error');
        return;
      } finally {
        busyRef.current = false;
      }
      if (gen !== generationRef.current || mutedRef.current) return;
      if (loadAssistantLivePrefs().continuousListening) await startListening(gen);
      else setPhase('idle');
    },
    [appendLog, appendTurn, applyReplyExtras, playReply, setPhase, startListening, stopWebSpeech]
  );

  /** Reenvia os comandos da fila offline quando a conexão volta. */
  const flushOfflineQueue = useCallback(async (): Promise<void> => {
    const pending = readOfflineQueue();
    if (!pending.length || busyRef.current || !navigator.onLine) return;
    const client = clientRef.current;
    if (!client) return;
    busyRef.current = true;
    setPhase('processing');
    appendLog(`Sincronizando ${pending.length} comando(s) offline…`);
    try {
      for (const item of pending) {
        appendTurn('user', item.text);
        try {
          const reply = await client.sendText(item.text);
          appendTurn('assistant', String(reply.reply || '').trim() || '(sem resposta)', reply.card);
          applyReplyExtras(reply);
          removeOfflineCommand(item.id);
        } catch {
          // Mantém o item e o restante da fila para a próxima reconexão.
          break;
        }
      }
    } finally {
      busyRef.current = false;
      setQueueSize(readOfflineQueue().length);
    }
    if (!mutedRef.current) await startListening(generationRef.current);
  }, [appendLog, appendTurn, applyReplyExtras, setPhase, startListening]);

  const flushRef = useRef(flushOfflineQueue);
  flushRef.current = flushOfflineQueue;
  useEffect(() => {
    const onOnline = () => {
      void flushRef.current();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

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
      webSpeechRef.current?.stop();
      webSpeechRef.current = null;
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
    logs,
    queueSize,
    start,
    stop,
    toggleMute,
    finishTurn: () => void finishTurn(),
    bargeIn,
    cycleMode,
    sendText,
    sendImage,
  };
}
