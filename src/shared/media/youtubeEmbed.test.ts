import assert from 'node:assert/strict';
import test from 'node:test';

import { buildYouTubeEmbedUrl } from './youtubeEmbed.ts';

const ID = 'dQw4w9WgXcQ';

test('monta embed padrão com autoplay e parâmetros enxutos', () => {
  const url = new URL(buildYouTubeEmbedUrl(ID));
  assert.equal(url.origin, 'https://www.youtube.com');
  assert.equal(url.pathname, `/embed/${ID}`);
  assert.equal(url.searchParams.get('autoplay'), '1');
  assert.equal(url.searchParams.get('rel'), '0');
  assert.equal(url.searchParams.get('playsinline'), '1');
  assert.equal(url.searchParams.get('hl'), 'pt');
});

test('respeita autoplay=false', () => {
  const url = new URL(buildYouTubeEmbedUrl(ID, false));
  assert.equal(url.searchParams.get('autoplay'), '0');
});

test('usa youtube-nocookie quando solicitado', () => {
  const url = new URL(buildYouTubeEmbedUrl(ID, true, undefined, 'nocookie'));
  assert.equal(url.origin, 'https://www.youtube-nocookie.com');
});

test('inclui origin e widget_referrer apenas para localhost', () => {
  const local = new URL(buildYouTubeEmbedUrl(ID, true, 'http://localhost:5173'));
  assert.equal(local.searchParams.get('origin'), 'http://localhost:5173');
  assert.equal(local.searchParams.get('widget_referrer'), 'http://localhost:5173');

  const remote = new URL(buildYouTubeEmbedUrl(ID, true, 'https://exemplo.com'));
  assert.equal(remote.searchParams.get('origin'), null);
  assert.equal(remote.searchParams.get('widget_referrer'), null);
});

test('rejeita videoId inválido sem lançar', () => {
  assert.equal(buildYouTubeEmbedUrl('curto'), '');
  assert.equal(buildYouTubeEmbedUrl(''), '');
  assert.equal(buildYouTubeEmbedUrl('../../etc/passwd'), '');
});
