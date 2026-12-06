/**
 * Escolha do agente de fallback quando o pedido não cita nenhum especialista.
 *
 * A lista de agentes pode ser reordenada pela persistência/seed. Usar
 * `agentsList[0]` fazia perguntas gerais caírem em agentes operacionais
 * (ex.: Orion / `local_infra`). O Maestro é o destino semântico correto.
 *
 * O seed usa `calmon_master`, mas estados persistidos antigos usam
 * `jarvis_master` — os dois precisam ser reconhecidos.
 */
const MASTER_AGENT_ROLES = new Set(['calmon_master', 'jarvis_master', 'maestro']);

export function isMasterAgentRole(role?: string): boolean {
  return Boolean(role && MASTER_AGENT_ROLES.has(role));
}

export function pickFallbackAgent<T extends { role: string }>(agents: readonly T[]): T | undefined {
  return agents.find((agent) => isMasterAgentRole(agent.role)) ?? agents[0];
}
