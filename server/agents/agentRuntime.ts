import fs from 'node:fs';
import path from 'node:path';
import { AGENT_CONTEXT_LIMITS, compactHistory, fitSectionsToBudget, truncateSection, type BudgetedSection } from './contextBudget.ts';
import { isGeminiModelName } from '../providers/modelRouting.ts';
import { extractSkillSections } from './skillPackage.ts';
import type { AgentServerRecord } from '../state/serverState.ts';
import type { AgentCoreConfig as AgentCoreRecord } from '../../frontend-antigo/services/agents/agentCoreEngine.ts';
import type { BrainSearchHit as BrainMemorySearchHit } from '../../frontend-antigo/services/brain/secondBrain.ts';
import type { ContextSetRecord } from '../../frontend-antigo/services/store/integrationsCatalog.ts';

export interface ChatHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ActiveSkillRecord {
  id: string;
  name: string;
  domain?: string;
  description?: string;
  instructions?: string;
  allowed_tools?: string[];
  assigned_agents?: string[];
  is_approved?: boolean;
  is_revoked?: boolean;
}

export interface ActiveSkillSummary {
  id: string;
  name: string;
  domain: string;
  allowed_tools: string[];
}

/**
 * Extrai o trecho essencial do `SKILL.md` (When to use + Decision rules).
 * O corpo completo fica para a ativação por skill; aqui entra só o que precisa
 * estar sempre visível, com orçamento fixo de caracteres.
 */
export function extractSkillEssentials(
  skillMarkdown: string,
  maxChars = AGENT_CONTEXT_LIMITS.skillEssentialsChars
): string {
  const text = extractSkillSections(skillMarkdown, ['When to use', 'Decision rules']);
  return text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}\n[…trecho truncado]` : text;
}

/** Corte determinístico com marcador explícito, sem prometer contagem do provedor. */
function capText(text: string, maxChars: number): string {
  return truncateSection(text, maxChars);
}

export interface AgentRouteEntry {
  agent_role?: string;
  key_id?: string;
  model?: string;
  provider?: string;
  key_label?: string;
  key_available?: boolean;
}

export interface WorkspaceProjectContext {
  id: string;
  name: string;
  type?: string;
  description?: string;
  files?: string[];
}

export type ModelResolutionSource =
  | 'chat_override'
  | 'agent_route'
  | 'agent_core'
  | 'agent_preferred'
  | 'system_default';

export interface ResolvedAgentModel {
  requestedModel: string;
  source: ModelResolutionSource;
  fallbackModel?: string;
}

export function isAutoModelSelection(value?: string | null): boolean {
  const clean = String(value || '').trim().toLowerCase();
  return !clean || clean === 'auto' || clean === 'auto_hybrid';
}

/**
 * Precedência determinística em 5 níveis:
 * 1. Sobrescrita manual do Chat (quando != 'auto')
 * 2. Rota customizada do agente (agentRoutes)
 * 3. Modelo primário no Núcleo Cognitivo (AgentCore)
 * 4. Modelo preferencial no cadastro do agente (preferred_model)
 * 5. Modelo padrão do Gateway Híbrido / Sistema
 */
export function resolveAgentTargetModel(input: {
  explicitChatOverride?: string | null;
  agentRoute?: AgentRouteEntry | null;
  agentCore?: Partial<AgentCoreRecord> | null;
  agentPreferredModel?: string | null;
  systemDefaultModel?: string | null;
  geminiReady?: boolean;
}): ResolvedAgentModel {
  const fallbackCandidate = String(input.agentCore?.fallback_model || '').trim() || undefined;

  if (!isAutoModelSelection(input.explicitChatOverride)) {
    return {
      requestedModel: String(input.explicitChatOverride).trim(),
      source: 'chat_override',
      fallbackModel: fallbackCandidate,
    };
  }

  const routeModel = String(input.agentRoute?.model || '').trim();
  if (routeModel && !isAutoModelSelection(routeModel) && !(input.geminiReady === false && isGeminiModelName(routeModel))) {
    return {
      requestedModel: routeModel,
      source: 'agent_route',
      fallbackModel: fallbackCandidate,
    };
  }

  const coreModel = String(input.agentCore?.primary_model || '').trim();
  if (coreModel && !isAutoModelSelection(coreModel) && !(input.geminiReady === false && isGeminiModelName(coreModel))) {
    return {
      requestedModel: coreModel,
      source: 'agent_core',
      fallbackModel: fallbackCandidate,
    };
  }
  if (input.agentCore?.primary_provider === 'ollama') {
    return {
      requestedModel: 'calmon-ia:latest',
      source: 'agent_core',
      fallbackModel: fallbackCandidate,
    };
  }

  const preferredModel = String(input.agentPreferredModel || '').trim();
  if (preferredModel && !isAutoModelSelection(preferredModel) && !(input.geminiReady === false && isGeminiModelName(preferredModel))) {
    return {
      requestedModel: preferredModel,
      source: 'agent_preferred',
      fallbackModel: fallbackCandidate,
    };
  }

  const systemDefault = String(input.systemDefaultModel || 'auto').trim() || 'auto';
  return {
    requestedModel: systemDefault,
    source: 'system_default',
    fallbackModel: fallbackCandidate,
  };
}

/**
 * Filtra apenas habilidades aprovadas, não revogadas e vinculadas ao papel do agente.
 */
export function resolveActiveSkillsForAgent(
  skillsList: ActiveSkillRecord[],
  agentRole: string
): ActiveSkillRecord[] {
  if (!Array.isArray(skillsList) || !agentRole) return [];
  return skillsList.filter((sk) => {
    if (!sk || sk.is_approved === false || sk.is_revoked === true) return false;
    const assigned = Array.isArray(sk.assigned_agents) ? sk.assigned_agents : [];
    return assigned.includes(agentRole);
  });
}

/**
 * Mantém a janela recente da conversa dentro de limites seguros de tokens/caracteres.
 * Aplica primeiro a compactação de 2 estágios (truncamento de turnos antigos) e
 * depois a janela deslizante — preservando sempre os turnos mais recentes.
 */
export function normalizeConversationHistory(
  rawMessages: Array<{ role?: string; content?: string }>,
  maxTurns = AGENT_CONTEXT_LIMITS.historyMaxTurns,
  maxChars = AGENT_CONTEXT_LIMITS.historyMaxChars
): ChatHistoryTurn[] {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) return [];
  const valid: ChatHistoryTurn[] = [];
  for (const m of rawMessages) {
    const content = String(m?.content || '').trim();
    if (!content) continue;
    const role = m?.role === 'user' ? 'user' : m?.role === 'assistant' ? 'assistant' : null;
    if (!role) continue;
    valid.push({ role, content: content.slice(0, 2400) });
  }

  // Estágio 1: turnos antigos gigantes são truncados antes da janela recente.
  const compacted = compactHistory(valid, {
    maxTokens: Math.max(256, Math.ceil(Math.max(0, maxChars) / 4)),
    keepRecentTurns: Math.max(1, maxTurns),
    anchorTurns: 0,
    maxCharsPerMessage: 2400,
  });
  const recent = compacted.history.slice(-maxTurns);
  const kept: ChatHistoryTurn[] = [];
  let charBudget = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const turn = recent[i];
    if (charBudget + turn.content.length > maxChars && kept.length > 0) break;
    kept.unshift(turn);
    charBudget += turn.content.length;
  }
  return kept;
}

export interface BuildAgentRuntimeContextInput {
  agent: Pick<
    AgentServerRecord,
    'role' | 'name' | 'proper_name' | 'handle' | 'mission' | 'system_prompt' | 'preferred_model' | 'allowed_tools'
  >;
  agentCore?: Partial<AgentCoreRecord> | null;
  skillsList: ActiveSkillRecord[];
  agentMemories?: Array<Record<string, unknown>>;
  brainMemories?: BrainMemorySearchHit[];
  contextSets?: ContextSetRecord[];
  workspaceProject?: WorkspaceProjectContext | null;
  projectMemories?: Array<Record<string, unknown>>;
  historyMessages?: Array<{ role?: string; content?: string }>;
  agentRoute?: AgentRouteEntry | null;
  /** Seções já montadas por `agentPackagePrompt` (substituem SOUL/MEMORY/SKILL avulsos). */
  agentPackage?: { sections: string[] } | null;
  explicitChatOverride?: string | null;
  systemDefaultModel?: string | null;
  geminiReady?: boolean;
  extraNotes?: string[];
  executionModeHint?: 'plan' | 'ask' | 'auto' | string;
}

export interface ContextBudgetUsage {
  maxTurnChars: number;
  maxTurnTokens: number;
  systemChars: number;
  historyChars: number;
  totalChars: number;
  estimatedTokens: number;
  droppedSectionIds: string[];
  truncatedSectionIds: string[];
}

export interface BuiltAgentRuntimeContext {
  systemInstruction: string;
  skillsUsed: ActiveSkillSummary[];
  history: ChatHistoryTurn[];
  resolvedModel: ResolvedAgentModel;
  /** Quanto do teto agregado do turno foi usado e o que foi cortado. */
  contextBudget: ContextBudgetUsage;
}

const SECTION_PRIORITY = {
  systemPrompt: 100,
  mission: 95,
  executionMode: 92,
  soul: 88,
  activeSkills: 82,
  skillProcedure: 78,
  directives: 72,
  memory: 68,
  projectRules: 62,
  projectIdentity: 58,
  skillIndex: 52,
  references: 48,
  referenceHint: 46,
  brainMemories: 42,
  agentMemories: 36,
  contextSets: 28,
  projectMemories: 22,
  extraNotes: 10,
} as const;

function packageSectionMeta(
  section: string,
  index: number
): { id: string; priority: number; minChars: number } {
  if (/^Identidade do Especialista \(SOUL\.md\)/.test(section)) {
    return { id: 'package:soul', priority: SECTION_PRIORITY.soul, minChars: 400 };
  }
  if (/^Memória do Especialista \(MEMORY\.md\)/.test(section)) {
    return { id: 'package:memory', priority: SECTION_PRIORITY.memory, minChars: 200 };
  }
  if (/^Procedimento Central/.test(section)) {
    return { id: 'package:skill', priority: SECTION_PRIORITY.skillProcedure, minChars: 300 };
  }
  if (/^Referências do Pacote/.test(section)) {
    return { id: 'package:references', priority: SECTION_PRIORITY.references, minChars: 0 };
  }
  if (/^Leia com read_agent_reference/.test(section)) {
    return { id: 'package:referenceHint', priority: SECTION_PRIORITY.referenceHint, minChars: 0 };
  }
  if (/^Índice de Skills/.test(section)) {
    return { id: 'package:skillIndex', priority: SECTION_PRIORITY.skillIndex, minChars: 0 };
  }
  return { id: `package:${index}`, priority: SECTION_PRIORITY.skillProcedure, minChars: 0 };
}

export function buildAgentRuntimeContext(input: BuildAgentRuntimeContextInput): BuiltAgentRuntimeContext {
  const { agent, agentCore } = input;
  const activeSkills = resolveActiveSkillsForAgent(input.skillsList, agent.role);
  const skillsUsed: ActiveSkillSummary[] = activeSkills.map((sk) => ({
    id: sk.id,
    name: sk.name,
    domain: String(sk.domain || 'general'),
    allowed_tools: Array.isArray(sk.allowed_tools) ? sk.allowed_tools : [],
  }));

  const resolvedModel = resolveAgentTargetModel({
    explicitChatOverride: input.explicitChatOverride,
    agentRoute: input.agentRoute,
    agentCore,
    agentPreferredModel: agent.preferred_model,
    systemDefaultModel: input.systemDefaultModel,
    geminiReady: input.geminiReady,
  });

  const drafts: BudgetedSection[] = [];
  const pushSection = (
    id: string,
    content: string,
    priority: number,
    minChars = 0
  ): void => {
    const clean = String(content || '').trim();
    if (clean) drafts.push({ id, content: clean, priority, minChars });
  };

  // 1. Persona e missão base (ambos limitados: são seções de identidade, mas
  // não podem crescer sem teto).
  const basePrompt = String(agent.system_prompt || '').trim();
  if (basePrompt) {
    pushSection(
      'system_prompt',
      capText(basePrompt, AGENT_CONTEXT_LIMITS.systemPromptChars),
      SECTION_PRIORITY.systemPrompt,
      400
    );
  }
  if (agent.mission) {
    pushSection(
      'mission',
      `Missão principal do especialista (${agent.proper_name || agent.name}): ${capText(String(agent.mission), AGENT_CONTEXT_LIMITS.missionChars)}`,
      SECTION_PRIORITY.mission,
      200
    );
  }

  // 2. Núcleo Cognitivo (pacote completo ou SOUL/MEMORY/SKILL avulsos).
  // Os dois caminhos usam as MESMAS constantes de `AGENT_CONTEXT_LIMITS`.
  const packageSections = Array.isArray(input.agentPackage?.sections)
    ? input.agentPackage.sections.filter((section) => String(section || '').trim())
    : [];
  if (packageSections.length > 0) {
    packageSections.forEach((section, index) => {
      const meta = packageSectionMeta(section, index);
      pushSection(meta.id, section, meta.priority, meta.minChars);
    });
  } else {
    const soulMd = String(agentCore?.soul_markdown || '').trim();
    if (soulMd) {
      pushSection(
        'soul',
        `Núcleo de Identidade (SOUL.md):\n${capText(soulMd, AGENT_CONTEXT_LIMITS.soulChars)}`,
        SECTION_PRIORITY.soul,
        400
      );
    }
    const coreMemoryMd = String(agentCore?.memory_markdown || '').trim();
    if (coreMemoryMd) {
      pushSection(
        'memory',
        `Memória Persistente do Agente (MEMORY.md):\n${capText(coreMemoryMd, AGENT_CONTEXT_LIMITS.memoryChars)}`,
        SECTION_PRIORITY.memory,
        200
      );
    }
    const skillMd = String(agentCore?.skill_markdown || '').trim();
    if (skillMd) {
      const essentials = extractSkillEssentials(skillMd);
      if (essentials) {
        pushSection(
          'skill',
          `Procedimento Central do Especialista (SKILL.md — trecho essencial):\n${essentials}`,
          SECTION_PRIORITY.skillProcedure,
          300
        );
      }
    }
  }
  const directives = String((agentCore as Record<string, unknown>)?.system_directives || '').trim();
  if (directives) {
    pushSection(
      'directives',
      `Diretivas Operacionais do Núcleo:\n${capText(directives, AGENT_CONTEXT_LIMITS.directivesChars)}`,
      SECTION_PRIORITY.directives,
      150
    );
  }

  for (const ruleFile of ['.calmonrules', 'CLAUDE.md']) {
    try {
      const full = path.join(process.cwd(), ruleFile);
      if (fs.existsSync(full)) {
        const content = fs.readFileSync(full, 'utf8').trim();
        if (content) {
          pushSection(
            'project_rules',
            `Regras do Projeto (${ruleFile}):\n${capText(content, AGENT_CONTEXT_LIMITS.projectRulesChars)}`,
            SECTION_PRIORITY.projectRules,
            150
          );
          break;
        }
      }
    } catch {
      // ignora erro de leitura opcional
    }
  }

  // 3. Habilidades Ativas Vinculadas (instrução de cada skill limitada).
  if (activeSkills.length > 0) {
    const skillLines = activeSkills.map((sk) => {
      const toolsText =
        Array.isArray(sk.allowed_tools) && sk.allowed_tools.length > 0
          ? ` [Ferramentas: ${sk.allowed_tools.join(', ')}]`
          : '';
      const instr = capText(
        String(sk.instructions || sk.description || '').trim(),
        AGENT_CONTEXT_LIMITS.activeSkillChars
      );
      return `- **${sk.name}** (${sk.domain || 'geral'})${toolsText}: ${instr}`;
    });
    pushSection(
      'active_skills',
      `Habilidades Ativas Vinculadas (aplique estas instruções quando pertinentes ao pedido):\n${skillLines.join('\n')}`,
      SECTION_PRIORITY.activeSkills,
      200
    );
  }

  // 4. Memórias individuais do agente
  if (Array.isArray(input.agentMemories) && input.agentMemories.length > 0) {
    const memLines = input.agentMemories
      .slice(0, AGENT_CONTEXT_LIMITS.agentMemoriesMax)
      .map((m) => {
        const key = String(m.key || m.category || 'nota');
        const content = String(m.content || '').trim();
        return content
          ? `- [${key}] ${content.slice(0, AGENT_CONTEXT_LIMITS.agentMemoryChars)}`
          : '';
      })
      .filter(Boolean);
    if (memLines.length > 0) {
      pushSection(
        'agent_memories',
        `Lembranças Salvas deste Especialista:\n${memLines.join('\n')}`,
        SECTION_PRIORITY.agentMemories
      );
    }
  }

  // 5. Segundo Cérebro
  if (Array.isArray(input.brainMemories) && input.brainMemories.length > 0) {
    const brainLines = input.brainMemories
      .slice(0, AGENT_CONTEXT_LIMITS.brainMemoriesMax)
      .map(
        (h) =>
          `- [${h.memory.layer}] ${h.memory.title}: ${String(h.memory.content).slice(0, AGENT_CONTEXT_LIMITS.brainMemoryChars)}`
      );
    pushSection(
      'brain_memories',
      `Memórias Relevantes do Segundo Cérebro:\n${brainLines.join('\n')}`,
      SECTION_PRIORITY.brainMemories
    );
  }

  // 6. Context Sets permitidos
  if (Array.isArray(input.contextSets) && input.contextSets.length > 0) {
    const packLines = input.contextSets
      .slice(0, AGENT_CONTEXT_LIMITS.contextSetsMax)
      .map(
        (cs) =>
          `- ${cs.name}: ${String(cs.content).slice(0, AGENT_CONTEXT_LIMITS.contextSetChars)}`
      );
    pushSection(
      'context_sets',
      `Context Sets Acoplados:\n${packLines.join('\n')}`,
      SECTION_PRIORITY.contextSets
    );
  }

  // 7. Projeto do Workspace vinculado
  if (input.workspaceProject) {
    const wp = input.workspaceProject;
    const filesHint =
      Array.isArray(wp.files) && wp.files.length > 0
        ? ` | Arquivos principais: ${wp.files.slice(0, 12).join(', ')}`
        : '';
    pushSection(
      'project',
      `Projeto Vinculado: ${wp.name} (${wp.id}${wp.type ? `, ${wp.type}` : ''}) — ${capText(
        String(wp.description || 'Workspace ativo'),
        AGENT_CONTEXT_LIMITS.projectDescriptionChars
      )}${filesHint}`,
      SECTION_PRIORITY.projectIdentity,
      120
    );
    if (Array.isArray(input.projectMemories) && input.projectMemories.length > 0) {
      const lines = input.projectMemories
        .slice(0, AGENT_CONTEXT_LIMITS.projectMemoriesMax)
        .map((pm) => {
          const content = String(pm.content || '').trim();
          return content
            ? `- Diretriz do projeto [${pm.key || pm.category || 'regra'}]: ${capText(
                content,
                AGENT_CONTEXT_LIMITS.projectMemoryChars
              )}`
            : '';
        })
        .filter(Boolean);
      if (lines.length > 0) {
        pushSection(
          'project_memories',
          `Diretrizes do Projeto Vinculado:\n${lines.join('\n')}`,
          SECTION_PRIORITY.projectMemories
        );
      }
    }
  }

  // 8. Modo operacional (Playground: plan / ask / auto)
  if (input.executionModeHint === 'plan') {
    pushSection(
      'execution_mode',
      'MODO OPERACIONAL: PLANO (somente análise, arquitetura e plano de ação; não execute alterações destrutivas).',
      SECTION_PRIORITY.executionMode
    );
  } else if (input.executionModeHint === 'ask') {
    pushSection(
      'execution_mode',
      'MODO OPERACIONAL: ASSISTIDO (explique cada passo crítico antes de sugerir alterações sensíveis).',
      SECTION_PRIORITY.executionMode
    );
  } else if (input.executionModeHint === 'auto') {
    pushSection(
      'execution_mode',
      'MODO OPERACIONAL: AUTÔNOMO (entregue solução direta, completa e acionável dentro das ferramentas permitidas).',
      SECTION_PRIORITY.executionMode
    );
  }

  // 9. Notas extras (ex.: plano multi-agente ou contexto adicional)
  if (Array.isArray(input.extraNotes)) {
    input.extraNotes.forEach((note, index) => {
      pushSection(
        `extra_note:${index}`,
        capText(String(note || ''), AGENT_CONTEXT_LIMITS.noteChars),
        SECTION_PRIORITY.extraNotes
      );
    });
  }

  // 10. Histórico: cortado do mais antigo para o mais novo, com teto próprio.
  //     O espaço restante do teto agregado é o que sobra para as seções estáticas.
  const history = normalizeConversationHistory(input.historyMessages || []);
  const historyChars = history.reduce((total, turn) => total + turn.content.length, 0);
  const fitted = fitSectionsToBudget(
    drafts,
    Math.max(0, AGENT_CONTEXT_LIMITS.maxTurnChars - historyChars)
  );
  const systemInstruction = fitted.sections.map((section) => section.content).join('\n\n');
  const totalChars = systemInstruction.length + historyChars;

  return {
    systemInstruction,
    skillsUsed,
    history,
    resolvedModel,
    contextBudget: {
      maxTurnChars: AGENT_CONTEXT_LIMITS.maxTurnChars,
      maxTurnTokens: AGENT_CONTEXT_LIMITS.maxTurnTokens,
      systemChars: systemInstruction.length,
      historyChars,
      totalChars,
      // Estimativa (~4 caracteres/token): não é a contagem do provedor.
      estimatedTokens: Math.ceil(totalChars / 4),
      droppedSectionIds: fitted.dropped,
      truncatedSectionIds: fitted.truncated,
    },
  };
}
