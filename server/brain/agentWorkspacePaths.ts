/**
 * Caminhos de workspace por dono (`owner_user_id`) para pacotes de agente.
 *
 * O diretório espelho de `SOUL.md` / `MEMORY.md` / `SKILL.md` / `references/`
 * precisa ser isolado por dono. Antes deste módulo o caminho era apenas
 * `workspaces/agent_<role>`, o que fazia dois usuários com o mesmo papel
 * compartilharem os mesmos arquivos em disco.
 *
 * Layout novo:
 *   workspaces/u_<ownerKey>/agent_<slug>/{SOUL.md,MEMORY.md,SKILL.md,references/}
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { resolveConfinedPath, sanitizeWorkspaceSlug } from './workspaceMemoryStore.ts';

/** Chave de diretório estável e curta para um dono. */
export function ownerWorkspaceKey(ownerUserId: string): string {
  const clean = String(ownerUserId || 'admin').trim().toLowerCase() || 'admin';
  if (clean === 'admin') return 'u_admin';
  const digest = createHash('sha256').update(clean, 'utf8').digest('hex').slice(0, 12);
  return `u_${digest}`;
}

/** Caminho do diretório do pacote de um agente, confinado ao diretório base. */
export function resolveAgentWorkspaceDir(
  workspacesDir: string,
  ownerUserId: string,
  workspaceSlug: string
): string {
  const ownerRoot = path.join(workspacesDir, ownerWorkspaceKey(ownerUserId));
  const safeSlug = sanitizeWorkspaceSlug(workspaceSlug);
  return resolveConfinedPath(ownerRoot, safeSlug);
}

export interface AgentPackageFilePaths {
  dir: string;
  soulPath: string;
  memoryPath: string;
  skillPath: string;
  referencesDir: string;
}

/** Resolve todos os caminhos de arquivos do pacote de um agente. */
export function resolveAgentPackageFilePaths(
  workspacesDir: string,
  ownerUserId: string,
  workspaceSlug: string
): AgentPackageFilePaths {
  const dir = resolveAgentWorkspaceDir(workspacesDir, ownerUserId, workspaceSlug);
  return {
    dir,
    soulPath: path.join(dir, 'SOUL.md'),
    memoryPath: path.join(dir, 'MEMORY.md'),
    skillPath: path.join(dir, 'SKILL.md'),
    referencesDir: path.join(dir, 'references'),
  };
}

export interface LegacyWorkspaceMigrationOptions {
  workspacesDir: string;
  /** Retorna os donos que usam um `workspace_slug` em `agent_cores`. */
  findOwnersBySlug: (slug: string) => string[];
  log?: (message: string) => void;
}

export interface LegacyWorkspaceMigrationResult {
  moved: number;
  copied: number;
  skipped: number;
  details: string[];
}

/**
 * Move diretórios legados `workspaces/agent_<slug>` para o layout por dono.
 *
 * - um dono: move;
 * - vários donos: copia para cada um e remove o legado apenas se todas as cópias
 *   forem concluídas;
 * - nenhum dono ou destino já existente: mantém o legado e registra o motivo.
 *
 * É idempotente: depois da primeira execução não há mais diretórios `agent_*`
 * no nível superior.
 */
export function relocateLegacyAgentWorkspaces(
  options: LegacyWorkspaceMigrationOptions
): LegacyWorkspaceMigrationResult {
  const result: LegacyWorkspaceMigrationResult = { moved: 0, copied: 0, skipped: 0, details: [] };
  const root = path.resolve(options.workspacesDir);
  if (!fs.existsSync(root)) return result;

  const entries = fs.readdirSync(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    if (!name.startsWith('agent_')) continue;

    const src = path.join(root, name);
    let owners: string[] = [];
    try {
      owners = Array.from(
        new Set(
          (options.findOwnersBySlug(name) || [])
            .map((owner) => String(owner || '').trim())
            .filter(Boolean)
        )
      );
    } catch (err) {
      result.skipped += 1;
      result.details.push(`${name}: falha ao consultar donos (${String(err)}).`);
      continue;
    }

    if (owners.length === 0) {
      result.skipped += 1;
      result.details.push(`${name}: nenhum dono correspondente em agent_cores; mantido no lugar.`);
      continue;
    }

    if (owners.length === 1) {
      const dest = path.join(root, ownerWorkspaceKey(owners[0]), name);
      if (fs.existsSync(dest)) {
        result.skipped += 1;
        result.details.push(`${name}: destino já existe para ${owners[0]}; mantido no lugar.`);
        continue;
      }
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.renameSync(src, dest);
        result.moved += 1;
        result.details.push(`${name}: movido para ${owners[0]}.`);
      } catch (err) {
        result.skipped += 1;
        result.details.push(`${name}: falha ao mover (${String(err)}).`);
      }
      continue;
    }

    let copiedForAll = true;
    for (const owner of owners) {
      const dest = path.join(root, ownerWorkspaceKey(owner), name);
      if (fs.existsSync(dest)) {
        result.details.push(`${name}: já existe para ${owner}.`);
        continue;
      }
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.cpSync(src, dest, { recursive: true, errorOnExist: false });
        result.copied += 1;
        result.details.push(`${name}: copiado para ${owner}.`);
      } catch (err) {
        copiedForAll = false;
        result.details.push(`${name}: falha ao copiar para ${owner} (${String(err)}).`);
      }
    }

    if (copiedForAll) {
      try {
        fs.rmSync(src, { recursive: true, force: true });
      } catch {
        result.details.push(`${name}: cópias concluídas, mas o legado não pôde ser removido.`);
      }
    } else {
      result.skipped += 1;
      result.details.push(`${name}: mantido porque houve falha em alguma cópia.`);
    }
  }

  if (options.log) {
    for (const detail of result.details) options.log(`[agent-workspace-migration] ${detail}`);
  }

  return result;
}
