/**
 * Sessões do Modo Live no control plane do backend.
 *
 * Mesmo contrato do app antigo (`/control-plane/live/*`): listar, encerrar,
 * interromper, silenciar e trocar o modo de uma sessão aberta.
 */
import { apiJson } from './api';

export type LiveSessionMode = 'live' | 'discreet' | 'focus';

export interface LiveSessionSummary {
  id: string;
  userId: string;
  status: 'opening' | 'active' | 'muted' | 'closing' | 'closed';
  transport: 'webrtc' | 'websocket' | 'fallback';
  mode: LiveSessionMode;
  createdAt: string;
  updatedAt: string;
  lastBargeInAt?: string;
  fallbackToText?: boolean;
  toolCalls?: number;
}

const sessionPath = (id: string): string =>
  `/control-plane/live/session/${encodeURIComponent(id)}`;

export const fetchLiveSessions = (): Promise<{ sessions: LiveSessionSummary[] }> =>
  apiJson<{ sessions: LiveSessionSummary[] }>('/control-plane/live/sessions');

export const closeLiveSession = (id: string): Promise<{ session: LiveSessionSummary }> =>
  apiJson<{ session: LiveSessionSummary }>(sessionPath(id), { method: 'DELETE' });

export const interruptLiveSession = (
  id: string
): Promise<{ session: LiveSessionSummary; budget_ms: number }> =>
  apiJson<{ session: LiveSessionSummary; budget_ms: number }>(`${sessionPath(id)}/interrupt`, {
    method: 'POST',
    body: JSON.stringify({}),
  });

export const setLiveSessionMuted = (
  id: string,
  muted: boolean
): Promise<{ session: LiveSessionSummary }> =>
  apiJson<{ session: LiveSessionSummary }>(`${sessionPath(id)}/mute`, {
    method: 'POST',
    body: JSON.stringify({ muted }),
  });

export const setLiveSessionMode = (
  id: string,
  mode: LiveSessionMode
): Promise<{ session: LiveSessionSummary }> =>
  apiJson<{ session: LiveSessionSummary }>(`${sessionPath(id)}/mode`, {
    method: 'POST',
    body: JSON.stringify({ mode }),
  });
