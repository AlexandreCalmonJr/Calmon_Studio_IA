/**
 * Transporte WebSocket do Modo Live.
 *
 * O HTTP continua sendo o caminho de áudio (transcrição/TTS), mas o canal WS é
 * o transporte em tempo real de sessão, turnos de texto, barge-in e mute. O
 * mesmo pipeline do assistente é reutilizado via callback injetado, então não
 * existe uma segunda implementação de intenção/execução.
 */
import { nowIso } from '../state/serverState.ts';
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

export interface LiveSocketLike {
  readyState: number;
  send: (data: string) => void;
}

export interface LiveTransportContext {
  userId: string;
  cookie?: string;
  /** Executa um turno no pipeline existente do assistente. */
  fetchAssistant?: (input: {
    prompt: string;
    sessionId: string;
    cookie?: string;
    signal?: AbortSignal;
  }) => Promise<Record<string, unknown>>;
}

const inflight = new Map<string, AbortController>();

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
