import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildYouTubeEmbedUrl,
  clearYouTubeTrackCache,
  extractYouTubeVideoIds,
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
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=0&rel=0&modestbranding=1&playsinline=1&enablejsapi=1'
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
