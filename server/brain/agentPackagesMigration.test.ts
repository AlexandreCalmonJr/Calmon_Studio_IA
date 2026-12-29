import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalSqliteBrainStore } from './sqliteBrainStore.ts';
import { buildDefaultAgentCore, type AgentCoreConfig, type AgentCorePatch } from '../../frontend-antigo/services/agents/agentCoreEngine.ts';
import { seedAgentPackagesForOwner, type AgentPackageSeedReferenceInput } from './agentPackagesMigration.ts';
import type { AgentBlueprint } from '../agents/agentBlueprints.generated.ts';

function fakeBlueprint(version = 1): Record<string, AgentBlueprint> {
  return {
    chef_nutricao: {
      id: 'chef_nutricao',
      version,
      domain: 'dia_a_dia',
      name: 'Chef Gael',
      handle: '@gael',
      soul_markdown: '# SOUL — Chef Gael\n\n## Identidade\nChef prático.',
      memory_markdown: '# MEMORY — Chef Gael\n\n## Fatos duráveis\n- Cozinha para 2.',
      skill_markdown: '---\nname: chef-nutricao\ndescription: Receitas práticas. Use quando pedir receita.\n---\n\n# Chef Gael\n\n## Gotchas\n- Forno varia.',
      references: [
        {
          path: 'references/recipe_planner.md',
          title: 'Receitas com a Geladeira',
          when_to_load: 'Quando faltar repertório.',
          content: '# Referência — Receitas\n',
        },
      ],
    },
  };
}

function makeCore(overrides: Partial<AgentCoreConfig> = {}): AgentCoreConfig {
  return {
    ...buildDefaultAgentCore('chef_nutricao', { proper_name: 'Chef Gael' }),
    ...overrides,
  };
}

function makeFakeStore(cores: AgentCoreConfig[]) {
  const calls: Array<{ role: string; patch: AgentCorePatch; marked: boolean | undefined }> = [];
  const marks: string[] = [];
  const store = {
    listAgentCores: () => cores,
    upsertAgentCore: (
      _owner: string,
      role: string,
      patch: AgentCorePatch,
      _meta?: unknown,
      options?: { markCustomized?: boolean }
    ) => {
      calls.push({ role, patch, marked: options?.markCustomized });
      return { ...cores[0], ...patch } as AgentCoreConfig;
    },
    markCustomized: (_owner: string, role: string) => {
      marks.push(role);
    },
  };
  return { store, calls, marks };
}

function makeFakeReferences(existing = 0) {
  const replaced: Array<{ role: string; inputs: AgentPackageSeedReferenceInput[] }> = [];
  return {
    replaced,
    repo: {
      countReferences: () => existing,
      replaceReferences: (_owner: string, role: string, inputs: AgentPackageSeedReferenceInput[]) => {
        replaced.push({ role, inputs });
        return inputs;
      },
    },
  };
}

test('semeia pacote e referências em núcleo sem SKILL.md', () => {
  const core = makeCore();
  const { store, calls } = makeFakeStore([core]);
  const references = makeFakeReferences(0);

  const result = seedAgentPackagesForOwner('admin', {
    store,
    references: references.repo,
    blueprints: fakeBlueprint(1),
  });

  assert.equal(result.scanned, 1);
  assert.equal(result.seeded, 1);
  assert.equal(result.referencesSeeded, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].marked, false);
  assert.equal(calls[0].patch.blueprint_id, 'chef_nutricao');
  assert.equal(calls[0].patch.blueprint_version, 1);
  assert.match(String(calls[0].patch.skill_markdown), /name: chef-nutricao/);
  assert.equal(references.replaced[0].inputs[0].path, 'references/recipe_planner.md');
});

test('preserva núcleo antigo com persona própria e marca como customizado', () => {
  const core = makeCore({
    soul_markdown: '# SOUL — Chef Gael\n\n## Identidade\nMinha persona antiga, escrita à mão.\n',
    memory_markdown: '# MEMORY — Chef Gael\n\n## Fatos duráveis\n- Prefere forno a lenha.\n',
  });
  const { store, calls, marks } = makeFakeStore([core]);
  const references = makeFakeReferences(0);

  const result = seedAgentPackagesForOwner('admin', {
    store,
    references: references.repo,
    blueprints: fakeBlueprint(1),
  });

  assert.equal(result.seeded, 0);
  assert.equal(result.preservedLegacy, 1);
  assert.equal(calls.length, 0);
  assert.deepEqual(marks, ['chef_nutricao']);
  // Referências entram mesmo com persona preservada: são conhecimento, não identidade.
  assert.equal(result.referencesSeeded, 1);
});

test('núcleo com SOUL padrão continua recebendo o blueprint', () => {
  const core = makeCore();
  const { store, calls, marks } = makeFakeStore([core]);

  const result = seedAgentPackagesForOwner('admin', {
    store,
    blueprints: fakeBlueprint(1),
  });

  assert.equal(result.seeded, 1);
  assert.equal(result.preservedLegacy, 0);
  assert.equal(calls.length, 1);
  assert.equal(marks.length, 0);
});

test('preserva pacote customizado pelo usuário', () => {
  const core = makeCore({
    skill_markdown: 'conteúdo do usuário',
    customized_at: '2026-12-11T10:00:00.000Z',
    blueprint_version: 1,
  });
  const { store, calls } = makeFakeStore([core]);
  const references = makeFakeReferences(2);

  const result = seedAgentPackagesForOwner('admin', {
    store,
    references: references.repo,
    blueprints: fakeBlueprint(1),
  });

  assert.equal(result.seeded, 0);
  assert.equal(result.skippedCustomized, 1);
  assert.equal(calls.length, 0);
  assert.equal(references.replaced.length, 0);
});

test('atualiza blueprint mais novo quando o pacote não foi customizado', () => {
  const core = makeCore({ skill_markdown: 'pacote antigo', blueprint_version: 1 });
  const { store, calls } = makeFakeStore([core]);

  const result = seedAgentPackagesForOwner('admin', {
    store,
    blueprints: fakeBlueprint(2),
  });

  assert.equal(result.refreshed, 1);
  assert.equal(result.seeded, 0);
  assert.equal(calls[0].patch.blueprint_version, 2);
});

test('force aplica sobre pacote customizado', () => {
  const core = makeCore({ skill_markdown: 'conteúdo do usuário', customized_at: '2026-12-11T10:00:00.000Z' });
  const { store, calls } = makeFakeStore([core]);

  const result = seedAgentPackagesForOwner('admin', {
    store,
    blueprints: fakeBlueprint(1),
    force: true,
  });

  assert.equal(result.seeded + result.refreshed, 1);
  assert.equal(calls.length, 1);
});

test('não semeia referências quando o agente já tem alguma', () => {
  const core = makeCore();
  const { store } = makeFakeStore([core]);
  const references = makeFakeReferences(3);

  const result = seedAgentPackagesForOwner('admin', {
    store,
    references: references.repo,
    blueprints: fakeBlueprint(1),
  });

  assert.equal(result.referencesSeeded, 0);
  assert.equal(references.replaced.length, 0);
});

test('ignora agente sem blueprint correspondente', () => {
  const core = makeCore({ agent_role: 'agente_desconhecido' });
  const { store, calls } = makeFakeStore([core]);

  const result = seedAgentPackagesForOwner('admin', {
    store,
    blueprints: fakeBlueprint(1),
  });

  assert.equal(result.scanned, 1);
  assert.equal(result.seeded, 0);
  assert.equal(calls.length, 0);
});

test('LocalSqliteBrainStore semeia pacote e referências reais de chef_nutricao', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-agent-pack-'));
  try {
    const store = createLocalSqliteBrainStore({ dataDir: tempDir });
    store.getAgentCore('admin', 'chef_nutricao', { proper_name: 'Chef Gael' });

    const first = store.seedAgentPackagesForOwner('admin');
    assert.ok(first.seeded >= 1);
    assert.ok(first.referencesSeeded >= 4);

    const core = store.getAgentCore('admin', 'chef_nutricao');
    assert.match(core.skill_markdown, /name: chef-nutricao/);
    assert.equal(core.blueprint_id, 'chef_nutricao');
    assert.equal(core.blueprint_version, 1);
    assert.equal(core.customized_at, null);

    const references = store.listAgentReferences('admin', 'chef_nutricao');
    assert.equal(references.length, 4);
    assert.ok(references.some((ref) => ref.path === 'references/recipe_planner.md'));

    const skillFile = path.join(tempDir, 'workspaces', 'u_admin', 'agent_chef_nutricao', 'SKILL.md');
    assert.equal(fs.existsSync(skillFile), true);
    assert.match(fs.readFileSync(skillFile, 'utf8'), /Chef Gael/);
    const referenceFile = path.join(
      tempDir,
      'workspaces',
      'u_admin',
      'agent_chef_nutricao',
      'references',
      'recipe_planner.md'
    );
    assert.equal(fs.existsSync(referenceFile), true);

    const second = store.seedAgentPackagesForOwner('admin');
    assert.equal(second.seeded, 0);
    assert.equal(second.referencesSeeded, 0);

    // Núcleo antigo com persona própria: preservado e marcado como customizado.
    store.getAgentCore('admin', 'english_tutor', { proper_name: 'Clara' });
    const db = store.getDatabaseHandle();
    db.prepare(
      "UPDATE agent_cores SET soul_markdown = ?, customized_at = NULL, blueprint_id = NULL WHERE owner_user_id = 'admin' AND agent_role = 'english_tutor'"
    ).run('# SOUL — Clara\n\n## Identidade\nPersona escrita pelo usuário.\n');

    const third = store.seedAgentPackagesForOwner('admin');
    assert.equal(third.preservedLegacy, 1);
    const legacy = store.getAgentCore('admin', 'english_tutor');
    assert.match(legacy.soul_markdown, /Persona escrita pelo usuário/);
    assert.equal(legacy.skill_markdown, '');
    assert.ok(legacy.customized_at);
    store.close();
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
