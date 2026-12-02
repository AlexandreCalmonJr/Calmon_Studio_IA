import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearPreviewCache,
  mapDeezerTracks,
  searchDeezerPreviews,
} from './musicPreview.ts';

const sample = {
  data: [
    {
      id: 1,
      title: 'Lofi Sunset',
      duration: 180,
      preview: 'https://cdn.example/preview-1.mp3',
      link: 'https://www.deezer.com/track/1',
      artist: { name: 'Chill Artist' },
      album: { title: 'Chill Beats', cover_big: 'https://cdn.example/cover.jpg' },
    },
    {
      id: 2,
      title: 'Sem prévia',
      duration: 120,
      preview: '',
      artist: { name: 'X' },
    },
    {
      id: 3,
      title: 'Outra faixa',
      duration: 200,
      preview: 'https://cdn.example/preview-3.mp3',
      artist: { name: 'Outro' },
    },
  ],
};

test('mapDeezerTracks normaliza e ignora faixas sem prévia', () => {
  const items = mapDeezerTracks(sample);
  assert.equal(items.length, 2);
  assert.equal(items[0].id, '1');
  assert.equal(items[0].title, 'Lofi Sunset');
  assert.equal(items[0].artist, 'Chill Artist');
  assert.equal(items[0].coverUrl, 'https://cdn.example/cover.jpg');
  assert.equal(items[0].source, 'deezer');
  assert.equal(items[1].id, '3');

  assert.equal(mapDeezerTracks({ data: sample.data }, 1).length, 1);
  assert.deepEqual(mapDeezerTracks(null), []);
  assert.deepEqual(mapDeezerTracks({ data: 'nada' }), []);
});

test('searchDeezerPreviews consulta a API e usa cache', async () => {
  clearPreviewCache();
  let calls = 0;
  const fakeFetch = (async () => {
    calls += 1;
    return new Response(JSON.stringify(sample), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const items = await searchDeezerPreviews('lofi', 5, { fetchImpl: fakeFetch });
  assert.equal(items.length, 2);

  const cached = await searchDeezerPreviews('lofi', 5, { fetchImpl: fakeFetch });
  assert.equal(cached.length, 2);
  assert.equal(calls, 1);

  await searchDeezerPreviews('   ', 5, { fetchImpl: fakeFetch });
  assert.equal(calls, 1);
});
