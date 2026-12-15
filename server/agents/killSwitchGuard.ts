/**
 * Guard único de contenção de execução (Kill Switch Global + quarentena/pausa).
 *
 * Toda execução de agente/inferência deve passar por aqui ANTES de iniciar
 * streams, gravar histórico ou executar Sandbox/MCP:
 *  - inferência de chat/agente;
 *  - roundtable e handoff/delegação entre agentes;
 *  - execução em Sandbox e chamadas MCP;
 *  - agente pausado (`agent_cores.status = 'paused'`) ou em quarentena.
 *
 * Exceções que NUNCA são contidas (por não passarem por este guard):
 *  - ativar/desativar o Kill Switch e ler o status;
 *  - finalizar/limpar runs já encerrados (ex.: `POST /tasks/purge`).
 */
import type { Response } from 'express';
import { serverState } from '../state/serverState.ts';

export type ContainmentKind =
  | 'chat_inference'
  | 'agent_inference'
  | 'roundtable'
  | 'handoff'
  | 'sandbox'
  | 'mcp';

export type ContainmentCode = 'kill_switch_active' | 'agent_paused' | 'agent_quarantined';

export interface ContainmentInput {
  kind: ContainmentKind;
  /** Override para testes; padrão: `serverState.killSwitchActive`. */
  killSwitchActive?: boolean;
  agentRole?: string;
  /** Status do núcleo do agente (`active` | `paused`). */
  agentStatus?: string;
  /** Override para testes; padrão: `serverState.quarantinedAgents`. */
  quarantinedAgents?: string[];
}

export interface ContainmentDecision {
  allowed: boolean;
  /** Preenchidos apenas quando `allowed === false`. */
  status?: 423 | 403;
  code?: ContainmentCode;
  detail?: string;
}

const KIND_LABEL: Record<ContainmentKind, string> = {
  chat_inference: 'inferência de chat',
  agent_inference: 'inferência de agente',
  roundtable: 'mesa redonda (roundtable)',
  handoff: 'handoff entre agentes',
  sandbox: 'execução no Sandbox',
  mcp: 'chamada MCP',
};

export class ContainmentError extends Error {
  readonly status: 423 | 403;
  readonly code: ContainmentCode;

  constructor(status: 423 | 403, code: ContainmentCode, detail: string) {
    super(detail);
    this.name = 'ContainmentError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Decide se uma execução pode prosseguir. Puro em relação ao estado quando os
 * overrides são informados (testável sem mexer no estado global).
 */
export function evaluateContainment(input: ContainmentInput): ContainmentDecision {
  const killSwitchActive = input.killSwitchActive ?? serverState.killSwitchActive;
  if (killSwitchActive) {
    return {
      allowed: false,
      status: 423,
      code: 'kill_switch_active',
      detail: `Kill Switch Global ativo: ${KIND_LABEL[input.kind]} está contida.`,
    };
  }

  const agentRole = String(input.agentRole || '').trim();
  if (agentRole) {
    const quarantinedAgents = input.quarantinedAgents ?? serverState.quarantinedAgents;
    if (quarantinedAgents.includes(agentRole)) {
      return {
        allowed: false,
        status: 403,
        code: 'agent_quarantined',
        detail: `Agente ${agentRole} em quarentena: execução bloqueada até a liberação.`,
      };
    }
    if (String(input.agentStatus || '').toLowerCase() === 'paused') {
      return {
        allowed: false,
        status: 423,
        code: 'agent_paused',
        detail: `Agente ${agentRole} pausado: execução bloqueada até a reativação.`,
      };
    }
  }

  return { allowed: true };
}

/** Lança `ContainmentError` quando a execução está contida. */
export function assertContainment(input: ContainmentInput): void {
  const decision = evaluateContainment(input);
  if (!decision.allowed) {
    throw new ContainmentError(
      decision.status ?? 423,
      decision.code ?? 'kill_switch_active',
      decision.detail ?? 'Execução contida.'
    );
  }
}

/**
 * Responde `{ detail, code }` (423/403) e retorna `true` quando contido.
 * Retorna `false` sem tocar na resposta quando permitido.
 */
export function respondIfContained(res: Response, input: ContainmentInput): boolean {
  const decision = evaluateContainment(input);
  if (decision.allowed) return false;
  res.status(decision.status ?? 423).json({ detail: decision.detail, code: decision.code });
  return true;
}

interface AgentCoreLookup {
  listAgentCores(ownerUserId: string): Array<{ agent_role: string; status: string }>;
}

/**
 * Monta a entrada de contenção de um agente a partir do núcleo persistido.
 * Usa `listAgentCores` (somente leitura) para não semear núcleos no bloqueio.
 */
export function containmentForAgent(
  store: AgentCoreLookup,
  ownerUserId: string,
  agentRole: string,
  kind: ContainmentKind = 'agent_inference'
): ContainmentInput {
  const core = store.listAgentCores(ownerUserId).find((item) => item.agent_role === agentRole);
  return { kind, agentRole, agentStatus: core?.status };
}
