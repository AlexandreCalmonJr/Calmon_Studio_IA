/**
 * Benchmark versionado de leitura do SQLite (pendência P-03).
 *
 * Cria um banco temporário, popula com dados representativos e mede p50/p95/p99
 * das leituras mais usadas pelo Control Plane. Sai com código 1 se o p95 de
 * algum cenário exceder o orçamento configurado.
 *
 * Uso:
 *   npm run bench:sqlite
 *   npm run bench:sqlite -- --iterations 500 --threshold-ms 20 --json
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalSqliteBrainStore } from '../../server/brain/sqliteBrainStore.ts';
import {
  createCoreReadScenarios,
  runReadBenchmark,
  type ReadScenario,
} from '../../server/brain/sqliteReadBenchmark.ts';

interface CliOptions {
  iterations: number;
  thresholdMs: number;
  json: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { iterations: 200, thresholdMs: 20, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--iterations') {
      options.iterations = Number(argv[++i]);
    } else if (arg === '--threshold-ms') {
      options.thresholdMs = Number(argv[++i]);
    }
  }
  if (!Number.isFinite(options.iterations) || options.iterations < 1) {
    throw new Error('--iterations precisa ser um inteiro positivo.');
  }
  if (!Number.isFinite(options.thresholdMs) || options.thresholdMs <= 0) {
    throw new Error('--threshold-ms precisa ser um número positivo.');
  }
  return options;
}

type BenchStore = ReturnType<typeof createLocalSqliteBrainStore>;

function seed(store: BenchStore): { sessions: number; messages: number; auditLogs: number; tasks: number } {
  const now = new Date().toISOString();
  const sessions = 120;
  const messagesPerSession = 15;
  const auditLogs = 2000;
  const tasks = 500;

  for (let s = 0; s < sessions; s += 1) {
    const sessionId = `bench_sess_${s}`;
    store.upsertChatSessionRecord({
      id: sessionId,
      user_id: 'admin',
      title: `Sessão de benchmark ${s}`,
      mode: 'standard',
      created_at: now,
      updated_at: now,
    });
    for (let m = 0; m < messagesPerSession; m += 1) {
      store.appendChatMessageRecord({
        id: `${sessionId}_m_${m}`,
        session_id: sessionId,
        user_id: 'admin',
        role: m % 2 === 0 ? 'user' : 'assistant',
        content: `benchmark mensagem ${s}-${m} com conteúdo de leitura para medir o p95 do SQLite`,
        created_at: now,
      });
    }
  }

  for (let i = 0; i < auditLogs; i += 1) {
    store.appendAuditLog({
      action: 'benchmark.read',
      actor: 'bench',
      resource: `res_${i}`,
      detail: `leitura ${i} de benchmark`,
    });
  }

  for (let i = 0; i < tasks; i += 1) {
    store.upsertTaskRecord({
      task_id: `tsk_bench_${i}`,
      session_id: `bench_sess_${i % sessions}`,
      user_prompt: `prompt ${i} de benchmark`,
      status: 'completed',
      created_at: now,
    });
  }

  return { sessions, messages: sessions * messagesPerSession, auditLogs, tasks };
}

function printReport(
  result: ReturnType<typeof runReadBenchmark>,
  thresholdMs: number,
  seeded: ReturnType<typeof seed>,
): void {
  const header = ['Cenário', 'p50', 'p95', 'p99', 'máx'];
  const rows = result.scenarios.map((scenario) => [
    scenario.name,
    `${scenario.p50Ms.toFixed(2)} ms`,
    `${scenario.p95Ms.toFixed(2)} ms`,
    `${scenario.p99Ms.toFixed(2)} ms`,
    `${scenario.maxMs.toFixed(2)} ms`,
  ]);

  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column].length)),
  );
  const formatRow = (row: string[]) =>
    row.map((cell, column) => cell.padEnd(widths[column])).join('  ');

  console.log(
    `Banco de benchmark: ${seeded.sessions} sessões, ${seeded.messages} mensagens, ` +
      `${seeded.auditLogs} logs de auditoria, ${seeded.tasks} tarefas.`,
  );
  console.log(`Iterações por cenário: ${result.iterations}`);
  console.log('');
  console.log(formatRow(header));
  console.log(formatRow(widths.map((width) => '-'.repeat(width))));
  rows.forEach((row) => console.log(formatRow(row)));
  console.log('');

  const overBudget = result.scenarios.filter((scenario) => scenario.p95Ms > thresholdMs);
  if (overBudget.length > 0) {
    console.error(
      `❌ p95 acima do orçamento de ${thresholdMs} ms em: ` +
        overBudget.map((scenario) => `${scenario.name} (${scenario.p95Ms.toFixed(2)} ms)`).join(', '),
    );
  } else {
    console.log(`✅ p95 geral ${result.overallP95Ms.toFixed(2)} ms (orçamento ${thresholdMs} ms).`);
  }
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calmon-sqlite-bench-'));
  const store = createLocalSqliteBrainStore({
    dataDir: tempDir,
    dbFilename: 'bench.db',
    brainName: 'Benchmark Local',
    assistantName: 'Benchmark',
  });

  try {
    const seeded = seed(store);
    const scenarios: ReadScenario[] = [
      ...createCoreReadScenarios(store),
      {
        name: 'chat_messages',
        run: () => store.getChatSessionMessagesRelational('bench_sess_0', 250),
      },
      {
        name: 'chat_search_fts',
        run: () => store.searchChatForUser('admin', 'benchmark', 30),
      },
    ];

    const result = runReadBenchmark(scenarios, options.iterations);
    printReport(result, options.thresholdMs, seeded);
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    }

    if (result.scenarios.some((scenario) => scenario.p95Ms > options.thresholdMs)) {
      process.exitCode = 1;
    }
  } finally {
    store.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main();
