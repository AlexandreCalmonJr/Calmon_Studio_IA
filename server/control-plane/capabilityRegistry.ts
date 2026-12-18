/**
 * Registro central das capacidades do Studio + Assistente.
 *
 * Mantém o manifesto, a consulta por namespace e o schema público. As
 * definições ficam em `./capabilities/*.ts`, importadas por `capabilities.ts`.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import type { CapabilityDefinition, RiskLevel } from './types.ts';

export const capabilities = new Map<string, CapabilityDefinition>();

/**
 * Capacidades efêmeras (ex.: ações de Sandbox/MCP do loop de agente).
 *
 * Vivem só no processo, com TTL, para que uma aprovação humana posterior possa
 * executar exatamente a mesma ação validada pelo Gateway sem virar definição
 * permanente do produto. Não entram no manifesto público.
 */
const ephemeralCapabilities = new Map<
  string,
  { capability: CapabilityDefinition; expiresAt: number }
>();
export const EPHEMERAL_CAPABILITY_TTL_MS = 30 * 60 * 1000;
const MAX_EPHEMERAL_CAPABILITIES = 200;

function pruneEphemeralCapabilities(now = Date.now()): void {
  for (const [id, entry] of ephemeralCapabilities) {
    if (entry.expiresAt <= now) ephemeralCapabilities.delete(id);
  }
}

export function registerEphemeralCapability(
  capability: CapabilityDefinition,
  ttlMs: number = EPHEMERAL_CAPABILITY_TTL_MS
): CapabilityDefinition {
  pruneEphemeralCapabilities();
  ephemeralCapabilities.set(capability.id, {
    capability,
    expiresAt: Date.now() + Math.max(1_000, ttlMs),
  });
  while (ephemeralCapabilities.size > MAX_EPHEMERAL_CAPABILITIES) {
    const oldest = ephemeralCapabilities.keys().next().value;
    if (!oldest) break;
    ephemeralCapabilities.delete(oldest);
  }
  return capability;
}

export function unregisterEphemeralCapability(id: string): boolean {
  return ephemeralCapabilities.delete(id);
}

export function isEphemeralCapability(id: string): boolean {
  pruneEphemeralCapabilities();
  return ephemeralCapabilities.has(id);
}

export function clearEphemeralCapabilities(): void {
  ephemeralCapabilities.clear();
}

export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

export function defineCapability(def: CapabilityDefinition): CapabilityDefinition {
  capabilities.set(def.id, def);
  return def;
}

export function registerCapability(def: CapabilityDefinition): CapabilityDefinition {
  return defineCapability(def);
}

export function getCapability(id: string): CapabilityDefinition | null {
  const permanent = capabilities.get(id);
  if (permanent) return permanent;
  pruneEphemeralCapabilities();
  return ephemeralCapabilities.get(id)?.capability || null;
}

export function listCapabilities(namespace?: string): CapabilityDefinition[] {
  const all = Array.from(capabilities.values());
  if (!namespace) return all;
  return all.filter((capability) => capability.namespace === namespace || capability.id.startsWith(`${namespace}.`));
}

export function capabilityManifest(filter?: { namespace?: string; risk?: RiskLevel; tag?: string }): Array<{
  id: string;
  namespace: string;
  title: string;
  description: string;
  risk: RiskLevel;
  undoable: boolean;
  requiresApproval: boolean;
  scopes: string[];
  inputSchema: unknown;
  tags: string[];
  latencyBudgetMs?: number;
}> {
  return listCapabilities(filter?.namespace)
    .filter((capability) => !filter?.risk || capability.risk === filter.risk)
    .filter((capability) => !filter?.tag || (capability.tags || []).includes(filter.tag))
    .map((capability) => {
      let inputSchema: unknown = { type: 'object' };
      try {
        inputSchema = z.toJSONSchema(capability.inputSchema);
      } catch {
        inputSchema = { type: 'object' };
      }
      return {
        id: capability.id,
        namespace: capability.namespace,
        title: capability.title,
        description: capability.description,
        risk: capability.risk,
        undoable: capability.undoable,
        requiresApproval:
          capability.requiresApproval === true || capability.risk === 'destructive' || capability.risk === 'external',
        scopes: capability.scopes,
        inputSchema,
        tags: capability.tags || [],
        // Orçamento de latência declarado (usado pelas métricas do gateway).
        latencyBudgetMs: capability.latencyBudgetMs,
      };
    });
}
