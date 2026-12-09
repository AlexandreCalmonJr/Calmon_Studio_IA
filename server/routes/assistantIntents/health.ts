import type { IntentContext, IntentHandler, IntentResult } from './types.ts';
import { card, ok } from './types.ts';
import { insertRow, listRows, newId, nowIso, pushUndo, updateRow } from './dbHelpers.ts';
import {
  cleanTaskText,
  extractAfter,
  extractDurationMinutes,
  extractNumber,
  humanizeDate,
  normalizeIntentText,
  resolveDateTime,
  todayDateKey,
} from './parsing.ts';
import { webSearch } from './info.ts';

const HEALTH_DISCLAIMER =
  'Estas informações são educativas e não substituem avaliação médica profissional.';

function metricTypeFrom(text: string): { type: string; unit: string | null; scale: number } {
  const normalized = normalizeIntentText(text);
  if (/\b(agua|hidrat|litros?|ml)\b/.test(normalized)) return { type: 'água', unit: 'ml', scale: /\blitros?\b/.test(normalized) ? 1000 : 1 };
  if (/\b(dormi|sono|acordei)\b/.test(normalized)) return { type: 'sono', unit: 'h', scale: 1 };
  if (/\b(peso|massa muscular|gordura corporal)\b/.test(normalized)) return { type: 'peso', unit: 'kg', scale: 1 };
  if (/\b(treino|academia|caminhada|corrida|exercicio fisico)\b/.test(normalized)) return { type: 'treino', unit: 'min', scale: 1 };
  if (/\b(refeicao|almoco|jantar|cafe da manha|comi)\b/.test(normalized)) return { type: 'refeição', unit: null, scale: 1 };
  if (/\b(humor|energia|estresse|cansaco|motivacao|ansiedade)\b/.test(normalized)) return { type: 'humor', unit: null, scale: 1 };
  if (/\b(pressao)\b/.test(normalized)) return { type: 'pressão', unit: 'mmHg', scale: 1 };
  if (/\b(glicemia)\b/.test(normalized)) return { type: 'glicemia', unit: 'mg/dL', scale: 1 };
  if (/\b(frequencia cardiaca|batimentos)\b/.test(normalized)) return { type: 'frequência cardíaca', unit: 'bpm', scale: 1 };
  return { type: 'métrica', unit: null, scale: 1 };
}

function formatMetric(row: Record<string, unknown>): string {
  const value = row.value !== null && row.value !== undefined ? `${row.value}${row.unit ? ` ${row.unit}` : ''}` : '';
  return `${row.metric_type}${value ? `: ${value}` : ''}${row.notes ? ` — ${row.notes}` : ''} (${humanizeDate(String(row.recorded_at))})`;
}

export const logHealthMetric: IntentHandler = (ctx: IntentContext): IntentResult => {
  const { type, unit, scale } = metricTypeFrom(ctx.prompt);
  const rawValue = extractNumber(ctx.prompt);
  const value = rawValue === null ? null : rawValue * scale;
  const recordedAt =
    resolveDateTime(ctx.prompt, { defaultHour: new Date().getHours(), defaultMinute: new Date().getMinutes() }) ||
    nowIso();
  const row = {
    id: newId('hm'),
    user_id: ctx.userId,
    metric_type: type,
    value,
    unit,
    severity: null,
    notes: cleanTaskText(ctx.prompt).slice(0, 240),
    recorded_at: recordedAt,
    created_at: nowIso(),
  };
  insertRow(ctx.db, 'health_metrics', row);
  pushUndo(ctx.db, ctx.userId, 'health_metrics', 'insert', String(row.id), null);
  const reply =
    value !== null
      ? `Registrei ${type}: ${value}${unit ? ` ${unit}` : ''}.`
      : `Registrei ${type} no seu histórico de saúde.`;
  return ok(reply, {
    card: card('observacoes', 'Saúde & Hábitos', 'Saúde', formatMetric(row), 'Assistente pessoal'),
    data: row,
  });
};

function habitStreak(ctx: IntentContext, habitName: string): number {
  const logs = listRows(ctx.db, 'habit_logs', ctx.userId, {
    where: 'habit_name = ?',
    params: [habitName],
    orderBy: 'done_on DESC',
    limit: 365,
  });
  const days = new Set(logs.map((log) => String(log.done_on)));
  let streak = 0;
  const cursor = new Date();
  for (let index = 0; index < 365; index += 1) {
    const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(
      cursor.getDate()
    ).padStart(2, '0')}`;
    if (!days.has(key)) {
      if (index === 0) {
        cursor.setDate(cursor.getDate() - 1);
        continue;
      }
      break;
    }
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export const trackHabit: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const wantsQuery = /\b(sequencia|streak|progresso|como estou|quantos dias)\b/.test(normalized);
  const habitName =
    extractAfter(ctx.prompt, ['\\bhabito\\s+de\\b', '\\bsequencia\\s+de\\b', '\\bhabito\\b']) ||
    cleanTaskText(ctx.prompt)
      .replace(/\b(como|feito|concluido|hoje|esta semana)\b/gi, '')
      .trim() ||
    'Hábito';

  if (wantsQuery) {
    const habits = listRows(ctx.db, 'habits', ctx.userId, { orderBy: 'updated_at DESC', limit: 20 });
    const target = habits.find((habit) =>
      normalizeIntentText(String(habit.name)).includes(normalizeIntentText(habitName).slice(0, 10))
    ) || habits[0];
    if (!target) return ok('Você ainda não tem hábitos cadastrados. Diga “marque o hábito de leitura como feito hoje”.');
    const streak = habitStreak(ctx, String(target.name));
    return ok(`Sua sequência de "${target.name}" é de ${streak} dia(s).`, {
      card: card('observacoes', String(target.name), 'Hábitos', `${streak} dia(s) consecutivos`, 'Assistente pessoal'),
    });
  }

  const doneOn = todayDateKey();
  const existing = listRows(ctx.db, 'habit_logs', ctx.userId, {
    where: 'habit_name = ? AND done_on = ?',
    params: [habitName, doneOn],
    limit: 1,
  });
  if (existing.length === 0) {
    insertRow(ctx.db, 'habit_logs', {
      id: newId('hl'),
      user_id: ctx.userId,
      habit_name: habitName,
      done_on: doneOn,
      created_at: nowIso(),
    });
  }
  const streak = habitStreak(ctx, habitName);
  const habitRow = listRows(ctx.db, 'habits', ctx.userId, {
    where: 'name = ?',
    params: [habitName],
    limit: 1,
  })[0];
  if (habitRow) {
    updateRow(ctx.db, 'habits', ctx.userId, String(habitRow.id), {
      last_done_at: nowIso(),
      streak,
      updated_at: nowIso(),
    });
  } else {
    insertRow(ctx.db, 'habits', {
      id: newId('hab'),
      user_id: ctx.userId,
      name: habitName,
      last_done_at: nowIso(),
      streak,
      created_at: nowIso(),
      updated_at: nowIso(),
    });
  }
  const reply = `Hábito "${habitName}" marcado como feito hoje. Sequência: ${streak} dia(s).`;
  return ok(reply, {
    card: card('observacoes', habitName, 'Hábitos', reply, 'Assistente pessoal'),
    data: { habit: habitName, streak },
  });
};

function ensureMedication(ctx: IntentContext, name: string, dosage: string | null): void {
  const existing = listRows(ctx.db, 'medications', ctx.userId, {
    where: 'name = ? AND active = 1',
    params: [name],
    limit: 1,
  });
  if (existing.length === 0) {
    insertRow(ctx.db, 'medications', {
      id: newId('med'),
      user_id: ctx.userId,
      name,
      dosage,
      schedule: null,
      active: 1,
      created_at: nowIso(),
    });
  }
}

export const manageMedication: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const wantsQuery = /\b(a que horas|proxima dose|horarios?|quando|quais|listar?)\b/.test(normalized);
  const name =
    extractAfter(ctx.prompt, ['\\btomei\\b', '\\bcomprimido\\s+de\\b', '\\bremedio\\s+de\\b', '\\bmedicamento\\s+de\\b']) ||
    cleanTaskText(ctx.prompt)
      .replace(/\b(o|a|de|das|do)\b/gi, ' ')
      .replace(/\b\d{1,2}\s*h\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim() ||
    'Medicação';
  const dosageMatch = /(\d+\s*(?:mg|ml|g|comprimidos?|gotas?|cp))/i.exec(ctx.prompt);

  if (wantsQuery) {
    const meds = listRows(ctx.db, 'medications', ctx.userId, {
      where: 'active = 1',
      orderBy: 'created_at DESC',
      limit: 20,
    });
    if (meds.length === 0) {
      return ok('Nenhuma medicação cadastrada. Diga “tomei o comprimido das 20h” para registrar a primeira.');
    }
    const lines = meds.map(
      (med) => `${med.name}${med.dosage ? ` (${med.dosage})` : ''}${med.schedule ? ` — ${med.schedule}` : ''}`
    );
    return ok(`Medicações ativas: ${lines.join('; ')}.`, {
      card: card('observacoes', 'Medicações', 'Saúde', lines.join('\n'), 'Assistente pessoal'),
    });
  }

  ensureMedication(ctx, name, dosageMatch?.[1] || null);
  const takenAt =
    resolveDateTime(ctx.prompt, { defaultHour: new Date().getHours(), defaultMinute: new Date().getMinutes() }) ||
    nowIso();
  insertRow(ctx.db, 'medication_logs', {
    id: newId('mlog'),
    user_id: ctx.userId,
    medication_name: name,
    dosage: dosageMatch?.[1] || null,
    taken_at: takenAt,
    created_at: nowIso(),
  });
  const reply = `Toma registrada: ${name}${dosageMatch ? ` (${dosageMatch[1]})` : ''}.`;
  return ok(reply, {
    card: card('observacoes', 'Medicação', 'Saúde', reply, 'Assistente pessoal'),
  });
};

export const logSymptomOrVital: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const severity = /\b(leve|moderad[oa]|forte|intens[oa]|grave)\b/i.exec(ctx.prompt)?.[1] || null;
  const type = /\b(dor de cabeca|enxaqueca)\b/.test(normalized)
    ? 'dor de cabeça'
    : /\b(febre)\b/.test(normalized)
      ? 'febre'
      : /\b(pressao)\b/.test(normalized)
        ? 'pressão'
        : /\b(glicemia)\b/.test(normalized)
          ? 'glicemia'
          : /\b(frequencia cardiaca|batimentos)\b/.test(normalized)
            ? 'frequência cardíaca'
            : 'sintoma';
  const value = extractNumber(ctx.prompt);
  const recordedAt =
    resolveDateTime(ctx.prompt, { defaultHour: new Date().getHours(), defaultMinute: new Date().getMinutes() }) ||
    nowIso();
  const row = {
    id: newId('hm'),
    user_id: ctx.userId,
    metric_type: type,
    value,
    unit: type === 'febre' ? '°C' : type === 'pressão' ? 'mmHg' : type === 'glicemia' ? 'mg/dL' : null,
    severity,
    notes: cleanTaskText(ctx.prompt).slice(0, 240),
    recorded_at: recordedAt,
    created_at: nowIso(),
  };
  insertRow(ctx.db, 'health_metrics', row);
  pushUndo(ctx.db, ctx.userId, 'health_metrics', 'insert', String(row.id), null);
  const reply = `Registrei ${type}${value !== null ? ` (${value})` : ''}${severity ? `, intensidade ${severity}` : ''}. ${HEALTH_DISCLAIMER}`;
  return ok(reply, {
    card: card('observacoes', 'Registro de saúde', 'Saúde', formatMetric(row), 'Assistente pessoal', {
      healthMetrics: [
        { label: 'Tipo', value: type },
        ...(value !== null ? [{ label: 'Valor', value: `${value}${row.unit || ''}` }] : []),
        ...(severity ? [{ label: 'Intensidade', value: severity }] : []),
      ],
    }),
  });
};

export const queryHealthHistory: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const filter = /\b(sono)\b/.test(normalized)
    ? 'sono'
    : /\b(pressao)\b/.test(normalized)
      ? 'pressão'
      : /\b(glicemia)\b/.test(normalized)
        ? 'glicemia'
        : /\b(peso)\b/.test(normalized)
          ? 'peso'
          : null;
  const rows = listRows(ctx.db, 'health_metrics', ctx.userId, {
    where: filter ? 'metric_type LIKE ?' : undefined,
    params: filter ? [`%${filter}%`] : [],
    orderBy: 'recorded_at DESC',
    limit: 12,
  });
  if (rows.length === 0) {
    return ok('Ainda não há registros de saúde. Diga “registra que bebi 500 ml de água” para começar.');
  }
  const lines = rows.map(formatMetric);
  return ok(`Seus registros recentes: ${lines.join('; ')}.`, {
    card: card('observacoes', 'Histórico de saúde', 'Saúde', lines.join('\n'), 'Assistente pessoal'),
  });
};

export const manageHealthAppointment: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const wantsList = /\b(quais|listar?|consultar?|tenho agendad|minhas consultas)\b/.test(normalized);
  const wantsCancel = /\b(cancelar?|desmarcar?|cancele)\b/.test(normalized);
  const specialty =
    /\b(dentista|odontolog\w*)\b/.exec(normalized)?.[1] ||
    /\b(cardiolog\w*|dermatolog\w*|pediatra|clinica geral|clinico geral|ortopedista|oftalmolog\w*|psicolog\w*|nutricionista|ginecolog\w*)\b/.exec(normalized)?.[1] ||
    'consulta';
  const doctor = extractAfter(ctx.prompt, ['\\bcom\\s+(?:o\\s+|a\\s+)?(?:dr\\.?|dra\\.?|doutor|doutora)?\\b']);

  if (wantsList) {
    const rows = listRows(ctx.db, 'appointments', ctx.userId, {
      where: "status = 'scheduled'",
      orderBy: 'starts_at ASC',
      limit: 20,
    });
    if (rows.length === 0) return ok('Nenhuma consulta agendada.');
    const lines = rows.map(
      (row) => `${row.specialty || 'Consulta'}${row.doctor_or_clinic ? ` com ${row.doctor_or_clinic}` : ''} — ${humanizeDate(String(row.starts_at))}`
    );
    return ok(`Consultas agendadas: ${lines.join('; ')}.`, {
      card: card('agenda', 'Consultas', 'Saúde', lines.join('\n'), 'Assistente pessoal'),
    });
  }

  if (wantsCancel) {
    const rows = listRows(ctx.db, 'appointments', ctx.userId, {
      where: "status = 'scheduled'",
      orderBy: 'starts_at ASC',
      limit: 1,
    });
    if (!rows[0]) return ok('Não encontrei consulta agendada para cancelar.');
    updateRow(ctx.db, 'appointments', ctx.userId, String(rows[0].id), {
      status: 'cancelled',
      updated_at: nowIso(),
    });
    return ok(`Consulta de ${rows[0].specialty || 'saúde'} cancelada.`);
  }

  const startsAt = resolveDateTime(ctx.prompt, { defaultHour: 9, defaultMinute: 0, forReminder: true });
  if (!startsAt) {
    return ok('Para quando é a consulta? Exemplo: “marca consulta com dentista na terça às 9h”.');
  }
  const row = {
    id: newId('appt'),
    user_id: ctx.userId,
    specialty,
    doctor_or_clinic: doctor || null,
    starts_at: startsAt,
    notes: cleanTaskText(ctx.prompt).slice(0, 240),
    status: 'scheduled',
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  insertRow(ctx.db, 'appointments', row);
  pushUndo(ctx.db, ctx.userId, 'appointments', 'insert', String(row.id), null);
  const reply = `Consulta de ${specialty} agendada para ${humanizeDate(startsAt)}${doctor ? ` com ${doctor}` : ''}.`;
  return ok(reply, { card: card('agenda', 'Consulta agendada', 'Saúde', reply, 'Assistente pessoal') });
};

export const generalHealthInfo: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const llm = await ctx.llm(
    `Responda como educador de saúde em português do Brasil, em no máximo 6 linhas, sobre: "${ctx.prompt}". ` +
      'Não diagnostique nem prescreva; inclua sinais de alerta para procurar um profissional.'
  );
  if (llm) {
    return ok(`${llm}\n\n${HEALTH_DISCLAIMER}`, {
      card: card('observacoes', 'Informação de saúde', 'Saúde', llm, 'Assistente pessoal'),
    });
  }
  const search = await webSearch(`saúde ${ctx.prompt}`);
  if (search) {
    return ok(`${search.summary}\n\n${HEALTH_DISCLAIMER}`, {
      card: card('noticias', 'Informação de saúde', 'Saúde', search.summary, 'Busca web', {
        linkUrl: search.url,
      }),
    });
  }
  return ok(
    `Não consegui consultar uma fonte agora. Para informações confiáveis, procure o Ministério da Saúde ou um profissional. ${HEALTH_DISCLAIMER}`
  );
};

export const logMoodAndEnergy: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const mood =
    /\b(feliz|animad[oa]|bem|otim[oi]st[ao])\b/.exec(normalized)?.[1] ||
    /\b(triste|desanimad[oa]|mal|ansios[oa]|estressad[oa]|cansad[oa])\b/.exec(normalized)?.[1] ||
    'neutro';
  const energy = extractNumber(ctx.prompt);
  const stress = /\bestresse\s*(?:nivel)?\s*(\d{1,2})/i.exec(ctx.prompt)?.[1];
  const recordedAt = nowIso();
  const notes = [
    `humor=${mood}`,
    energy !== null ? `energia=${energy}` : null,
    stress ? `estresse=${stress}` : null,
  ]
    .filter(Boolean)
    .join(', ');
  const row = {
    id: newId('hm'),
    user_id: ctx.userId,
    metric_type: 'humor',
    value: energy,
    unit: energy !== null ? '/10' : null,
    severity: stress ? `estresse ${stress}` : null,
    notes,
    recorded_at: recordedAt,
    created_at: nowIso(),
  };
  insertRow(ctx.db, 'health_metrics', row);
  pushUndo(ctx.db, ctx.userId, 'health_metrics', 'insert', String(row.id), null);
  const reply = `Registrei seu humor como "${mood}"${energy !== null ? ` com energia ${energy}/10` : ''}.`;
  return ok(reply, {
    card: card('observacoes', 'Humor & Energia', 'Bem-estar', reply, 'Assistente pessoal', {
      healthMetrics: [
        { label: 'Humor', value: mood },
        ...(energy !== null ? [{ label: 'Energia', value: `${energy}/10` }] : []),
        ...(stress ? [{ label: 'Estresse', value: `${stress}/10` }] : []),
      ],
    }),
  });
};

const EXERCISES: Record<string, { title: string; steps: string[] }> = {
  respiração: {
    title: 'Respiração 4-7-8',
    steps: [
      'Sente-se com as costas apoiadas e solte os ombros.',
      'Inspire pelo nariz contando até 4.',
      'Segure o ar contando até 7.',
      'Expire pela boca contando até 8. Repita por 4 ciclos.',
    ],
  },
  alongamento: {
    title: 'Alongamento de pausa',
    steps: [
      'Incline a cabeça para cada lado por 20 segundos.',
      'Gire os ombros para trás 10 vezes.',
      'Estenda os braços à frente e entrelace os dedos.',
      'Faça uma flexão leve de tronco e respire fundo 3 vezes.',
    ],
  },
  meditação: {
    title: 'Meditação de atenção plena',
    steps: [
      'Feche os olhos e perceba a respiração por 1 minuto.',
      'Observe os sons sem julgar.',
      'Quando a mente vagar, volte ao ar entrando e saindo.',
      'Abra os olhos devagar e alongue-se.',
    ],
  },
};

export const startWellbeingExercise: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const key = /\b(respira|respiracao)\b/.test(normalized)
    ? 'respiração'
    : /\b(alonga|alongamento)\b/.test(normalized)
      ? 'alongamento'
      : 'meditação';
  const duration = extractDurationMinutes(ctx.prompt) || 5;
  const exercise = EXERCISES[key];
  const reply = `${exercise.title} por ${duration} minuto(s): ${exercise.steps.join(' ')}`;
  return ok(reply, {
    timerSeconds: duration * 60,
    card: card('pomodoro', exercise.title, 'Bem-estar', exercise.steps.join('\n'), 'Assistente pessoal', {
      timerSeconds: duration * 60,
    }),
  });
};

export const suggestWindDownRoutine: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const llm = await ctx.llm(
    `Sugira uma rotina de descanso/desconexão em português do Brasil, em até 5 passos práticos, para: "${ctx.prompt}". ` +
      'Considere luz, telas, respiração e horário.'
  );
  if (llm) return ok(llm, { card: card('observacoes', 'Rotina de descanso', 'Bem-estar', llm, 'Assistente pessoal') });
  const fallback =
    'Sugestão de 30 minutos: 1) reduza as luzes; 2) deixe o celular longe da cama; 3) faça 4 ciclos de respiração 4-7-8; ' +
    '4) alongue pescoço e ombros; 5) leia algo leve ou ouça áudio calmo até sentir sono.';
  return ok(fallback, { card: card('observacoes', 'Rotina de descanso', 'Bem-estar', fallback, 'Assistente pessoal') });
};

export const HEALTH_HANDLERS: Record<string, IntentHandler> = {
  log_health_metric: logHealthMetric,
  track_habit: trackHabit,
  manage_medication: manageMedication,
  log_symptom_or_vital: logSymptomOrVital,
  query_health_history: queryHealthHistory,
  manage_health_appointment: manageHealthAppointment,
  general_health_info: generalHealthInfo,
  log_mood_and_energy: logMoodAndEnergy,
  start_wellbeing_exercise: startWellbeingExercise,
  suggest_wind_down_routine: suggestWindDownRoutine,
};

// Reexport para testes de formatação.
export { formatMetric, HEALTH_DISCLAIMER };
