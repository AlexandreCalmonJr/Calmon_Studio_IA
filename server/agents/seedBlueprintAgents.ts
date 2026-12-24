/**
 * Garante que todos os blueprints de `agent-blueprints/` estejam disponíveis no
 * diretório de agentes (`agents_list` no SQLite + núcleo individual).
 *
 * A pasta é compilada em `agentBlueprints.generated.ts` (`npm run
 * build:agent-blueprints`). Só entram papéis ainda ausentes e nunca semeados
 * antes: o marcador `agent_blueprint_seeded_roles` impede que um agente
 * excluído pelo usuário reapareça no próximo boot.
 */
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { nowIso, serverState, type AgentServerRecord } from '../state/serverState.ts';
import { AGENT_BLUEPRINTS, type AgentBlueprint } from './agentBlueprints.generated.ts';

export const BLUEPRINT_SEEDED_NAMESPACE = 'agent_blueprint_seeded_roles';

const missionFromSoul = (soul: string): string => {
  const match = /##\s*Miss[aã]o\s*\n+([^\n]+)/i.exec(String(soul || ''));
  return (match?.[1] || '').trim().slice(0, 300);
};

const handleFromName = (name: string, role: string): string => {
  const slug = String(name || role)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
  return `@${slug || role.replace(/[^a-z0-9]+/g, '')}`;
};

/** Registro do diretório a partir do blueprint compilado da pasta. */
export function blueprintAgentRecord(role: string, blueprint: AgentBlueprint): AgentServerRecord {
  return {
    role,
    name: blueprint.name,
    proper_name: blueprint.name,
    handle: blueprint.handle || handleFromName(blueprint.name, role),
    category: blueprint.domain || 'especialista',
    mission: missionFromSoul(blueprint.soul_markdown) || `Especialista ${blueprint.name}.`,
    preferred_model: 'auto',
    routing_policy: 'auto_hybrid',
    autonomy_level: 'ask_approval',
    is_read_only: false,
    strict_focus: true,
    strict_topic: blueprint.name,
    delegation_targets: [],
    allowed_tools: [],
    system_prompt: blueprint.soul_markdown,
    mascot: { id: 'assistant_orb', color: '#38bdf8', accessory: 'none', mood: 'idle' },
    is_custom: false,
    version: 1,
    updated_at: nowIso(),
  };
}

export interface EnsureBlueprintAgentsResult {
  added: string[];
  total: number;
}

/**
 * Semeia os papéis ausentes. `agents`/`blueprints` são injetáveis para teste;
 * em produção usa `serverState.agentsList` e os blueprints compilados.
 */
export function ensureBlueprintAgents(
  store: LocalSqliteBrainStore,
  options: {
    ownerUserId?: string;
    agents?: AgentServerRecord[];
    blueprints?: Record<string, AgentBlueprint>;
  } = {}
): EnsureBlueprintAgentsResult {
  const owner = options.ownerUserId || 'admin';
  const blueprints = options.blueprints || AGENT_BLUEPRINTS;
  const list = options.agents || serverState.agentsList;

  let seeded: string[] = [];
  try {
    const saved = store.loadStateNamespace<string[]>(BLUEPRINT_SEEDED_NAMESPACE);
    if (Array.isArray(saved)) seeded = saved.map(String);
  } catch {
    // Sem marcador: trata como primeira semeadura.
  }
  const seededSet = new Set(seeded);
  const existing = new Set(list.map((agent) => agent.role));
  const added: string[] = [];

  for (const [role, blueprint] of Object.entries(blueprints)) {
    if (existing.has(role) || seededSet.has(role)) continue;
    const record = blueprintAgentRecord(role, blueprint);
    list.unshift(record);
    existing.add(role);
    seededSet.add(role);
    added.push(role);
    try {
      // Cria o núcleo individual para a semeadura de SOUL/MEMORY/SKILL e
      // referências da pasta do blueprint acontecer no próximo acesso.
      store.getAgentCore(owner, role, {
        name: record.name,
        proper_name: record.proper_name,
        handle: record.handle,
        mission: record.mission,
        preferred_model: record.preferred_model,
      });
    } catch {
      // O diretório já ganhou o agente; o núcleo é recriado no próximo boot.
    }
  }

  if (added.length > 0) {
    try {
      store.saveStateNamespace(BLUEPRINT_SEEDED_NAMESPACE, Array.from(seededSet));
      store.saveStateNamespace('agents_list', list);
    } catch {
      // Persistência best-effort: a lista em memória já contém os agentes.
    }
  }

  return { added, total: list.length };
}
