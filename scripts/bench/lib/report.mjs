/**
 * Geração dos artefatos do benchmark: JSON completo + Markdown legível.
 */
import fs from 'node:fs';
import path from 'node:path';
import { round } from './metrics.mjs';

const KEY_METRICS = {
  A: ['startupMs', 'startupToReadyzMs', 'shellStartupMs', 'livez.p95', 'readyz.p95', 'authenticated.p95'],
  B: ['idle2CpuPercent', 'idle2RssDeltaMB', 'idle10CpuPercent', 'idle10RssDeltaMB'],
  C: ['navigationP50Ms', 'navigationP95Ms'],
  D: ['ttftMs.p50', 'ttftMs.p95', 'durationMs.p50', 'durationMs.p95', 'tokensPerSecond.p50', 'errors'],
  E: ['ttftMs.p50', 'ttftMs.p95', 'durationMs.p50', 'durationMs.p95', 'tokensPerSecond.p50', 'errors'],
  F: ['retrieval.p50', 'retrieval.p95', 'embeddingWrite.p50', 'embeddingWrite.p95'],
  G: ['overall.p50', 'overall.p95'],
  H: ['shutdownMs', 'restartReadyMs'],
};

function formatNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'n/a';
  return String(round(value, 2));
}

function escapeCell(value) {
  return String(value ?? 'n/a').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function statusLabel(status) {
  if (status === 'measured') return 'medido';
  if (status === 'requires-follow-up') return 'requires-follow-up';
  if (status === 'failed') return 'falhou';
  return status;
}

function keyMetricEntries(scenario) {
  const summary = scenario.summary || {};
  const preferred = KEY_METRICS[scenario.id] || [];
  const chosen = preferred.filter((key) => summary[key]?.count);
  if (chosen.length) return chosen.map((key) => [key, summary[key]]);
  return Object.entries(summary)
    .filter(([, value]) => value?.count)
    .slice(0, 6);
}

export function renderMarkdown(report) {
  const lines = [];
  const env = report.environment || {};
  const config = report.config || {};
  lines.push('# Baseline desktop (Electron -> Tauri) - Fase 1');
  lines.push('');
  lines.push(
    `Gerado em **${report.generatedAt}** · alvo **${config.target}** · ` +
      `modo **${report.quick ? 'quick (smoke)' : 'completo'}** · execuções por cenário: **${config.runs}**`,
  );
  lines.push('');

  lines.push('## Ambiente');
  lines.push('');
  lines.push('| Item | Valor |');
  lines.push('| --- | --- |');
  lines.push(
    `| SO | ${escapeCell([env.os?.caption, env.os?.version, env.os?.build, env.os?.arch].filter(Boolean).join(' · ') || env.os?.platform)} |`,
  );
  lines.push(
    `| CPU | ${escapeCell(`${env.cpu?.model || 'n/a'} · ${env.cpu?.cores ?? '?'} núcleos / ${env.cpu?.logicalProcessors ?? '?'} threads${env.cpu?.maxClockMHz ? ` · ${env.cpu.maxClockMHz} MHz` : ''}`)} |`,
  );
  lines.push(`| RAM | ${escapeCell(`${env.memory?.totalMB ?? '?'} MB total · ${env.memory?.freeMB ?? '?'} MB livre`)} |`);
  lines.push(`| Node | ${escapeCell(env.node)} |`);
  lines.push(`| App | ${escapeCell(`${env.app?.name || '?'}@${env.app?.version || '?'}`)} |`);
  lines.push(
    `| Electron | ${escapeCell(env.electron?.available ? `${env.electron.version} (${env.electron.executablePath})` : `indisponível: ${env.electron?.reason || 'desconhecido'}`)} |`,
  );
  lines.push(
    `| Playwright | ${escapeCell(env.playwright?.available ? env.playwright.version : `indisponível: ${env.playwright?.reason || 'desconhecido'}`)} |`,
  );
  lines.push(
    `| Tauri | ${escapeCell(env.tauri?.available ? `${env.tauri.version} (${env.tauri.executablePath})` : `indisponível: ${env.tauri?.reason || 'desconhecido'}`)} |`,
  );
  lines.push(
    `| Git | ${escapeCell(`${env.git?.shortCommit || '?'} · ${env.git?.branch || '?'}${env.git?.dirty ? ` · sujo (${env.git.dirtyFileCount} arquivos)` : ' · limpo'}`)} |`,
  );
  lines.push('');

  lines.push('## Configuração');
  lines.push('');
  lines.push('| Item | Valor |');
  lines.push('| --- | --- |');
  lines.push(`| Alvo solicitado | ${escapeCell(config.targetRequested)} |`);
  lines.push(`| Alvo efetivo | ${escapeCell(config.target)} |`);
  lines.push(`| Cenários | ${escapeCell((config.scenarios || []).join(', '))} |`);
  lines.push(`| Execuções por cenário | ${escapeCell(config.runs)} |`);
  lines.push(`| Iterações de latência | ${escapeCell(config.iterations)} (warmup ${escapeCell(config.warmup)}) |`);
  lines.push(
    `| Provedor de IA (D/E) | ${escapeCell(
      config.aiProviders?.length
        ? `${config.aiProviders.map((provider) => `${provider.id} (${provider.envVar})`).join(', ')} · modelo ${config.aiModel || 'do provedor'} · ${config.aiIterations} iteração(ões) · timeout ${config.streamTimeoutMs} ms`
        : 'nenhum no ambiente (D/E requires-follow-up)',
    )} |`,
  );
  lines.push(`| Agente do cenário E | ${escapeCell(config.agentRole)} |`);
  lines.push(`| Janelas de repouso | ${escapeCell(`${config.idle2Ms} ms / ${config.idle10Ms} ms`)} |`);
  lines.push(`| Entrada do servidor | ${escapeCell(config.serverEntry || 'n/a')} |`);
  lines.push(`| Entrada do Tauri | ${escapeCell(config.tauriEntry || 'n/a')} |`);
  lines.push(`| Diretório de saída | ${escapeCell(config.outDir)} |`);
  lines.push(`| Dados | diretório temporário descartável por execução (SQLITE_DATA_DIR/CALMON_USER_DATA_DIR) |`);
  lines.push('');
  lines.push(
    'D/E medem o **backend Express** diretamente via SSE (`POST /api/v1/chat/stream` e `POST /api/v1/agents/<role>/stream`), sem renderer/UI: os números valem para os alvos server, Electron e Tauri que compartilham o mesmo backend, mas **não** medem paint da UI. TTFT = ms até o primeiro evento de token; tokens = eventos de token SSE.',
  );
  lines.push('');

  lines.push('## Resumo dos cenários');
  lines.push('');
  lines.push('| Cenário | Status | Execuções | Métrica | Mediana | Mín | Máx | IQR | MAD |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const scenario of report.scenarios || []) {
    const entries = keyMetricEntries(scenario);
    const measuredRuns = (scenario.runs || []).filter((run) => run.status === 'measured').length;
    if (!entries.length) {
      lines.push(
        `| ${scenario.id} · ${escapeCell(scenario.name)} | ${statusLabel(scenario.status)} | ${measuredRuns} | n/a | n/a | n/a | n/a | n/a | n/a |`,
      );
      continue;
    }
    for (const [key, value] of entries) {
      lines.push(
        `| ${scenario.id} · ${escapeCell(scenario.name)} | ${statusLabel(scenario.status)} | ${measuredRuns} | ${escapeCell(key)} | ${formatNumber(value.median)} | ${formatNumber(value.min)} | ${formatNumber(value.max)} | ${formatNumber(value.iqr)} | ${formatNumber(value.mad)} |`,
      );
    }
  }
  lines.push('');

  const followUps = (report.scenarios || []).filter((scenario) => scenario.status === 'requires-follow-up');
  lines.push('## Requires follow-up');
  lines.push('');
  if (!followUps.length) lines.push('- Nenhum.');
  for (const scenario of followUps) {
    lines.push(`- **${scenario.id} · ${scenario.name}**: ${scenario.reason}`);
  }
  lines.push('');

  const failedRuns = (report.scenarios || []).flatMap((scenario) =>
    (scenario.runs || []).filter((run) => run.status === 'failed').map((run) => ({ scenario, run })),
  );
  if (failedRuns.length) {
    lines.push('## Execuções com falha');
    lines.push('');
    for (const { scenario, run } of failedRuns) {
      lines.push(`- ${scenario.id} · execução ${run.run}: ${run.error}`);
    }
    lines.push('');
  }

  lines.push('## Avisos');
  lines.push('');
  const warnings = [...new Set(report.warnings || [])];
  if (!warnings.length) lines.push('- Nenhum.');
  for (const warning of warnings) lines.push(`- ${warning}`);
  lines.push('');

  lines.push('## Limitações e interpretação');
  lines.push('');
  for (const limitation of report.limitations || []) lines.push(`- ${limitation}`);
  lines.push('');

  lines.push('## Artefatos');
  lines.push('');
  lines.push(`- JSON completo: \`${report.artifacts?.json || 'n/a'}\``);
  lines.push(`- Markdown: \`${report.artifacts?.markdown || 'n/a'}\``);
  lines.push('');
  return lines.join('\n');
}

/** Escreve JSON + Markdown e devolve os caminhos gerados. */
export function writeReports(report, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = report.generatedAt.replace(/[:.]/g, '-');
  const base = `desktop-baseline-${stamp}`;
  const jsonPath = path.resolve(outDir, `${base}.json`);
  const markdownPath = path.resolve(outDir, `${base}.md`);
  report.artifacts = { json: jsonPath, markdown: markdownPath };
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  fs.writeFileSync(markdownPath, renderMarkdown(report), 'utf8');
  return { jsonPath, markdownPath };
}
