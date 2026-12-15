/**
 * Escopo por dono (`owner_user_id`) dos dados mutáveis dos agentes.
 *
 * O catálogo de agentes (personas, SOUL/MEMORY/SKILL do blueprint) é
 * compartilhado. O que pertence a um usuário é: memórias de agente, histórico
 * de conversa, rotas de modelo e dados de workspace.
 *
 * Política de legado: registros gravados antes do escopo por dono (sem
 * `owner_user_id`, ou com chave antiga só de papel) pertencem ao admin local.
 * A normalização é determinística e idempotente: rodar de novo produz o mesmo
 * resultado, nunca copia o legado para outro usuário.
 */

export const LEGACY_OWNER_USER_ID = 'admin';

/** Separador NUL: papéis são slugs e nomes de usuário não o contêm. */
export const AGENT_MEMORY_KEY_SEPARATOR = '\u0000';

export function normalizeOwnerUserId(value: unknown): string {
  const clean = String(value ?? '').trim();
  return clean || LEGACY_OWNER_USER_ID;
}

/** Chave composta `owner\0role` do mapa em memória de memórias de agente. */
export function agentMemoryKey(ownerUserId: unknown, agentRole: unknown): string {
  return `${normalizeOwnerUserId(ownerUserId)}${AGENT_MEMORY_KEY_SEPARATOR}${String(agentRole ?? '').trim()}`;
}

export function splitAgentMemoryKey(key: string): { ownerUserId: string; agentRole: string } | null {
  const raw = String(key ?? '');
  const index = raw.indexOf(AGENT_MEMORY_KEY_SEPARATOR);
  if (index <= 0) return null;
  const ownerUserId = raw.slice(0, index).trim();
  const agentRole = raw.slice(index + 1).trim();
  if (!ownerUserId || !agentRole) return null;
  return { ownerUserId, agentRole };
}

/**
 * Migra entradas persistidas no formato antigo (`role -> memórias`) para o
 * formato composto do admin local. Entradas já compostas ficam intactas.
 */
export function normalizePersistedAgentMemoryEntries(
  entries: unknown
): Array<[string, Array<Record<string, unknown>>]> {
  if (!Array.isArray(entries)) return [];
  const normalized = new Map<string, Array<Record<string, unknown>>>();
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [rawKey, rawValue] = entry;
    if (!Array.isArray(rawValue)) continue;
    const key = String(rawKey ?? '').trim();
    if (!key) continue;
    const split = splitAgentMemoryKey(key);
    const scopedKey = split ? key : agentMemoryKey(LEGACY_OWNER_USER_ID, key);
    normalized.set(scopedKey, rawValue as Array<Record<string, unknown>>);
  }
  return Array.from(normalized.entries());
}

export function agentRouteOwnerUserId(route: Record<string, unknown> | null | undefined): string {
  return normalizeOwnerUserId(route?.owner_user_id);
}

export function listAgentRoutesForOwner<T extends Record<string, unknown>>(
  routes: readonly T[],
  ownerUserId: unknown
): T[] {
  const owner = normalizeOwnerUserId(ownerUserId);
  return routes.filter((route) => agentRouteOwnerUserId(route) === owner);
}

export function findAgentRouteForOwner<T extends Record<string, unknown>>(
  routes: readonly T[],
  ownerUserId: unknown,
  agentRole: string
): T | null {
  const owner = normalizeOwnerUserId(ownerUserId);
  const role = String(agentRole ?? '');
  return (
    routes.find(
      (route) => agentRouteOwnerUserId(route) === owner && String(route.agent_role ?? '') === role
    ) || null
  );
}

export function upsertAgentRouteForOwner<T extends Record<string, unknown>>(
  routes: readonly T[],
  ownerUserId: unknown,
  entry: T
): T[] {
  const owner = normalizeOwnerUserId(ownerUserId);
  const role = String(entry.agent_role ?? '');
  const scopedEntry = { ...entry, owner_user_id: owner } as T;
  return [
    ...routes.filter(
      (route) => !(agentRouteOwnerUserId(route) === owner && String(route.agent_role ?? '') === role)
    ),
    scopedEntry,
  ];
}

export function removeAgentRouteForOwner<T extends Record<string, unknown>>(
  routes: readonly T[],
  ownerUserId: unknown,
  agentRole: string
): T[] {
  const owner = normalizeOwnerUserId(ownerUserId);
  const role = String(agentRole ?? '');
  return routes.filter(
    (route) => !(agentRouteOwnerUserId(route) === owner && String(route.agent_role ?? '') === role)
  );
}

/**
 * Normaliza rotas persistidas antigas (sem dono) para o admin local.
 * Idempotente: rotas já normalizadas não mudam.
 */
export function normalizePersistedAgentRoutes<T extends Record<string, unknown>>(routes: readonly T[]): T[] {
  return routes.map((route) =>
    route.owner_user_id ? route : ({ ...route, owner_user_id: LEGACY_OWNER_USER_ID } as T)
  );
}
