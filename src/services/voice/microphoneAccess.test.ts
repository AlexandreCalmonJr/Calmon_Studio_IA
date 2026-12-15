import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeMicrophoneError,
  evaluateMicrophoneSupport,
  getMicrophoneSupport,
} from './microphoneAccess.ts';

const base = {
  hasMediaDevices: true,
  hasGetUserMedia: true,
  isSecureContext: true,
  hostname: 'tauri.localhost',
};

test('microphoneAccess: tauri.localhost em contexto seguro é suportado', () => {
  const support = evaluateMicrophoneSupport(base);
  assert.equal(support.supported, true);
  assert.equal(support.message, '');
});

test('microphoneAccess: sem mediaDevices em contexto inseguro fala de contexto seguro', () => {
  const support = evaluateMicrophoneSupport({
    ...base,
    hasMediaDevices: false,
    hasGetUserMedia: false,
    isSecureContext: false,
    hostname: 'exemplo.com',
  });
  assert.equal(support.supported, false);
  assert.equal(support.reason, 'insecure_context');
  assert.match(support.message, /contexto seguro/i);
});

test('microphoneAccess: contexto seguro sem mediaDevices aponta o WebView', () => {
  const support = evaluateMicrophoneSupport({
    ...base,
    hasMediaDevices: false,
    hasGetUserMedia: false,
  });
  assert.equal(support.supported, false);
  assert.equal(support.reason, 'no_media_devices');
  assert.match(support.message, /WebView/);
});

test('microphoneAccess: localhost é aceito mesmo sem isSecureContext', () => {
  const support = evaluateMicrophoneSupport({
    ...base,
    isSecureContext: false,
    hostname: '127.0.0.1',
  });
  assert.equal(support.supported, true);
});

test('microphoneAccess: erros conhecidos do getUserMedia viram mensagens acionáveis', () => {
  const notAllowed = describeMicrophoneError(
    Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
  );
  assert.match(notAllowed, /Configurações do Windows/);

  assert.match(
    describeMicrophoneError(Object.assign(new Error('x'), { name: 'NotFoundError' })),
    /Nenhum microfone/
  );
  assert.match(
    describeMicrophoneError(Object.assign(new Error('x'), { name: 'NotReadableError' })),
    /em uso/
  );
  assert.match(describeMicrophoneError({ name: 'AbortError' }), /interrompida/);
});

test('microphoneAccess: erro desconhecido preserva nome e detalhe sem lançar', () => {
  const message = describeMicrophoneError(
    Object.assign(new Error('falha estranha'), { name: 'WeirdError' })
  );
  assert.match(message, /WeirdError/);
  assert.match(message, /falha estranha/);
  assert.match(describeMicrophoneError(null), /microfone/i);
});

test('microphoneAccess: fora do navegador (SSR/Node) devolve indisponível', () => {
  const support = getMicrophoneSupport();
  assert.equal(support.supported, false);
  assert.equal(support.reason, 'unsupported');
});
