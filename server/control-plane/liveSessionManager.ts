/**
 * Sessão de voz do Modo Live.
 *
 * O backend mantém o ciclo de vida, o token efêmero de curta duração e o
 * contrato de barge-in/fallback. O transporte de áudio real (WebRTC/WS) é
 * negociado pelo cliente; aqui nunca trafega áudio bruto nem chave de provedor.
 */
import crypto from 'node:crypto';
import { nowIso } from '../state/serverState.ts';
import { controlPlaneState } from './state.ts';
import type { LiveSessionState } from './types.ts';

const SESSION_TTL_MS = 60_000;

/** Sessão ociosa além disso é órfã (aba fechada/crash sem `live.stop`). */
const IDLE_TTL_MS = (() => {
  const raw = Number(process.env.CALMON_LIVE_SESSION_TTL_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 30 * 60_000;
})();

function pruneStaleSessions(): void {
  const now = Date.now();
  for (const session of controlPlaneState.liveSessions.values()) {
    if (session.status === 'closed') continue;
    const updated = Date.parse(session.updatedAt || session.createdAt || '');
    if (Number.isFinite(updated) && now - updated > IDLE_TTL_MS) {
      session.status = 'closed';
      session.updatedAt = nowIso();
    }
  }
}

export function openLiveSession(input: {
  userId: string;
  mode?: LiveSessionState['mode'];
  transport?: LiveSessionState['transport'];
  resumeSessionId?: string;
}): {
  session: LiveSessionState;
  ephemeralToken: string;
  expiresAt: string;
  fallbackToText: boolean;
} {
  const existing = input.resumeSessionId ? controlPlaneState.liveSessions.get(input.resumeSessionId) : undefined;
  const session: LiveSessionState = existing && existing.status !== 'closed'
    ? {
        ...existing,
        status: 'active',
        updatedAt: nowIso(),
      }
    : {
        id: `live_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        userId: input.userId,
        status: 'active',
        transport: input.transport || 'websocket',
        mode: input.mode || 'live',
        createdAt: nowIso(),
        updatedAt: nowIso(),
        fallbackToText: true,
        toolCalls: 0,
      };

  controlPlaneState.liveSessions.set(session.id, session);

  return {
    session,
    ephemeralToken: `eph_${crypto.randomBytes(24).toString('base64url')}`,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
    fallbackToText: session.fallbackToText,
  };
}

export function getLiveSession(id: string): LiveSessionState | null {
  return controlPlaneState.liveSessions.get(id) || null;
}

export function listLiveSessions(userId?: string): LiveSessionState[] {
  pruneStaleSessions();
  return Array.from(controlPlaneState.liveSessions.values()).filter(
    (session) => !userId || session.userId === userId
  );
}

export function closeLiveSession(id: string): LiveSessionState | null {
  const session = controlPlaneState.liveSessions.get(id);
  if (!session) return null;
  session.status = 'closed';
  session.updatedAt = nowIso();
  return session;
}

export function interruptLiveSession(id: string): LiveSessionState | null {
  const session = controlPlaneState.liveSessions.get(id);
  if (!session) return null;
  session.lastBargeInAt = nowIso();
  session.updatedAt = nowIso();
  return session;
}

export function setLiveMuted(id: string, muted: boolean): LiveSessionState | null {
  const session = controlPlaneState.liveSessions.get(id);
  if (!session) return null;
  session.status = muted ? 'muted' : 'active';
  session.updatedAt = nowIso();
  return session;
}

export function setLiveMode(id: string, mode: LiveSessionState['mode']): LiveSessionState | null {
  const session = controlPlaneState.liveSessions.get(id);
  if (!session) return null;
  session.mode = mode;
  session.updatedAt = nowIso();
  return session;
}

export function countLiveToolCall(id: string): void {
  const session = controlPlaneState.liveSessions.get(id);
  if (session) session.toolCalls += 1;
}
