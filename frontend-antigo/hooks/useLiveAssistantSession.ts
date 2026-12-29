import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LiveSessionClient,
  type LiveAudioTranscript,
  type LiveClientStatus,
  type LiveFallbackInfo,
  type LiveMode,
  type LiveReply,
  type LiveServerMessage,
  type LiveSessionClientOptions,
} from '../services/assistant/voice/liveSessionClient';

export interface UseLiveAssistantSessionOptions {
  url?: string;
  createSocket?: LiveSessionClientOptions['createSocket'];
  /** Recebe todos os eventos do servidor (inclui `live.audio.partial`). */
  onServerEvent?: (message: LiveServerMessage) => void;
}

export interface UseLiveAssistantSessionReturn {
  status: LiveClientStatus;
  connected: boolean;
  sessionId: string | null;
  mode: LiveMode;
  muted: boolean;
  start: (mode?: LiveMode) => Promise<void>;
  stop: () => Promise<void>;
  sendText: (prompt: string) => Promise<LiveReply>;
  bargeIn: () => Promise<void>;
  setMuted: (muted: boolean) => Promise<void>;
  setMode: (mode: LiveMode) => Promise<void>;
  requestAudioFallback: () => Promise<LiveFallbackInfo>;
  beginAudioTurn: (mimeType?: string) => Promise<{ turnId: string }>;
  pushAudioChunk: (chunkBase64: string) => void;
  endAudioTurn: () => Promise<LiveAudioTranscript>;
  cancelAudioTurn: () => void;
  dispose: () => void;
}

/**
 * Mantém a sessão Live por WebSocket sincronizada com o React.
 *
 * O cliente vive em um ref para sobreviver a re-renders e é descartado no
 * unmount. Quem controla o ciclo de vida é a tela (abrir/fechar o HUD).
 */
export function useLiveAssistantSession(
  options: UseLiveAssistantSessionOptions = {}
): UseLiveAssistantSessionReturn {
  const [status, setStatus] = useState<LiveClientStatus>('idle');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [mode, setModeState] = useState<LiveMode>('live');
  const [muted, setMutedState] = useState(false);

  const clientRef = useRef<LiveSessionClient | null>(null);
  const onServerEventRef = useRef(options.onServerEvent);
  onServerEventRef.current = options.onServerEvent;
  if (clientRef.current === null) {
    clientRef.current = new LiveSessionClient({
      url: options.url,
      createSocket: options.createSocket,
      onStatus: setStatus,
      onServerEvent: (message) => onServerEventRef.current?.(message),
    });
  }

  useEffect(() => {
    return () => {
      clientRef.current?.dispose();
    };
  }, []);

  const start = useCallback(async (nextMode: LiveMode = 'live') => {
    const client = clientRef.current;
    if (!client) return;
    const result = await client.start(nextMode);
    setSessionId(result.session.id);
    setModeState(client.mode);
    setMutedState(client.muted);
  }, []);

  const stop = useCallback(async () => {
    const client = clientRef.current;
    if (!client) return;
    await client.stop();
    setSessionId(null);
    setModeState('live');
    setMutedState(false);
  }, []);

  const sendText = useCallback(async (prompt: string) => {
    const client = clientRef.current;
    if (!client) throw new Error('cliente Live indisponível');
    const reply = await client.sendText(prompt);
    setSessionId(client.sessionId);
    return reply;
  }, []);

  const bargeIn = useCallback(async () => {
    await clientRef.current?.bargeIn();
  }, []);

  const setMuted = useCallback(async (nextMuted: boolean) => {
    const client = clientRef.current;
    if (!client) return;
    await client.setMuted(nextMuted);
    setMutedState(client.muted);
  }, []);

  const setMode = useCallback(async (nextMode: LiveMode) => {
    const client = clientRef.current;
    if (!client) return;
    await client.setMode(nextMode);
    setModeState(client.mode);
  }, []);

  const requestAudioFallback = useCallback(async () => {
    const client = clientRef.current;
    if (!client) throw new Error('cliente Live indisponível');
    return client.requestAudioFallback();
  }, []);

  const beginAudioTurn = useCallback(async (mimeType?: string) => {
    const client = clientRef.current;
    if (!client) throw new Error('cliente Live indisponível');
    return client.beginAudioTurn(mimeType);
  }, []);

  const pushAudioChunk = useCallback((chunkBase64: string) => {
    clientRef.current?.pushAudioChunk(chunkBase64);
  }, []);

  const endAudioTurn = useCallback(async () => {
    const client = clientRef.current;
    if (!client) throw new Error('cliente Live indisponível');
    return client.endAudioTurn();
  }, []);

  const cancelAudioTurn = useCallback(() => {
    clientRef.current?.cancelAudioTurn();
  }, []);

  const dispose = useCallback(() => {
    clientRef.current?.dispose();
    setSessionId(null);
    setModeState('live');
    setMutedState(false);
  }, []);

  return {
    status,
    connected: status === 'connected',
    sessionId,
    mode,
    muted,
    start,
    stop,
    sendText,
    bargeIn,
    setMuted,
    setMode,
    requestAudioFallback,
    beginAudioTurn,
    pushAudioChunk,
    endAudioTurn,
    cancelAudioTurn,
    dispose,
  };
}
