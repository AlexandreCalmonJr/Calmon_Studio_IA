import test from 'node:test';
import assert from 'node:assert/strict';
import { extractTtsAudio, isBrowserSpeechAvailable } from './browserSpeech.ts';

test('extractTtsAudio aceita camelCase, snake_case e respostas vazias', () => {
  const camel = extractTtsAudio({ audioBase64: 'AAA', mimeType: 'audio/wav' });
  assert.equal(camel.audioBase64, 'AAA');
  assert.equal(camel.mimeType, 'audio/wav');

  const snake = extractTtsAudio({ audio_base64: 'BBB', mime_type: 'audio/mpeg' });
  assert.equal(snake.audioBase64, 'BBB');
  assert.equal(snake.mimeType, 'audio/mpeg');

  const fallback = extractTtsAudio({ audio_base64: null, audioBase64: null, fallback: true });
  assert.equal(fallback.audioBase64, null);
  assert.equal(fallback.mimeType, 'audio/mpeg');

  const garbage = extractTtsAudio({ audioBase64: '   ' });
  assert.equal(garbage.audioBase64, null);

  assert.equal(extractTtsAudio(null).audioBase64, null);
});

test('isBrowserSpeechAvailable retorna false fora do navegador', () => {
  assert.equal(isBrowserSpeechAvailable(), false);
});
