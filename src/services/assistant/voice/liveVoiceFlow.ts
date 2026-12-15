/**
 * Fluxo de início da voz Live do HUD (F3).
 *
 * Decide entre Live e Web Speech sem tocar em DOM: o HUD injeta a checagem de
 * capacidade, o cliente WebSocket e a fábrica de captura. Qualquer falha
 * devolve `failed`, e o HUD segue para o caminho atual (Web Speech + SSE).
 */
export interface LiveVoiceClientLike {
  readonly connected: boolean;
  /** Abre a sessão no modo padrão (`live`). */
  start: () => Promise<unknown>;
}

export interface LiveVoiceCaptureLike {
  start: () => Promise<boolean>;
  stop: () => void;
  cancel: () => void;
}

export interface LiveVoiceCaptureHandlers {
  onTranscript: (transcript: string) => void;
  /** Áudio do turno quando o WS não devolveu transcrição (fallback HTTP). */
  onFallback: (blob: Blob, mimeType: string) => void;
  onError: (message: string) => void;
  onListeningChange: (listening: boolean) => void;
}

export interface LiveVoiceFlowDeps<C extends LiveVoiceClientLike> {
  capabilityCheck: () => { available: boolean };
  getClient: () => C;
  createCapture: (client: C, handlers: LiveVoiceCaptureHandlers) => LiveVoiceCaptureLike;
}

export type LiveVoiceFlowStatus = 'started' | 'unavailable' | 'failed';

export interface LiveVoiceFlowResult {
  status: LiveVoiceFlowStatus;
  capture?: LiveVoiceCaptureLike;
}

export async function startLiveVoiceFlow<C extends LiveVoiceClientLike>(
  deps: LiveVoiceFlowDeps<C>,
  handlers: LiveVoiceCaptureHandlers
): Promise<LiveVoiceFlowResult> {
  const capability = deps.capabilityCheck();
  if (!capability.available) return { status: 'unavailable' };

  try {
    const client = deps.getClient();
    if (!client.connected) await client.start();
    const capture = deps.createCapture(client, handlers);
    const started = await capture.start();
    if (!started) {
      console.warn(
        JSON.stringify({ event: 'assistant.live_fallback', reason: 'capture_not_started' })
      );
      // `start()` já desmonta o que criou quando falha.
      return { status: 'failed' };
    }
    return { status: 'started', capture };
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: 'assistant.live_fallback',
        reason: 'live_start_failed',
        message: (error instanceof Error ? error.message : String(error)).slice(0, 180),
      })
    );
    return { status: 'failed' };
  }
}
