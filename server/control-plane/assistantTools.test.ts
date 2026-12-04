import test from 'node:test';
import assert from 'node:assert/strict';
import { Type } from '@google/genai';
import {
  MODEL_EXCLUDED_CAPABILITIES,
  buildAssistantToolPack,
  buildToolNameMap,
  executeAssistantTool,
  jsonSchemaToGeminiSchema,
} from './assistantTools.ts';
import { listCapabilities } from './capabilities.ts';
import { resetControlPlaneState } from './state.ts';
import type { ToolContext } from './types.ts';

function ctx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    requestId: 'req_tool_test',
    actor: 'tester',
    userId: 'u1',
    role: 'admin',
    source: 'chat',
    autonomy: 'autonomous',
    scopes: ['*'],
    sessionId: 's1',
    ...overrides,
  };
}

test('nomes de ferramenta são estáveis, únicos e compatíveis com provedores', () => {
  const map = buildToolNameMap(['studio.navigation.open', 'live.open', 'studio.navigation.open']);
  assert.equal(map.get('studio.navigation.open'), 'studio_navigation_open');
  assert.equal(map.get('live.open'), 'live_open');
  for (const name of map.values()) {
    assert.match(name, /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/);
  }

  const collision = buildToolNameMap(['a.b', 'a-b', 'a_b']);
  assert.equal(new Set(collision.values()).size, 3);
});

test('JSON Schema do Zod vira Schema do Gemini sem metadados inválidos', () => {
  const schema = jsonSchemaToGeminiSchema({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: {
      mode: { type: 'string', enum: ['balanced', 'eco'], description: 'Modo alvo' },
      count: { type: 'integer' },
      items: { type: 'array', items: { type: 'string' } },
      optional: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    },
    required: ['mode'],
    additionalProperties: false,
  });

  assert.equal(schema.type, Type.OBJECT);
  assert.deepEqual(Object.keys(schema.properties || {}).sort(), ['count', 'items', 'mode', 'optional']);
  assert.equal(schema.properties?.mode.description, 'Modo alvo');
  assert.deepEqual(schema.properties?.mode.enum, ['balanced', 'eco']);
  assert.equal(schema.properties?.count.type, Type.INTEGER);
  assert.equal(schema.properties?.items.items?.type, Type.STRING);
  assert.equal(schema.properties?.optional.type, Type.STRING);
  assert.deepEqual(schema.required, ['mode']);
});

test('pacote não expõe capacidades de autoelevação ou contenção global', () => {
  const pack = buildAssistantToolPack(ctx());
  const exposed = new Set(pack.capabilityByTool.values());
  for (const blocked of MODEL_EXCLUDED_CAPABILITIES) {
    assert.equal(exposed.has(blocked), false, `${blocked} não deveria estar exposta`);
  }
  assert.equal(pack.declarations.length, pack.capabilityByTool.size);
  assert.ok(pack.declarations.length >= 50);
  assert.ok(pack.declarations.every((declaration) => declaration.name && declaration.description));
});

test('executor de leitura chama o gateway e devolve resumo + dados', async () => {
  resetControlPlaneState();
  const pack = buildAssistantToolPack(ctx());
  const toolName = pack.toolByCapability.get('studio.navigation.list');
  assert.ok(toolName);

  const result = await pack.execute(toolName as string, {});
  assert.equal(result.data.status, 'executed');
  assert.equal(result.data.capabilityId, 'studio.navigation.list');
  assert.match(result.summary, /módulos/i);
  assert.ok(Array.isArray((result.data.output as { modules?: unknown[] })?.modules));
});

test('executor respeita a política: somente leitura não escreve', async () => {
  resetControlPlaneState();
  const readOnly = ctx({ role: 'auditor', autonomy: 'read_only', scopes: ['studio:read'] });
  const result = await executeAssistantTool('studio_media_pause', {}, readOnly);
  assert.equal(result.data.status, 'denied');
  assert.match(String(result.data.error || ''), /Escopo insuficiente/i);
  assert.match(result.summary, /negada/i);
});

test('executor converte ação destrutiva em pedido de aprovação', async () => {
  resetControlPlaneState();
  const result = await executeAssistantTool('studio_knowledge_forget', { memory_id: 'mem_inexistente' }, ctx());
  assert.equal(result.data.status, 'pending_approval');
  assert.ok(result.data.approvalId);
  assert.match(result.summary, /Aprovação necessária/);
  assert.match(result.summary, /Nada foi executado/);
});

test('ferramenta desconhecida falha sem tocar no gateway', async () => {
  const result = await executeAssistantTool('nao_existe', {}, ctx());
  assert.equal(result.data.status, 'failed');
  assert.equal(result.data.error, 'unknown_tool');
  assert.match(result.summary, /desconhecida/i);
});

test('catálogo do executor cobre exatamente as capacidades expostas', () => {
  const pack = buildAssistantToolPack(ctx());
  const expected = listCapabilities()
    .map((capability) => capability.id)
    .filter((id) => !MODEL_EXCLUDED_CAPABILITIES.has(id));
  assert.deepEqual(
    Array.from(pack.capabilityByTool.values()).sort(),
    expected.sort()
  );
});
