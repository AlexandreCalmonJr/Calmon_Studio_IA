import test from 'node:test';
import assert from 'node:assert/strict';
import {
  audioFileExtension,
  estimateBase64Bytes,
  isSupportedAudioMimeType,
  normalizeAudioMimeType,
  transcribeAudio,
} from './audioTranscription.ts';

const ORIGINAL_GEMINI = process.env.GEMINI_API_KEY;
const ORIGINAL_GOOGLE = process.env.GOOGLE_API_KEY;
const ORIGINAL_FETCH = globalThis.fetch;

function withoutGeminiEnv<T>(fn: () => Promise<T>): Promise<T> {
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  return fn();
}

test('audioTranscription: usa Whisper da Groq quando há credencial', async () => {
  const calls: Array<{ url: string; auth: string | null }> = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      auth: new Headers(init?.headers).get('authorization'),
    });
    return new Response(JSON.stringify({ text: '  olá mundo  ' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const result = await withoutGeminiEnv(() =>
      transcribeAudio({
        audioBase64: Buffer.from('audio').toString('base64'),
        mimeType: 'audio/webm;codecs=opus',
        language: 'pt-BR',
        resolveCredential: (provider) =>
          provider === 'groq' ? { apiKey: 'groq-key' } : null,
        callWorker: async () => null,
      })
    );
    assert.deepEqual(result, {
      transcript: 'olá mundo',
      provider: 'groq',
      model: 'whisper-large-v3-turbo',
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /api\.groq\.com/);
    assert.equal(calls[0].auth, 'Bearer groq-key');
  } finally {
    globalThis.fetch = ORIGINAL_FETCH;
    process.env.GEMINI_API_KEY = ORIGINAL_GEMINI;
    process.env.GOOGLE_API_KEY = ORIGINAL_GOOGLE;
  }
});

test('audioTranscription: cai no worker local quando não há provedor externo', async () => {
  try {
    const result = await withoutGeminiEnv(() =>
      transcribeAudio({
        audioBase64: Buffer.from('audio').toString('base64'),
        resolveCredential: () => null,
        callWorker: async ({ audioBase64, language }) => {
          assert.ok(audioBase64.length > 0);
          assert.equal(language, 'pt');
          return { ok: true, text: '  transcrição local  ' };
        },
      })
    );
    assert.deepEqual(result, {
      transcript: 'transcrição local',
      provider: 'python_worker_whisper',
      model: 'faster-whisper',
    });
  } finally {
    process.env.GEMINI_API_KEY = ORIGINAL_GEMINI;
    process.env.GOOGLE_API_KEY = ORIGINAL_GOOGLE;
  }
});

test('audioTranscription: devolve null quando nenhum provedor responde', async () => {
  try {
    const result = await withoutGeminiEnv(() =>
      transcribeAudio({
        audioBase64: Buffer.from('audio').toString('base64'),
        resolveCredential: () => null,
        callWorker: async () => null,
      })
    );
    assert.equal(result, null);
  } finally {
    process.env.GEMINI_API_KEY = ORIGINAL_GEMINI;
    process.env.GOOGLE_API_KEY = ORIGINAL_GOOGLE;
  }
});

test('audioTranscription: normaliza mime e limita payload vazio', async () => {
  assert.equal(normalizeAudioMimeType('audio/webm;codecs=opus'), 'audio/webm');
  assert.equal(isSupportedAudioMimeType('audio/ogg;codecs=opus'), true);
  assert.equal(isSupportedAudioMimeType('video/mp4'), false);
  assert.equal(audioFileExtension('audio/x-wav'), 'wav');
  assert.equal(estimateBase64Bytes('aGVsbG8='), 5);
  assert.equal(await transcribeAudio({ audioBase64: '' }), null);
});
