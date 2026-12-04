/**
 * Transporte WebSocket do Modo Live.
 *
 * O canal WS carrega sessão, turnos de texto, barge-in, mute e o streaming de
 * áudio do microfone (`live.audio.*`). O áudio é bufferizado por turno e
 * transcrito pelo mesmo pipeline de provedores do `/voice/transcribe`; TTS
 * continua no endpoint HTTP. O mesmo pipeline do assistente é reutilizado via
 * callback injetado, então não existe uma segunda implementação de
 * intenção/execução.
 */
import crypto from 'node:crypto';
import type { Request } from 'express';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { getEnvProviderCredential } from '../providers/providerEngine.ts';
import { resolveExternalCredentialForRequest } from '../state/providerVaultHelpers.ts';
import { nowIso } from '../state/serverState.ts';
import {
  isSupportedAudioMimeType,
  normalizeAudioMimeType,
  transcribeAudio,
  type AudioTranscriptionResult,
} from '../voice/audioTranscription.ts';
import {
  closeLiveSession,
  getLiveSession,
  interruptLiveSession,
  openLiveSession,
  setLiveMode,
  setLiveMuted,
} from './liveSessionManager.ts';
import type { LiveSessionState } from './types.ts';
import { resolveVoiceNavigationAction } from '../voice/navigationIntent.ts';

const OPEN = 1;
const BARGE_IN_BUDGET_MS = 150;
const MAX_AUDIO_TURN_BYTES = 8 * 1024 * 1024;
const MAX_AUDIO_TURN_MS = 2 * 60 * 1000;

export interface LiveSocketLike {
  readyState: number;
  send: (data: string) => void;
}

export interface LiveTransportContext {
  userId: string;
  /** Usuário dono do cofre de credenciais (normalmente o username). */
  ownerUserId?: string;
  cookie?: string;
  store?: LocalSqliteBrainStore;
  /** Executa um turno no pipeline existente do assistente. */
  fetchAssistant?: (input: {
    prompt: string;
    sessionId: string;
    cookie?: string;
    signal?: AbortSignal;
  }) => Promise<Record<string, unknown>>;
  /** Injetável em testes; por padrão usa o pipeline real de transcrição. */
  transcribeAudio?: (input: {
    audioBase64: string;
    mimeType: string;
    language: string;
  }) => Promise<AudioTranscriptionResult | null>;
}

interface LiveAudioTurn {
  id: string;
  mimeType: string;
  language: string;
  chunks: Buffer[];
  bytes: number;
  startedAt: number;
}

const inflight = new Map<string, AbortController>();
const audioTurns = new Map<string, LiveAudioTurn>();

function clearAudioTurn(sessionId: string): void {
  audioTurns.delete(sessionId);
}

function evictStaleAudioTurns(): void {
  const now = Date.now();
  for (const [sessionId, turn] of audioTurns) {
    if (now - turn.startedAt > MAX_AUDIO_TURN_MS) audioTurns.delete(sessionId);
  }
}

function resolveAudioLanguage(value: unknown): string {
  return String(value || 'pt').slice(0, 5);
}

function resolveLiveCredential(
  ctx: LiveTransportContext,
  provider: 'groq' | 'openai'
): { apiKey?: string | null } | null {
  if (!ctx.store) return getEnvProviderCredential(provider);
  const ownerUserId = ctx.ownerUserId || ctx.userId;
  const requestLike = {
    headers: { cookie: ctx.cookie || '' },
    secure: false,
    jarvisUser: { username: ownerUserId },
  } as unknown as Request;
  return resolveExternalCredentialForRequest(requestLike, ctx.store, ownerUserId, undefined, provider);
}

async function defaultTranscribeAudio(
  ctx: LiveTransportContext,
  input: { audioBase64: string; mimeType: string; language: string }
): Promise<AudioTranscriptionResult | null> {
  return transcribeAudio({
    audioBase64: input.audioBase64,
    mimeType: input.mimeType,
    language: input.language,
    resolveCredential: (provider) => resolveLiveCredential(ctx, provider),
  });
}

function resolveMode(value: unknown): LiveSessionState['mode'] {
  return value === 'discreet' || value === 'focus' ? value : 'live';
}

function send(ws: LiveSocketLike, type: string, payload: unknown = {}): void {
  if (ws.readyState !== OPEN) return;
  try {
    ws.send(JSON.stringify({ type, payload, at: nowIso() }));
  } catch {
    // socket pode ter fechado entre o check e o send
  }
}

function ownedSession(sessionId: string | undefined, userId: string): LiveSessionState | null {
  if (!sessionId) return null;
  const session = getLiveSession(sessionId);
  if (!session || session.userId !== userId) return null;
  return session;
}

function abort(sessionId: string): void {
  const controller = inflight.get(sessionId);
  if (!controller) return;
  try {
    controller.abort();
  } catch {
    // ignore
  }
  inflight.delete(sessionId);
}

export function resetLiveTransport(): void {
  for (const controller of inflight.values()) {
    try {
      controller.abort();
    } catch {
      // ignore
    }
  }
  inflight.clear();
  audioTurns.clear();
}

/**
 * Trata uma mensagem `live.*`. Nunca lança: erros viram `live.error`.
 */
export async function handleLiveMessage(
  ws: LiveSocketLike,
  message: { type?: string; payload?: Record<string, unknown> },
  ctx: LiveTransportContext
): Promise<void> {
  const type = String(message?.type || '');
  const payload = message?.payload || {};
  if (!type.startsWith('live.')) return;

  try {
    if (type === 'live.ping') {
      send(ws, 'live.pong', { at: nowIso() });
      return;
    }

    if (type === 'live.start') {
      const opened = openLiveSession({
        userId: ctx.userId,
        mode: resolveMode(payload.mode),
        transport: 'websocket',
        resumeSessionId: typeof payload.session_id === 'string' ? payload.session_id : undefined,
      });
      send(ws, 'live.started', opened);
      return;
    }

    const sessionId = typeof payload.session_id === 'string' ? payload.session_id : '';
    const session = ownedSession(sessionId, ctx.userId);
    if (!session) {
      send(ws, 'live.error', { error: 'session_not_found', session_id: sessionId || null });
      return;
    }

    const requestedTurnId = typeof payload.turn_id === 'string' ? payload.turn_id.trim() : '';
    const activeTurn = audioTurns.get(session.id);

    if (type === 'live.audio.begin') {
      evictStaleAudioTurns();
      const mimeType = normalizeAudioMimeType(payload.mime_type);
      if (!isSupportedAudioMimeType(mimeType)) {
        send(ws, 'live.error', {
          error: 'unsupported_audio_mime',
          session_id: session.id,
          mime_type: mimeType,
        });
        return;
      }
      const turn: LiveAudioTurn = {
        id: requestedTurnId || `turn_${crypto.randomUUID()}`,
        mimeType,
        language: resolveAudioLanguage(payload.language),
        chunks: [],
        bytes: 0,
        startedAt: Date.now(),
      };
      audioTurns.set(session.id, turn);
      send(ws, 'live.audio.started', {
        session_id: session.id,
        turn_id: turn.id,
        mime_type: turn.mimeType,
        max_bytes: MAX_AUDIO_TURN_BYTES,
        max_duration_ms: MAX_AUDIO_TURN_MS,
      });
      return;
    }

    if (type === 'live.audio.chunk') {
      if (!activeTurn) {
        send(ws, 'live.error', { error: 'audio_turn_not_started', session_id: session.id });
        return;
      }
      if (requestedTurnId && requestedTurnId !== activeTurn.id) {
        send(ws, 'live.error', {
          error: 'audio_turn_mismatch',
          session_id: session.id,
          turn_id: requestedTurnId,
        });
        return;
      }
      const rawChunk = String(payload.audio_base64 || payload.chunk || '').trim();
      const chunk = rawChunk ? Buffer.from(rawChunk, 'base64') : Buffer.alloc(0);
      if (!chunk.length) {
        send(ws, 'live.error', { error: 'audio_chunk_invalid', session_id: session.id });
        return;
      }
      if (activeTurn.bytes + chunk.length > MAX_AUDIO_TURN_BYTES) {
        clearAudioTurn(session.id);
        send(ws, 'live.error', {
          error: 'audio_too_large',
          session_id: session.id,
          max_bytes: MAX_AUDIO_TURN_BYTES,
        });
        return;
      }
      activeTurn.chunks.push(chunk);
      activeTurn.bytes += chunk.length;
      return;
    }

    if (type === 'live.audio.end') {
      if (!activeTurn) {
        send(ws, 'live.error', { error: 'audio_turn_not_started', session_id: session.id });
        return;
      }
      if (requestedTurnId && requestedTurnId !== activeTurn.id) {
        send(ws, 'live.error', {
          error: 'audio_turn_mismatch',
          session_id: session.id,
          turn_id: requestedTurnId,
        });
        return;
      }
      clearAudioTurn(session.id);
      if (activeTurn.bytes === 0) {
        send(ws, 'live.error', { error: 'empty_audio', session_id: session.id });
        return;
      }

      send(ws, 'live.audio.processing', {
        session_id: session.id,
        turn_id: activeTurn.id,
        bytes: activeTurn.bytes,
      });

      const audioBase64 = Buffer.concat(activeTurn.chunks).toString('base64');
      const transcribe =
        ctx.transcribeAudio ||
        ((input) => defaultTranscribeAudio(ctx, input));

      try {
        const result = await transcribe({
          audioBase64,
          mimeType: activeTurn.mimeType,
          language: activeTurn.language,
        });
        const bargeInAt = session.lastBargeInAt ? Date.parse(session.lastBargeInAt) : 0;
        if (session.status === 'closed' || bargeInAt > activeTurn.startedAt) {
          // Barge-in/stop durante a transcrição: descarta o resultado tardio.
          return;
        }
        if (!result?.transcript) {
          send(ws, 'live.error', {
            error: 'transcription_unavailable',
            session_id: session.id,
            turn_id: activeTurn.id,
          });
          return;
        }
        send(ws, 'live.audio.transcript', {
          session_id: session.id,
          turn_id: activeTurn.id,
          transcript: result.transcript,
          provider: result.provider,
          model: result.model || null,
          bytes: activeTurn.bytes,
          duration_ms: Date.now() - activeTurn.startedAt,
        });
      } catch (err) {
        send(ws, 'live.error', {
          error: 'transcription_failed',
          session_id: session.id,
          turn_id: activeTurn.id,
          detail: err instanceof Error ? err.message.slice(0, 200) : 'erro desconhecido',
        });
      }
      return;
    }

    if (type === 'live.audio.cancel') {
      clearAudioTurn(session.id);
      send(ws, 'live.audio.cancelled', { session_id: session.id, turn_id: requestedTurnId || null });
      return;
    }

    if (type === 'live.text') {
      const prompt = String(payload.prompt || '').trim();
      if (!prompt) {
        send(ws, 'live.error', { error: 'prompt_required', session_id: session.id });
        return;
      }
      if (!ctx.fetchAssistant) {
        send(ws, 'live.error', { error: 'assistant_unavailable', session_id: session.id });
        return;
      }

      abort(session.id);
      const controller = new AbortController();
      inflight.set(session.id, controller);
      send(ws, 'live.thinking', { session_id: session.id, prompt: prompt.slice(0, 500) });

      try {
        const result = await ctx.fetchAssistant({
          prompt,
          sessionId: session.id,
          cookie: ctx.cookie,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const navAction = resolveVoiceNavigationAction(prompt);
        send(ws, 'live.reply', {
          session_id: session.id,
          reply: String(result.reply || ''),
          control: result.control,
          disambiguation: result.disambiguation,
          pendingApproval: result.pendingApproval,
          // Mantém paridade com /voice/converse: intenções de navegação faladas
          // continuam acionando a troca de aba no cliente.
          action: navAction ? { type: 'navigate', tab: navAction.tab } : null,
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        send(ws, 'live.error', {
          error: 'assistant_failed',
          session_id: session.id,
          detail: err instanceof Error ? err.message.slice(0, 200) : 'erro desconhecido',
        });
      } finally {
        if (inflight.get(session.id) === controller) inflight.delete(session.id);
      }
      return;
    }

    if (type === 'live.barge_in') {
      abort(session.id);
      clearAudioTurn(session.id);
      const updated = interruptLiveSession(session.id);
      send(ws, 'live.interrupted', {
        session_id: session.id,
        budget_ms: BARGE_IN_BUDGET_MS,
        session: updated,
      });
      return;
    }

    if (type === 'live.mute') {
      send(ws, 'live.muted', {
        session_id: session.id,
        session: setLiveMuted(session.id, payload.muted !== false),
      });
      return;
    }

    if (type === 'live.mode') {
      const mode = resolveMode(payload.mode);
      send(ws, 'live.mode_changed', {
        session_id: session.id,
        session: setLiveMode(session.id, mode),
      });
      return;
    }

    if (type === 'live.stop') {
      abort(session.id);
      clearAudioTurn(session.id);
      send(ws, 'live.stopped', { session_id: session.id, session: closeLiveSession(session.id) });
      return;
    }

    if (type === 'live.audio') {
      // Áudio bruto ainda passa pelos endpoints HTTP de transcrição/TTS; o WS
      // informa o fallback em vez de fingir full-duplex.
      send(ws, 'live.fallback', {
        session_id: session.id,
        reason: 'audio_uses_http_transport',
        transcribe_endpoint: '/api/v1/voice/transcribe',
        tts_endpoint: '/api/v1/voice/tts',
      });
      return;
    }

    send(ws, 'live.error', { error: 'unknown_live_message', type, session_id: session.id });
  } catch (err) {
    send(ws, 'live.error', {
      error: 'live_handler_failed',
      detail: err instanceof Error ? err.message.slice(0, 200) : 'erro desconhecido',
    });
  }
}
