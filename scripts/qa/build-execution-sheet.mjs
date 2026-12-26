#!/usr/bin/env node
/**
 * Gera a planilha de execução (XLSX + CSV) e o checklist Markdown a partir do
 * plano de testes por página e aba, já com a triagem do Release Gate.
 *
 * Uso (na raiz do repo):
 *   node scripts/qa/build-execution-sheet.mjs
 *
 * Saídas:
 *   docs/qa/PLANO_EXECUCAO.xlsx
 *   docs/qa/PLANO_EXECUCAO.csv
 *   docs/qa/CHECKLIST_EXECUCAO.md
 */
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

const ROOT = process.cwd();
const PLAN_PATH = path.join(ROOT, 'docs', 'qa', 'PLANO_DE_TESTES_POR_PAGINA_E_ABA.md');
const OUT_DIR = path.join(ROOT, 'docs', 'qa');
const XLSX_PATH = path.join(OUT_DIR, 'PLANO_EXECUCAO.xlsx');
const CSV_PATH = path.join(OUT_DIR, 'PLANO_EXECUCAO.csv');
const CHECKLIST_PATH = path.join(OUT_DIR, 'CHECKLIST_EXECUCAO.md');

const PRIORITY = {
  F1: 'P0', F2: 'P0', F3: 'P0', F4: 'P0', F5: 'P0', F6: 'P0', F7: 'P1', F8: 'P2',
  F9: 'P0', F10: 'P1', F11: 'P1', F12: 'P1',
  U1: 'P0', U2: 'P1', U3: 'P0', U4: 'P1', U5: 'P0', U6: 'P0', U7: 'P1',
  U8: 'P2', U9: 'P1', U10: 'P0', U11: 'P1',
  D1: 'P1', D2: 'P2', D3: 'P1', D4: 'P2', D5: 'P2', D6: 'P1', D7: 'P1',
  D8: 'P1', D9: 'P1', D10: 'P2',
  PF1: 'P0', PF2: 'P0', PF3: 'P0', PF4: 'P0', PF5: 'P1', PF6: 'P0', PF7: 'P1',
  PF8: 'P0', PF9: 'P0', PF10: 'P0', PF11: 'P1', PF12: 'P1', PF13: 'P0', PF14: 'P0',
};

/** Peso de risco da pergunta base (quanto maior, mais cedo entra no gate). */
const QUESTION_WEIGHT = {
  F1: 5, F2: 4, F3: 3, F4: 2, F5: 3, F6: 4, F7: 1, F8: 1, F9: 5, F10: 2, F11: 2, F12: 2,
  U1: 4, U2: 2, U3: 5, U4: 2, U5: 4, U6: 3, U7: 2, U8: 1, U9: 1, U10: 4, U11: 2,
  D1: 1, D2: 1, D3: 3, D4: 1, D5: 1, D6: 2, D7: 2, D8: 3, D9: 2, D10: 2,
  PF1: 5, PF2: 5, PF3: 4, PF4: 5, PF5: 4, PF6: 5, PF7: 4, PF8: 5,
  PF9: 4, PF10: 4, PF11: 3, PF12: 3, PF13: 4, PF14: 4,
};

/** Seções de maior risco ganham mais casos no gate. */
const SECTION_TIER = {
  '7.1': 'A', '7.3': 'A', '7.25': 'A', '7.30': 'A',
  '7.31': 'A', '7.32': 'A', '7.33': 'A', '7.34': 'A',
  '7.7': 'B', '7.8': 'B', '7.9': 'B', '7.10': 'B', '7.11': 'B',
  '7.12': 'B', '7.14': 'B', '7.15': 'B', '7.22': 'B', '7.24': 'B',
};

/** Seções B que recebem um caso extra (fecha o gate em 72). */
const EXTRA_B = new Set(['7.7', '7.8', '7.9', '7.10', '7.11', '7.12']);

/** Ordem de execução por ondas de risco. */
const SECTION_ORDER = [
  // Onda 1 — plataforma
  '7.33', '7.34', '7.32', '7.1',
  // Onda 2 — núcleo de IA
  '7.3', '7.30', '7.31',
  // Onda 3 — dados e segurança
  '7.25', '7.9', '7.14', '7.15', '7.24', '7.22',
  // Onda 4 — trabalho
  '7.6', '7.7', '7.8', '7.10', '7.11', '7.12', '7.13',
  // Onda 5 — estúdios e demais
  '7.2', '7.4', '7.5', '7.16', '7.17', '7.18', '7.19', '7.20',
  '7.21', '7.23', '7.26', '7.27', '7.28', '7.29',
];
const SECTION_RANK = new Map(SECTION_ORDER.map((section, index) => [section, index]));

const CRITICAL = /(perder|permiss|token|segred|excluir|restaur|backup|offline|fallback|lease|deleg|inten|barge|interromp|atualiz|updater|salvar|persist|corromp|vazar|autentica|login|aprova|roundtable|mesa redonda|worker|tauri)/i;

const BETA_DIR = path.join(ROOT, 'docs', 'beta');
const BETA_CHECKLIST_PATH = path.join(BETA_DIR, 'GATE_BETA.md');

/**
 * Gate de beta para distribuir aos amigos em modo local (20 casos).
 * A ordem vai de "abriu?" até "usou de verdade?".
 */
const BETA_GATE_IDS = [
  'PT-7.33-01',
  'PT-7.33-03',
  'PT-7.33-14',
  'PT-7.34-01',
  'PT-7.34-02',
  'PT-7.34-07',
  'PT-7.32-01',
  'PT-7.32-15',
  'PT-7.01-01',
  'PT-7.01-08',
  'PT-7.02-01',
  'PT-7.03-01',
  'PT-7.06-01',
  'PT-7.07-01',
  'PT-7.09-01',
  'PT-7.14-01',
  'PT-7.25-16',
  'PT-7.25-29',
  'PT-7.25-67',
  'PT-7.04-01',
];

const BETA_FOCUS = {
  'PT-7.33-01': 'Abrir o app',
  'PT-7.33-03': 'Fechar/bandeja/sair',
  'PT-7.33-14': 'Tela de inicialização',
  'PT-7.34-01': 'Frontend → Axum',
  'PT-7.34-02': 'Fallback Express',
  'PT-7.34-07': 'Streaming do chat',
  'PT-7.32-01': 'Worker no ar',
  'PT-7.32-15': 'Status do worker',
  'PT-7.01-01': 'Entrar',
  'PT-7.01-08': 'Primeiro uso',
  'PT-7.02-01': 'Wizard até o Studio',
  'PT-7.03-01': 'Primeira conversa',
  'PT-7.06-01': 'Criar projeto',
  'PT-7.07-01': 'Salvar arquivo',
  'PT-7.09-01': 'Aprovar/rejeitar',
  'PT-7.14-01': 'Enviar documento',
  'PT-7.25-16': 'Tema',
  'PT-7.25-29': 'Chave de provedor',
  'PT-7.25-67': 'Backup/restauração',
  'PT-7.04-01': 'Live por texto',
};

const BASE_IDS = [
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
  ...Array.from({ length: 11 }, (_, i) => `U${i + 1}`),
  ...Array.from({ length: 10 }, (_, i) => `D${i + 1}`),
];

function dimensionOf(id) {
  if (id.startsWith('PF')) return 'Plataforma (QA)';
  if (id.startsWith('F')) return 'Funcionalidade / QA';
  if (id.startsWith('U')) return 'UX';
  return 'UI / Design / Layout';
}

function priorityOf(ids) {
  const order = ['P0', 'P1', 'P2'];
  return ids
    .map((id) => PRIORITY[id] ?? 'P1')
    .sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
}

function sectionId(section) {
  const [, minor] = section.split('.');
  return `PT-7.${String(minor).padStart(2, '0')}`;
}

function parsePlan() {
  const lines = fs.readFileSync(PLAN_PATH, 'utf8').split(/\r?\n/);
  const sections = [];
  const cases = [];
  const counters = new Map();
  let current = null;
  let subarea = '';

  for (const line of lines) {
    const heading = line.match(/^### (7\.\d+)\s+(.+?)\s*$/);
    if (heading) {
      current = { section: heading[1], title: heading[2] };
      sections.push(current);
      subarea = '';
      continue;
    }
    if (/^## /.test(line)) {
      current = null;
      continue;
    }
    if (!current) continue;

    if (current.section === '7.25') {
      if (line.startsWith('**Celular & Mobile**')) {
        subarea = 'Celular & Mobile (fora de escopo)';
      } else {
        const bold = line.match(/^\*\*([^*]+)\*\*\s*$/);
        if (
          bold &&
          !['Funcionalidade / QA', 'UX', 'UI / Design / Layout'].includes(bold[1].trim())
        ) {
          subarea = bold[1].trim();
        }
      }
    }

    const bullet = line.match(/^- ((?:PF|F|U|D)\d+(?:\/(?:PF|F|U|D)\d+)*) · (.+)$/);
    if (!bullet) continue;

    const base = bullet[1];
    const ids = base.split('/');
    const n = (counters.get(current.section) ?? 0) + 1;
    counters.set(current.section, n);

    cases.push({
      id: `${sectionId(current.section)}-${String(n).padStart(2, '0')}`,
      fila: '',
      gate: '',
      priority: priorityOf(ids),
      basePriority: priorityOf(ids),
      section: current.section,
      sectionTitle: current.title,
      subarea,
      dimension: dimensionOf(ids[0]),
      base,
      check: bullet[2].trim(),
      precondition: `Desktop (Tauri); massa da seção 3.2; abrir: ${current.title}${
        subarea ? ` → ${subarea}` : ''
      }`,
      status: 'Não testado',
      severity: '',
      evidence: '',
      note: '',
      executor: '',
      date: '',
    });
  }

  return { sections, cases };
}

function sectionQuota(section) {
  const tier = SECTION_TIER[section] ?? 'C';
  if (tier === 'A') return 4;
  if (tier === 'B') return EXTRA_B.has(section) ? 3 : 2;
  return 1;
}

function scoreCase(item) {
  const ids = item.base.split('/');
  const question = Math.max(...ids.map((id) => QUESTION_WEIGHT[id] ?? 2));
  const tier = SECTION_TIER[item.section] ?? 'C';
  const sectionWeight = tier === 'A' ? 3 : tier === 'B' ? 2 : 1;
  const critical = CRITICAL.test(item.check) ? 2 : 0;
  return question * 2 + sectionWeight + critical;
}

/**
 * Seleciona o Release Gate: 72 casos P0, com cota por seção e diversidade de
 * dimensão dentro da seção. O restante dos P0 base vira P1 de regressão.
 */
function applyTriage(cases) {
  const bySection = new Map();
  for (const item of cases) {
    if (!bySection.has(item.section)) bySection.set(item.section, []);
    bySection.get(item.section).push(item);
  }

  const gate = [];
  for (const [section, list] of bySection) {
    const quota = sectionQuota(section);
    const candidates = list.filter((item) => item.basePriority === 'P0');
    const picked = [];
    const dimensionCount = new Map();

    while (picked.length < quota && picked.length < candidates.length) {
      let best = null;
      let bestScore = -Infinity;
      for (const item of candidates) {
        if (picked.includes(item)) continue;
        const penalty = 4 * (dimensionCount.get(item.dimension) ?? 0);
        const score = scoreCase(item) - penalty;
        if (score > bestScore) {
          best = item;
          bestScore = score;
        }
      }
      picked.push(best);
      dimensionCount.set(best.dimension, (dimensionCount.get(best.dimension) ?? 0) + 1);
    }
    gate.push(...picked);
  }

  gate.sort((a, b) => {
    const rankA = SECTION_RANK.get(a.section) ?? 999;
    const rankB = SECTION_RANK.get(b.section) ?? 999;
    if (rankA !== rankB) return rankA - rankB;
    return a.id.localeCompare(b.id);
  });

  gate.forEach((item, index) => {
    item.gate = 'S';
    item.fila = index + 1;
    item.priority = 'P0';
  });

  for (const item of cases) {
    if (item.gate) continue;
    item.priority = item.basePriority === 'P2' ? 'P2' : 'P1';
  }
}

const HEADERS = [
  ['ID', 'id', 14],
  ['Fila', 'fila', 7],
  ['Gate', 'gate', 7],
  ['Prioridade', 'priority', 10],
  ['Prioridade base', 'basePriority', 12],
  ['Seção', 'section', 8],
  ['Subárea', 'subarea', 26],
  ['Página/Subsistema', 'sectionTitle', 32],
  ['Dimensão', 'dimension', 22],
  ['Pergunta base', 'base', 13],
  ['Check específico', 'check', 88],
  ['Pré-condição', 'precondition', 42],
  ['Status', 'status', 15],
  ['Severidade', 'severity', 11],
  ['Evidência', 'evidence', 28],
  ['Observação', 'note', 28],
  ['Executor', 'executor', 14],
  ['Data', 'date', 12],
];

function styleHeader(row) {
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E1D1B' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = {
      bottom: { style: 'thin', color: { argb: 'FFD9D4CA' } },
    };
  });
  row.height = 24;
}

const PRIORITY_FILL = {
  P0: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8D7D2' } },
  P1: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFBEBD2' } },
  P2: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE6EFDD' } },
};

function buildWorkbook({ sections, cases, betaCases }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Calmon Studio QA';
  wb.created = new Date();
  wb.calcProperties.fullCalcOnLoad = true;

  const gateCases = cases.filter((item) => item.gate).sort((a, b) => a.fila - b.fila);

  // ---------------------------------------------------------------- Leia-me
  const readme = wb.addWorksheet('Leia-me', { views: [{ showGridLines: false }] });
  readme.columns = [{ width: 120 }];
  const readmeLines = [
    ['Plano de execução de testes — Calmon Studio', 16, true],
    ['', 11],
    ['Escopo: frontend novo (frontend-server) + backend Rust/Axum + fallback Express + worker Python + shell Tauri 2.', 11],
    ['Produto desktop: não há casos de mobile/touch. Janela padrão 1360×860, mínima 960×640.', 11],
    ['', 11],
    ['Release Gate', 13, true],
    [
      `Triagem de ${gateCases.length} casos P0 (de ${
        cases.filter((item) => item.basePriority === 'P0').length
      } P0 base).`,
      11,
    ],
    ['A cota por seção prioriza plataforma, IA/orquestração, Live, worker, Tauri, backend, Configurações e Login.', 11],
    ['O restante dos P0 base vira P1 de regressão. A coluna Prioridade base preserva a classificação original.', 11],
    ['A coluna Fila (1–72) define a ordem de execução por onda de risco.', 11],
    ['', 11],
    ['Arquivos gerados', 13, true],
    ['• PLANO_EXECUCAO.xlsx (esta planilha)', 11],
    ['• PLANO_EXECUCAO.csv (aba Execucao em CSV ; separado por ponto e vírgula, UTF-8 com BOM)', 11],
    ['• CHECKLIST_EXECUCAO.md (checklist para rodar no PR/issue)', 11],
    ['• Fonte: docs/qa/PLANO_DE_TESTES_POR_PAGINA_E_ABA.md', 11],
    ['', 11],
    ['Como executar', 13, true],
    ['1. Abra a aba Base_por_Aba e marque o banco padrão (F1–F12, U1–U11, D1–D10) de cada aba.', 11],
    ['2. Na aba Execucao, rode primeiro os casos com Gate = S, em ordem de Fila.', 11],
    ['3. Depois siga os P1 de regressão e, por último, os P2.', 11],
    ['4. Preencha Status, Severidade, Evidência e Observação.', 11],
    ['5. Abra um bug na aba Bugs para cada falha S0/S1/S2.', 11],
    ['6. A aba Release_Gate é a fila curta; a aba Resumo recalcula ao abrir no Excel.', 11],
    ['', 11],
    ['Status', 13, true],
    ['Não testado · Passou · Falhou · Parcial · Bloqueado · N/A', 11],
    ['', 11],
    ['Severidade', 13, true],
    ['S0 Bloqueador · S1 Crítico · S2 Maior · S3 Menor · S4 Cosmético', 11],
    ['', 11],
    ['Prioridade', 13, true],
    ['P0 Release Gate · P1 importante/regressão · P2 cosmético/raro', 11],
    ['A prioridade é ajustável na triagem (a coluna Prioridade aceita P0/P1/P2).', 11],
    ['', 11],
    ['Registrar sempre em caso de falha', 13, true],
    ['Ambiente (Windows/macOS/Linux + WebView), flags (CALMON_AXUM_FRONTDOOR, CALMON_RUST_ASSISTANT_LOOP,', 11],
    ['CALMON_RUST_WRITES), quem respondeu (Axum :3000 / Express :3001 / worker :8001), dispositivo de áudio', 11],
    ['quando aplicável, e se o worker estava online.', 11],
    ['', 11],
    ['Regenerar', 13, true],
    ['node scripts/qa/build-execution-sheet.mjs', 11],
  ];
  readmeLines.forEach(([text, size, bold], index) => {
    const cell = readme.getCell(`A${index + 1}`);
    cell.value = text;
    cell.font = { size, bold: Boolean(bold), color: { argb: 'FF1E1D1B' } };
    cell.alignment = { wrapText: true, vertical: 'top' };
  });

  // ---------------------------------------------------------------- Resumo
  const summary = wb.addWorksheet('Resumo', { views: [{ showGridLines: false }] });
  summary.columns = [{ width: 26 }, { width: 42 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 12 }];
  summary.getCell('A1').value = 'Resumo da execução';
  summary.getCell('A1').font = { size: 16, bold: true };
  summary.getCell('A2').value = `Gerado em ${new Date().toISOString().slice(0, 10)} · fonte: ${path.relative(ROOT, PLAN_PATH)}`;
  summary.getCell('A2').font = { size: 10, italic: true, color: { argb: 'FF6E6A63' } };
  summary.getCell('A3').value = {
    formula: 'COUNTIF(Execucao!$C:$C,"S")&" casos no Release Gate de "&(COUNTA(Execucao!$A:$A)-1)',
  };
  summary.getCell('A3').font = { size: 11, bold: true, color: { argb: 'FF8A4B3A' } };

  const prHeader = ['Prioridade', 'Descrição', 'Casos', 'Não testado', 'Passou', 'Falhou'];
  prHeader.forEach((value, i) => {
    const cell = summary.getCell(5, i + 1);
    cell.value = value;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E1D1B' } };
  });
  const priorities = [
    ['P0', 'Release Gate'],
    ['P1', 'Regressão/importante'],
    ['P2', 'Cosmético/raro'],
  ];
  priorities.forEach(([key, label], index) => {
    const row = 6 + index;
    summary.getCell(row, 1).value = key;
    summary.getCell(row, 2).value = label;
    summary.getCell(row, 3).value = { formula: `COUNTIF(Execucao!$D:$D,"${key}")` };
    summary.getCell(row, 4).value = {
      formula: `COUNTIFS(Execucao!$D:$D,"${key}",Execucao!$M:$M,"Não testado")`,
    };
    summary.getCell(row, 5).value = {
      formula: `COUNTIFS(Execucao!$D:$D,"${key}",Execucao!$M:$M,"Passou")`,
    };
    summary.getCell(row, 6).value = {
      formula: `COUNTIFS(Execucao!$D:$D,"${key}",Execucao!$M:$M,"Falhou")`,
    };
  });
  summary.getCell(9, 1).value = 'Total';
  summary.getCell(9, 3).value = { formula: 'COUNTA(Execucao!$A:$A)-1' };
  summary.getCell(9, 4).value = { formula: 'COUNTIF(Execucao!$M:$M,"Não testado")' };
  summary.getCell(9, 5).value = { formula: 'COUNTIF(Execucao!$M:$M,"Passou")' };
  summary.getCell(9, 6).value = { formula: 'COUNTIF(Execucao!$M:$M,"Falhou")' };
  summary.getRow(9).eachCell((cell) => {
    cell.font = { bold: true };
  });

  ['Dimensão', '', 'Casos'].forEach((value, i) => {
    const cell = summary.getCell(11, i + 1);
    cell.value = value;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E1D1B' } };
  });
  ['Funcionalidade / QA', 'UX', 'UI / Design / Layout', 'Plataforma (QA)'].forEach((dim, index) => {
    const row = 12 + index;
    summary.getCell(row, 1).value = dim;
    summary.getCell(row, 3).value = { formula: `COUNTIF(Execucao!$I:$I,A${row})` };
  });

  const secHeaderRow = 17;
  ['Seção', 'Página/Subsistema', 'Casos', 'Gate', 'P0', 'P1', 'P2'].forEach((value, i) => {
    const cell = summary.getCell(secHeaderRow, i + 1);
    cell.value = value;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E1D1B' } };
  });
  summary.getColumn(7).width = 8;
  sections.forEach((section, index) => {
    const row = secHeaderRow + 1 + index;
    summary.getCell(row, 1).value = section.section;
    summary.getCell(row, 2).value = section.title;
    summary.getCell(row, 3).value = { formula: `COUNTIF(Execucao!$F:$F,A${row})` };
    summary.getCell(row, 4).value = {
      formula: `COUNTIFS(Execucao!$F:$F,A${row},Execucao!$C:$C,"S")`,
    };
    summary.getCell(row, 5).value = {
      formula: `COUNTIFS(Execucao!$F:$F,A${row},Execucao!$D:$D,"P0")`,
    };
    summary.getCell(row, 6).value = {
      formula: `COUNTIFS(Execucao!$F:$F,A${row},Execucao!$D:$D,"P1")`,
    };
    summary.getCell(row, 7).value = {
      formula: `COUNTIFS(Execucao!$F:$F,A${row},Execucao!$D:$D,"P2")`,
    };
  });

  // ---------------------------------------------------------------- Execucao
  const exec = wb.addWorksheet('Execucao', {
    views: [{ state: 'frozen', xSplit: 5, ySplit: 1 }],
  });
  exec.columns = HEADERS.map(([header, key, width]) => ({ header, key, width }));
  styleHeader(exec.getRow(1));
  cases.forEach((item) => {
    const row = exec.addRow(item);
    row.getCell(4).fill = PRIORITY_FILL[item.priority] ?? PRIORITY_FILL.P2;
    row.getCell(4).font = { bold: true };
    if (item.gate) {
      row.getCell(2).font = { bold: true, color: { argb: 'FF8A4B3A' } };
      row.getCell(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8D7D2' } };
      row.getCell(3).font = { bold: true };
    }
    row.getCell(13).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F0EA' } };
    row.getCell(13).font = { color: { argb: 'FF6E6A63' } };
    row.eachCell((cell) => {
      cell.alignment = { vertical: 'top', wrapText: true };
      cell.border = { bottom: { style: 'hair', color: { argb: 'FFEAE6DF' } } };
    });
    row.getCell(11).font = { size: 10 };
  });
  exec.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: HEADERS.length } };
  const lastRow = cases.length + 1;
  for (let r = 2; r <= lastRow; r += 1) {
    exec.getCell(`D${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"P0,P1,P2"'],
    };
    exec.getCell(`M${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"Não testado,Passou,Falhou,Parcial,Bloqueado,N/A"'],
    };
    exec.getCell(`N${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"S0,S1,S2,S3,S4"'],
    };
  }

  // ---------------------------------------------------------------- Base por aba
  const base = wb.addWorksheet('Base_por_Aba', {
    views: [{ state: 'frozen', xSplit: 2, ySplit: 1 }],
  });
  base.columns = [
    { header: 'Seção', key: 'section', width: 8 },
    { header: 'Página/Subsistema', key: 'title', width: 34 },
    ...BASE_IDS.map((id) => ({ header: `${id}\n${PRIORITY[id]}`, key: id, width: 5 })),
    { header: 'Específicos', key: 'specific', width: 12 },
    { header: 'No gate', key: 'gate', width: 9 },
  ];
  styleHeader(base.getRow(1));
  base.getRow(1).height = 32;
  sections.forEach((section) => {
    const own = cases.filter((item) => item.section === section.section);
    const row = base.addRow({
      section: section.section,
      title: section.title,
      specific: own.length,
      gate: own.filter((item) => item.gate).length,
      ...Object.fromEntries(BASE_IDS.map((id) => [id, '☐'])),
    });
    BASE_IDS.forEach((id, index) => {
      const cell = row.getCell(index + 3);
      cell.alignment = { horizontal: 'center' };
      if (PRIORITY[id] === 'P0') {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDF0EE' } };
      }
    });
  });

  // ---------------------------------------------------------------- Release Gate
  const gateSheet = wb.addWorksheet('Release_Gate', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  gateSheet.columns = [
    { header: 'Fila', key: 'fila', width: 7 },
    { header: 'ID', key: 'id', width: 14 },
    { header: 'Seção', key: 'section', width: 8 },
    { header: 'Dimensão', key: 'dimension', width: 22 },
    { header: 'Pergunta', key: 'base', width: 10 },
    { header: 'Check', key: 'check', width: 90 },
    { header: 'Status', key: 'status', width: 15 },
    { header: 'Evidência', key: 'evidence', width: 30 },
  ];
  styleHeader(gateSheet.getRow(1));
  gateCases.forEach((item) => {
    const row = gateSheet.addRow(item);
    row.eachCell((cell) => {
      cell.alignment = { vertical: 'top', wrapText: true };
      cell.border = { bottom: { style: 'hair', color: { argb: 'FFEAE6DF' } } };
    });
    row.getCell(1).font = { bold: true, color: { argb: 'FF8A4B3A' } };
    row.getCell(7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F0EA' } };
  });
  for (let r = 2; r <= gateCases.length + 1; r += 1) {
    gateSheet.getCell(`G${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"Não testado,Passou,Falhou,Parcial,Bloqueado,N/A"'],
    };
  }

  // ---------------------------------------------------------------- Beta Gate
  const betaSheet = wb.addWorksheet('Beta_Gate', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  betaSheet.columns = [
    { header: 'Ordem', key: 'ordem', width: 7 },
    { header: 'ID', key: 'id', width: 14 },
    { header: 'Seção', key: 'section', width: 8 },
    { header: 'Foco', key: 'focus', width: 26 },
    { header: 'Dimensão', key: 'dimension', width: 22 },
    { header: 'Pergunta', key: 'base', width: 10 },
    { header: 'Check', key: 'check', width: 90 },
    { header: 'Status', key: 'status', width: 15 },
    { header: 'Evidência', key: 'evidence', width: 30 },
  ];
  styleHeader(betaSheet.getRow(1));
  betaCases.forEach((item, index) => {
    const row = betaSheet.addRow({ ordem: index + 1, ...item, focus: BETA_FOCUS[item.id] ?? '' });
    row.eachCell((cell) => {
      cell.alignment = { vertical: 'top', wrapText: true };
      cell.border = { bottom: { style: 'hair', color: { argb: 'FFEAE6DF' } } };
    });
    row.getCell(1).font = { bold: true, color: { argb: 'FF8A4B3A' } };
    row.getCell(8).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F0EA' } };
  });
  for (let r = 2; r <= betaCases.length + 1; r += 1) {
    betaSheet.getCell(`H${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"Não testado,Passou,Falhou,Parcial,Bloqueado,N/A"'],
    };
  }

  // ---------------------------------------------------------------- Bugs
  const bugs = wb.addWorksheet('Bugs', { views: [{ state: 'frozen', ySplit: 1 }] });
  bugs.columns = [
    { header: 'Bug', key: 'bug', width: 10 },
    { header: 'Caso relacionado', key: 'case', width: 16 },
    { header: 'Título', key: 'title', width: 48 },
    { header: 'Severidade', key: 'severity', width: 11 },
    { header: 'Status', key: 'status', width: 14 },
    { header: 'Ambiente', key: 'env', width: 28 },
    { header: 'Passos', key: 'steps', width: 50 },
    { header: 'Esperado', key: 'expected', width: 40 },
    { header: 'Obtido', key: 'actual', width: 40 },
    { header: 'Evidência', key: 'evidence', width: 28 },
    { header: 'Dono', key: 'owner', width: 14 },
    { header: 'Aberto em', key: 'opened', width: 12 },
    { header: 'Corrigido em', key: 'fixed', width: 12 },
    { header: 'Reteste', key: 'retest', width: 12 },
  ];
  styleHeader(bugs.getRow(1));
  for (let r = 2; r <= 41; r += 1) {
    bugs.getCell(`D${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"S0,S1,S2,S3,S4"'],
    };
    bugs.getCell(`E${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"Aberto,Em análise,Em correção,Corrigido,Reteste,Reaberto,Fechado"'],
    };
    bugs.getCell(`N${r}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"Pendente,Passou,Falhou"'],
    };
  }

  return wb;
}

function csvEscape(value) {
  const text = String(value ?? '');
  return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function writeCsv(cases) {
  const header = HEADERS.map(([label]) => label);
  const rows = cases.map((item) => HEADERS.map(([, key]) => item[key] ?? ''));
  const content = [header, ...rows].map((row) => row.map(csvEscape).join(';')).join('\r\n');
  fs.writeFileSync(CSV_PATH, `\uFEFF${content}\r\n`, 'utf8');
}

function writeChecklist({ sections, cases }) {
  const gateCases = cases.filter((item) => item.gate).sort((a, b) => a.fila - b.fila);
  const byPriority = (priority) => cases.filter((item) => item.priority === priority).length;
  const lines = [];
  lines.push('# Checklist de execução de testes');
  lines.push('');
  lines.push(
    '> Derivado de `docs/qa/PLANO_DE_TESTES_POR_PAGINA_E_ABA.md`. ' +
      'Produto **desktop (Tauri 2)**; não há casos de mobile.'
  );
  lines.push('>');
  lines.push(
    `> Casos específicos: **${cases.length}** · Release Gate: **${gateCases.length}** · ` +
      `P1: **${byPriority('P1')}** · P2: **${byPriority('P2')}**`
  );
  lines.push('>');
  lines.push('> Legenda: `[ ]` pendente · `[x]` passou · `[!]` falhou · `[-]` N/A/bloqueado · `GATE` entra na fila P0');
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('## 0. Ambiente antes de começar');
  lines.push('');
  [
    'App desktop Tauri aberto (Windows/WebView2; macOS/Linux se houver build).',
    'Axum público em `:3000`, Express interno em `:3001` e worker Python em `:8001` (ou offline, para os casos de degradação).',
    'Token interno do worker configurado (`INTERNAL_WORKER_TOKEN` ou `.calmon-brain/python-worker/.worker-token`).',
    'Runtime de IA configurado (provedor OpenAI-compatible ou modelo local) e um caso sem runtime.',
    'Massa de dados da seção 3.2 criada (usuário A/B, agentes, projeto ativo/arquivado, skill, prompt, documentos, integração, tarefa, execução, aprovação, fluxo, mídia, vídeo, backup).',
    'Flags registradas: `CALMON_AXUM_FRONTDOOR`, `CALMON_RUST_ASSISTANT_LOOP`, `CALMON_RUST_WRITES`.',
    'Backup do banco `.calmon-brain/brain.db` antes de testes destrutivos.',
    'Dispositivo de microfone/caixa de som anotado para o Modo Live.',
  ].forEach((item) => lines.push(`- [ ] ${item}`));
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push(`## 1. Release Gate (${gateCases.length}) — fila de execução`);
  lines.push('');
  lines.push('> Rode nesta ordem. Os demais casos P0 viraram P1 de regressão.');
  lines.push('');
  gateCases.forEach((item) => {
    lines.push(
      `- [ ] \`Fila ${String(item.fila).padStart(2, '0')}\` · \`${item.id}\` · ${item.section} · ` +
        `${item.base} · ${item.check}`
    );
  });
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('## 2. Casos por página e aba');
  lines.push('');

  sections.forEach((section) => {
    const own = cases.filter((item) => item.section === section.section);
    const gate = own.filter((item) => item.gate).length;
    lines.push(`### ${section.section} · ${section.title}`);
    lines.push('');
    lines.push(
      `<sub>Específicos: ${own.length} · no gate: ${gate} · aplicar também o banco base (F1–F12, U1–U11, D1–D10) na aba</sub>`
    );
    lines.push('');
    lines.push(
      '- [ ] **Banco base da aba** · F1–F12 · U1–U11 · D1–D10 (marcar pergunta a pergunta na aba `Base_por_Aba` da planilha)'
    );
    let lastSubarea = null;
    own.forEach((item) => {
      if (item.subarea && item.subarea !== lastSubarea) {
        lines.push(`- [ ] **${item.subarea}**`);
        lastSubarea = item.subarea;
      }
      const marker = item.gate ? `**P0·GATE** · \`Fila ${String(item.fila).padStart(2, '0')}\`` : `**${item.priority}**`;
      lines.push(`- [ ] \`${item.id}\` · ${marker} · ${item.base} · ${item.check}`);
    });
    lines.push('');
  });

  lines.push('---');
  lines.push('');
  lines.push('## 3. Critérios de saída');
  lines.push('');
  [
    '100% dos casos do Release Gate executados no app desktop (1360 e 960 px).',
    'Nenhum defeito **S0** ou **S1** aberto.',
    'Defeitos **S2** com plano/aceite registrado.',
    'Checks `PF` executados com as flags ligadas e desligadas, registrando a combinação.',
    'Os 5 modos de orquestração, as 11 intenções do Maestro, pendência expirada, worker offline e fallback Express cobertos.',
    'Acessibilidade mínima: teclado, contraste e leitor de tela nos fluxos P0.',
    'Evidência anexada em todos os casos executados.',
    'Reteste dos defeitos corrigidos registrado na planilha.',
  ].forEach((item) => lines.push(`- [ ] ${item}`));
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('## 4. Registro de bugs');
  lines.push('');
  lines.push('| Bug | Caso | Título | Severidade | Status | Evidência |');
  lines.push('|---|---|---|---|---|---|');
  lines.push('|  |  |  |  |  |  |');
  lines.push('');
  lines.push('> Use a aba `Bugs` da planilha para o registro completo.');
  lines.push('');

  fs.writeFileSync(CHECKLIST_PATH, lines.join('\n'), 'utf8');
}

function writeBetaChecklist(betaCases) {
  const lines = [];
  lines.push('# Gate de beta — 20 casos');
  lines.push('');
  lines.push(
    '> Kit de beta para amigos · produto desktop (Tauri 2) · modo local. ' +
      'Use junto com `GUIA_BETA.md`.'
  );
  lines.push('>');
  lines.push('> Legenda: `[ ]` pendente · `[x]` passou · `[!]` falhou · `[-]` N/A/bloqueado');
  lines.push('');
  lines.push('## Antes de começar');
  lines.push('');
  [
    'Instalador baixado e SHA-256 conferido.',
    'Backup da pasta de dados feito (se já havia usado uma versão anterior).',
    'Modelo/provedor configurado (chave própria ou modelo local).',
    'WebView2 presente (Windows 10) e o app abre.',
  ].forEach((item) => lines.push(`- [ ] ${item}`));
  lines.push('');
  lines.push('## Fila de execução');
  lines.push('');
  betaCases.forEach((item, index) => {
    lines.push(
      `${index + 1}. [ ] \`${item.id}\` · ${item.section} · **${BETA_FOCUS[item.id] ?? ''}** · ` +
        `${item.base} · ${item.check}`
    );
  });
  lines.push('');
  lines.push('## Se falhar');
  lines.push('');
  lines.push('- Pare no primeiro `[!]` que impeça continuar e registre o caso.');
  lines.push('- Tire print, copie a mensagem exata e informe a versão do app e o Windows.');
  lines.push('- Envie pelo `TEMPLATE_FEEDBACK.md` (bug). Não inclua dados sensíveis.');
  lines.push('');
  fs.mkdirSync(BETA_DIR, { recursive: true });
  fs.writeFileSync(BETA_CHECKLIST_PATH, lines.join('\n'), 'utf8');
}

const parsed = parsePlan();
applyTriage(parsed.cases);
const betaCases = BETA_GATE_IDS.map((id) => {
  const found = parsed.cases.find((item) => item.id === id);
  if (!found) throw new Error(`Caso do gate de beta não encontrado: ${id}`);
  return found;
});
const workbook = buildWorkbook({ ...parsed, betaCases });
await workbook.xlsx.writeFile(XLSX_PATH);
writeCsv(parsed.cases);
writeChecklist(parsed);
writeBetaChecklist(betaCases);

const counts = parsed.cases.reduce(
  (acc, item) => ({ ...acc, [item.priority]: (acc[item.priority] ?? 0) + 1 }),
  {}
);
console.log(`Casos específicos: ${parsed.cases.length}`, counts);
console.log(`Release Gate: ${parsed.cases.filter((item) => item.gate).length}`);
console.log(`Seções: ${parsed.sections.length}`);
console.log(`Gerado: ${path.relative(ROOT, XLSX_PATH)}`);
console.log(`Gerado: ${path.relative(ROOT, CSV_PATH)}`);
console.log(`Gerado: ${path.relative(ROOT, CHECKLIST_PATH)}`);
console.log(`Gerado: ${path.relative(ROOT, BETA_CHECKLIST_PATH)}`);
