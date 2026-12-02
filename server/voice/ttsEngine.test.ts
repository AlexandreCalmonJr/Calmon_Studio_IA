import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOCAL_VOICE_MODEL_MANIFEST,
  VOICE_CATALOG_PT_BR,
  formatTextForNaturalSpeech,
  normalizeTtsAudioPayload,
  resolveVoiceFallbackChain,
  splitSpeechSentences,
  verifyBufferSha256,
} from './ttsEngine.ts';

test('formatTextForNaturalSpeech remove URLs, Markdown, citações e blocos de código', () => {
  const raw =
    '### Resumo\nVeja os dados em **Economia** [1] no site https://exemplo.com/relatorio.\n```ts\nconst x = 1;\n```';
  const spoken = formatTextForNaturalSpeech(raw);
  assert.ok(!spoken.includes('https://'));
  assert.ok(!spoken.includes('###'));
  assert.ok(!spoken.includes('**'));
  assert.ok(!spoken.includes('[1]'));
  assert.ok(spoken.includes('Economia'));
  assert.ok(spoken.includes('código exibido na tela'));
});

test('splitSpeechSentences divide fala em sentenças limpas para streaming de baixa latência', () => {
  const sentences = splitSpeechSentences('Bom dia! A previsão é de 26 graus. Sem chuva agora.');
  assert.deepEqual(sentences, [
    'Bom dia!',
    'A previsão é de 26 graus.',
    'Sem chuva agora.',
  ]);
});

test('resolveVoiceFallbackChain garante fallback local e Edge Neural', () => {
  const chain = resolveVoiceFallbackChain('google_chirp3');
  assert.equal(chain[0], 'google_chirp3');
  assert.ok(chain.includes('kokoro_local'));
  assert.ok(chain.includes('edge_neural'));
  assert.ok(VOICE_CATALOG_PT_BR.some((v) => v.engine === 'kokoro_local' && v.offlineCapable));
});

test('LOCAL_VOICE_MODEL_MANIFEST lista Kokoro/Piper e verifyBufferSha256 valida checksum', () => {
  assert.ok(LOCAL_VOICE_MODEL_MANIFEST.some((m) => m.id === 'kokoro-82m'));
  assert.ok(LOCAL_VOICE_MODEL_MANIFEST.some((m) => m.id === 'piper-ptbr'));
  const emptyHash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  assert.equal(verifyBufferSha256(Buffer.from(''), emptyHash), true);
  assert.equal(verifyBufferSha256(Buffer.from('modelo'), emptyHash), false);
});

test('normalizeTtsAudioPayload expõe camelCase e snake_case para qualquer provedor', () => {
  const fromEdge = normalizeTtsAudioPayload({
    audio_base64: 'AAA',
    mime_type: 'audio/mpeg',
    provider: 'edge-neural-tts',
  });
  assert.equal(fromEdge.audioBase64, 'AAA');
  assert.equal(fromEdge.audio_base64, 'AAA');
  assert.equal(fromEdge.mimeType, 'audio/mpeg');
  assert.equal(fromEdge.mime_type, 'audio/mpeg');

  const fromGoogle = normalizeTtsAudioPayload({ audioBase64: 'BBB' });
  assert.equal(fromGoogle.audio_base64, 'BBB');
  assert.equal(fromGoogle.mimeType, 'audio/mpeg');

  const empty = normalizeTtsAudioPayload({ audio_base64: null, fallback: true });
  assert.equal(empty.audioBase64, null);
  assert.equal(empty.fallback, true);
});
