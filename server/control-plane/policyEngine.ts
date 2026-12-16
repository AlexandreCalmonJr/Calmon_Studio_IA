/**
 * Política determinística (fora do modelo).
 *
 * Regras:
 * - kill switch ativo → nega tudo;
 * - escopo ausente → nega;
 * - leitura → permite;
 * - escrita reversível → permite (undo obrigatório);
 * - escrita sem undo, destrutiva ou externa → exige aprovação humana;
 * - ator `read_only` nunca escreve.
 */
import type { CapabilityDefinition, PolicyDecision, PolicyInput, ToolContext } from './types.ts';
import { getAutonomyOverride } from './autonomyGovernor.ts';

const RISK_ORDER: Record<string, number> = {
  read: 0,
  write: 1,
  destructive: 2,
  external: 3,
};

export function normalizeScopes(role: string): string[] {
  switch (role) {
    case 'admin':
      return ['*'];
    case 'system':
      return ['*'];
    case 'developer':
      return ['studio:read', 'studio:write', 'studio:execute', 'audit:read'];
    case 'auditor':
      return ['studio:read', 'audit:read'];
    case 'companion':
      return ['studio:read'];
    default:
      return ['studio:read'];
  }
}

export function hasScope(ctx: ToolContext, scopes: string[]): boolean {
  if (ctx.scopes.includes('*')) return true;
  return scopes.every((scope) => ctx.scopes.includes(scope));
}

export interface PolicyOptions {
  killSwitchActive?: boolean;
  denyUnscoped?: boolean;
  /**
   * `true` somente quando o Gateway já validou uma aprovação humana real
   * (existente, aprovada, vinculada à capacidade + entrada, não consumida e não
   * expirada). A mera presença de `ctx.approvalId` NÃO autoriza nada.
   */
  approvalValidated?: boolean;
}

export function evaluatePolicy(
  input: PolicyInput,
  options: PolicyOptions = {}
): PolicyDecision {
  const capability: CapabilityDefinition = input.capability;
  const ctx = input.ctx;
  const killSwitchActive = options.killSwitchActive === true;

  // Ativar o kill switch é sempre permitido (contenção imediata), mesmo com ele
  // já ativo. Desativar continua exigindo aprovação explícita.
  if (capability.id === 'studio.system.kill_switch') {
    const wantsActive = Boolean((input.input as any)?.active);
    if (wantsActive) {
      return {
        outcome: 'allow',
        risk: capability.risk,
        reason: 'Ativação do kill switch é permitida imediatamente.',
        requiresApproval: false,
      };
    }
  }

  if (killSwitchActive) {
    return {
      outcome: 'deny',
      risk: capability.risk,
      reason: 'Kill switch ativo: nenhuma ferramenta pode ser executada.',
      requiresApproval: false,
    };
  }

  if (!hasScope(ctx, capability.scopes)) {
    return {
      outcome: 'deny',
      risk: capability.risk,
      reason: `Escopo insuficiente para ${capability.id}.`,
      requiresApproval: false,
    };
  }

  if (ctx.autonomy === 'read_only' && RISK_ORDER[capability.risk] > 0) {
    return {
      outcome: 'deny',
      risk: capability.risk,
      reason: 'Ator em modo somente leitura não pode executar escrita.',
      requiresApproval: false,
    };
  }

  if (capability.risk === 'read') {
    return {
      outcome: 'allow',
      risk: capability.risk,
      reason: 'Leitura permitida.',
      requiresApproval: false,
    };
  }

  const approvalRequired =
    capability.requiresApproval === true ||
    capability.risk === 'destructive' ||
    capability.risk === 'external' ||
    (capability.risk === 'write' && !capability.undoable);

  const override = getAutonomyOverride(capability.id);
  if (override === 'autonomous' && capability.risk === 'write') {
    return {
      outcome: 'allow',
      risk: capability.risk,
      reason: 'Autonomia promovida por evidência (escrita reversível).',
      requiresApproval: false,
    };
  }
  if (override === 'ask_approval' && capability.risk === 'write') {
    return {
      outcome: 'review',
      risk: capability.risk,
      reason: 'Autonomia rebaixada: escrita exige aprovação.',
      requiresApproval: true,
    };
  }

  if (!approvalRequired) {
    return {
      outcome: 'allow',
      risk: capability.risk,
      reason: capability.undoable
        ? 'Escrita reversível permitida com registro de undo.'
        : 'Escrita permitida.',
      requiresApproval: false,
    };
  }

  if (options.approvalValidated === true) {
    return {
      outcome: 'allow',
      risk: capability.risk,
      reason: 'Execução autorizada por aprovação humana validada pelo Gateway.',
      requiresApproval: false,
    };
  }

  return {
    outcome: 'review',
    risk: capability.risk,
    reason:
      capability.risk === 'destructive'
        ? 'Ação destrutiva exige aprovação humana explícita.'
        : capability.risk === 'external'
          ? 'Ação externa exige aprovação humana explícita.'
          : 'Ação sem undo exige aprovação humana explícita.',
    requiresApproval: true,
  };
}
