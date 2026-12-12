import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildActionableMobileNotification,
  companionTokenTtlMs,
  createCompanionPairingTicket,
  createMemoryCompanionTokenStore,
  DEFAULT_COMPANION_TOKEN_TTL_DAYS,
  exchangePairingTicketForDeviceToken,
  resetCompanionTokenStore,
  setCompanionTokenStore,
  verifyPersistentDeviceToken,
} from './companionPairingEngine.ts';

test('companionPairingEngine emite QR/token único, rejeita reuso/expiração e gera token persistente', () => {
  const ticket = createCompanionPairingTicket('http://192.168.1.50:3000', 60_000);
  assert.match(ticket.code, /^[A-F0-9]{4}-[A-F0-9]{4}$/);

  const ok = exchangePairingTicketForDeviceToken(ticket.pairingToken, 'Android Pessoal');
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(verifyPersistentDeviceToken(ok.deviceToken), true);
  }

  // Reuso deve ser bloqueado
  const reuse = exchangePairingTicketForDeviceToken(ticket.pairingToken, 'Outro Aparelho');
  assert.equal(reuse.ok, false);

  // Expirado deve ser bloqueado
  const expiredTicket = createCompanionPairingTicket('http://192.168.1.50:3000', 100);
  const expired = exchangePairingTicketForDeviceToken(
    expiredTicket.pairingToken,
    'Celular',
    expiredTicket.expiresAtMs + 500
  );
  assert.equal(expired.ok, false);
});

test('TTL: token de companion vence e some do store', () => {
  resetCompanionTokenStore();
  const ticket = createCompanionPairingTicket('http://127.0.0.1:3000', 60_000);
  const paired = exchangePairingTicketForDeviceToken(ticket.pairingToken, 'Tablet');
  assert.equal(paired.ok, true);
  const token = paired.ok ? paired.deviceToken : '';

  assert.equal(verifyPersistentDeviceToken(token), true, 'válido antes da validade');
  const afterExpiry = Date.now() + companionTokenTtlMs() + 1_000;
  assert.equal(verifyPersistentDeviceToken(token, afterExpiry), false, 'vencido não autentica');
  assert.equal(verifyPersistentDeviceToken(token), false, 'token vencido é removido');
});

test('TTL: env define dias e sofre clamp (1 a 3650)', () => {
  const day = 24 * 60 * 60 * 1000;
  assert.equal(
    companionTokenTtlMs({}),
    DEFAULT_COMPANION_TOKEN_TTL_DAYS * day,
    'default de 90 dias'
  );
  assert.equal(companionTokenTtlMs({ COMPANION_TOKEN_TTL_DAYS: '7' }), 7 * day);
  assert.equal(companionTokenTtlMs({ COMPANION_TOKEN_TTL_DAYS: '0' }), 90 * day);
  assert.equal(companionTokenTtlMs({ COMPANION_TOKEN_TTL_DAYS: '99999' }), 3650 * day);
  assert.equal(companionTokenTtlMs({ COMPANION_TOKEN_TTL_DAYS: 'abc' }), 90 * day);
});

test('last_used_at: no máximo uma escrita a cada 5 min por token', () => {
  resetCompanionTokenStore();
  const base = createMemoryCompanionTokenStore();
  let touches = 0;
  setCompanionTokenStore({
    ...base,
    touch(token, at) {
      touches += 1;
      base.touch?.(token, at);
    },
  });
  const ticket = createCompanionPairingTicket('http://127.0.0.1:3000', 60_000);
  const paired = exchangePairingTicketForDeviceToken(ticket.pairingToken, 'Pixel');
  const token = paired.ok ? paired.deviceToken : '';

  verifyPersistentDeviceToken(token);
  verifyPersistentDeviceToken(token);
  assert.equal(touches, 1, 'duas requisições seguidas não escrevem duas vezes');
  verifyPersistentDeviceToken(token, Date.now() + 6 * 60_000);
  assert.equal(touches, 2, 'depois de 5 min grava de novo');
  resetCompanionTokenStore();
});

test('ticket: hostUrl inválido cai no endereço local e barras finais saem', () => {
  const bad = createCompanionPairingTicket('javascript:alert(1)');
  assert.equal(bad.hostUrl, 'http://127.0.0.1:3000');
  const good = createCompanionPairingTicket('http://192.168.0.10:3000///');
  assert.equal(good.hostUrl, 'http://192.168.0.10:3000');
});

test('buildActionableMobileNotification gera botões em português para aprovação remota', () => {
  const notif = buildActionableMobileNotification(
    'n1',
    'Atualização de Driver',
    'Deseja autorizar a instalação do driver de rede no PC?'
  );
  assert.deepEqual(
    notif.actions.map((a) => a.label),
    ['Autorizar', 'Recusar', 'Adiar 15 min']
  );

  // Troca também aceita código curto (ex.: A1B2-C3D4)
  const shortTicket = createCompanionPairingTicket('http://192.168.1.50:3000', 60_000);
  const byCode = exchangePairingTicketForDeviceToken(shortTicket.code.toLowerCase(), 'iPhone');
  assert.equal(byCode.ok, true);
});
