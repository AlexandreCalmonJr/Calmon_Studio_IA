/**
 * Agendador de proatividade.
 *
 * A regra de "posso interromper?" continua em `proactivityService` (quiet hours,
 * snooze, intervalo mínimo). Aqui só existe o relógio: candidatos entram na
 * fila (aprovações antigas, incidentes abertos ou chamadas explícitas) e o tick
 * decide o que vira sugestão. Uma sugestão por usuário por janela, no máximo.
 */
import { nowIso, serverState } from '../state/serverState.ts';
import { broadcastRealtimeEvent } from '../state/telemetryLogger.ts';
import { getProactivityPreferences } from './state.ts';
import { suggest, type ProactivityDecision } from './proactivityService.ts';

export interface ProactiveCandidate {
  id: string;
  userId: string;
  title: string;
  body: string;
  /** Quando o candidato pode ser entregue. */
  dueAt?: string;
  createdAt: string;
  sentAt?: string;
}

export interface ProactivityTickResult {
  scanned: number;
  sent: Array<{ candidate: ProactiveCandidate; suggestionId: string }>;
  skipped: Array<{ candidate: ProactiveCandidate; decision: ProactivityDecision }>;
}

const candidates = new Map<string, ProactiveCandidate>();

/** Limite de itens para não crescer sem controle em processos longos. */
const MAX_CANDIDATES = 500;

export function resetProactivityScheduler(): void {
  candidates.clear();
}

export function queueProactiveCandidate(input: {
  id: string;
  userId: string;
  title: string;
  body?: string;
  dueAt?: string;
}): ProactiveCandidate {
  const key = `${input.userId}:${input.id}`;
  const existing = candidates.get(key);
  if (existing) return existing;
  const candidate: ProactiveCandidate = {
    id: input.id,
    userId: input.userId,
    title: String(input.title || '').slice(0, 200),
    body: String(input.body || '').slice(0, 800),
    dueAt: input.dueAt,
    createdAt: nowIso(),
  };
  candidates.set(key, candidate);
  if (candidates.size > MAX_CANDIDATES) {
    const oldest = candidates.keys().next().value;
    if (oldest) candidates.delete(oldest);
  }
  return candidate;
}

export function listProactiveCandidates(userId?: string): ProactiveCandidate[] {
  return Array.from(candidates.values()).filter((item) => !userId || item.userId === userId);
}

/**
 * Candidatos derivados do estado real do app.
 *
 * - Aprovações pendentes há mais de 10 minutos (fadiga de aprovação vira lembrete).
 * - Incidentes abertos da Sentinela criados na última hora.
 *
 * A coleta é idempotente: o id do candidato deriva do id do recurso.
 */
export function collectDefaultCandidates(now = new Date()): ProactiveCandidate[] {
  const collected: ProactiveCandidate[] = [];
  const approvalAgeMs = 10 * 60_000;
  for (const approval of serverState.approvals) {
    if (approval.status !== 'pending') continue;
    const createdAt = Date.parse(String(approval.createdAt || ''));
    if (!Number.isFinite(createdAt) || now.getTime() - createdAt < approvalAgeMs) continue;
    collected.push(
      queueProactiveCandidate({
        id: `approval:${approval.id}`,
        userId: String(approval.userId || 'admin'),
        title: 'Aprovação aguardando você',
        body: `A ação "${approval.title || approval.capabilityId}" está pendente desde ${new Date(createdAt).toLocaleTimeString('pt-BR')}.`,
      })
    );
  }

  const incidentAgeMs = 60 * 60_000;
  for (const incident of serverState.sentinelIncidents) {
    if (incident.status !== 'open') continue;
    const createdAt = Date.parse(String(incident.created_at || ''));
    if (!Number.isFinite(createdAt) || now.getTime() - createdAt > incidentAgeMs) continue;
    collected.push(
      queueProactiveCandidate({
        id: `incident:${incident.id}`,
        userId: 'admin',
        title: 'Sentinela encontrou algo',
        body: String(incident.title || 'Há um incidente aberto para revisar.'),
      })
    );
  }

  return collected;
}

/**
 * Executa um ciclo. Não agenda nada sozinho para continuar testável.
 */
export function runProactivityTick(options: {
  now?: Date;
  automatic?: boolean;
  broadcast?: (type: string, payload: unknown) => void;
} = {}): ProactivityTickResult {
  const now = options.now || new Date();
  if (options.automatic !== false) collectDefaultCandidates(now);

  const result: ProactivityTickResult = { scanned: 0, sent: [], skipped: [] };
  const deliver = options.broadcast || broadcastRealtimeEvent;

  for (const candidate of candidates.values()) {
    if (candidate.sentAt) continue;
    if (candidate.dueAt && Date.parse(candidate.dueAt) > now.getTime()) continue;
    result.scanned += 1;

    const decision = suggest(candidate.userId, {
      title: candidate.title,
      body: candidate.body,
      now,
    });
    if (!decision.allowed || !decision.suggestion) {
      result.skipped.push({ candidate, decision });
      continue;
    }

    candidate.sentAt = nowIso();
    result.sent.push({ candidate, suggestionId: decision.suggestion.id });
    deliver('proactivity_suggestion', {
      id: decision.suggestion.id,
      user_id: candidate.userId,
      title: decision.suggestion.title,
      body: decision.suggestion.body,
      created_at: decision.suggestion.created_at,
    });
  }

  return result;
}

/**
 * Liga o relógio. O timer é `unref()` para não segurar o processo em testes e
 * scripts. Retorna a função de parada.
 */
export function startProactivityScheduler(options: {
  intervalMs?: number;
  broadcast?: (type: string, payload: unknown) => void;
} = {}): () => void {
  const intervalMs = Math.max(15_000, Number(options.intervalMs) || 60_000);
  const timer = setInterval(() => {
    try {
      runProactivityTick({ broadcast: options.broadcast });
    } catch {
      // Proatividade nunca derruba o servidor.
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** Prévia do que seria interrompido agora, sem consumir a janela. */
export function previewProactivity(userId: string, now = new Date()): {
  preferences: ReturnType<typeof getProactivityPreferences>;
  pending: number;
} {
  const pending = listProactiveCandidates(userId).filter((item) => !item.sentAt).length;
  return { preferences: getProactivityPreferences(userId), pending };
}
