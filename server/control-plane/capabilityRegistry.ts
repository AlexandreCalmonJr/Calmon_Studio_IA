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
  return capabilities.get(id) || null;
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
      };
    });
}
