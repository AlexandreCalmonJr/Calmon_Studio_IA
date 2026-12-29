import type { Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { LocalSqliteBrainStore } from '../../brain/sqliteBrainStore.ts';
import type { OfflineBrainEngine } from '../../brain/offlineBrainEngine.ts';
import type { DetectedIntent } from '../../../frontend-antigo/services/assistant/intents/intentDetector.ts';

export interface IntentCard {
  id: string;
  kind: string;
  title: string;
  badge: string;
  summary: string;
  sourceLabel: string;
  timestampLabel: string;
  [key: string]: unknown;
}

export interface IntentContext {
  db: DatabaseSync;
  req: Request;
  userId: string;
  store: LocalSqliteBrainStore;
  offlineBrain: OfflineBrainEngine;
  /** Texto original do usuário (já sem PIN). */
  prompt: string;
  detected: DetectedIntent;
  /** Gera texto via LLM configurado; devolve null quando não há provedor. */
  llm: (instruction: string) => Promise<string | null>;
}

export interface IntentResult {
  handled: boolean;
  reply: string;
  card?: IntentCard;
  timerSeconds?: number;
  desktopAction?: {
    type: string;
    target?: string;
    direction?: string;
    key?: string;
  };
  data?: unknown;
}

export type IntentHandler = (ctx: IntentContext) => Promise<IntentResult> | IntentResult;

export function ok(reply: string, extra: Partial<IntentResult> = {}): IntentResult {
  return { handled: true, reply, ...extra };
}

export function card(
  kind: string,
  title: string,
  badge: string,
  summary: string,
  sourceLabel: string,
  extra: Record<string, unknown> = {}
): IntentCard {
  return {
    id: `${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    kind,
    title,
    badge,
    summary,
    sourceLabel,
    timestampLabel: 'Agora',
    ...extra,
  };
}
