import test from 'node:test';
import assert from 'node:assert/strict';
import { detectIntent } from '../intents/intentDetector.ts';

test('saudação: “oi”, “bom dia” e “boa noite, tudo bem?” são greeting', () => {
  assert.equal(detectIntent('oi')?.name, 'greeting');
  assert.equal(detectIntent('bom dia')?.name, 'greeting');
  assert.equal(detectIntent('boa noite, tudo bem?')?.name, 'greeting');
});

test('despedida: “tchau” e “boa noite” isolado são farewell', () => {
  assert.equal(detectIntent('tchau')?.name, 'farewell');
  assert.equal(detectIntent('boa noite')?.name, 'farewell');
});

test('saudação não sequestra pedido de clima', () => {
  assert.equal(detectIntent('bom dia, qual a previsão do tempo?')?.name, 'get_weather');
});

test('temperatura de hardware não é capturada como clima', () => {
  assert.equal(detectIntent('qual a temperatura da cpu?')?.name, 'system_monitoring');
  assert.equal(detectIntent('temperatura da memoria ram')?.name, 'system_monitoring');
  assert.equal(detectIntent('vai chover amanhã?')?.name, 'get_weather');
});

test('texto ambíguo devolve confiança acima do mínimo do pipeline', () => {
  const detected = detectIntent('gastei 30 reais no mercado');
  assert.equal(detected?.name, 'log_expense');
  assert.ok((detected?.confidence ?? 0) >= 0.7);
});

test('imperativo "pesquise na internet" dispara web_search', () => {
  assert.equal(detectIntent('pesquise na internet sobre Rust')?.name, 'web_search');
  assert.equal(detectIntent('busque na internet o que é Axum')?.name, 'web_search');
});
