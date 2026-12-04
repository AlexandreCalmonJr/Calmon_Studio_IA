/**
 * Contexto de tela sob demanda com redaction obrigatória.
 *
 * O cliente envia um recorte explícito (texto, título de janela, app). Nada é
 * capturado continuamente e PII/segredos são removidos antes de qualquer uso
 * pelo modelo.
 */
import crypto from 'node:crypto';
import { nowIso } from '../state/serverState.ts';

export interface ContextSnapshotRecord {
  id: string;
  userId: string;
  app: string;
  windowTitle: string;
  text: string;
  piiFound: string[];
  createdAt: string;
}

const MAX_SNAPSHOTS = 20;
const snapshots = new Map<string, ContextSnapshotRecord[]>();

const PII_RULES: Array<{ name: string; regex: RegExp }> = [
  { name: 'cpf', regex: /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g },
  { name: 'cnpj', regex: /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g },
  { name: 'email', regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi },
  { name: 'phone', regex: /(?:\+?55\s*)?\(?\d{2}\)?\s*9?\d{4}[-.\s]?\d{4}\b/g },
  { name: 'credit_card', regex: /\b(?:\d[ -]*?){13,16}\b/g },
  { name: 'api_key', regex: /\b(?:sk|pk|ghp|gho|xox[baprs])[-_][A-Za-z0-9_-]{16,}\b/g },
];

export function redactPii(text: string): { text: string; found: string[] } {
  let output = String(text || '');
  const found: string[] = [];

  for (const rule of PII_RULES) {
    rule.regex.lastIndex = 0;
    if (rule.regex.test(output)) {
      found.push(rule.name);
      rule.regex.lastIndex = 0;
      output = output.replace(rule.regex, `[${rule.name.toUpperCase()}_REDACTED]`);
    }
    rule.regex.lastIndex = 0;
  }

  return { text: output, found: Array.from(new Set(found)) };
}

export function captureContext(input: {
  userId: string;
  app?: string;
  windowTitle?: string;
  text?: string;
}): ContextSnapshotRecord {
  const redacted = redactPii(input.text || '');
  const record: ContextSnapshotRecord = {
    id: `ctx_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    userId: input.userId,
    app: String(input.app || '').slice(0, 120),
    windowTitle: String(input.windowTitle || '').slice(0, 240),
    text: redacted.text.slice(0, 12_000),
    piiFound: redacted.found,
    createdAt: nowIso(),
  };

  const list = snapshots.get(input.userId) || [];
  list.unshift(record);
  if (list.length > MAX_SNAPSHOTS) list.length = MAX_SNAPSHOTS;
  snapshots.set(input.userId, list);

  return record;
}

export function getLatestContext(userId: string): ContextSnapshotRecord | null {
  return (snapshots.get(userId) || [])[0] || null;
}

export function describeContext(userId: string, focus?: string): {
  available: boolean;
  summary: string;
  snapshot?: ContextSnapshotRecord;
} {
  const snapshot = getLatestContext(userId);
  if (!snapshot) {
    return {
      available: false,
      summary: 'Nenhum contexto de tela capturado. Peça ao usuário para olhar a tela antes de continuar.',
    };
  }

  const focusLine = focus ? ` Foco solicitado: ${focus}.` : '';
  const excerpt = snapshot.text.replace(/\s+/g, ' ').trim().slice(0, 600);
  return {
    available: true,
    summary: `App: ${snapshot.app || 'desconhecido'} | Janela: ${snapshot.windowTitle || 'sem título'}.${focusLine} Conteúdo (redigido): ${excerpt}`,
    snapshot,
  };
}

export function clearContext(userId: string): void {
  snapshots.delete(userId);
}
