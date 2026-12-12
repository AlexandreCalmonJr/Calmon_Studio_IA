import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDER_TOOL_SUPPORT,
  externalToolsEnabled,
  providerSupportsTools,
  toolSupportForProvider,
} from './providerCapabilities.ts';
import { buildAssistantSystemInstruction } from '../maestro/assistantLlm.ts';

test('matriz: Gemini, Anthropic e OpenAI-compatible têm tools nativas', () => {
  assert.equal(toolSupportForProvider('gemini'), 'native');
  assert.equal(toolSupportForProvider('ollama'), 'none');
  assert.equal(toolSupportForProvider('anthropic'), 'native');
  assert.equal(toolSupportForProvider('openai-compatible'), 'native');
});

test('flag: ferramentas externas só com ASSISTANT_EXTERNAL_TOOLS=1', () => {
  assert.equal(externalToolsEnabled({}), false);
  assert.equal(externalToolsEnabled({ ASSISTANT_EXTERNAL_TOOLS: '0' }), false);
  assert.equal(externalToolsEnabled({ ASSISTANT_EXTERNAL_TOOLS: '1' }), true);
  assert.equal(externalToolsEnabled({ ASSISTANT_EXTERNAL_TOOLS: ' 1 ' }), true);
});

test('matriz: provedor desconhecido ou vazio não tem tools', () => {
  assert.equal(toolSupportForProvider(undefined), 'none');
  assert.equal(toolSupportForProvider(''), 'none');
  assert.equal(toolSupportForProvider('  GEMINI '), 'native');
  assert.equal(providerSupportsTools('gemini'), true);
  assert.equal(providerSupportsTools('ollama'), false);
  assert.equal(providerSupportsTools('openai'), true);
  assert.equal(providerSupportsTools('deepseek'), true);
  assert.equal(toolSupportForProvider('ollama'), 'none');
  assert.deepEqual(Object.keys(PROVIDER_TOOL_SUPPORT).sort(), [
    'anthropic',
    'custom',
    'deepseek',
    'gemini',
    'groq',
    'nvidia',
    'ollama',
    'openai',
    'openai-compatible',
    'openrouter',
    'xai',
  ]);
});

test('instrução do sistema só promete ferramentas quando elas existem', () => {
  const withTools = buildAssistantSystemInstruction({ toolsEnabled: true });
  const withoutTools = buildAssistantSystemInstruction({ toolsEnabled: false });
  assert.match(withTools, /ferramentas declaradas/i);
  assert.doesNotMatch(withoutTools, /ferramentas declaradas/i);
});
