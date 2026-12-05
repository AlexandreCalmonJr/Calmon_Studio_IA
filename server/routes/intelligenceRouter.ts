import fs from 'node:fs';
import express, { Request, Response, Router } from 'express';
import { serverState, requireAuth, nowIso } from '../state/serverState.ts';
import { requireRole, resolveSafeProjectFilePath } from '../security/serverHardening.ts';
import { fail } from '../security/apiError.ts';

/**
 * Inteligência de engenharia (F-03).
 *
 * As três rotas abaixo alimentam `/executive-report` com dados que já existem no
 * runtime — nada de métricas fabricadas:
 *
 *  - `productivity-roi`  → tarefas concluídas + telemetria de inferência real;
 *  - `tech-debt/:id`     → leitura dos arquivos listados no projeto do workspace
 *                          (com fallback para os arquivos carregados na IDE);
 *  - `executive-report`  → consolidado em Markdown a partir dos dois anteriores.
 *
 * Quando não há arquivos legíveis, o relatório assume explicitamente a fonte
 * `metadata` e informa a limitação, em vez de inventar números.
 */

const CLOUD_REFERENCE_USD_PER_1K_TOKENS = 0.005; // referência de mercado para tokens em nuvem
const BRL_PER_USD = 5.4; // câmbio de referência para exibição
const HOURS_SAVED_PER_TASK = 0.42;
const TOKENS_PER_TASK_ESTIMATE = 4_500;
const MAX_SCANNED_FILES = 60;
const LARGE_FILE_LINES = 500;

type ScanSource = 'workspace_files' | 'ide_store' | 'metadata';

interface ScanResult {
  source: ScanSource;
  filesRead: number;
  totalLines: number;
  commentLines: number;
  todoMarkers: number;
  largestFileLines: number;
  largeFiles: number;
}

interface ProjectLike {
  id?: string;
  name?: string;
  description?: string;
  type?: string;
  path?: string;
  mode?: string;
  file_count?: number;
  files?: unknown;
  updated_at?: string;
}

function analyzeSource(content: string): { lines: number; comments: number; todos: number } {
  const lines = content.split(/\r?\n/);
  let comments = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (
      line.startsWith('//') ||
      line.startsWith('#') ||
      line.startsWith('/*') ||
      line.startsWith('*') ||
      line.startsWith('<!--') ||
      line.startsWith('--')
    ) {
      comments += 1;
    }
  }
  const todos = (content.match(/\b(TODO|FIXME|HACK|XXX)\b/g) || []).length;
  return { lines: lines.length, comments, todos };
}

function accumulate(scan: ScanResult, content: string): void {
  const stats = analyzeSource(content);
  scan.filesRead += 1;
  scan.totalLines += stats.lines;
  scan.commentLines += stats.comments;
  scan.todoMarkers += stats.todos;
  scan.largestFileLines = Math.max(scan.largestFileLines, stats.lines);
  if (stats.lines > LARGE_FILE_LINES) scan.largeFiles += 1;
}

function scanProject(project: ProjectLike): ScanResult {
  const scan: ScanResult = {
    source: 'metadata',
    filesRead: 0,
    totalLines: 0,
    commentLines: 0,
    todoMarkers: 0,
    largestFileLines: 0,
    largeFiles: 0,
  };

  const declared = Array.isArray(project.files)
    ? project.files.filter((item): item is string => typeof item === 'string')
    : [];

  for (const rel of declared.slice(0, MAX_SCANNED_FILES)) {
    try {
      const abs = resolveSafeProjectFilePath(process.cwd(), rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      const content = fs.readFileSync(abs, 'utf8').slice(0, 200_000);
      accumulate(scan, content);
    } catch {
      // arquivo declarado mas inacessível: segue para o próximo
    }
  }

  if (scan.filesRead > 0) {
    scan.source = 'workspace_files';
    return scan;
  }

  for (const file of serverState.ideFiles.slice(0, MAX_SCANNED_FILES)) {
    if (typeof file?.content !== 'string') continue;
    accumulate(scan, file.content);
  }

  if (scan.filesRead > 0) {
    scan.source = 'ide_store';
    return scan;
  }

  return scan;
}

function gradeFor(score: number): string {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'E';
}

function buildTechDebt(project: ProjectLike) {
  const scan = scanProject(project);
  const commentRatio =
    scan.totalLines > 0 ? Number(((scan.commentLines / scan.totalLines) * 100).toFixed(1)) : 0;
  const declaredFiles = Array.isArray(project.files) ? project.files.length : 0;
  const totalFiles =
    scan.filesRead > 0 ? scan.filesRead : Number(project.file_count ?? declaredFiles ?? 0);

  let score = 100;
  const recommendations: string[] = [];

  if (scan.totalLines > 0) {
    if (commentRatio < 5) {
      score -= 25;
      recommendations.push(
        `Densidade de comentários muito baixa (${commentRatio}%). Documente decisões de arquitetura e contratos públicos.`,
      );
    } else if (commentRatio < 10) {
      score -= 12;
      recommendations.push(
        `Densidade de comentários em ${commentRatio}%. Amplie a documentação dos módulos mais críticos.`,
      );
    }
  }

  if (scan.todoMarkers > 0) {
    score -= Math.min(20, 4 + scan.todoMarkers * 2);
    recommendations.push(
      `Resolver ${scan.todoMarkers} marcador(es) TODO/FIXME/HACK registrados no código analisado.`,
    );
  }

  if (scan.largeFiles > 0) {
    score -= Math.min(15, scan.largeFiles * 5);
    recommendations.push(
      `Dividir ${scan.largeFiles} arquivo(s) com mais de ${LARGE_FILE_LINES} linhas para reduzir acoplamento.`,
    );
  }

  if (scan.source === 'metadata') {
    recommendations.push(
      'Conteúdo dos arquivos indisponível no ambiente atual: métricas de linhas e comentários não puderam ser calculadas.',
    );
  }

  if (recommendations.length === 0) {
    recommendations.push('Nenhuma dívida técnica crítica detectada no escopo analisado.');
  }

  score = Math.max(0, Math.min(100, score));

  return {
    project_id: String(project.id || ''),
    project_name: String(project.name || project.id || 'Projeto'),
    score,
    grade: gradeFor(score),
    metrics: {
      total_lines_of_code: scan.totalLines,
      total_files: totalFiles,
      files_analyzed: scan.filesRead,
      comment_ratio_percent: commentRatio,
      todo_markers: scan.todoMarkers,
      largest_file_lines: scan.largestFileLines,
    },
    recommendations,
    source: scan.source,
    generated_at: nowIso(),
  };
}

function buildRoi() {
  const tasks = serverState.tasksList;
  const completed = tasks.filter(
    (task) => task.is_completed === true || task.status === 'completed',
  );
  const telemetry = serverState.telemetryRecords;
  const local = telemetry.filter(
    (record) => String(record.provider || '').toLowerCase() === 'ollama',
  );

  const sumTokens = (records: typeof telemetry) =>
    records.reduce(
      (total, record) => total + (record.prompt_tokens || 0) + (record.completion_tokens || 0),
      0,
    );

  const localTokens = sumTokens(local);
  const totalTokens = sumTokens(telemetry);
  const measuredCostUsd = telemetry.reduce((total, record) => total + (record.cost_usd || 0), 0);
  const tokensSaved = localTokens > 0 ? localTokens : completed.length * TOKENS_PER_TASK_ESTIMATE;
  const costSavedUsd = Number(
    ((tokensSaved / 1_000) * CLOUD_REFERENCE_USD_PER_1K_TOKENS).toFixed(2),
  );

  return {
    total_tasks_completed: completed.length,
    engineering_hours_saved: Number((completed.length * HOURS_SAVED_PER_TASK).toFixed(1)),
    cost_saved_usd: costSavedUsd,
    cost_saved_brl: Number((costSavedUsd * BRL_PER_USD).toFixed(2)),
    estimated_tokens_saved: tokensSaved,
    total_inferences: telemetry.length,
    local_inferences: local.length,
    total_tokens: totalTokens,
    measured_cost_usd: Number(measuredCostUsd.toFixed(4)),
    assumptions: {
      cloud_reference_usd_per_1k_tokens: CLOUD_REFERENCE_USD_PER_1K_TOKENS,
      brl_per_usd: BRL_PER_USD,
      hours_saved_per_task: HOURS_SAVED_PER_TASK,
      tokens_per_task_estimate: TOKENS_PER_TASK_ESTIMATE,
      tokens_source: localTokens > 0 ? 'telemetry_local' : 'tasks_estimate',
    },
    generated_at: nowIso(),
  };
}

function findProject(projectId?: string): ProjectLike | undefined {
  const projects = serverState.workspaceProjects as ProjectLike[];
  if (!projectId) return projects[0];
  const wanted = projectId.toLowerCase();
  return projects.find((project) => String(project.id || '').toLowerCase() === wanted);
}

function formatUsd(value: number): string {
  return `US$ ${value.toFixed(2)}`;
}

function buildExecutiveMarkdown(project: ProjectLike, isAdmin: boolean): string {
  const debt = buildTechDebt(project);
  const roi = buildRoi();
  const updated = project.updated_at ? new Date(project.updated_at).toLocaleString('pt-BR') : '—';

  const lines: string[] = [
    `# Relatório Executivo — ${project.name || project.id}`,
    '',
    `Gerado em ${new Date().toLocaleString('pt-BR')} pelo Calmon Studio.`,
    '',
    '## 1. Projeto',
    '',
    `- **Identificador:** ${project.id || '—'}`,
    `- **Tipo:** ${project.type || '—'}`,
    `- **Modo:** ${project.mode || '—'}`,
    `- **Caminho:** ${project.path || '—'}`,
    `- **Arquivos declarados:** ${project.file_count ?? (Array.isArray(project.files) ? project.files.length : 0)}`,
    `- **Atualizado em:** ${updated}`,
    project.description ? `- **Descrição:** ${project.description}` : '',
    '',
    '## 2. Saúde arquitetural e dívida técnica',
    '',
    `- **Nota:** ${debt.score}/100 (${debt.grade})`,
    `- **Linhas de código analisadas:** ${debt.metrics.total_lines_of_code}`,
    `- **Arquivos analisados:** ${debt.metrics.files_analyzed} de ${debt.metrics.total_files}`,
    `- **Densidade de comentários:** ${debt.metrics.comment_ratio_percent}%`,
    `- **Maior arquivo:** ${debt.metrics.largest_file_lines} linhas`,
    `- **Marcadores TODO/FIXME:** ${debt.metrics.todo_markers}`,
    `- **Fonte dos dados:** ${debt.source}`,
    '',
    '### Recomendações',
    '',
    ...debt.recommendations.map((rec) => `- ${rec}`),
    '',
  ];

  if (isAdmin) {
    lines.push(
      '## 3. Uso e produtividade (visão global)',
      '',
      `- **Tarefas concluídas:** ${roi.total_tasks_completed}`,
      `- **Horas potencialmente poupadas:** ${roi.engineering_hours_saved}h`,
      `- **Economia estimada em nuvem:** ${formatUsd(roi.cost_saved_usd)} (aprox. R$ ${roi.cost_saved_brl.toFixed(2)})`,
      `- **Tokens estimados poupados:** ${roi.estimated_tokens_saved}`,
      `- **Inferências registradas:** ${roi.total_inferences} (${roi.local_inferences} locais)`,
      `- **Tokens processados:** ${roi.total_tokens}`,
      `- **Custo medido:** ${formatUsd(roi.measured_cost_usd)}`,
      '',
    );
  } else {
    lines.push(
      '## 3. Uso e produtividade',
      '',
      '- Indicadores globais de ROI disponíveis apenas para administradores.',
      '',
    );
  }

  lines.push(
    '## 4. Observações',
    '',
    '- Métricas de economia são estimativas e usam uma referência de custo de nuvem documentada.',
    '- A dívida técnica considera apenas arquivos legíveis pelo servidor no momento da geração.',
    '',
  );

  return lines.filter((line, index, all) => !(line === '' && all[index - 1] === '')).join('\n');
}

export function createIntelligenceRouter(): Router {
  const router = express.Router();

  router.get('/intelligence/productivity-roi', requireAuth, requireRole('admin'), (_req, res) => {
    res.json(buildRoi());
  });

  router.get('/intelligence/tech-debt/:projectId', requireAuth, (req: Request, res: Response) => {
    const project = findProject(String(req.params.projectId || ''));
    if (!project) {
      fail(res, 404, 'project_not_found', 'Projeto não encontrado para análise de dívida técnica.');
      return;
    }
    res.json(buildTechDebt(project));
  });

  router.get('/intelligence/executive-report', requireAuth, (req: Request, res: Response) => {
    const requested = req.query.project_id ? String(req.query.project_id) : '';
    const project = findProject(requested);
    if (!project) {
      fail(res, 404, 'project_not_found', 'Projeto não encontrado para o relatório executivo.');
      return;
    }
    const session = (req as Request & { calmonSession?: { role?: string } }).calmonSession;
    const isAdmin = session?.role === 'admin';
    const debt = buildTechDebt(project);
    res.json({
      project_id: project.id,
      project_name: project.name,
      markdown: buildExecutiveMarkdown(project, isAdmin),
      score: debt.score,
      grade: debt.grade,
      generated_at: nowIso(),
    });
  });

  return router;
}
