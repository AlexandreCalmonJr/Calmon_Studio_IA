import assert from 'node:assert/strict';
import test from 'node:test';

import { extractSpotifyQuery, extractYouTubeQuery } from './assistantMediaCommand.ts';

test('extractSpotifyQuery não corta o verbo no meio (regressão "r lofi")', () => {
  assert.equal(extractSpotifyQuery('tocar lofi'), 'lofi');
  assert.equal(extractSpotifyQuery('Toca rock dos anos 2000'), 'rock dos anos 2000');
  assert.equal(extractSpotifyQuery('toque uma música relaxante'), 'relaxante');
  assert.equal(extractSpotifyQuery('ouvir notícias'), 'notícias');
});

test('extractSpotifyQuery remove "no Spotify" e artigos iniciais', () => {
  assert.equal(extractSpotifyQuery('toca uma música no Spotify'), 'toca uma música no Spotify');
  assert.equal(extractSpotifyQuery('abrir o Spotify'), 'Spotify');
});

test('extractYouTubeQuery preserva a busca e remove o verbo completo', () => {
  assert.equal(extractYouTubeQuery('tocar no youtube lofi hip hop'), 'lofi hip hop');
  assert.equal(extractYouTubeQuery('toca lofi para estudar'), 'lofi para estudar');
});
