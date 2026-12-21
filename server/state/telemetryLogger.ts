/**
 * Utilitários de telemetria, logs do servidor e broadcast em tempo real via WebSocket.
 */
import crypto from 'node:crypto';
import { WebSocket } from 'ws';
import { redactSecrets } from '../security/redaction.ts';

export const realtimeClients = new Set<WebSocket>();

/**
 * Encaminhamento Express → Axum quando o WebSocket nativo atende os clientes
 * (`CALMON_RUST_WS=1`): o hub do Axum é o dono das conexões e recebe os mesmos
 * eventos por `POST /internal/realtime/broadcast` (loopback + token interno).
 * Sem a flag nada muda: os clientes locais (`realtimeClients`) seguem sendo o
 * único destino.
 */
type PendingAxumEvent = {
  type: string;
  payload: unknown;
  target?: { sessionId?: string; username?: string };
};

const AXUM_HUB_QUEUE_LIMIT = 1000;
const axumHubQueue: PendingAxumEvent[] = [];
let axumHubDrain: Promise<void> | null = null;
let axumHubDropped = 0;
let axumHubFailureWarned = false;

function axumHubEndpoint(): { url: string; token: string } | null {
  if (String(process.env.CALMON_RUST_WS || '').trim() !== '1') return null;
  const token = String(process.env.CALMON_INTERNAL_EVENT_TOKEN || '').trim();
  const port = String(process.env.CALMON_AXUM_PORT || '').trim();
  if (!token || !/^\d+$/.test(port)) return null;
  return { url: `http://127.0.0.1:${port}/internal/realtime/broadcast`, token };
}

function forwardRealtimeEventToAxum(event: PendingAxumEvent): void {
  if (!axumHubEndpoint()) return;
  if (axumHubQueue.length >= AXUM_HUB_QUEUE_LIMIT) {
    axumHubDropped += 1;
    return;
  }
  axumHubQueue.push(event);
  scheduleAxumHubDrain();
}

function scheduleAxumHubDrain(): void {
  if (axumHubDrain) return;
  axumHubDrain = drainAxumHubQueue()
    .catch(() => undefined)
    .finally(() => {
      axumHubDrain = null;
      // Evento enfileirado entre o fim do laço e o `finally` não fica parado.
      if (axumHubQueue.length) scheduleAxumHubDrain();
    });
}

async function drainAxumHubQueue(): Promise<void> {
  while (axumHubQueue.length) {
    const event = axumHubQueue.shift()!;
    const endpoint = axumHubEndpoint();
    if (!endpoint) {
      axumHubQueue.length = 0;
      break;
    }
    try {
      const response = await fetch(endpoint.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-calmon-internal-token': endpoint.token,
        },
        body: JSON.stringify({
          type: event.type,
          payload: event.payload ?? null,
          ...(event.target ? { target: event.target } : {}),
        }),
        signal: AbortSignal.timeout(1500),
      });
      // Consome o corpo para liberar a conexão; nunca loga conteúdo.
      await response.arrayBuffer().catch(() => undefined);
      if (!response.ok && !axumHubFailureWarned) {
        axumHubFailureWarned = true;
        console.warn(
          `[realtime] hub do Axum respondeu ${response.status}; eventos WS locais seguem`
        );
      }
    } catch {
      if (!axumHubFailureWarned) {
        axumHubFailureWarned = true;
        console.warn('[realtime] hub do Axum indisponível; eventos WS locais seguem');
      }
    }
  }
  if (axumHubDropped > 0) {
    console.warn(`[realtime] ${axumHubDropped} evento(s) descartado(s) com a fila do Axum cheia`);
    axumHubDropped = 0;
  }
}

/** Aguarda a fila de encaminhamento ao Axum esvaziar (shutdown e testes). */
export async function flushRealtimeBridge(): Promise<void> {
  while (axumHubDrain) {
    await axumHubDrain;
  }
}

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
  forwardRealtimeEventToAxum({ type, payload });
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
  forwardRealtimeEventToAxum({ type, payload, target });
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
