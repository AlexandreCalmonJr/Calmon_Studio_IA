import { Worker } from 'node:worker_threads';

export interface AsyncWorkerQueryResult<T = Record<string, unknown>> {
  rows: T[];
  durationMs: number;
}

const WORKER_SCRIPT = `
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');

(async () => {
  const started = Date.now();
  const db = new DatabaseSync(workerData.dbPath, {
    readOnly: Boolean(workerData.readOnly),
  });
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    if (workerData.mode === 'quick_check') {
      const jm = db.prepare('PRAGMA journal_mode').get();
      const chk = db.prepare('PRAGMA quick_check(1)').get();
      parentPort.postMessage({
        ok: true,
        result: {
          journalMode: String(jm?.journal_mode || 'wal').toLowerCase(),
          integrity: String(chk?.quick_check || 'ok'),
        },
        durationMs: Date.now() - started,
      });
    } else if (workerData.mode === 'vacuum_into') {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      const escaped = String(workerData.targetPath).replace(/'/g, "''");
      db.exec("VACUUM INTO '" + escaped + "'");
      parentPort.postMessage({
        ok: true,
        result: { targetPath: workerData.targetPath },
        durationMs: Date.now() - started,
      });
    } else if (workerData.mode === 'query_all') {
      const stmt = db.prepare(String(workerData.sql));
      const params = Array.isArray(workerData.params) ? workerData.params : [];
      const rows = stmt.all(...params);
      parentPort.postMessage({
        ok: true,
        result: rows,
        durationMs: Date.now() - started,
      });
    } else {
      throw new Error('Unknown worker mode: ' + String(workerData.mode));
    }
  } catch (err) {
    parentPort.postMessage({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    try { db.close(); } catch {}
  }
})();
`;

function runInSqliteWorker<T>(workerData: Record<string, unknown>): Promise<{ result: T; durationMs: number }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SCRIPT, {
      eval: true,
      workerData,
    });
    let settled = false;
    worker.once('message', (msg: { ok: boolean; result?: T; durationMs?: number; error?: string }) => {
      settled = true;
      if (msg.ok) {
        resolve({ result: msg.result as T, durationMs: Number(msg.durationMs || 0) });
      } else {
        reject(new Error(msg.error || 'SQLite worker error'));
      }
    });
    worker.once('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    worker.once('exit', (code) => {
      if (!settled && code !== 0) {
        settled = true;
        reject(new Error(`SQLite worker exited with code ${code}`));
      }
    });
  });
}

export async function runQuickCheckAsync(
  dbPath: string,
): Promise<{ journalMode: string; integrity: string; durationMs: number }> {
  const { result, durationMs } = await runInSqliteWorker<{ journalMode: string; integrity: string }>({
    dbPath,
    readOnly: true,
    mode: 'quick_check',
  });
  return { ...result, durationMs };
}

export async function vacuumIntoAsync(dbPath: string, targetPath: string): Promise<{ durationMs: number }> {
  const { durationMs } = await runInSqliteWorker<{ targetPath: string }>({
    dbPath,
    readOnly: false,
    mode: 'vacuum_into',
    targetPath,
  });
  return { durationMs };
}

export async function queryAllAsync<T = Record<string, unknown>>(
  dbPath: string,
  sql: string,
  params: Array<string | number | null> = [],
): Promise<AsyncWorkerQueryResult<T>> {
  const { result, durationMs } = await runInSqliteWorker<T[]>({
    dbPath,
    readOnly: true,
    mode: 'query_all',
    sql,
    params,
  });
  return { rows: result, durationMs };
}

