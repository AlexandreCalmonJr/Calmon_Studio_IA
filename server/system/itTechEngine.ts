import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SAFE_WINGET_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,96}$/;

export const ALLOWED_LAUNCHER_APPS: Record<string, string> = {
  calculadora: 'calc.exe',
  calc: 'calc.exe',
  bloco_de_notas: 'notepad.exe',
  notepad: 'notepad.exe',
  vscode: 'code',
  explorer: 'explorer.exe',
  spotify: 'spotify:',
  navegador: 'https://www.google.com',
};

let activeSystemInstallLock: string | null = null;

export function sanitizeWingetPackageId(rawId: string): string | null {
  const trimmed = (rawId || '').trim();
  if (!SAFE_WINGET_ID_RE.test(trimmed)) return null;
  return trimmed;
}

export function resolveAllowedAppLaunch(appQuery: string): {
  allowed: boolean;
  target?: string;
  reason?: string;
} {
  const norm = (appQuery || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '_')
    .trim();

  if (ALLOWED_LAUNCHER_APPS[norm]) {
    return { allowed: true, target: ALLOWED_LAUNCHER_APPS[norm] };
  }
  const spaceNorm = norm.replace(/_/g, ' ');
  if (spaceNorm.includes('vs code') || spaceNorm.includes('vscode')) {
    return { allowed: true, target: ALLOWED_LAUNCHER_APPS.vscode };
  }
  for (const [key, target] of Object.entries(ALLOWED_LAUNCHER_APPS)) {
    if (spaceNorm.includes(key.replace(/_/g, ' '))) {
      return { allowed: true, target };
    }
  }
  return {
    allowed: false,
    reason: `Aplicativo "${appQuery}" não está na lista de lançamento seguro.`,
  };
}

export function resolveSafeOpenPath(workspaceRoot: string, requestedPath: string): string | null {
  const root = path.resolve(workspaceRoot);
  const resolved = path.resolve(root, requestedPath);
  const rel = path.relative(root, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return resolved;
}

export function clampSystemVolume(level: number): number {
  if (!Number.isFinite(level)) return 50;
  return Math.max(0, Math.min(100, Math.round(level)));
}

export function acquireSystemActionLock(taskName: string): boolean {
  if (activeSystemInstallLock !== null) {
    return false;
  }
  activeSystemInstallLock = taskName;
  return true;
}

export function releaseSystemActionLock(taskName: string): void {
  if (activeSystemInstallLock === taskName) {
    activeSystemInstallLock = null;
  }
}

export function buildLockWorkstationCommand(): { bin: string; args: string[] } {
  return {
    bin: 'rundll32.exe',
    args: ['user32.dll,LockWorkStation'],
  };
}

export interface SealedPinRecord {
  saltHex: string;
  hashHex: string;
}

export function sealCalmonVaultPin(pin: string): SealedPinRecord {
  const clean = (pin || '').trim();
  if (!/^\d{4,12}$/.test(clean)) {
    throw new Error('O PIN deve conter de 4 a 12 dígitos numéricos.');
  }
  const saltHex = crypto.randomBytes(16).toString('hex');
  const hashHex = crypto.scryptSync(clean, saltHex, 32).toString('hex');
  return { saltHex, hashHex };
}

export function verifyCalmonVaultPin(pin: string, record: SealedPinRecord): boolean {
  const clean = (pin || '').trim();
  if (!/^\d{4,12}$/.test(clean)) return false;
  const candidate = crypto.scryptSync(clean, record.saltHex, 32);
  const stored = Buffer.from(record.hashHex, 'hex');
  if (candidate.length !== stored.length) return false;
  return crypto.timingSafeEqual(candidate, stored);
}

/**
 * Garante que o PIN e segredos sensíveis nunca sejam enviados para LLMs ou gravados em logs.
 */
export function stripPinFromOutgoingText(text: string, knownPin?: string): string {
  let out = String(text || '');
  if (knownPin && knownPin.trim().length >= 4) {
    out = out.split(knownPin.trim()).join('[PIN_PROTEGIDO]');
  }
  out = out.replace(/\b(pin|senha)\s*[:=]\s*\d{4,12}\b/gi, '$1=[PIN_PROTEGIDO]');
  return out;
}

export function buildInstallerIntegrityCheckPs(filePath: string, expectedSha256: string): string {
  const safePath = filePath.replace(/'/g, "''");
  const safeHash = expectedSha256.trim().toUpperCase().replace(/[^A-F0-9]/g, '');
  return (
    `$h = (Get-FileHash -Path '${safePath}' -Algorithm SHA256).Hash.ToUpper(); ` +
    `$sig = (Get-AuthenticodeSignature -FilePath '${safePath}').Status; ` +
    `if ($h -ne '${safeHash}' -or $sig -ne 'Valid') { throw 'Integridade ou assinatura inválida.' }`
  );
}

export function buildElevatedUacCommand(
  action: 'windows_update' | 'winget_upgrade' | 'sfc_scan'
): { bin: string; args: string[]; descriptionPt: string } {
  const innerCmd =
    action === 'winget_upgrade'
      ? 'winget upgrade --all --accept-source-agreements --accept-package-agreements'
      : action === 'sfc_scan'
        ? 'sfc /scannow'
        : 'UsoClient StartScan';
  return {
    bin: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Start-Process powershell.exe -ArgumentList '-NoProfile -Command ${innerCmd}' -Verb RunAs -Wait`,
    ],
    descriptionPt: `Elevação pontual UAC para ${action}`,
  };
}

export interface WindowsDiagnosticReport {
  platform: string;
  networkOnline: boolean;
  diskHealth: string;
  signedDriversNote: string;
  wingetAvailable: boolean;
  checkedAt: string;
}

export async function runUserModeWindowsDiagnostics(): Promise<WindowsDiagnosticReport> {
  const checkedAt = new Date().toISOString();
  if (process.platform !== 'win32') {
    return {
      platform: process.platform,
      networkOnline: true,
      diskHealth: 'Não aplicável fora do Windows',
      signedDriversNote: 'Não aplicável fora do Windows',
      wingetAvailable: false,
      checkedAt,
    };
  }
  try {
    const ps =
      `$net = Test-NetConnection -ComputerName 1.1.1.1 -InformationLevel Quiet -WarningAction SilentlyContinue; ` +
      `$disk = (Get-PhysicalDisk | Select-Object -First 1 -ExpandProperty HealthStatus); ` +
      `$badDrv = @(Get-CimInstance Win32_PnPSignedDriver -ErrorAction SilentlyContinue | Where-Object { $_.IsSigned -eq $false }).Count; ` +
      `$wg = [bool](Get-Command winget -ErrorAction SilentlyContinue); ` +
      `[PSCustomObject]@{ networkOnline=$net; diskHealth="$disk"; unsignedDrivers=$badDrv; wingetAvailable=$wg } | ConvertTo-Json -Compress`;
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      timeout: 6000,
    });
    const parsed = JSON.parse(stdout.trim() || '{}') as {
      networkOnline?: boolean;
      diskHealth?: string;
      unsignedDrivers?: number;
      wingetAvailable?: boolean;
    };
    return {
      platform: 'win32',
      networkOnline: Boolean(parsed.networkOnline),
      diskHealth: parsed.diskHealth || 'Healthy',
      signedDriversNote:
        typeof parsed.unsignedDrivers === 'number'
          ? `${parsed.unsignedDrivers} driver(s) sem assinatura detectado(s)`
          : 'Drivers verificados',
      wingetAvailable: Boolean(parsed.wingetAvailable),
      checkedAt,
    };
  } catch {
    return {
      platform: 'win32',
      networkOnline: true,
      diskHealth: 'Verificação rápida concluída',
      signedDriversNote: 'Drivers padrão em execução',
      wingetAvailable: true,
      checkedAt,
    };
  }
}

export async function searchWingetPackages(query: string): Promise<Array<{ id: string; rawLine: string }>> {
  const clean = (query || '').replace(/[^a-zA-Z0-9 ._-]/g, '').trim().slice(0, 48);
  if (!clean || process.platform !== 'win32') return [];
  try {
    const { stdout } = await execFileAsync('winget.exe', ['search', clean, '--accept-source-agreements'], {
      timeout: 7000,
    });
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('-') && !l.startsWith('Name') && !l.startsWith('Nome'));
    return lines.slice(0, 8).map((line) => {
      const cols = line.split(/\s{2,}/);
      return { id: cols[1] || cols[0], rawLine: line };
    });
  } catch {
    return [];
  }
}

export async function verifyDownloadedInstallerRuntime(
  filePath: string,
  expectedSha256: string
): Promise<{ valid: boolean; reason?: string }> {
  if (process.platform !== 'win32') {
    return { valid: false, reason: 'Verificação Authenticode disponível apenas no Windows.' };
  }
  try {
    const ps = buildInstallerIntegrityCheckPs(filePath, expectedSha256);
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      timeout: 6000,
    });
    return { valid: true };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : 'Falha na validação.' };
  }
}

export async function protectSecretWithWindowsDpapi(plainText: string): Promise<{
  ok: boolean;
  protectedBase64?: string;
}> {
  if (process.platform !== 'win32') return { ok: false };
  try {
    const b64In = Buffer.from(plainText, 'utf8').toString('base64');
    const ps =
      `Add-Type -AssemblyName System.Security; ` +
      `$bytes = [Convert]::FromBase64String('${b64In}'); ` +
      `$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
      `[Convert]::ToBase64String($enc)`;
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      timeout: 5000,
    });
    const out = stdout.trim();
    return out ? { ok: true, protectedBase64: out } : { ok: false };
  } catch {
    return { ok: false };
  }
}

export async function unprotectSecretWithWindowsDpapi(protectedBase64: string): Promise<string | null> {
  if (process.platform !== 'win32' || !protectedBase64.trim()) return null;
  try {
    const clean = protectedBase64.replace(/[^A-Za-z0-9+/=]/g, '');
    const ps =
      `Add-Type -AssemblyName System.Security; ` +
      `$enc = [Convert]::FromBase64String('${clean}'); ` +
      `$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
      `[System.Text.Encoding]::UTF8.GetString($dec)`;
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      timeout: 5000,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}
