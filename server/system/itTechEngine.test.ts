import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  acquireSystemActionLock,
  buildElevatedUacCommand,
  buildInstallerIntegrityCheckPs,
  buildLockWorkstationCommand,
  clampSystemVolume,
  protectSecretWithWindowsDpapi,
  releaseSystemActionLock,
  resolveAllowedAppLaunch,
  resolveSafeOpenPath,
  runUserModeWindowsDiagnostics,
  sanitizeWingetPackageId,
  sealCalmonVaultPin,
  stripPinFromOutgoingText,
  unprotectSecretWithWindowsDpapi,
  verifyCalmonVaultPin,
} from './itTechEngine.ts';

test('itTechEngine valida IDs winget, bloqueia command injection e path traversal', () => {
  assert.equal(sanitizeWingetPackageId('OpenJS.NodeJS.LTS'), 'OpenJS.NodeJS.LTS');
  assert.equal(sanitizeWingetPackageId('NodeJS && calc.exe'), null);

  assert.equal(resolveAllowedAppLaunch('Calculadora').allowed, true);
  assert.equal(resolveAllowedAppLaunch('powershell_malicioso').allowed, false);

  const root = path.resolve('C:/Users/Administrator/Frontend_calmonHub');
  assert.ok(resolveSafeOpenPath(root, 'docs/release.md') !== null);
  assert.equal(resolveSafeOpenPath(root, '../../Windows/System32/cmd.exe'), null);

  assert.equal(clampSystemVolume(140), 100);
  assert.equal(clampSystemVolume(-10), 0);
  assert.equal(buildLockWorkstationCommand().bin, 'rundll32.exe');
});

test('itTechEngine impõe lock de concorrência em instalações/updates', () => {
  assert.equal(acquireSystemActionLock('windows_update'), true);
  assert.equal(acquireSystemActionLock('driver_install'), false);
  releaseSystemActionLock('windows_update');
  assert.equal(acquireSystemActionLock('driver_install'), true);
  releaseSystemActionLock('driver_install');
});

test('Cofre de PIN verifica com scrypt+timingSafeEqual e nunca vaza em texto/logs', () => {
  const sealed = sealCalmonVaultPin('258099');
  assert.equal(verifyCalmonVaultPin('258099', sealed), true);
  assert.equal(verifyCalmonVaultPin('000000', sealed), false);

  const sanitized = stripPinFromOutgoingText('Meu PIN é 258099 e senha=258099', '258099');
  assert.ok(!sanitized.includes('258099'));
  assert.ok(sanitized.includes('[PIN_PROTEGIDO]'));
});

test('Fase 6: integridade SHA-256/Authenticode, UAC, apps naturais e diagnóstico modo usuário', async () => {
  assert.equal(resolveAllowedAppLaunch('Abre o navegador').target, 'https://www.google.com');
  assert.equal(resolveAllowedAppLaunch('Abre o VS Code').target, 'code');

  const psCheck = buildInstallerIntegrityCheckPs('C:\\temp\\setup.exe', 'ab12cd34');
  assert.ok(psCheck.includes('Get-FileHash') && psCheck.includes('Get-AuthenticodeSignature'));

  const uac = buildElevatedUacCommand('winget_upgrade');
  assert.equal(uac.bin, 'powershell.exe');
  assert.ok(uac.args.join(' ').includes('-Verb RunAs -Wait'));

  const diag = await runUserModeWindowsDiagnostics();
  assert.ok(diag.checkedAt.length > 0);
  assert.ok(diag.diskHealth.length > 0);
});

test('DPAPI do Windows cifra e decifra segredo do cofre em memória local', async () => {
  if (process.platform !== 'win32') {
    assert.deepEqual(await protectSecretWithWindowsDpapi('pin-calmon-2026'), { ok: false });
    assert.equal(await unprotectSecretWithWindowsDpapi(''), null);
    return;
  }

  const sealed = await protectSecretWithWindowsDpapi('pin-calmon-2026');
  assert.equal(sealed.ok, true);
  assert.ok(sealed.protectedBase64 && sealed.protectedBase64.length > 10);
  const plain = await unprotectSecretWithWindowsDpapi(sealed.protectedBase64!);
  assert.equal(plain, 'pin-calmon-2026');
});
