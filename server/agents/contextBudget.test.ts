import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_CONTEXT_LIMITS,
  fitSectionsToBudget,
  type BudgetedSection,
} from './contextBudget.ts';
import { AGENT_PACKAGE_LIMITS, buildAgentPackagePrompt } from './agentPackagePrompt.ts';
import { buildAgentRuntimeContext, extractSkillEssentials } from './agentRuntime.ts';

const BASE_AGENT = {
  role: 'english_tutor',
  name: 'Professora',
  proper_name: 'Clara',
  handle: '@clara',
  mission: 'Ensinar inglês.',
  system_prompt: 'Persona base.',
  preferred_model: 'gemini-3.1-flash-lite',
  allowed_tools: [],
};

const SKILL_MD = [
  '---',
  'name: english',
  'description: Conversação.',
  '---',
  '',
  '## When to use',
  `- ${'contexto '.repeat(600)}`,
  '',
  '## Decision rules',
  '- Corrija com exemplos.',
].join('\n');

function sectionStartingWith(text: string, prefix: string): string {
  const section = text.split('\n\n').find((entry) => entry.startsWith(prefix));
  assert.ok(section, `seção ${prefix} ausente`);
  return section as string;
}

test('limites vêm de uma fonte única para pacote e runtime', () => {
  assert.equal(AGENT_PACKAGE_LIMITS.soulChars, AGENT_CONTEXT_LIMITS.soulChars);
  assert.equal(AGENT_PACKAGE_LIMITS.memoryChars, AGENT_CONTEXT_LIMITS.memoryChars);
  assert.equal(AGENT_PACKAGE_LIMITS.skillEssentialsChars, AGENT_CONTEXT_LIMITS.skillEssentialsChars);
  assert.equal(AGENT_PACKAGE_LIMITS.skillBodyChars, AGENT_CONTEXT_LIMITS.skillBodyChars);
  assert.equal(AGENT_PACKAGE_LIMITS.skillIndexChars, AGENT_CONTEXT_LIMITS.skillIndexChars);
  assert.equal(AGENT_PACKAGE_LIMITS.referencesIndexChars, AGENT_CONTEXT_LIMITS.referencesIndexChars);
  // O teto agregado é uma estimativa declarada (~4 chars/token), não contagem do provedor.
  assert.equal(AGENT_CONTEXT_LIMITS.maxTurnChars, AGENT_CONTEXT_LIMITS.maxTurnTokens * 4);
  assert.equal(extractSkillEssentials(SKILL_MD).length <= AGENT_CONTEXT_LIMITS.skillEssentialsChars + 40, true);
});

test('fitSectionsToBudget respeita o teto e corta menor prioridade primeiro', () => {
  const sections: BudgetedSection[] = [
    { id: 'identity', content: 'I'.repeat(1_000), priority: 100, minChars: 200 },
    { id: 'memory', content: 'M'.repeat(1_000), priority: 50, minChars: 100 },
    { id: 'notes', content: 'N'.repeat(2_000), priority: 10 },
  ];

  const first = fitSectionsToBudget(sections, 2_500);
  assert.ok(first.totalChars <= 2_500);
  assert.ok(first.sections.some((section) => section.id === 'identity'));
  assert.ok(first.truncated.includes('notes'));
  // Determinístico: mesma entrada, mesma saída.
  assert.deepEqual(fitSectionsToBudget(sections, 2_500), first);

  const tighter = fitSectionsToBudget(sections, 1_500);
  assert.ok(tighter.totalChars <= 1_500);
  assert.ok(tighter.dropped.includes('notes'));
  assert.ok(tighter.sections.some((section) => section.id === 'identity'));
});

test('SOUL, MEMORY e SKILL recebem o mesmo limite no caminho do pacote e no avulso', () => {
  const longSoul = `SOUL_MARKER ${'s'.repeat(5_000)}`;
  const longMemory = `MEMORY_MARKER ${'m'.repeat(3_000)}`;
  const agentPackage = buildAgentPackagePrompt({
    prompt: 'oi',
    soul_markdown: longSoul,
    memory_markdown: longMemory,
    skill_markdown: SKILL_MD,
  });

  const viaPackage = buildAgentRuntimeContext({
    agent: BASE_AGENT,
    agentCore: {},
    skillsList: [],
    agentPackage,
  });
  const viaCore = buildAgentRuntimeContext({
    agent: BASE_AGENT,
    agentCore: {
      soul_markdown: longSoul,
      memory_markdown: longMemory,
      skill_markdown: SKILL_MD,
    },
    skillsList: [],
  });

  const soulPackage = sectionStartingWith(viaPackage.systemInstruction, 'Identidade do Especialista (SOUL.md)');
  const soulCore = sectionStartingWith(viaCore.systemInstruction, 'Núcleo de Identidade (SOUL.md)');
  const soulPackageBody = soulPackage.slice(soulPackage.indexOf('\n') + 1);
  const soulCoreBody = soulCore.slice(soulCore.indexOf('\n') + 1);
  assert.equal(soulPackageBody, soulCoreBody);
  assert.ok(soulPackageBody.length <= AGENT_CONTEXT_LIMITS.soulChars + 10);
  assert.match(soulPackageBody, /^SOUL_MARKER/);

  const memoryPackage = sectionStartingWith(viaPackage.systemInstruction, 'Memória do Especialista (MEMORY.md)');
  const memoryCore = sectionStartingWith(viaCore.systemInstruction, 'Memória Persistente do Agente (MEMORY.md)');
  const memoryPackageBody = memoryPackage.slice(memoryPackage.indexOf('\n') + 1);
  const memoryCoreBody = memoryCore.slice(memoryCore.indexOf('\n') + 1);
  assert.equal(memoryPackageBody, memoryCoreBody);
  assert.ok(memoryPackageBody.length <= AGENT_CONTEXT_LIMITS.memoryChars + 10);
});

test('teto agregado por turno cobre system + pacote + histórico', () => {
  const skills = Array.from({ length: 6 }, (_, index) => ({
    id: `sk_${index}`,
    name: `Skill ${index}`,
    domain: 'studies',
    assigned_agents: ['english_tutor'],
    allowed_tools: ['read_file'],
    is_approved: true,
    is_revoked: false,
    instructions: 'instrução longa '.repeat(200),
  }));
  const context = buildAgentRuntimeContext({
    agent: {
      ...BASE_AGENT,
      system_prompt: 'PERSONA_INICIAL '.repeat(1_000),
      mission: 'MISSÃO '.repeat(1_000),
    },
    agentCore: {
      soul_markdown: 'SOUL '.repeat(2_000),
      memory_markdown: 'MEMORY '.repeat(2_000),
      skill_markdown: SKILL_MD,
      system_directives: 'DIRETIVA '.repeat(500),
    },
    skillsList: skills,
    agentMemories: Array.from({ length: 20 }, (_, index) => ({
      key: `k${index}`,
      content: 'memória '.repeat(100),
    })),
    brainMemories: Array.from({ length: 20 }, (_, index) => ({
      memory: {
        id: `b${index}`,
        layer: 'episodic',
        title: `Título ${index}`,
        content: 'conteúdo '.repeat(100),
      },
      score: 0.5,
    })) as never,
    contextSets: Array.from({ length: 6 }, (_, index) => ({
      id: `ctx_${index}`,
      name: `Pack ${index}`,
      content: 'pack '.repeat(500),
      allowed_agents: ['*'],
    })) as never,
    workspaceProject: {
      id: 'proj_1',
      name: 'Projeto',
      description: 'descrição '.repeat(500),
      files: ['a.ts'],
    },
    projectMemories: Array.from({ length: 10 }, (_, index) => ({
      key: `pm${index}`,
      content: 'diretriz '.repeat(100),
    })),
    historyMessages: Array.from({ length: 40 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `turno ${index} `.repeat(500),
    })),
    extraNotes: Array.from({ length: 50 }, (_, index) => `NOTA_${index} `.repeat(100)),
    executionModeHint: 'auto',
  });

  assert.ok(context.contextBudget.totalChars <= AGENT_CONTEXT_LIMITS.maxTurnChars);
  assert.ok(context.contextBudget.estimatedTokens <= AGENT_CONTEXT_LIMITS.maxTurnTokens);
  assert.equal(
    context.contextBudget.totalChars,
    context.systemInstruction.length + context.contextBudget.historyChars
  );
  // Identidade é preservada; notas de menor prioridade são cortadas.
  assert.match(context.systemInstruction, /^PERSONA_INICIAL/);
  assert.match(context.systemInstruction, /Missão principal do especialista/);
  assert.match(context.systemInstruction, /SOUL/);
  assert.ok(
    context.contextBudget.droppedSectionIds.length > 0 ||
      context.contextBudget.truncatedSectionIds.length > 0
  );
  assert.ok(context.history.length <= AGENT_CONTEXT_LIMITS.historyMaxTurns);
});
