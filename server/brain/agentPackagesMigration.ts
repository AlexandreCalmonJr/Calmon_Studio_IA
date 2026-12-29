/**
 * Semeadura de pacotes de agente a partir dos blueprints compilados.
 *
 * Regras (ver `docs/referencia/PLANO_PACOTES_AGENTES_2026-12-12.md`, §6.4):
 * - só mexe em agentes que já têm núcleo instalado para o dono;
 * - nunca sobrescreve pacote customizado pelo usuário, salvo `force`;
 * - núcleo antigo com persona própria (SOUL/MEMORY diferente do padrão e sem
 *   blueprint) é marcado como customizado e preservado;
 * - atualiza quando o blueprint é mais novo e o pacote não foi customizado;
 * - semeia referências apenas quando o agente ainda não tem nenhuma. Referências
 *   são conhecimento adicional: entram mesmo em pacote customizado/preservado.
 *
 * A função é idempotente e não depende de I/O de disco: recebe o store e o
 * repositório de referências por interface para ser testável com fakes.
 */

import {
  AGENT_CORE_PRESETS,
  type AgentCoreConfig,
  type AgentCorePatch,
  type AgentCoreSeedMeta,
} from '../../frontend-antigo/services/agents/agentCoreEngine.ts';
import { AGENT_BLUEPRINTS, type AgentBlueprint } from '../agents/agentBlueprints.generated.ts';

export interface AgentPackageSeedReferenceInput {
  path: string;
  title: string;
  when_to_load: string;
  content_markdown: string;
  skill_slug?: string;
}

export interface AgentPackageSeedReferencesRepo {
  countReferences: (ownerUserId: string, agentRole: string) => number;
  replaceReferences: (
    ownerUserId: string,
    agentRole: string,
    inputs: AgentPackageSeedReferenceInput[]
  ) => unknown;
}

export interface AgentPackageSeedStore {
  listAgentCores: (ownerUserId: string) => AgentCoreConfig[];
  upsertAgentCore: (
    ownerUserId: string,
    agentRole: string,
    patch: AgentCorePatch,
    seedMeta?: AgentCoreSeedMeta,
    options?: { markCustomized?: boolean }
  ) => AgentCoreConfig;
  /** Marca o pacote como customizado sem alterar conteúdo. */
  markCustomized?: (ownerUserId: string, agentRole: string, at: string) => void;
}

export interface SeedAgentPackagesOptions {
  store: AgentPackageSeedStore;
  references?: AgentPackageSeedReferencesRepo | null;
  blueprints?: Record<string, AgentBlueprint>;
  /** Aplica mesmo em pacote customizado. Usar só em restauração explícita. */
  force?: boolean;
  now?: () => string;
}

export interface SeedAgentPackagesResult {
  /** Núcleos existentes do dono. */
  scanned: number;
  /** Núcleos que receberam o pacote pela primeira vez. */
  seeded: number;
  /** Núcleos atualizados para uma versão nova de blueprint. */
  refreshed: number;
  /** Núcleos preservados por já terem customização explícita. */
  skippedCustomized: number;
  /** Núcleos antigos com persona própria, marcados como customizados agora. */
  preservedLegacy: number;
  /** Customizados e/ou com versão diferente da atual do blueprint. */
  outdated: number;
  /** Total de referências gravadas nesta execução. */
  referencesSeeded: number;
}

function emptyResult(): SeedAgentPackagesResult {
  return {
    scanned: 0,
    seeded: 0,
    refreshed: 0,
    skippedCustomized: 0,
    preservedLegacy: 0,
    outdated: 0,
    referencesSeeded: 0,
  };
}

function normalizeDoc(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

/**
 * SOUL/MEMORY ainda são o conteúdo gerado pelo sistema (genérico ou preset),
 * sem persona escrita pelo usuário. Núcleo vazio também conta como padrão.
 */
export function hasDefaultPersona(core: AgentCoreConfig): boolean {
  const soul = normalizeDoc(core.soul_markdown);
  const memory = normalizeDoc(core.memory_markdown);
  if (!soul && !memory) return true;

  const preset = AGENT_CORE_PRESETS[core.agent_role] || {};
  const soulIsDefault = preset.soul_markdown
    ? normalizeDoc(preset.soul_markdown) === soul
    : soul.includes('## Diretrizes do Núcleo');
  const memoryIsDefault = preset.memory_markdown
    ? normalizeDoc(preset.memory_markdown) === memory
    : memory.includes('Contexto persistente isolado deste núcleo');

  return soulIsDefault && memoryIsDefault;
}

/**
 * Núcleo antigo que já tinha persona própria: nunca recebeu blueprint, não tem
 * `SKILL.md` e o SOUL/MEMORY não são o padrão do sistema.
 */
export function hasLegacyPersona(core: AgentCoreConfig): boolean {
  if (core.blueprint_id) return false;
  if (normalizeDoc(core.skill_markdown)) return false;
  return !hasDefaultPersona(core);
}

export function seedAgentPackagesForOwner(
  ownerUserId: string,
  options: SeedAgentPackagesOptions
): SeedAgentPackagesResult {
  const result = emptyResult();
  const blueprints = options.blueprints || AGENT_BLUEPRINTS;
  const cores = options.store.listAgentCores(ownerUserId);
  const nowIso = options.now || (() => new Date().toISOString());
  result.scanned = cores.length;

  const seedReferences = (agentRole: string, blueprint: AgentBlueprint) => {
    if (!options.references) return;
    const existing = options.references.countReferences(ownerUserId, agentRole);
    if (existing > 0 || blueprint.references.length === 0) return;
    options.references.replaceReferences(
      ownerUserId,
      agentRole,
      blueprint.references.map((reference) => ({
        path: reference.path,
        title: reference.title,
        when_to_load: reference.when_to_load,
        content_markdown: reference.content,
        skill_slug: reference.path.replace(/^references\//, '').replace(/\.md$/, ''),
      }))
    );
    result.referencesSeeded += blueprint.references.length;
  };

  for (const core of cores) {
    const blueprint = blueprints[core.agent_role];
    if (!blueprint) continue;

    const customized = Boolean(core.customized_at);
    const hasSkill = core.skill_markdown.trim().length > 0;
    const versionStale = (Number(core.blueprint_version) || 0) < blueprint.version;

    if (!customized && !hasSkill && !options.force && hasLegacyPersona(core)) {
      // Persona antiga do usuário: blinda contra sobrescrita e registra o motivo.
      options.store.markCustomized?.(ownerUserId, core.agent_role, nowIso());
      result.preservedLegacy += 1;
      if (versionStale) result.outdated += 1;
      seedReferences(core.agent_role, blueprint);
      continue;
    }

    if (customized && !options.force) {
      result.skippedCustomized += 1;
      if (versionStale) result.outdated += 1;
      seedReferences(core.agent_role, blueprint);
      continue;
    }

    if (!hasSkill || versionStale || options.force) {
      options.store.upsertAgentCore(
        ownerUserId,
        core.agent_role,
        {
          soul_markdown: blueprint.soul_markdown,
          memory_markdown: blueprint.memory_markdown,
          skill_markdown: blueprint.skill_markdown,
          blueprint_id: blueprint.id,
          blueprint_version: blueprint.version,
        },
        { proper_name: blueprint.name, name: blueprint.name },
        { markCustomized: false }
      );
      if (hasSkill) result.refreshed += 1;
      else result.seeded += 1;
    }

    seedReferences(core.agent_role, blueprint);
  }

  return result;
}
