import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildYouTubeEmbedUrl,
  clearYouTubeTrackCache,
  extractYouTubeVideoIds,
  isYouTubePlaybackBlocked,
  resetYouTubePlaybackBlockCache,
  resolveYouTubeTrack,
} from './musicResolver.ts';

test('extractYouTubeVideoIds remove duplicatas e respeita o limite', () => {
  const html = `
    {"videoId":"aaaaaaaaaaa"} {"videoId":"aaaaaaaaaaa"}
    {"videoId":"bbbbbbbbbbb"} /watch?v=ccccccccccc
  `;
  assert.deepEqual(extractYouTubeVideoIds(html), [
    'aaaaaaaaaaa',
    'bbbbbbbbbbb',
    'ccccccccccc',
  ]);
  assert.deepEqual(extractYouTubeVideoIds(html, 1), ['aaaaaaaaaaa']);
  assert.deepEqual(extractYouTubeVideoIds('nada aqui'), []);
});

test('buildYouTubeEmbedUrl monta a URL de embed com autoplay', () => {
  assert.equal(
    buildYouTubeEmbedUrl('dQw4w9WgXcQ', false),
    'https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=0&rel=0&modestbranding=1&playsinline=1&enablejsapi=1&hl=pt'
  );
  assert.match(
    buildYouTubeEmbedUrl('dQw4w9WgXcQ', true, undefined, 'nocookie'),
    /^https:\/\/www\.youtube-nocookie\.com\/embed\//
  );
});

test('resolveYouTubeTrack busca o primeiro vídeo e enriquece via oEmbed', async () => {
  clearYouTubeTrackCache();
  const calls: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('/results')) {
      return new Response('<html>{"videoId":"dQw4w9WgXcQ"}</html>', { status: 200 });
    }
    if (url.includes('/oembed')) {
      return new Response(JSON.stringify({ title: 'Never Gonna Give You Up', author_name: 'Rick Astley' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  const track = await resolveYouTubeTrack('never gonna give you up', { fetchImpl: fakeFetch });
  assert.equal(track?.videoId, 'dQw4w9WgXcQ');
  assert.equal(track?.title, 'Never Gonna Give You Up');
  assert.equal(track?.author, 'Rick Astley');
  assert.equal(track?.watchUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.match(track?.embedUrl || '', /autoplay=1/);
  assert.equal(calls.filter((c) => c.includes('/results')).length, 1);

  // Segunda chamada usa o cache e não refaz a busca.
  const cached = await resolveYouTubeTrack('never gonna give you up', { fetchImpl: fakeFetch });
  assert.equal(cached?.cached, true);
  assert.equal(calls.filter((c) => c.includes('/results')).length, 1);
});

test('resolveYouTubeTrack devolve null quando não há vídeos', async () => {
  clearYouTubeTrackCache();
  const fakeFetch = (async () => new Response('<html>sem resultados</html>', { status: 200 })) as typeof fetch;
  assert.equal(await resolveYouTubeTrack('consulta sem resultado', { fetchImpl: fakeFetch }), null);
  assert.equal(await resolveYouTubeTrack('   ', { fetchImpl: fakeFetch }), null);
});

test('resolveYouTubeTrack pula vídeos sem permissão de embed', async () => {
  clearYouTubeTrackCache();
  const oembedQueries: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/results')) {
      return new Response(
        '<html>{"videoId":"aaaaaaaaaaa"} {"videoId":"bbbbbbbbbbb"}</html>',
        { status: 200 }
      );
    }
    if (url.includes('/oembed')) {
      oembedQueries.push(url);
      if (url.includes('aaaaaaaaaaa')) {
        return new Response('Unauthorized', { status: 401 });
      }
      return new Response(
        JSON.stringify({ title: 'Segundo vídeo', author_name: 'Canal Livre' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  const track = await resolveYouTubeTrack('teste de embed', { fetchImpl: fakeFetch });
  assert.equal(track?.videoId, 'bbbbbbbbbbb');
  assert.equal(track?.title, 'Segundo vídeo');
  assert.equal(track?.embeddable, true);
  assert.equal(oembedQueries.length, 2);
});

test('buildYouTubeEmbedUrl inclui origin apenas para localhost', () => {
  const withOrigin = buildYouTubeEmbedUrl('dQw4w9WgXcQ', true, 'http://127.0.0.1:3999');
  assert.match(withOrigin, /origin=http%3A%2F%2F127\.0\.0\.1%3A3999/);

  const external = buildYouTubeEmbedUrl('dQw4w9WgXcQ', true, 'https://evil.example.com');
  assert.doesNotMatch(external, /origin=/);
});

test('isYouTubePlaybackBlocked reconhece o aviso anti-bot e faz cache', async () => {
  resetYouTubePlaybackBlockCache();
  let calls = 0;
  const blockedFetch = (async () => {
    calls += 1;
    return new Response(
      JSON.stringify({
        playabilityStatus: {
          status: 'LOGIN_REQUIRED',
          reason: 'Faça login para confirmar que você não é um bot',
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  assert.equal(await isYouTubePlaybackBlocked('dQw4w9WgXcQ', blockedFetch), true);
  // Segunda chamada usa o cache de bloqueio (evita latência por música).
  assert.equal(await isYouTubePlaybackBlocked('dQw4w9WgXcQ', blockedFetch), true);
  assert.equal(calls, 1);

  // ID inválido nunca consulta a rede (após limpar o cache de bloqueio).
  resetYouTubePlaybackBlockCache();
  assert.equal(await isYouTubePlaybackBlocked('curto', blockedFetch), false);
  assert.equal(calls, 1);

  resetYouTubePlaybackBlockCache();

  // UNPLAYABLE (embed desativado, região, idade) também cai para a prévia.
  const unplayableFetch = (async () =>
    new Response(JSON.stringify({ playabilityStatus: { status: 'UNPLAYABLE' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
  assert.equal(await isYouTubePlaybackBlocked('dQw4w9WgXcQ', unplayableFetch), true);

  resetYouTubePlaybackBlockCache();

  const playableFetch = (async () =>
    new Response(JSON.stringify({ playabilityStatus: { status: 'OK' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
  assert.equal(await isYouTubePlaybackBlocked('dQw4w9WgXcQ', playableFetch), false);

  const errorFetch = (async () => {
    throw new Error('rede indisponível');
  }) as typeof fetch;
  assert.equal(await isYouTubePlaybackBlocked('dQw4w9WgXcQ', errorFetch), false);
});
