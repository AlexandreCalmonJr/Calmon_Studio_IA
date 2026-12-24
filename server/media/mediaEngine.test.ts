import test from 'node:test';
import assert from 'node:assert/strict';
import { generateStudioImage, startStudioVideoJob } from './mediaEngine.ts';
import type { ResolvedExternalCredential } from '../providers/providerEngine.ts';

/**
 * Testes de integração do motor de mídia com um provedor externo
 * OpenAI-compatible simulado (global fetch trocado). Cobrem o caminho
 * completo de geração de imagem e vídeo sem rede nem custo.
 */

function externalCredential(overrides: Partial<ResolvedExternalCredential> = {}): ResolvedExternalCredential {
  return {
    provider: 'openai',
    apiKey: 'test-key',
    baseUrl: 'https://api.example.com/v1',
    model: 'dall-e-3',
    source: 'env',
    label: 'Provedor Falso',
    ...overrides,
  };
}

async function withFetch<T>(
  fake: typeof fetch,
  run: () => Promise<T>
): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = fake;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

async function waitForJob(
  jobs: Map<string, { job: { status: string } }>,
  id: string,
  timeoutMs = 3_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const entry = jobs.get(id);
    if (entry && entry.job.status !== 'running') return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Job ${id} não terminou em ${timeoutMs}ms`);
}

function withoutGeminiKey<T>(run: () => T): T {
  const previous = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previous;
  }
}

test('generateStudioImage usa o provedor externo e devolve data URL da imagem', async () => {
  const pngBase64 = Buffer.from('fake-png-bytes').toString('base64');
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ data: [{ b64_json: pngBase64 }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  const asset = await withoutGeminiKey(() =>
    withFetch(fakeFetch, () =>
      generateStudioImage({
        prompt: 'Pavilhão de concreto ao amanhecer',
        model: 'dall-e-3',
        aspectRatio: '16:9',
        externalCredential: externalCredential(),
      })
    )
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.example.com/v1/images/generations');
  assert.equal(calls[0].init?.method, 'POST');
  const headers = new Headers(calls[0].init?.headers);
  assert.equal(headers.get('authorization'), 'Bearer test-key');
  const body = JSON.parse(String(calls[0].init?.body));
  assert.equal(body.model, 'dall-e-3');
  assert.equal(body.prompt, 'Pavilhão de concreto ao amanhecer');
  assert.equal(body.size, '1792x1024');
  assert.equal(body.n, 1);

  assert.equal(asset.kind, 'image');
  assert.equal(asset.model, 'dall-e-3');
  assert.equal(asset.aspectRatio, '16:9');
  assert.equal(asset.dataUrl, `data:image/png;base64,${pngBase64}`);
  assert.equal(asset.editedFromReference, false);
});

test('generateStudioImage propaga o erro do provedor externo com detail curto', async () => {
  const fakeFetch = (async () =>
    new Response(JSON.stringify({ error: { message: 'conteúdo bloqueado' } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;

  await assert.rejects(
    () =>
      withoutGeminiKey(() =>
        withFetch(fakeFetch, () =>
          generateStudioImage({
            prompt: 'teste',
            model: 'dall-e-3',
            aspectRatio: '1:1',
            externalCredential: externalCredential(),
          })
        )
      ),
    /falhou ao gerar imagem: HTTP 400: conteúdo bloqueado/
  );
});

test('generateStudioImage sem provedor responde com erro acionável', async () => {
  await assert.rejects(
    () =>
      withoutGeminiKey(() =>
        generateStudioImage({ prompt: 'teste', aspectRatio: '1:1' })
      ),
    /Nenhuma chave de API com suporte a imagem configurada/
  );
});

test('startStudioVideoJob completa o job externo e guarda o MP4', async () => {
  const mp4Base64 = Buffer.from('fake-mp4-bytes').toString('base64');
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ data: [{ b64_json: mp4Base64 }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  const jobs = new Map<string, import('./mediaEngine.ts').VideoJobStoreEntry>();
  const job = await withoutGeminiKey(() =>
    withFetch(fakeFetch, () =>
      startStudioVideoJob(jobs, {
        prompt: 'Drone sobre a praia',
        model: 'sora-2',
        aspectRatio: '9:16',
        duration: '5s',
        resolution: '720p',
        externalCredential: externalCredential({ model: 'sora-2', label: 'Provedor Falso' }),
      })
    )
  );

  assert.equal(job.kind, 'video');
  assert.equal(job.model, 'sora-2');
  assert.equal(job.aspectRatio, '9:16');
  assert.equal(job.duration, '5s');
  assert.equal(job.resolution, '720p');

  await waitForJob(jobs, job.id);
  const entry = jobs.get(job.id);
  assert.equal(entry?.job.status, 'completed');
  assert.equal(entry?.job.mimeType, 'video/mp4');
  assert.equal(entry?.job.videoUrl, `/api/v1/media/videos/${job.id}/file`);
  assert.equal(entry?.buffer?.toString('utf8'), 'fake-mp4-bytes');

  const postCall = calls.find((call) => call.url.endsWith('/videos/generations'));
  assert.ok(postCall, 'deve chamar /videos/generations');
  assert.equal(postCall?.url, 'https://api.example.com/v1/videos/generations');
  const body = JSON.parse(String(postCall?.init?.body));
  assert.equal(body.model, 'sora-2');
  assert.equal(body.prompt, 'Drone sobre a praia');
  assert.equal(body.aspect_ratio, '9:16');
  assert.equal(body.duration, 5);
  assert.equal(body.resolution, '720p');
});

test('startStudioVideoJob marca o job como failed quando o provedor falha', async () => {
  const fakeFetch = (async () =>
    new Response(JSON.stringify({ error: { message: 'falha no provedor' } }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;

  const jobs = new Map<string, import('./mediaEngine.ts').VideoJobStoreEntry>();
  const job = await withoutGeminiKey(() =>
    withFetch(fakeFetch, () =>
      startStudioVideoJob(jobs, {
        prompt: 'Cena que falha',
        model: 'sora-2',
        aspectRatio: '16:9',
        duration: '8s',
        resolution: '1080p',
        externalCredential: externalCredential({ model: 'sora-2' }),
      })
    )
  );

  await waitForJob(jobs, job.id);
  const entry = jobs.get(job.id);
  assert.equal(entry?.job.status, 'failed');
  assert.match(String(entry?.job.error), /retornou HTTP 500: falha no provedor/);
  assert.equal(entry?.buffer, undefined);
});

test('startStudioVideoJob sem provedor responde com erro acionável', () => {
  assert.throws(
    () =>
      withoutGeminiKey(() =>
        startStudioVideoJob(new Map(), {
          prompt: 'teste',
          aspectRatio: '16:9',
          duration: '5s',
          resolution: '720p',
        })
      ),
    /Nenhuma chave de API configurada para vídeo/
  );
});
