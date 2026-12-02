import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildYouTubeEmbedUrl,
  extractMusicQuery,
  extractYouTubeVideoId,
  isMusicStopCommand,
} from './musicIntent.ts';

test('extractMusicQuery reconhece pedidos de música e extrai o termo', () => {
  assert.equal(extractMusicQuery('toca uma música'), 'lofi hip hop radio beats to relax study');
  assert.equal(extractMusicQuery('toque rock'), 'rock');
  assert.equal(extractMusicQuery('quero ouvir lofi'), 'lofi');
  assert.equal(extractMusicQuery('coloca uma playlist de jazz'), 'jazz');
  assert.equal(extractMusicQuery('música de natal'), 'natal');
  assert.equal(extractMusicQuery('qual a previsão do tempo'), null);
  assert.equal(extractMusicQuery(''), null);
});

test('isMusicStopCommand detecta pausa e troca de faixa', () => {
  assert.equal(isMusicStopCommand('para a música'), true);
  assert.equal(isMusicStopCommand('pausa o som'), true);
  assert.equal(isMusicStopCommand('próxima música'), true);
  assert.equal(isMusicStopCommand('toca rock'), false);
});

test('buildYouTubeEmbedUrl valida o id e ativa autoplay', () => {
  const url = buildYouTubeEmbedUrl('dQw4w9WgXcQ');
  assert.ok(url.startsWith('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?'));
  assert.match(url, /autoplay=1/);
  assert.equal(buildYouTubeEmbedUrl('curto'), '');
  assert.equal(buildYouTubeEmbedUrl(''), '');

  const local = buildYouTubeEmbedUrl('dQw4w9WgXcQ', true, 'http://127.0.0.1:3999');
  assert.match(local, /origin=http%3A%2F%2F127\.0\.0\.1%3A3999/);
  const hostile = buildYouTubeEmbedUrl('dQw4w9WgXcQ', true, 'https://evil.example.com');
  assert.doesNotMatch(hostile, /origin=/);
});

test('extractYouTubeVideoId aceita watch, youtu.be, shorts e id puro', () => {
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=10'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://example.com/video'), null);
});
