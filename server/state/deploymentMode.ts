/**
 * Modo de implantação do produto (ADR-016).
 *
 * - `local` (padrão): instalação single-user na máquina do dono; a UI entra pelo
 *   modo local (`POST /auth/local`, restrito a loopback).
 * - `server`: servidor/hub online; a UI mantém o login por conta, gestão de
 *   usuários e RBAC.
 *
 * A flag é pública e somente leitura (a UI só precisa saber o que mostrar).
 * Ela NUNCA substitui a sessão HTTP: o modo local usa o token emitido pelo
 * servidor em `/auth/local`.
 */
export type DeploymentMode = 'local' | 'server';

export const DEPLOYMENT_MODE_ENV = 'CALMON_DEPLOYMENT_MODE';
export const DEFAULT_DEPLOYMENT_MODE: DeploymentMode = 'local';

const VALID_MODES: readonly DeploymentMode[] = ['local', 'server'];

// Aviso único por valor inválido: evita poluir o log a cada request.
const warnedInvalidValues = new Set<string>();

/** Normaliza o valor bruto da env; inválido cai para `local` com aviso único. */
export function resolveDeploymentMode(raw?: string | null): DeploymentMode {
  const normalized = String(raw ?? '').trim().toLowerCase();
  if (!normalized) return DEFAULT_DEPLOYMENT_MODE;
  if ((VALID_MODES as readonly string[]).includes(normalized)) {
    return normalized as DeploymentMode;
  }
  if (!warnedInvalidValues.has(normalized)) {
    warnedInvalidValues.add(normalized);
    console.warn(
      `[deployment] ${DEPLOYMENT_MODE_ENV} inválido ("${normalized}"). ` +
        `Valores aceitos: local, server. Assumindo "${DEFAULT_DEPLOYMENT_MODE}".`
    );
  }
  return DEFAULT_DEPLOYMENT_MODE;
}

/**
 * Lê o modo atual. Recebe o env por parâmetro para testes; em produção usa
 * `process.env` e respeita alterações em runtime (sem cache no import).
 */
export function getDeploymentMode(
  env: Record<string, string | undefined> = process.env
): DeploymentMode {
  return resolveDeploymentMode(env[DEPLOYMENT_MODE_ENV]);
}

export function isServerDeploymentMode(
  env: Record<string, string | undefined> = process.env
): boolean {
  return getDeploymentMode(env) === 'server';
}
