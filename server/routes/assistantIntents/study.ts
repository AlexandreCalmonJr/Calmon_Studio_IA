import type { IntentContext, IntentHandler, IntentResult } from './types.ts';
import { card, ok } from './types.ts';
import {
  insertRow,
  listRows,
  newId,
  nowIso,
  setIntentState,
  updateRow,
} from './dbHelpers.ts';
import {
  cleanTaskText,
  extractAfter,
  extractDurationMinutes,
  extractNumber,
  extractQuoted,
  normalizeIntentText,
} from './parsing.ts';
import { fetchText, webSearch } from './info.ts';

const MAX_EXCERPT = 8000;

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractUrl(text: string): string | null {
  const match = /https?:\/\/[^\s)]+/i.exec(String(text || ''));
  return match ? match[0] : null;
}

function extractTopic(text: string): string {
  const quoted = extractQuoted(text);
  if (quoted) return quoted;
  const after = extractAfter(text, [
    '\\bsobre\\b',
    '\\bde\\b',
    '\\bem\\b',
    '\\bpara\\b',
    '\\bflashcards?\\b',
    '\\bquiz\\b',
    '\\bexplicar?\\b',
    '\\bexplique\\b',
  ]);
  return after.replace(/[?.!]+$/g, '').trim() || cleanTaskText(text);
}

function parseFlashcards(text: string): Array<{ term: string; definition: string }> {
  const pairs: Array<{ term: string; definition: string }> = [];
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    const match =
      /^(?:P|Q|Pergunta|Termo)\s*[:\-]\s*(.+?)\s*(?:\||—|-)\s*(?:R|A|Resposta|Definição|Definicao)\s*[:\-]\s*(.+)$/i.exec(
        line
      ) || /^(.+?)\s*(?:\||—|-)\s*(.+)$/.exec(line);
    if (match) pairs.push({ term: match[1].trim(), definition: match[2].trim() });
  }
  return pairs;
}

export const startFocusSession: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  if (/\b(pausar?|pausa|parar?|encerrar?)\b/.test(normalized)) {
    return ok('Sessão de foco pausada. Quando quiser, diga “retomar foco”.');
  }
  const minutes = extractDurationMinutes(ctx.prompt) || 25;
  const hasTopicKeyword = /\b(sobre|para|focar em|estudar)\b/.test(normalized);
  const topic = hasTopicKeyword
    ? extractAfter(ctx.prompt, ['\\bsobre\\b', '\\bpara\\b', '\\bem\\b']).slice(0, 80)
    : 'estudo';
  insertRow(ctx.db, 'study_logs', {
    id: newId('study'),
    user_id: ctx.userId,
    subject: topic,
    topic: `Sessão de foco: ${topic}`,
    minutes,
    questions_solved: null,
    notes: 'focus_session',
    studied_on: new Date().toISOString().slice(0, 10),
    created_at: nowIso(),
  });
  const reply = `Sessão de foco de ${minutes} minuto(s) iniciada${topic ? ` para ${topic}` : ''}. Mantenha o celular longe.`;
  return ok(reply, {
    timerSeconds: minutes * 60,
    card: card('pomodoro', `Foco ${minutes} min`, 'Foco', reply, 'Assistente pessoal', {
      timerSeconds: minutes * 60,
    }),
    data: { minutes, topic },
  });
};

export const generateFlashcards: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const topic = extractTopic(ctx.prompt);
  const count = Math.min(12, Math.max(3, extractNumber(ctx.prompt) || 5));
  const llm = await ctx.llm(
    `Gere ${count} flashcards sobre "${topic}" em português do Brasil. ` +
      'Formato exato, uma por linha: "P: pergunta | R: resposta curta". Sem numeração e sem introdução.'
  );
  let pairs = llm ? parseFlashcards(llm) : [];
  if (pairs.length === 0) {
    pairs = [
      { term: `O que é ${topic}?`, definition: 'Defina com suas palavras e confirme em uma fonte confiável.' },
      { term: `Quais são os pontos principais de ${topic}?`, definition: 'Liste 3 ideias centrais.' },
      { term: `Como aplicar ${topic} na prática?`, definition: 'Dê um exemplo concreto.' },
    ].slice(0, count);
  }
  for (const pair of pairs.slice(0, count)) {
    insertRow(ctx.db, 'spaced_cards', {
      id: newId('card'),
      user_id: ctx.userId,
      deck: topic,
      term: pair.term,
      definition: pair.definition,
      due_at: nowIso(),
      interval_days: 1,
      ease: 2.5,
      reviews: 0,
      created_at: nowIso(),
    });
  }
  const summary = pairs.map((pair) => `${pair.term} → ${pair.definition}`).join('\n');
  return ok(`Criei ${pairs.length} flashcard(s) sobre ${topic}. ${pairs[0]?.term || ''}`, {
    card: card('observacoes', `Flashcards: ${topic}`, 'Estudo', summary, 'Assistente pessoal'),
    data: pairs,
  });
};

export const explainConcept: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const normalized = normalizeIntentText(ctx.prompt);
  const level = /\b(avancado|especialista|profundo)\b/.test(normalized)
    ? 'avançado'
    : /\b(crianca|simples|leigo|iniciante)\b/.test(normalized)
      ? 'simples'
      : 'intermediário';
  const concept = extractTopic(ctx.prompt);
  const llm = await ctx.llm(
    `Explique "${concept}" em português do Brasil em nível ${level}, com uma analogia curta e um exemplo prático. ` +
      'Máximo de 8 linhas.'
  );
  if (llm) {
    return ok(llm, { card: card('observacoes', concept, 'Explicação', llm, 'Assistente pessoal') });
  }
  const search = await webSearch(`explicação ${concept}`);
  if (search) {
    return ok(`${search.summary}`, {
      card: card('noticias', concept, 'Explicação', search.summary, 'Busca web', { linkUrl: search.url }),
    });
  }
  return ok(`Não consegui gerar uma explicação agora. Tente novamente ou reformule o conceito "${concept}".`);
};

export const planStudySchedule: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const subjects = extractAfter(ctx.prompt, ['\\bpara\\b', '\\bde\\b', '\\bsobre\\b']) || cleanTaskText(ctx.prompt);
  const dailyHours = extractNumber(ctx.prompt) || 1;
  const llm = await ctx.llm(
    `Monte um plano de estudos em português do Brasil para: "${ctx.prompt}". ` +
      `Considere ${dailyHours} hora(s) por dia, distribua tópicos por dia da semana e inclua revisão espaçada. ` +
      'Formato curto, em tópicos.'
  );
  const plan = llm || `Plano base para ${subjects}: segunda a sexta, ${dailyHours}h/dia — 25 min de teoria, 20 min de exercícios e 5 min de revisão. Sábado: revisão espaçada dos erros da semana.`;
  insertRow(ctx.db, 'study_plans', {
    id: newId('plan'),
    user_id: ctx.userId,
    subjects,
    timeframe: /\bsemana\b/.test(normalizeIntentText(ctx.prompt)) ? 'semanal' : 'livre',
    daily_hours: dailyHours,
    goal: ctx.prompt.slice(0, 240),
    created_at: nowIso(),
  });
  return ok(plan, { card: card('observacoes', 'Plano de estudos', 'Estudos', plan, 'Assistente pessoal') });
};

export const logStudySession: IntentHandler = (ctx: IntentContext): IntentResult => {
  const minutes = extractDurationMinutes(ctx.prompt) || 30;
  const subject =
    extractAfter(ctx.prompt, ['\\bem\\b', '\\bde\\b', '\\bsobre\\b'])?.replace(/\d+.*$/, '').trim() || 'Estudo';
  const questions = /(\d+)\s*(?:questoes|exercicios|perguntas)/i.exec(ctx.prompt)?.[1];
  insertRow(ctx.db, 'study_logs', {
    id: newId('study'),
    user_id: ctx.userId,
    subject,
    topic: cleanTaskText(ctx.prompt).slice(0, 160),
    minutes,
    questions_solved: questions ? Number(questions) : null,
    notes: null,
    studied_on: new Date().toISOString().slice(0, 10),
    created_at: nowIso(),
  });
  const week = listRows(ctx.db, 'study_logs', ctx.userId, {
    where: 'created_at >= ?',
    params: [new Date(Date.now() - 7 * 86_400_000).toISOString()],
    orderBy: 'created_at DESC',
    limit: 100,
  });
  const total = week.reduce((sum, row) => sum + (Number(row.minutes) || 0), 0);
  const reply = `Sessão registrada: ${minutes} min de ${subject}. Total nos últimos 7 dias: ${total} min.`;
  return ok(reply, { card: card('observacoes', 'Sessão de estudo', 'Estudos', reply, 'Assistente pessoal') });
};

export const quizMe: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const topic = extractTopic(ctx.prompt);
  const count = Math.min(10, Math.max(2, extractNumber(ctx.prompt) || 3));
  const llm = await ctx.llm(
    `Crie um quiz de ${count} perguntas sobre "${topic}" em português do Brasil. ` +
      'Formato: "1) pergunta" e, na linha seguinte, "Resposta: ...". Sem introdução.'
  );
  const quiz =
    llm ||
    `1) Explique em uma frase o conceito central de ${topic}.\nResposta: depende do contexto; verifique suas anotações.\n` +
      `2) Cite dois exemplos práticos de ${topic}.\nResposta: exemplos variam; revise o material.\n` +
      `3) Qual é o erro mais comum ao estudar ${topic}?\nResposta: memorizar sem aplicar.`;
  setIntentState(ctx.db, `quiz:${ctx.userId}`, JSON.stringify({ topic, quiz, createdAt: nowIso() }));
  return ok(quiz, { card: card('observacoes', `Quiz: ${topic}`, 'Quiz', quiz, 'Assistente pessoal') });
};

export const reviewSpacedRepetition: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const rating = /\b(facil|bom|dificil|errei|acertei)\b/.exec(normalized)?.[1];
  const due = listRows(ctx.db, 'spaced_cards', ctx.userId, {
    where: 'due_at <= ?',
    params: [nowIso()],
    orderBy: 'due_at ASC',
    limit: 20,
  });
  if (due.length === 0) {
    return ok('Não há cartões pendentes de revisão. Diga “cria flashcards sobre ... ” para começar.');
  }
  const last = due[0];
  if (rating) {
    const interval = Math.max(1, Number(last.interval_days) || 1);
    const nextInterval = rating === 'errei' || rating === 'dificil' ? 1 : rating === 'facil' ? interval * 3 : interval * 2;
    updateRow(ctx.db, 'spaced_cards', ctx.userId, String(last.id), {
      interval_days: nextInterval,
      due_at: new Date(Date.now() + nextInterval * 86_400_000).toISOString(),
      reviews: (Number(last.reviews) || 0) + 1,
    });
    return ok(`Revisão registrada. Próxima aparição de "${last.term}" em ${nextInterval} dia(s).`);
  }
  const summary = due
    .slice(0, 5)
    .map((row, index) => `${index + 1}. ${row.term} — ${row.definition}`)
    .join('\n');
  return ok(`Você tem ${due.length} cartão(ões) para revisar hoje:\n${summary}`, {
    card: card('observacoes', 'Revisão espaçada', 'Estudos', summary, 'Assistente pessoal'),
  });
};

export const buildStudyGuide: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const topic = extractTopic(ctx.prompt);
  const format = /\bmapa mental\b/.test(normalizeIntentText(ctx.prompt))
    ? 'mapa mental em texto'
    : /\bglossario\b/.test(normalizeIntentText(ctx.prompt))
      ? 'glossário'
      : 'resumo estruturado';
  const llm = await ctx.llm(
    `Crie um ${format} sobre "${topic}" em português do Brasil para prova/entrevista. ` +
      'Use títulos curtos, definições e 5 pontos-chave.'
  );
  const guide = llm || `Guia de estudo — ${topic}\n1. Definição central\n2. Conceitos relacionados\n3. Exemplos práticos\n4. Erros comuns\n5. Perguntas de revisão`;
  return ok(guide, { card: card('observacoes', `Guia: ${topic}`, 'Estudos', guide, 'Assistente pessoal') });
};

export const summarizeContent: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const url = extractUrl(ctx.prompt);
  let content = '';
  if (url) {
    const html = await fetchText(url, 9000);
    if (html) content = htmlToText(html).slice(0, MAX_EXCERPT);
  }
  if (!content) {
    content = cleanTaskText(ctx.prompt).replace(/^resum\w*\s*/i, '').slice(0, MAX_EXCERPT);
  }
  if (!content) return ok('O que devo resumir? Cole o texto ou envie um link.');
  const llm = await ctx.llm(
    `Resuma o texto abaixo em até 5 pontos principais, em português do Brasil. ` +
      `Se for um log, destaque erros e causas prováveis.\n\n${content}`
  );
  const summary = llm || `Resumo indisponível sem provedor de IA. Texto recebido tem ${content.length} caracteres; primeiros trecho: ${content.slice(0, 280)}...`;
  return ok(summary, {
    card: card('observacoes', 'Resumo', 'Resumo', summary, url ? 'Conteúdo web' : 'Assistente pessoal', {
      ...(url ? { linkUrl: url } : {}),
    }),
  });
};

export const draftContent: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const llm = await ctx.llm(
    `Redija em português do Brasil: "${ctx.prompt}". ` +
      'Identifique tipo (e-mail, mensagem, relatório, post), tom e público no pedido. Entregue apenas o texto final, pronto para copiar.'
  );
  const draft = llm || `Rascunho para: ${cleanTaskText(ctx.prompt)}\n\nOlá,\n\n[Desenvolva aqui o conteúdo principal em 2 a 3 parágrafos.]\n\nAtenciosamente,\nCalmon`;
  return ok(draft, { card: card('observacoes', 'Rascunho', 'Redação', draft, 'Assistente pessoal') });
};

export const STUDY_HANDLERS: Record<string, IntentHandler> = {
  start_focus_session: startFocusSession,
  generate_flashcards: generateFlashcards,
  explain_concept: explainConcept,
  plan_study_schedule: planStudySchedule,
  log_study_session: logStudySession,
  quiz_me: quizMe,
  review_spaced_repetition: reviewSpacedRepetition,
  build_study_guide: buildStudyGuide,
  summarize_content: summarizeContent,
  draft_content: draftContent,
};
