import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KOKORO_VOICE_BY_LANGUAGE,
  resolveTtsVoice,
} from '../../frontend-server/src/lib/livePrefs.ts';

/**
 * Funções puras do frontend novo testadas no runner do repo
 * (`tsx --test tests/frontend/*.test.ts`). Componentes React exigem um runner
 * com DOM e são cobertos pelos E2E em `tests/e2e`.
 */

test('resolveTtsVoice usa a voz escolhida ou a padrão do idioma', () => {
  assert.equal(resolveTtsVoice({ audioLanguage: 'pt', voiceId: '' }), 'pf_dora');
  assert.equal(resolveTtsVoice({ audioLanguage: 'en', voiceId: '' }), 'af_heart');
  assert.equal(resolveTtsVoice({ audioLanguage: 'es', voiceId: '' }), 'ef_dora');
  // Voz explícita vence o idioma.
  assert.equal(resolveTtsVoice({ audioLanguage: 'pt', voiceId: 'pm_alex' }), 'pm_alex');
  assert.equal(resolveTtsVoice({ audioLanguage: 'en', voiceId: 'pf_dora' }), 'pf_dora');
  // Espaços não contam como voz.
  assert.equal(resolveTtsVoice({ audioLanguage: 'en', voiceId: '   ' }), 'af_heart');
});

test('KOKORO_VOICE_BY_LANGUAGE cobre os idiomas do seletor', () => {
  assert.deepEqual(Object.keys(KOKORO_VOICE_BY_LANGUAGE).sort(), ['en', 'es', 'pt']);
  for (const voice of Object.values(KOKORO_VOICE_BY_LANGUAGE)) {
    // Nome do Kokoro: <idioma><gênero>_<nome>.
    assert.match(voice, /^[a-z][fm]_[a-z0-9_]+$/);
  }
});
