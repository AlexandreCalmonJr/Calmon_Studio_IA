import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type VaultSecretSource = 'env' | 'persisted' | 'generated';

export interface VaultSecretResolution {
  secret: string;
  source: VaultSecretSource;
}

export const VAULT_PIN_FILE_NAME = 'vault-pin.secret';

/** Resolve o diretório de dados usado para persistir o PIN do Vault. */
export function resolveVaultDataDir(): string {
  const configured = String(process.env.SQLITE_DATA_DIR || '').trim();
  if (configured) {
    return path.isAbsolute(configured) ? configured : path.resolve(process.cwd(), configured);
  }
  return path.join(process.cwd(), '.jarvis-brain');
}

/** Caminho absoluto do arquivo que guarda o PIN persistido do Vault. */
export function resolveVaultSecretPath(): string {
  return path.join(resolveVaultDataDir(), VAULT_PIN_FILE_NAME);
}

/**
 * Resolve o segredo do Vault com precedência: env > arquivo persistido > geração.
 * A geração é persistida para sobreviver a restarts; falhas de escrita não derrubam o servidor.
 */
export function resolveVaultSecret(): VaultSecretResolution {
  const envPin = String(process.env.JARVIS_VAULT_PIN || '').trim();
  if (envPin) {
    return { secret: envPin, source: 'env' };
  }

  const secretPath = resolveVaultSecretPath();
  try {
    if (fs.existsSync(secretPath)) {
      const persisted = fs.readFileSync(secretPath, 'utf8').trim();
      if (persisted) {
        return { secret: persisted, source: 'persisted' };
      }
    }
  } catch {
    // Leitura falhou: segue para geração de um novo segredo.
  }

  const secret = crypto.randomBytes(16).toString('hex');
  try {
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    fs.writeFileSync(secretPath, secret, { mode: 0o600 });
  } catch {
    // Falha ao persistir não deve impedir o servidor de subir.
  }
  return { secret, source: 'generated' };
}
