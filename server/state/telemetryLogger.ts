/**
 * Utilitários de telemetria, logs do servidor e broadcast em tempo real via WebSocket.
 */
import crypto from 'node:crypto';
import { WebSocket } from 'ws';
import { redactSecrets } from '../security/redaction.ts';

export const realtimeClients = new Set<WebSocket>();

type RealtimeClientIdentity = { sessionId?: string; username?: string };
type RealtimeClientValidator = (identity: RealtimeClientIdentity) => boolean;

let realtimeClientValidator: RealtimeClientValidator | null = null;

/** Registra a checagem de sessão viva usada antes de cada entrega de evento. */
export function setRealtimeClientValidator(validator: RealtimeClientValidator | null): void {
  realtimeClientValidator = validator;
}

/** Revalida a sessão do cliente; fecha e remove o socket quando expirada/revogada. */
function isRealtimeClientAuthorized(client: WebSocket): boolean {
  if (!realtimeClientValidator) return true;
  const session = (client as WebSocket & { calmonSession?: { session_id?: string; username?: string } })
    .calmonSession;
  const authorized = realtimeClientValidator({
    sessionId: session?.session_id,
    username: session?.username,
  });
  if (!authorized) {
    realtimeClients.delete(client);
    try {
      client.close(1008, 'Session expired');
    } catch {
      // ignore dropped socket
    }
  }
  return authorized;
}

export function broadcastRealtimeEvent(type: string, payload: unknown): void {
  const frame = JSON.stringify({ type, payload, timestamp: new Date().toISOString() });
  realtimeClients.forEach((client) => {
    if (client.readyState !== WebSocket.OPEN || !isRealtimeClientAuthorized(client)) return;
    try {
      client.send(frame);
    } catch {
      // ignore dropped socket
    }
  });
}

export function sendRealtimeEventToTarget(
  target: { sessionId?: string; username?: string },
  type: string,
  payload: unknown
): void {
  const frame = JSON.stringify({ type, payload, timestamp: new Date().toISOString() });
  realtimeClients.forEach((client) => {
    if (client.readyState !== WebSocket.OPEN || !isRealtimeClientAuthorized(client)) return;
    const clientSession = (
      client as WebSocket & { calmonSession?: { session_id?: string; username?: string } }
    ).calmonSession;
    const matchesSession = Boolean(target.sessionId && clientSession?.session_id === target.sessionId);
    const matchesUser = Boolean(!target.sessionId && target.username && clientSession?.username === target.username);
    if (!matchesSession && !matchesUser) return;
    try {
      client.send(frame);
    } catch {
      // ignore dropped socket
    }
  });
}

export interface ServerLogEntry {
  id: string;
  timestamp: string;
  level: 'INFO' | 'WARNING' | 'ERROR';
  source: string;
  message: string;
}

export function createServerLogEntry(
  level: 'INFO' | 'WARNING' | 'ERROR',
  source: string,
  message: string
): ServerLogEntry {
  return {
    id: `log_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
    timestamp: new Date().toISOString(),
    level,
    source,
    // Logs podem carregar prompts/erros com chaves de API coladas pelo usuário;
    // redigimos sempre que a entrada é criada (vale para /logs e diagnostics-bundle).
    message: redactSecrets(String(message ?? '')),
  };
}

export interface RouteMetricEntry {
  route: string;
  count: number;
  errors: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
  lastStatus: number;
}

const routeMetricsMap = new Map<
  string,
  { count: number; errors: number; totalLatencyMs: number; maxLatencyMs: number; lastStatus: number }
>();

function normalizeMetricPath(rawPath: string): string {
  return rawPath
    .split('?')[0]
    .replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, '/:id')
    .replace(/\/\d{3,}/g, '/:id');
}

export function recordRouteMetric(
  method: string,
  rawPath: string,
  status: number,
  durationMs: number
): void {
  const key = `${method.toUpperCase()} ${normalizeMetricPath(rawPath)}`;
  let entry = routeMetricsMap.get(key);
  if (!entry) {
    if (routeMetricsMap.size >= 150) {
      const oldest = routeMetricsMap.keys().next().value;
      if (oldest) routeMetricsMap.delete(oldest);
    }
    entry = { count: 0, errors: 0, totalLatencyMs: 0, maxLatencyMs: 0, lastStatus: status };
    routeMetricsMap.set(key, entry);
  }
  entry.count += 1;
  if (status >= 400) entry.errors += 1;
  entry.totalLatencyMs += durationMs;
  if (durationMs > entry.maxLatencyMs) entry.maxLatencyMs = durationMs;
  entry.lastStatus = status;
}

export function getRouteMetricsSnapshot(): RouteMetricEntry[] {
  return Array.from(routeMetricsMap.entries())
    .map(([route, s]) => ({
      route,
      count: s.count,
      errors: s.errors,
      avgLatencyMs: s.count > 0 ? Math.round((s.totalLatencyMs / s.count) * 10) / 10 : 0,
      maxLatencyMs: s.maxLatencyMs,
      lastStatus: s.lastStatus,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 40);
}
