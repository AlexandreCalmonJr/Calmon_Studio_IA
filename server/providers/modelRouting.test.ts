import assert from 'node:assert/strict';
import test from 'node:test';
import { isGeminiModelName, shouldFallbackFromImplicitGemini } from './modelRouting.ts';

test('isGeminiModelName reconhece ids Gemini e aliases explícitos', () => {
  assert.equal(isGeminiModelName('gemini-4-hydrogen'), true);
  assert.equal(isGeminiModelName('gemini-3.1-flash-lite'), true);
  assert.equal(isGeminiModelName('online'), true);
  assert.equal(isGeminiModelName('nvidia/nemotron-3.5-lightning-30b-a3b'), false);
  assert.equal(isGeminiModelName('gpt-4o-mini'), false);
  assert.equal(isGeminiModelName(''), false);
});

test('shouldFallbackFromImplicitGemini só cai para o provedor padrão quando o Gemini é implícito', () => {
  // "Automático" resolveu para Gemini sem chave → deve usar o default do cofre.
  assert.equal(
    shouldFallbackFromImplicitGemini({
      targetModel: 'gemini-4-hydrogen',
      explicitModel: '',
      geminiReady: false,
    }),
    true
  );

  // Gemini configurado → mantém.
  assert.equal(
    shouldFallbackFromImplicitGemini({
      targetModel: 'gemini-4-hydrogen',
      explicitModel: '',
      geminiReady: true,
    }),
    false
  );

  // Usuário escolheu Gemini de propósito → não troca silenciosamente.
  assert.equal(
    shouldFallbackFromImplicitGemini({
      targetModel: 'gemini-4-hydrogen',
      explicitModel: 'gemini-4-hydrogen',
      geminiReady: false,
    }),
    false
  );

  // Modelo externo explícito não é afetado pela regra.
  assert.equal(
    shouldFallbackFromImplicitGemini({
      targetModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      explicitModel: '',
      geminiReady: false,
    }),
    false
  );
});
