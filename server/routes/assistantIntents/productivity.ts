import type { IntentContext, IntentHandler, IntentResult } from './types.ts';
import { card, ok } from './types.ts';
import {
  deleteRow,
  insertRow,
  listRows,
  newId,
  nowIso,
  pushUndo,
  updateRow,
} from './dbHelpers.ts';
import {
  capitalize,
  cleanTaskText,
  extractAfter,
  extractDurationMinutes,
  extractQuoted,
  extractRecurrence,
  extractTimeOfDay,
  humanizeDate,
  normalizeIntentText,
  resolveDateTime,
} from './parsing.ts';

function stripSchedule(text: string): string {
  return String(text || '')
    .replace(/\b(hoje|amanha|depois de amanha|ontem)\b/gi, ' ')
    .replace(/\b(as|pelas|por volta das|a partir das)\s*\d{1,2}(?::\d{2})?\s*h?\b/gi, ' ')
    .replace(/\b\d{1,2}h(?:\d{2})?\b/gi, ' ')
    .replace(/\b(todo dia|todos os dias|diariamente|toda semana|semanalmente|todo mes|mensalmente)\b/gi, ' ')
    .replace(/\b(de|a cada)\s+\d+\s+(horas?|dias?|semanas?|meses?)\b/gi, ' ')
    .replace(/\b(no|na|para o|para a)\s+(dia\s+)?\d{1,2}([/]\d{1,2})?\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const createReminder: IntentHandler = (ctx: IntentContext): IntentResult => {
  const task = stripSchedule(cleanTaskText(ctx.prompt)) || cleanTaskText(ctx.prompt);
  const dueAt = resolveDateTime(ctx.prompt, { defaultHour: 9, defaultMinute: 0, forReminder: true });
  const recurrence = extractRecurrence(ctx.prompt);
  if (!task) return ok('O que você quer que eu lembre? Exemplo: “me lembra de pagar a fatura amanhã às 10h”.');
  const row = {
    id: newId('rem'),
    user_id: ctx.userId,
    task,
    due_at: dueAt,
    recurrence,
    status: 'pending',
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  insertRow(ctx.db, 'reminders', row);
  pushUndo(ctx.db, ctx.userId, 'reminders', 'insert', String(row.id), null);
  const reply = `Lembrete criado: "${task}"${dueAt ? ` para ${humanizeDate(dueAt)}` : ''}${
    recurrence ? ` (${recurrence})` : ''
  }.`;
  return ok(reply, {
    card: card('agenda', 'Lembrete', 'Agenda', reply, 'Assistente pessoal'),
    data: row,
  });
};

export const setAlarm: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const wantsOff = /\b(desativar?|desliga|remover?|apagar?|cancelar?)\b/.test(normalized);
  const time = extractTimeOfDay(ctx.prompt);
  const days = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'].filter((day) =>
    normalized.includes(day)
  );
  const label = extractAfter(ctx.prompt, ['\\bchamado\\b', '\\bpara\\b']) || 'Alarme';

  if (wantsOff) {
    const alarms = listRows(ctx.db, 'alarms', ctx.userId, {
      where: 'enabled = 1',
      orderBy: 'created_at DESC',
      limit: 50,
    });
    if (alarms.length === 0) return ok('Nenhum alarme ativo para desativar.');
    const target = time
      ? alarms.find((alarm) => String(alarm.time).startsWith(`${String(time.hours).padStart(2, '0')}:`))
      : alarms[0];
    if (!target) return ok('Não encontrei um alarme nesse horário.');
    updateRow(ctx.db, 'alarms', ctx.userId, String(target.id), { enabled: 0, updated_at: nowIso() });
    return ok(`Alarme das ${target.time} desativado.`);
  }

  if (!time) return ok('Para que horas? Exemplo: “define um alarme para as 7h da manhã”.');
  const timeLabel = `${String(time.hours).padStart(2, '0')}:${String(time.minutes).padStart(2, '0')}`;
  const row = {
    id: newId('alarm'),
    user_id: ctx.userId,
    time: timeLabel,
    label,
    days: days.length ? days.join(',') : null,
    enabled: 1,
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  insertRow(ctx.db, 'alarms', row);
  pushUndo(ctx.db, ctx.userId, 'alarms', 'insert', String(row.id), null);
  const reply = `Alarme definido para ${timeLabel}${days.length ? ` (${days.join(', ')})` : ''}${label !== 'Alarme' ? ` — ${label}` : ''}.`;
  return ok(reply, { card: card('agenda', 'Alarme', 'Agenda', reply, 'Assistente pessoal') });
};

export const manageCalendar: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const wantsList = /\b(o que tenho|minha agenda|meus compromissos|listar?|consultar?|quais)\b/.test(normalized);
  const wantsCancel = /\b(cancelar?|desmarcar?|cancele|remover?)\b/.test(normalized);

  if (wantsList) {
    const rows = listRows(ctx.db, 'events', ctx.userId, {
      where: "status = 'confirmed' AND starts_at >= ?",
      params: [new Date(Date.now() - 86_400_000).toISOString()],
      orderBy: 'starts_at ASC',
      limit: 20,
    });
    if (rows.length === 0) return ok('Sua agenda está livre nos próximos dias.');
    const lines = rows.map(
      (row) =>
        `${row.title} — ${humanizeDate(String(row.starts_at))}${row.duration_min ? ` (${row.duration_min} min)` : ''}`
    );
    return ok(`Sua agenda: ${lines.join('; ')}.`, {
      card: card('agenda', 'Agenda', 'Agenda', lines.join('\n'), 'Assistente pessoal'),
    });
  }

  if (wantsCancel) {
    const title = extractQuoted(ctx.prompt) || stripSchedule(cleanTaskText(ctx.prompt));
    const rows = listRows(ctx.db, 'events', ctx.userId, {
      where: "status = 'confirmed' AND title LIKE ?",
      params: [`%${title.slice(0, 40)}%`],
      orderBy: 'starts_at ASC',
      limit: 1,
    });
    const target = rows[0] || listRows(ctx.db, 'events', ctx.userId, {
      where: "status = 'confirmed'",
      orderBy: 'starts_at ASC',
      limit: 1,
    })[0];
    if (!target) return ok('Não encontrei esse evento na agenda.');
    updateRow(ctx.db, 'events', ctx.userId, String(target.id), {
      status: 'cancelled',
      updated_at: nowIso(),
    });
    return ok(`Evento "${target.title}" cancelado.`);
  }

  const title = extractQuoted(ctx.prompt) || stripSchedule(cleanTaskText(ctx.prompt)) || 'Compromisso';
  const startsAt = resolveDateTime(ctx.prompt, { defaultHour: 9, defaultMinute: 0, forReminder: true });
  if (!startsAt) return ok('Para quando é o evento? Exemplo: “marca reunião amanhã às 14h”.');
  const duration = extractDurationMinutes(ctx.prompt) || 60;
  const attendees = extractAfter(ctx.prompt, ['\\bcom\\b', '\\bparticipantes\\b']) || null;
  const row = {
    id: newId('evt'),
    user_id: ctx.userId,
    title,
    starts_at: startsAt,
    duration_min: duration,
    attendees,
    status: 'confirmed',
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  insertRow(ctx.db, 'events', row);
  pushUndo(ctx.db, ctx.userId, 'events', 'insert', String(row.id), null);
  const reply = `Evento "${title}" agendado para ${humanizeDate(startsAt)} (${duration} min).`;
  return ok(reply, { card: card('agenda', 'Evento agendado', 'Agenda', reply, 'Assistente pessoal') });
};

/**
 * Fonte única das listas de tarefas: `tasks` (tabela `assistant_intent_tasks`).
 * `manage_tasks` e `todo_list` leem, inserem e removem daqui — nunca de uma
 * tabela paralela.
 */
const TASK_SOURCE = 'tasks' as const;

function taskListName(ctx: IntentContext, fallback = 'Geral'): string {  const normalized = normalizeIntentText(ctx.prompt);
  if (/\blista de compras\b/.test(normalized)) return 'Compras';
  if (/\blista de pendencias\b/.test(normalized)) return 'Pendências';
  const explicit = /\blista\s+(?:de\s+)?([a-z ]{3,30})/.exec(normalized);
  return explicit ? capitalize(explicit[1].trim()) : fallback;
}

function taskPriority(text: string): string {
  const normalized = normalizeIntentText(text);
  if (/\b(urgente|prioridade alta|alta prioridade|importante)\b/.test(normalized)) return 'alta';
  if (/\b(baixa prioridade|quando puder|sem pressa)\b/.test(normalized)) return 'baixa';
  return 'normal';
}

function renderTasks(rows: Array<Record<string, unknown>>): string[] {
  return rows.map(
    (row) =>
      `${row.status === 'done' ? '✓' : '•'} ${row.title}${row.list_name ? ` [${row.list_name}]` : ''}${
        row.priority && row.priority !== 'normal' ? ` (${row.priority})` : ''
      }${row.due_at ? ` — ${humanizeDate(String(row.due_at))}` : ''}`
  );
}

export const manageTasks: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const listName = taskListName(ctx, 'Geral');
  const wantsList = /\b(listar?|minhas tarefas|quais|pendentes|ver)\b/.test(normalized) && !/\b(adicionar?|criar?|nova)\b/.test(normalized);
  const wantsDone = /\b(concluir?|concluida|feita|finalizar?|done|marcar como (concluida|feita))\b/.test(normalized);
  const wantsRemove = /\b(remover?|apagar?|excluir?|deletar?)\b/.test(normalized);

  if (wantsList) {
    const rows = listRows(ctx.db, TASK_SOURCE, ctx.userId, {
      where: "status = 'pending'",
      orderBy: 'created_at DESC',
      limit: 30,
    });
    if (rows.length === 0) return ok('Nenhuma tarefa pendente. Diga “cria uma tarefa para revisar o relatório”.');
    const lines = renderTasks(rows);
    return ok(`Você tem ${rows.length} tarefa(s) pendente(s): ${lines.join('; ')}.`, {
      card: card('observacoes', 'Tarefas pendentes', 'Produtividade', lines.join('\n'), 'Assistente pessoal'),
    });
  }

  if (wantsDone || wantsRemove) {
    const title = stripSchedule(
      cleanTaskText(ctx.prompt)
        .replace(/\b(concluir?|concluida|feita|finalizar?|done|marcar como|remover?|apagar?|excluir?|deletar?|a|o)\b/gi, ' ')
    ).trim();
    const rows = listRows(ctx.db, TASK_SOURCE, ctx.userId, {
      where: 'title LIKE ?',
      params: [`%${title.slice(0, 40)}%`],
      orderBy: 'created_at DESC',
      limit: 1,
    });
    const target = rows[0] || listRows(ctx.db, TASK_SOURCE, ctx.userId, {
      where: "status = 'pending'",
      orderBy: 'created_at DESC',
      limit: 1,
    })[0];
    if (!target) return ok('Não encontrei essa tarefa.');
    if (wantsRemove) {
      deleteRow(ctx.db, TASK_SOURCE, ctx.userId, String(target.id));
      pushUndo(ctx.db, ctx.userId, TASK_SOURCE, 'delete', String(target.id), target);
      return ok(`Tarefa "${target.title}" removida.`);
    }
    updateRow(ctx.db, TASK_SOURCE, ctx.userId, String(target.id), {
      status: 'done',
      updated_at: nowIso(),
    });
    return ok(`Tarefa "${target.title}" concluída.`);
  }

  const title =
    extractQuoted(ctx.prompt) ||
    stripSchedule(
      cleanTaskText(ctx.prompt)
        .replace(/\b(na\s+)?(minha\s+)?lista(\s+de)?\s+tarefas?\b/gi, ' ')
        .replace(
          /\b(adicionar?|adiciona|criar?|cria|nova|novo|tarefas?|para|de|no|na)\b/gi,
          ' '
        )
    )
      .replace(/\s{2,}/g, ' ')
      .trim() ||
    cleanTaskText(ctx.prompt);
  if (!title) return ok('Qual é a tarefa? Exemplo: “cria uma tarefa para revisar o relatório amanhã”.');
  const dueAt = resolveDateTime(ctx.prompt, { defaultHour: 18, defaultMinute: 0, forReminder: true });
  const row = {
    id: newId('task'),
    user_id: ctx.userId,
    title,
    list_name: listName,
    status: 'pending',
    priority: taskPriority(ctx.prompt),
    due_at: dueAt,
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  insertRow(ctx.db, TASK_SOURCE, row);
  pushUndo(ctx.db, ctx.userId, TASK_SOURCE, 'insert', String(row.id), null);
  const reply = `Tarefa "${title}" criada${dueAt ? ` para ${humanizeDate(dueAt)}` : ''} na lista ${listName}.`;
  return ok(reply, { card: card('observacoes', 'Tarefa criada', 'Produtividade', reply, 'Assistente pessoal') });
};

export const todoList: IntentHandler = (ctx: IntentContext): IntentResult => {
  const listName = taskListName(ctx, 'Compras');
  const normalized = normalizeIntentText(ctx.prompt);
  const wantsList = /\b(listar?|quais|ver|mostrar?)\b/.test(normalized) && !/\b(adicionar?|incluir?|colocar?|tirar?)\b/.test(normalized);
  if (wantsList) {
    const rows = listRows(ctx.db, TASK_SOURCE, ctx.userId, {
      where: 'list_name = ? AND status = ?',
      params: [listName, 'pending'],
      orderBy: 'created_at DESC',
      limit: 50,
    });
    if (rows.length === 0) return ok(`A lista ${listName} está vazia.`);
    return ok(`Lista ${listName}: ${rows.map((row) => row.title).join(', ')}.`, {
      card: card('observacoes', `Lista ${listName}`, 'Listas', rows.map((row) => `• ${row.title}`).join('\n'), 'Assistente pessoal'),
    });
  }
  const wantsRemove = /\b(tirar?|remover?|apagar?|excluir?)\b/.test(normalized);
  // Remove o complemento "… lista de X" antes de extrair o item, senão
  // "adiciona leite à lista de compras" capturaria "de compras".
  const withoutListSuffix = String(ctx.prompt)
    .replace(/\b(?:na|da|à|a|no|para a|para o)\s+lista(?:\s+de\s+[\wÀ-ÿ]+)?\s*$/i, '')
    .replace(/\blista(?:\s+de\s+[\wÀ-ÿ]+)?\s*$/i, '')
    .trim();
  const item = extractAfter(withoutListSuffix, ['\\bcomprar\\b', '\\bcompras?\\b', '\\blista\\b', '\\bda lista\\b', '\\badicionar?\\b', '\\bcolocar?\\b', '\\btirar?\\b', '\\bremover?\\b'])
    .replace(/\b(na|da|a|o|de)\s+lista.*$/i, '')
    .trim();
  if (!item) return ok(`O que devo ${wantsRemove ? 'tirar' : 'adicionar'} à lista ${listName}?`);
  if (wantsRemove) {
    // Mesma fonte da listagem e da inserção: sem isso "removi" seria falso.
    const rows = listRows(ctx.db, TASK_SOURCE, ctx.userId, {
      where: 'list_name = ? AND title LIKE ?',
      params: [listName, `%${item}%`],
      orderBy: 'created_at DESC',
      limit: 50,
    });
    if (rows.length === 0) return ok(`Não encontrei "${item}" na lista ${listName}.`);
    for (const row of rows) {
      deleteRow(ctx.db, TASK_SOURCE, ctx.userId, String(row.id));
      pushUndo(ctx.db, ctx.userId, TASK_SOURCE, 'delete', String(row.id), row);
    }
    return ok(`"${item}" removido da lista ${listName}.`);
  }
  const row = {
    id: newId('task'),
    user_id: ctx.userId,
    title: item,
    list_name: listName,
    status: 'pending',
    priority: 'normal',
    due_at: null,
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  insertRow(ctx.db, TASK_SOURCE, row);
  pushUndo(ctx.db, ctx.userId, TASK_SOURCE, 'insert', String(row.id), null);
  return ok(`"${item}" adicionado à lista ${listName}.`);
};

export const takeNote: IntentHandler = (ctx: IntentContext): IntentResult => {
  const content = cleanTaskText(ctx.prompt) || ctx.prompt;
  const title = content.split(/[.!?]/)[0].slice(0, 60) || 'Nota rápida';
  const tags = (ctx.prompt.match(/#[\w-]+/g) || []).map((tag) => tag.slice(1)).join(',');
  const row = {
    id: newId('note'),
    user_id: ctx.userId,
    title,
    content,
    tags: tags || null,
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  insertRow(ctx.db, 'notes', row);
  pushUndo(ctx.db, ctx.userId, 'notes', 'insert', String(row.id), null);
  return ok(`Nota salva: "${title}".`, {
    card: card('observacoes', 'Nota salva', 'Notas', content.slice(0, 400), 'Assistente pessoal'),
  });
};

export const searchNotes: IntentHandler = (ctx: IntentContext): IntentResult => {
  const query =
    extractAfter(ctx.prompt, ['\\bnotas?\\s+sobre\\b', '\\bnotas?\\s+de\\b', '\\bnotas?\\b', '\\bsobre\\b']) ||
    cleanTaskText(ctx.prompt);
  const rows = listRows(ctx.db, 'notes', ctx.userId, {
    where: 'title LIKE ? OR content LIKE ? OR tags LIKE ?',
    params: [`%${query}%`, `%${query}%`, `%${query}%`],
    orderBy: 'updated_at DESC',
    limit: 10,
  });
  if (rows.length === 0) return ok(`Não encontrei notas sobre "${query}".`);
  const lines = rows.map((row) => `${row.title}: ${String(row.content).slice(0, 120)}`);
  return ok(`Encontrei ${rows.length} nota(s) sobre "${query}": ${lines.join('; ')}.`, {
    card: card('observacoes', `Notas sobre ${query}`, 'Notas', lines.join('\n'), 'Assistente pessoal'),
  });
};

export const manageMemory: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const wantsDelete = /\b(esquec\w*|apagar?|remover?|deletar?)\b/.test(normalized);
  const wantsQuery = /\b(o que voce sabe|consultar?|qual|quais|mostrar?|listar?)\b/.test(normalized);

  if (wantsQuery) {
    const rows = listRows(ctx.db, 'memory', ctx.userId, { orderBy: 'updated_at DESC', limit: 30 });
    if (rows.length === 0) return ok('Ainda não guardei nenhuma preferência ou fato seu.');
    const lines = rows.map((row) => `${row.key}: ${row.value}`);
    return ok(`O que eu lembro: ${lines.join('; ')}.`, {
      card: card('observacoes', 'Memória do assistente', 'Memória', lines.join('\n'), 'Assistente pessoal'),
    });
  }

  const fact =
    extractAfter(ctx.prompt, ['\\blembra(-me)? que\\b', '\\bguarda? que\\b', '\\bmemoriza\\b', '\\bsobre\\b']) ||
    cleanTaskText(ctx.prompt);
  if (!fact) return ok('O que devo guardar? Exemplo: “lembra que eu prefiro reuniões pela manhã”.');

  if (wantsDelete) {
    // Apagar memória é ação sensível (F4): exige confirmação explícita.
    insertRow(ctx.db, 'pending_actions', {
      id: newId('pending'),
      user_id: ctx.userId,
      action_type: 'memory_delete',
      payload: JSON.stringify({ query: fact, preview: `Apagar da memória: "${fact}"` }),
      status: 'pending',
      created_at: nowIso(),
    });
    return ok(
      `Apagar da memória: "${fact}". Isso é uma ação sensível. Diga “confirmo a execução” para apagar ou “cancela” para descartar.`,
      {
        card: card(
          'observacoes',
          'Ação aguardando confirmação',
          'Memória',
          `Apagar da memória: "${fact}"`,
          'Aprovação explícita'
        ),
      }
    );
  }

  const key = fact.split(/\s+/).slice(0, 6).join(' ').slice(0, 80);
  const existing = listRows(ctx.db, 'memory', ctx.userId, {
    where: 'key = ?',
    params: [key],
    limit: 1,
  })[0];
  if (existing) {
    updateRow(ctx.db, 'memory', ctx.userId, String(existing.id), {
      value: fact,
      updated_at: nowIso(),
    });
  } else {
    insertRow(ctx.db, 'memory', {
      id: newId('mem'),
      user_id: ctx.userId,
      key,
      value: fact,
      scope: 'global',
      created_at: nowIso(),
      updated_at: nowIso(),
    });
  }
  return ok(`Guardei na memória: "${fact}".`, {
    card: card('observacoes', 'Memória atualizada', 'Memória', fact, 'Assistente pessoal'),
  });
};

export const manageProjectTask: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const project =
    extractAfter(ctx.prompt, ['\\bprojeto\\b', '\\bsprint\\b', '\\bbacklog\\b'])
      .replace(/\b(tarefa|issue|status|prioridade|criar?|adicionar?|listar?|atualizar?|concluir?)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Geral';
  const wantsList = /\b(quais|listar?|status|pendentes|ver|mostrar?)\b/.test(normalized);
  const wantsDone = /\b(concluir?|concluida|feita|finalizar?)\b/.test(normalized);

  if (wantsList && !/\b(criar?|adicionar?)\b/.test(normalized)) {
    const rows = listRows(ctx.db, TASK_SOURCE, ctx.userId, {
      where: 'list_name LIKE ?',
      params: [`%${project}%`],
      orderBy: 'created_at DESC',
      limit: 50,
    });
    if (rows.length === 0) return ok(`O projeto "${project}" não tem tarefas cadastradas.`);
    const lines = renderTasks(rows);
    return ok(`Projeto ${project}: ${lines.join('; ')}.`, {
      card: card('observacoes', `Projeto ${project}`, 'Projetos', lines.join('\n'), 'Assistente pessoal'),
    });
  }

  if (wantsDone) {
    const title = stripSchedule(
      cleanTaskText(ctx.prompt).replace(/\b(concluir?|concluida|feita|finalizar?|tarefa|do|no|projeto)\b/gi, ' ')
    ).trim();
    const rows = listRows(ctx.db, TASK_SOURCE, ctx.userId, {
      where: 'list_name LIKE ? AND title LIKE ?',
      params: [`%${project}%`, `%${title.slice(0, 40)}%`],
      orderBy: 'created_at DESC',
      limit: 1,
    });
    const target = rows[0] || listRows(ctx.db, TASK_SOURCE, ctx.userId, {
      where: 'list_name LIKE ?',
      params: [`%${project}%`],
      orderBy: 'created_at DESC',
      limit: 1,
    })[0];
    if (!target) return ok(`Não encontrei essa tarefa no projeto ${project}.`);
    updateRow(ctx.db, TASK_SOURCE, ctx.userId, String(target.id), { status: 'done', updated_at: nowIso() });
    return ok(`Tarefa "${target.title}" do projeto ${project} concluída.`);
  }

  const title =
    extractQuoted(ctx.prompt) ||
    stripSchedule(
      cleanTaskText(ctx.prompt).replace(/\b(tarefa|issue|projeto|sprint|backlog|criar?|adicionar?|nova|novo|para|de|no|na)\b/gi, ' ')
    ).trim() ||
    'Nova tarefa';
  const dueAt = resolveDateTime(ctx.prompt, { defaultHour: 18, defaultMinute: 0, forReminder: true });
  insertRow(ctx.db, TASK_SOURCE, {
    id: newId('task'),
    user_id: ctx.userId,
    title,
    list_name: project,
    status: 'pending',
    priority: taskPriority(ctx.prompt),
    due_at: dueAt,
    created_at: nowIso(),
    updated_at: nowIso(),
  });
  const reply = `Tarefa "${title}" adicionada ao projeto ${project}${dueAt ? ` para ${humanizeDate(dueAt)}` : ''}.`;
  return ok(reply, { card: card('observacoes', `Projeto ${project}`, 'Projetos', reply, 'Assistente pessoal') });
};

export const PRODUCTIVITY_HANDLERS: Record<string, IntentHandler> = {
  create_reminder: createReminder,
  set_alarm: setAlarm,
  manage_calendar: manageCalendar,
  manage_tasks: manageTasks,
  todo_list: todoList,
  take_note: takeNote,
  search_notes: searchNotes,
  manage_memory: manageMemory,
  manage_project_task: manageProjectTask,
};
