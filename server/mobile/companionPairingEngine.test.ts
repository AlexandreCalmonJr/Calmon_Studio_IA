import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildActionableMobileNotification,
  createCompanionPairingTicket,
  exchangePairingTicketForDeviceToken,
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
