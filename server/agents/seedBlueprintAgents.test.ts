import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  BLUEPRINT_SEEDED_NAMESPACE,
  blueprintAgentRecord,
  ensureBlueprintAgents,
} from './seedBlueprintAgents.ts';
import type { AgentBlueprint } from './agentBlueprints.generated.ts';
import type { AgentServerRecord } from '../state/serverState.ts';

const blueprint = (name: string, handle = ''): AgentBlueprint => ({
  id: name.toLowerCase(),
  version: 1,
  domain: 'teste',
  name,
  handle,
  soul_markdown: `# SOUL — ${name}\n\n## Missão\nMissão de ${name}.\n`,
  memory_markdown: '',
  skill_markdown: '',
  references: [],
});

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-blueprints-'));
  return createLocalSqliteBrainStore({ dataDir: dir });
}

test('blueprintAgentRecord monta o registro do diretório a partir do blueprint', () => {
  const record = blueprintAgentRecord('research_analyst', blueprint('Atlas'));
  assert.equal(record.role, 'research_analyst');
  assert.equal(record.proper_name, 'Atlas');
  assert.equal(record.handle, '@atlas');
  assert.equal(record.mission, 'Missão de Atlas.');
  assert.equal(record.preferred_model, 'auto');
  assert.equal(record.routing_policy, 'auto_hybrid');
  assert.equal(record.autonomy_level, 'ask_approval');
  assert.match(record.system_prompt, /SOUL — Atlas/);
  assert.equal(record.is_custom, false);
});

test('ensureBlueprintAgents semeia todos os papéis uma vez e persiste', () => {
  const store = tempStore();
  const agents: AgentServerRecord[] = [];
  const blueprints = {
    alpha_agent: blueprint('Alfa'),
    beta_agent: blueprint('Beta', '@beta-custom'),
    gamma_agent: blueprint('Gama'),
  };

  const first = ensureBlueprintAgents(store, { agents, blueprints });
  assert.deepEqual(first.added.sort(), ['alpha_agent', 'beta_agent', 'gamma_agent']);
  assert.equal(first.total, 3);
  assert.equal(agents.length, 3);
  assert.equal(agents.find((a) => a.role === 'beta_agent')?.handle, '@beta-custom');

  const savedList = store.loadStateNamespace<AgentServerRecord[]>('agents_list');
  assert.equal(savedList?.length, 3);
  const savedRoles = store.loadStateNamespace<string[]>(BLUEPRINT_SEEDED_NAMESPACE);
  assert.deepEqual(savedRoles?.sort(), ['alpha_agent', 'beta_agent', 'gamma_agent']);

  const second = ensureBlueprintAgents(store, { agents, blueprints });
  assert.deepEqual(second.added, []);
  assert.equal(agents.length, 3);
});

test('ensureBlueprintAgents não duplica papel existente nem ressuscita excluído', () => {
  const store = tempStore();
  const existing = blueprintAgentRecord('alpha_agent', blueprint('Alfa'));
  const agents: AgentServerRecord[] = [existing];
  const blueprints = { alpha_agent: blueprint('Alfa'), beta_agent: blueprint('Beta') };

  const first = ensureBlueprintAgents(store, { agents, blueprints });
  assert.deepEqual(first.added, ['beta_agent']);
  assert.equal(agents.filter((a) => a.role === 'alpha_agent').length, 1);

  // Usuário exclui o beta: o marcador impede que ele volte.
  const withoutBeta = agents.filter((a) => a.role !== 'beta_agent');
  const second = ensureBlueprintAgents(store, { agents: withoutBeta, blueprints });
  assert.deepEqual(second.added, []);
  assert.equal(withoutBeta.some((a) => a.role === 'beta_agent'), false);
});
