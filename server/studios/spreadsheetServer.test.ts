import assert from 'node:assert/strict';
import test from 'node:test';
import { generateSpreadsheetSpec } from './spreadsheetServer.ts';

function withoutGeminiKey<T>(fn: () => Promise<T>): Promise<T> {
  const saved = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  return fn().finally(() => {
    if (saved === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = saved;
  });
}

test('generateSpreadsheetSpec entrega modelo pronto quando a IA não está disponível', async () => {
  await withoutGeminiKey(async () => {
    const spec = await generateSpreadsheetSpec({
      prompt: 'Controle financeiro mensal',
      useAi: true,
    });

    assert.equal(spec.source, 'modelo_pronto');
    assert.equal(spec.modelUsed, 'iris-template-xlsx');
    assert.ok(spec.sheets.length > 0);
    assert.match(spec.subtitle, /modelo pronto/i);
  });
});

test('generateSpreadsheetSpec sem useAi continua determinístico', async () => {
  const spec = await generateSpreadsheetSpec({
    prompt: 'Controle de estoque',
    useAi: false,
  });

  assert.equal(spec.source, 'modelo_pronto');
  assert.equal(spec.modelUsed, 'iris-template-xlsx');
  assert.ok(spec.sheets.length > 0);
  assert.doesNotMatch(spec.subtitle, /modelo pronto \(IA indisponível/i);
});
