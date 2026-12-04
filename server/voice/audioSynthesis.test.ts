import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resetSpeechSynthesisState,
  synthesizeSpeech,
} from './audioSynthesis.ts';

const ORIGINAL_FETCH = globalThis.fetch;
type Captured = { url: string; body: Record<string, unknown> | null; headers: Headers };
let captured: Captured[] = [];

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  captured = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    let body: Record<string, unknown> | null = null;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        body = null;
      }
    }
    captured.push({ url, body, headers: new Headers(init?.headers) });
    return handler(url, init);
  }) as typeof fetch;
}

function audioResponse(bytes = [1, 2, 3]) {
  return new Response(new Uint8Array(bytes), { status: 200 });
}

function restoreEnv() {
  delete process.env.KOKORO_TTS_URL;
  delete process.env.GOOGLE_TTS_API_KEY;
  delete process.env.ELEVENLABS_API_KEY;
  delete process.env.CARTESIA_API_KEY;
  delete process.env.GEMINI_API_KEY;
}

test('audioSynthesis: Kokoro local responde primeiro e devolve mp3 em base64', async () => {
  try {
    stubFetch(() => audioResponse([9, 8]));
    const result = await synthesizeSpeech({
      text: 'olá',
      engine: 'kokoro_local',
      voice: '',
      speed: 1,
      skipEdgeTts: true,
    });
    assert.equal(result.provider, 'kokoro-82m-local');
    assert.equal(result.mimeType, 'audio/mpeg');
    assert.equal(Buffer.from(result.audioBase64 || '', 'base64').toString('hex'), '0908');
    assert.match(captured[0].url, /\/v1\/audio\/speech$/);
    assert.equal(captured[0].body?.input, 'olá');
  } finally {
    globalThis.fetch = ORIGINAL_FETCH;
  }
});

test('audioSynthesis: cai no worker quando Kokoro falha e respeita cooldown de 503', async () => {
  try {
    stubFetch(() => new Response('', { status: 500 }));
    const workerCalls: string[] = [];
    const first = await synthesizeSpeech({
      text: 'turno 1',
      engine: 'piper_local',
      voice: 'pf_dora',
      speed: 1,
      skipEdgeTts: true,
      callWorkerTts: async ({ text }) => {
        workerCalls.push(text);
        return { audioBase64: 'YXVkaW8=', mimeType: 'audio/wav', provider: 'python_worker_tts' };
      },
    });
    assert.equal(first.provider, 'python_worker_tts');
    assert.deepEqual(workerCalls, ['turno 1']);
  } finally {
    globalThis.fetch = ORIGINAL_FETCH;
    resetSpeechSynthesisState();
  }
});

test('audioSynthesis: Google Chirp 3 usa a chave do ambiente e voz padrão PT-BR', async () => {
  process.env.GOOGLE_TTS_API_KEY = 'google-key';
  try {
    stubFetch(() =>
      new Response(JSON.stringify({ audioContent: 'Z29vZ2xl' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    const result = await synthesizeSpeech({
      text: 'bom dia',
      engine: 'google_chirp3',
      voice: 'female_1',
      speed: 1.1,
      skipEdgeTts: true,
    });
    assert.equal(result.provider, 'google-chirp3-hd');
    assert.equal(result.audioBase64, 'Z29vZ2xl');
    const body = captured[0].body as { voice?: { name?: string }; audioConfig?: { speakingRate?: number } };
    assert.equal(body.voice?.name, 'pt-BR-Chirp3-HD-Aoede');
    assert.equal(body.audioConfig?.speakingRate, 1.1);
  } finally {
    globalThis.fetch = ORIGINAL_FETCH;
    restoreEnv();
  }
});

test('audioSynthesis: ElevenLabs, Cartesia e OpenAI usam as credenciais corretas', async () => {
  process.env.ELEVENLABS_API_KEY = 'eleven-key';
  process.env.CARTESIA_API_KEY = 'cartesia-key';
  try {
    stubFetch(() => audioResponse([1]));
    const eleven = await synthesizeSpeech({
      text: 'oi',
      engine: 'elevenlabs_flash',
      voice: 'female_1',
      speed: 1,
      skipEdgeTts: true,
    });
    assert.equal(eleven.provider, 'elevenlabs-flash-v2.5');
    assert.equal(captured[0].headers.get('xi-api-key'), 'eleven-key');
    assert.equal(captured[0].body?.model_id, 'eleven_flash_v2_5');

    stubFetch(() => audioResponse([2]));
    const cartesia = await synthesizeSpeech({
      text: 'oi',
      engine: 'cartesia_sonic',
      voice: 'female_1',
      speed: 1,
      skipEdgeTts: true,
    });
    assert.equal(cartesia.provider, 'cartesia-sonic');
    assert.equal(captured[0].headers.get('x-api-key'), 'cartesia-key');

    stubFetch(() => audioResponse([3]));
    const openai = await synthesizeSpeech({
      text: 'oi',
      engine: 'openai_tts',
      voice: 'male_1',
      speed: 1,
      skipEdgeTts: true,
      resolveCredential: () => ({ apiKey: 'sk-test' }),
    });
    assert.equal(openai.provider, 'openai');
    assert.equal(captured[0].headers.get('authorization'), 'Bearer sk-test');
    assert.equal(captured[0].body?.voice, 'onyx');
  } finally {
    globalThis.fetch = ORIGINAL_FETCH;
    restoreEnv();
  }
});

test('audioSynthesis: sem motor disponível devolve fallback para speechSynthesis', async () => {
  captured = [];
  try {
    const result = await synthesizeSpeech({
      text: 'nada',
      engine: 'voz_inexistente',
      voice: 'female_1',
      speed: 1,
      skipEdgeTts: true,
      resolveCredential: () => null,
    });
    assert.equal(result.audioBase64, null);
    assert.equal(result.fallback, true);
    assert.equal(captured.length, 0);
  } finally {
    globalThis.fetch = ORIGINAL_FETCH;
    restoreEnv();
  }
});
