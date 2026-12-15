/**
 * Identidade restrita anexada a requisições autenticadas por token de companion.
 *
 * O companion nunca herda a conta/papel do dono: ele é uma credencial de
 * dispositivo e recebe o menor privilégio necessário para as rotas do
 * assistente (leitura). O dono é usado apenas para atribuir os dados ao usuário
 * correto, não para conceder autorização administrativa.
 */
import type { Request } from 'express';

export interface CompanionCallerIdentity {
  kind: 'companion';
  viaCompanion: true;
  deviceId: string;
  deviceName: string;
  ownerUserId: string;
  /** Papel efetivo do companion; nunca é o papel do dono. */
  role: 'companion';
  /** Escopos mínimos: companion não executa ferramentas de escrita. */
  scopes: readonly ['studio:read'];
}

export interface CompanionIdentityRequest extends Request {
  calmonCompanion?: CompanionCallerIdentity;
}

/** Anexa a identidade restrita à requisição (usado pelo middleware). */
export function attachCompanionIdentity(
  req: Request,
  identity: CompanionCallerIdentity
): void {
  (req as CompanionIdentityRequest).calmonCompanion = identity;
}

/** Lê a identidade de companion, quando presente. */
export function getCompanionCaller(req: Request): CompanionCallerIdentity | null {
  return (req as CompanionIdentityRequest).calmonCompanion ?? null;
}
