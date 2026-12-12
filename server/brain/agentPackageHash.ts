/**
 * Hash canônico do pacote de agente (SOUL + MEMORY + SKILL).
 *
 * Usado para detectar customização local: quando o hash gravado diverge do hash
 * esperado do blueprint, o pacote não é sobrescrito automaticamente.
 */

import { createHash } from 'node:crypto';

export interface AgentPackageHashInput {
  soul_markdown?: string | null;
  memory_markdown?: string | null;
  skill_markdown?: string | null;
}

function normalize(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

/** SHA-256 hexadecimal determinístico de SOUL + MEMORY + SKILL. */
export function computeAgentPackageHash(input: AgentPackageHashInput): string {
  const payload = [
    normalize(input.soul_markdown),
    normalize(input.memory_markdown),
    normalize(input.skill_markdown),
  ].join('\n---\n');
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}
