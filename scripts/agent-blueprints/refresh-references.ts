/**
 * Regrava as referências dos agentes instalados a partir dos blueprints atuais.
 *
 * Regras:
 * - só toca em referências cujo caminho existe no blueprint do agente;
 * - pula referências editadas pelo usuário (coluna `origin = 'user'`) e diz quais ficaram de fora;
 * - referências criadas pelo usuário (fora do blueprint) ficam intactas;
 * - antes de substituir uma referência antiga vinda do blueprint, copia o conteúdo
 *   para `reference-backups/<data>/`, como rede de segurança;
 * - sem `--apply` apenas relata o que faria (dry-run).
 *
 * Uso:
 *   npm run refresh:agent-references            # dry-run
 *   npm run refresh:agent-references -- --apply # grava
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalSqliteBrainStore, type LocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';
import { AGENT_BLUEPRINTS } from '../../server/agents/agentBlueprints.generated.ts';

export type RefreshAgentReferencesOptions = {
  /** Diretório do cérebro. Ignorado quando `store` é informado. */
  dataDir?: string;
  /** `true` grava as mudanças; `false` (padrão) só relata. */
  apply?: boolean;
  /** Destino das mensagens. Padrão: `console.log`. */
  log?: (line: string) => void;
  /** Store já aberto (reaproveitado no teste). Não é fechado pela função. */
  store?: LocalSqliteBrainStore;
};

export type RefreshAgentReferencesReport = {
  applied: boolean;
  updated: number;
  inserted: number;
  unchanged: number;
  keptUserReferences: number;
  skippedAgents: number;
  skippedEdited: number;
  /** Mudanças feitas (ou que o dry-run faria). */
  changes: Array<{ owner: string; role: string; path: string; action: 'update' | 'insert' }>;
  /** Referências puladas por edição do usuário. */
  skipped: Array<{ owner: string; role: string; path: string }>;
  /** Pasta do backup quando algo foi gravado; `null` caso contrário. */
  backupRoot: string | null;
};

type Row = { owner: string };

export function refreshAgentReferences(options: RefreshAgentReferencesOptions = {}): RefreshAgentReferencesReport {
  const apply = options.apply === true;
  const log = options.log || ((line: string) => console.log(line));
  const dataDir = options.dataDir || process.env.CALMON_BRAIN_DIR || path.join(os.homedir(), 'JARVIS-Brain');
  let backupRoot: string | null = null;
  const getBackupRoot = () =>
    (backupRoot ??= path.join(dataDir, 'reference-backups', new Date().toISOString().replace(/[:.]/g, '-')));

  const store = options.store || createLocalSqliteBrainStore({ dataDir });
  const ownsStore = !options.store;
  const db = store.getDatabaseHandle();

  const report: RefreshAgentReferencesReport = {
    applied: apply,
    updated: 0,
    inserted: 0,
    unchanged: 0,
    keptUserReferences: 0,
    skippedAgents: 0,
    skippedEdited: 0,
    changes: [],
    skipped: [],
    backupRoot: null,
  };

  try {
    const owners = (db.prepare('SELECT DISTINCT owner_user_id AS owner FROM agent_cores').all() as Row[]).map(
      (row) => row.owner
    );

    for (const owner of owners) {
      const cores = store.listAgentCores(owner);
      for (const core of cores) {
        const blueprint = AGENT_BLUEPRINTS[core.agent_role];
        if (!blueprint || blueprint.references.length === 0) {
          report.skippedAgents += 1;
          continue;
        }

        const current = store.listAgentReferences(owner, core.agent_role);
        const byPath = new Map(current.map((reference) => [reference.path, reference]));
        const blueprintPaths = new Set(blueprint.references.map((reference) => reference.path));
        const userReferences = current.filter((reference) => !blueprintPaths.has(reference.path));
        report.keptUserReferences += userReferences.length;

        const changes: string[] = [];
        for (const reference of blueprint.references) {
          const existing = byPath.get(reference.path);

          if (existing?.origin === 'user') {
            report.skippedEdited += 1;
            report.skipped.push({ owner, role: core.agent_role, path: reference.path });
            continue;
          }

          if (existing && existing.content_markdown === reference.content) {
            report.unchanged += 1;
            continue;
          }

          const action = existing ? 'update' : 'insert';
          if (existing) report.updated += 1;
          else report.inserted += 1;
          report.changes.push({ owner, role: core.agent_role, path: reference.path, action });
          changes.push(
            existing
              ? `${action} ${reference.path} (${existing.size_bytes} -> ${Buffer.byteLength(reference.content, 'utf8')} bytes)`
              : `${action} ${reference.path}`
          );
          if (!apply) continue;

          if (existing) {
            const backupPath = path.join(getBackupRoot(), owner, core.agent_role, path.basename(reference.path));
            fs.mkdirSync(path.dirname(backupPath), { recursive: true });
            fs.writeFileSync(backupPath, existing.content_markdown, 'utf8');
          }

          store.upsertAgentReference(owner, core.agent_role, {
            path: reference.path,
            title: reference.title,
            when_to_load: reference.when_to_load,
            content_markdown: reference.content,
            origin: 'blueprint',
          });
        }

        if (changes.length > 0) {
          log(`[${owner}] ${core.agent_role}: ${changes.length} referência(s)`);
          for (const change of changes) log(`  - ${change}`);
        }
      }
    }
  } finally {
    if (ownsStore) store.close();
  }

  report.backupRoot = backupRoot;

  log('');
  log(apply ? 'Aplicado.' : 'Dry-run (use --apply para gravar).');
  log(
    `atualizadas=${report.updated} inseridas=${report.inserted} iguais=${report.unchanged} puladas_editadas=${report.skippedEdited} mantidas_do_usuario=${report.keptUserReferences} agentes_sem_blueprint=${report.skippedAgents}`
  );
  if (report.skipped.length > 0) {
    const lines = new Map<string, string[]>();
    for (const item of report.skipped) {
      const key = `[${item.owner}] ${item.role}`;
      lines.set(key, [...(lines.get(key) || []), item.path]);
    }
    log('');
    log('Puladas por edição do usuário (o conteúdo do usuário ficou como estava):');
    for (const [key, paths] of lines) log(`  ${key}: ${paths.join(', ')}`);
  }
  if (report.backupRoot) {
    log(`backup do conteúdo anterior: ${report.backupRoot}`);
  }

  return report;
}

const invokedDirectly =
  !!process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  refreshAgentReferences({ apply: process.argv.includes('--apply') });
}
