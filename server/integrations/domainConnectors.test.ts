import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  ProactivityEngine,
  describeMetaAccountSupport,
  fetchGoogleCalendarEvents,
  fetchSpotifyPlaybackState,
  fetchTelegramUpdates,
  parseArxivEntries,
  parseRssHeadlines,
  searchYouTubeVideos,
  sendDiscordWebhookMessage,
  sendSlackWebhookMessage,
  verifyWhatsAppSignature,
} from './domainConnectors.ts';

test('verifyWhatsAppSignature valida HMAC sha256 com timingSafeEqual', () => {
  const secret = 'segredo_teste_meta';
  const payload = JSON.stringify({ object: 'whatsapp_business_account' });
  const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex');

  assert.equal(verifyWhatsAppSignature(payload, sig, secret), true);
  assert.equal(verifyWhatsAppSignature(payload, 'sha256=invalido', secret), false);
});

test('parseRssHeadlines extrai manchetes reais de XML RSS', () => {
  const xml = `<rss><channel>
    <item><title><![CDATA[Economia cresce acima do esperado]]></title><link>https://g1.globo.com/1</link></item>
    <item><title>Descoberta científica em energia limpa</title><link>https://ciencia.org/2</link></item>
  </channel></rss>`;

  const items = parseRssHeadlines(xml, 5);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Economia cresce acima do esperado');
  assert.equal(items[1].link, 'https://ciencia.org/2');
});

test('describeMetaAccountSupport informa limite oficial em conta pessoal vs profissional', () => {
  const personal = describeMetaAccountSupport('pessoal');
  const pro = describeMetaAccountSupport('profissional');
  assert.equal(personal.supported, false);
  assert.equal(pro.supported, true);
});

test('parseArxivEntries extrai preprints e conectores exigem credenciais configuradas', async () => {
  const arxivXml = `<feed><entry><title>Small Language Models</title><id>http://arxiv.org/abs/2501.0001</id><published>2026-01-10T00:00:00Z</published></entry></feed>`;
  const papers = parseArxivEntries(arxivXml, 2);
  assert.equal(papers.length, 1);
  assert.equal(papers[0].title, 'Small Language Models');
  assert.equal(papers[0].published, '2026-01-10');

  await assert.rejects(() => fetchSpotifyPlaybackState(''), /Spotify/);
  await assert.rejects(() => fetchTelegramUpdates(''), /Telegram/);
  await assert.rejects(() => searchYouTubeVideos('ia', ''), /YouTube/);
  await assert.rejects(() => fetchGoogleCalendarEvents(''), /Calendar/);
  await assert.rejects(() => sendDiscordWebhookMessage('https://evil.com', 'hi'), /Discord/);
  await assert.rejects(() => sendSlackWebhookMessage('https://evil.com', 'hi'), /Slack/);
});

test('ProactivityEngine deduplica alertas e respeita horário de silêncio', () => {
  const pro = new ProactivityEngine(22, 7, 60_000);
  // 23h é horário de silêncio para alertas não críticos
  assert.equal(pro.shouldEmitAlert('k1', 'info', 1000, 23).emit, false);
  // Alerta crítico passa mesmo à noite
  assert.equal(pro.shouldEmitAlert('k_crit', 'critical', 1000, 23).emit, true);
  // 10h emite na primeira vez e deduplica na janela
  assert.equal(pro.shouldEmitAlert('k2', 'warning', 10_000, 10).emit, true);
  assert.equal(pro.shouldEmitAlert('k2', 'warning', 20_000, 10).emit, false);
});
