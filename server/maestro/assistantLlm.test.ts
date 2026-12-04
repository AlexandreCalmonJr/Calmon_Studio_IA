import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request } from 'express';
import { createLocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { serverState } from '../state/serverState.ts';
import { EXTERNAL_PROVIDER_IDS, EXTERNAL_PROVIDERS } from '../providers/providerEngine.ts';
import {
  ASSISTANT_LLM_TIMEOUT_MS,
  buildAssistantSystemInstruction,
  generateAssistantReply,
  isAssistantLlmAvailable,
  normalizeAssistantHistory,
} from './assistantLlm.ts';

const PROVIDER_ENV_KEYS = EXTERNAL_PROVIDER_IDS.map((id) => EXTERNAL_PROVIDERS[id].envVar);
const MANAGED_ENV_KEYS = ['GEMINI_API_KEY', ...PROVIDER_ENV_KEYS] as const;

function createTempStore(t: { after: (fn: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-assistant-llm-'));
  const store = createLocalSqliteBrainStore({ dataDir: dir });
  t.after(() => {
    try {
      store.close();
    } catch {
      // store já encerrado
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows pode manter handles do SQLite por alguns ms; o diretório é temp.
    }
  });
  return store;
}

function emptyRequest(): Request {
  return { headers: {}, secure: false } as unknown as Request;
}

test('buildAssistantSystemInstruction define identidade, idioma e limites de segurança', () => {
  const prompt = buildAssistantSystemInstruction({
    assistantName: 'Calmon',
    specialistLabelPt: 'Economia',
  });
  assert.match(prompt, /Calmon/);
  assert.match(prompt, /português do Brasil/);
  assert.match(prompt, /Não invente/);
  assert.match(prompt, /Nunca afirme que executou uma ação/);
  assert.match(prompt, /Especialista em contexto: Economia/);
});

test('buildAssistantSystemInstruction avisa sobre ferramentas e status de execução', () => {
  const prompt = buildAssistantSystemInstruction({ assistantName: 'Calmon', toolsEnabled: true });
  assert.match(prompt, /chamar ferramentas/);
  assert.match(prompt, /pending_approval/);
  assert.match(prompt, /denied/);
  assert.doesNotMatch(
    buildAssistantSystemInstruction({ assistantName: 'Calmon', toolsEnabled: false }),
    /chamar ferramentas/
  );
});

test('normalizeAssistantHistory descarta entradas inválidas e mantém as últimas interações', () => {
  const turns = Array.from({ length: 20 }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `turno ${index}`,
  }));
  const normalized = normalizeAssistantHistory(
    [
      { role: 'system', content: 'ignorado' },
      { role: 'user', content: '   ' },
      null,
      'texto',
      ...turns,
    ],
    6
  );
  assert.equal(normalized.length, 6);
  assert.equal(normalized[0].content, 'turno 14');
  assert.equal(normalized[5].content, 'turno 19');
  assert.ok(normalized.every((turn) => turn.role === 'user' || turn.role === 'assistant'));
});

test('normalizeAssistantHistory limita o tamanho de cada mensagem', () => {
  const normalized = normalizeAssistantHistory([
    { role: 'user', content: 'x'.repeat(10_000) },
  ]);
  assert.equal(normalized.length, 1);
  assert.ok(normalized[0].content.length <= 8_000);
});

test('isAssistantLlmAvailable é falso sem Gemini, sem Ollama e sem credencial externa', (t) => {
  const store = createTempStore(t);
  const original = new Map<string, string | undefined>();
  for (const key of MANAGED_ENV_KEYS) {
    original.set(key, process.env[key]);
    delete process.env[key];
  }
  const prevGemini = serverState.providerConnectivity.gemini_connected;
  const prevOllama = serverState.providerConnectivity.ollama_connected;
  serverState.providerConnectivity.gemini_connected = false;
  serverState.providerConnectivity.ollama_connected = false;

  t.after(() => {
    serverState.providerConnectivity.gemini_connected = prevGemini;
    serverState.providerConnectivity.ollama_connected = prevOllama;
    for (const key of MANAGED_ENV_KEYS) {
      const value = original.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  assert.equal(isAssistantLlmAvailable(emptyRequest(), store, 'admin'), false);
});

test('generateAssistantReply nunca chama provedor em modo air_gapped', async (t) => {
  const store = createTempStore(t);
  const reply = await generateAssistantReply({
    req: emptyRequest(),
    store,
    userId: 'admin',
    prompt: 'Resuma o mercado de chips',
    privacyMode: 'air_gapped',
  });
  assert.equal(reply, null);
});

test('generateAssistantReply retorna null para prompt vazio', async (t) => {
  const store = createTempStore(t);
  const reply = await generateAssistantReply({
    req: emptyRequest(),
    store,
    userId: 'admin',
    prompt: '   ',
  });
  assert.equal(reply, null);
});

test('generateAssistantReply cai graciosamente quando nenhum provedor está configurado', async (t) => {
  const store = createTempStore(t);
  const original = new Map<string, string | undefined>();
  for (const key of MANAGED_ENV_KEYS) {
    original.set(key, process.env[key]);
    delete process.env[key];
  }
  const prevGemini = serverState.providerConnectivity.gemini_connected;
  const prevOllama = serverState.providerConnectivity.ollama_connected;
  serverState.providerConnectivity.gemini_connected = false;
  serverState.providerConnectivity.ollama_connected = false;

  t.after(() => {
    serverState.providerConnectivity.gemini_connected = prevGemini;
    serverState.providerConnectivity.ollama_connected = prevOllama;
    for (const key of MANAGED_ENV_KEYS) {
      const value = original.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const reply = await generateAssistantReply({
    req: emptyRequest(),
    store,
    userId: 'admin',
    prompt: 'Qual a capital da Austrália?',
    timeoutMs: 50,
  });
  assert.equal(reply, null);
});

test('timeout padrão do assistente é finito e conservador', () => {
  assert.ok(ASSISTANT_LLM_TIMEOUT_MS >= 5_000);
  assert.ok(ASSISTANT_LLM_TIMEOUT_MS <= 60_000);
});
