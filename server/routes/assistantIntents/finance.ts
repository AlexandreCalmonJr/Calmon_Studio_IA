import type { IntentContext, IntentHandler, IntentResult } from './types.ts';
import { card, ok } from './types.ts';
import { insertRow, listRows, newId, nowIso, pushUndo, updateRow } from './dbHelpers.ts';
import {
  capitalize,
  cleanTaskText,
  extractAfter,
  extractMoney,
  formatMoney,
  humanizeDate,
  normalizeIntentText,
  resolveDateTime,
} from './parsing.ts';

const CATEGORY_RULES: Array<[RegExp, string]> = [
  [/supermercado|mercado|padaria|restaurante|cafe|lanche|ifood|pizza|aliment|comida|refeicao/, 'Alimentação'],
  [/uber|99|taxi|onibus|metro|combustivel|gasolina|etanol|posto|estacionamento|passagem/, 'Transporte'],
  [/farmacia|remedio|medico|consulta|exame|dentista|saude|academia|treino/, 'Saúde'],
  [/cinema|netflix|spotify|jogo|show|bar|viagem|hotel|lazer|streaming/, 'Lazer'],
  [/aluguel|condominio|luz|agua|internet|telefone|gas|casa|moradia/, 'Moradia'],
  [/curso|livro|faculdade|escola|aula|educacao/, 'Educação'],
  [/roupa|sapato|loja|amazon|shopee|mercado livre|presente|compras/, 'Compras'],
];

function inferCategory(text: string): string {
  const normalized = normalizeIntentText(text);
  for (const [regex, category] of CATEGORY_RULES) if (regex.test(normalized)) return category;
  return 'Geral';
}

function inferPaymentMethod(text: string): string | null {
  const normalized = normalizeIntentText(text);
  if (/\bpix\b/.test(normalized)) return 'Pix';
  if (/\bdebito\b/.test(normalized)) return 'Débito';
  if (/\bcredito\b/.test(normalized)) return 'Crédito';
  if (/\bcartao\b/.test(normalized)) return 'Cartão';
  if (/\bdinheiro\b|\bespecie\b/.test(normalized)) return 'Dinheiro';
  if (/\bboleto\b/.test(normalized)) return 'Boleto';
  return null;
}

function merchantFrom(text: string): string | null {
  const value = extractAfter(text, ['\\bno\\b', '\\bna\\b', '\\bcom\\b', '\\bem\\b']);
  const cleaned = value
    .replace(/\b(hoje|agora|ontem|amanha|de\s+\d+.*|por\s+\d+.*|usando\s+.*|via\s+.*)$/i, '')
    .trim();
  return cleaned && cleaned.length <= 60 ? cleaned : null;
}

function periodStart(text: string): { iso: string; label: string } {
  const normalized = normalizeIntentText(text);
  const now = new Date();
  if (/\bhoje\b/.test(normalized)) {
    return { iso: new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString(), label: 'hoje' };
  }
  if (/\bsemana\b/.test(normalized)) {
    const monday = new Date(now);
    const day = monday.getDay();
    const delta = day === 0 ? 6 : day - 1;
    monday.setDate(monday.getDate() - delta);
    monday.setHours(0, 0, 0, 0);
    return { iso: monday.toISOString(), label: 'esta semana' };
  }
  if (/\bano\b/.test(normalized)) {
    return { iso: new Date(now.getFullYear(), 0, 1).toISOString(), label: 'este ano' };
  }
  return { iso: new Date(now.getFullYear(), now.getMonth(), 1).toISOString(), label: 'este mês' };
}

function sum(rows: Array<Record<string, unknown>>, key: string): number {
  return rows.reduce((total, row) => total + (Number(row[key]) || 0), 0);
}

export const logExpense: IntentHandler = (ctx: IntentContext): IntentResult => {
  const { amount, currency } = extractMoney(ctx.prompt);
  if (amount === null || amount <= 0) {
    return ok('Qual foi o valor da despesa? Exemplo: “gastei 45 reais no supermercado”.');
  }
  const occurredAt =
    resolveDateTime(ctx.prompt, { defaultHour: new Date().getHours(), defaultMinute: new Date().getMinutes() }) ||
    nowIso();
  const row = {
    id: newId('exp'),
    user_id: ctx.userId,
    amount,
    currency,
    category: inferCategory(ctx.prompt),
    payment_method: inferPaymentMethod(ctx.prompt),
    merchant: merchantFrom(ctx.prompt),
    occurred_at: occurredAt,
    created_at: nowIso(),
  };
  insertRow(ctx.db, 'expenses', row);
  pushUndo(ctx.db, ctx.userId, 'expenses', 'insert', String(row.id), null);
  const reply = `Despesa registrada: ${formatMoney(amount, currency)} em ${row.category}${
    row.merchant ? ` (${row.merchant})` : ''
  }.`;
  return ok(reply, {
    card: card('observacoes', 'Despesa registrada', 'Finanças', reply, 'Assistente pessoal'),
    data: row,
  });
};

export const logIncome: IntentHandler = (ctx: IntentContext): IntentResult => {
  const { amount, currency } = extractMoney(ctx.prompt);
  if (amount === null || amount <= 0) {
    return ok('Qual foi o valor recebido? Exemplo: “recebi 250 euros de um freela”.');
  }
  const occurredAt =
    resolveDateTime(ctx.prompt, { defaultHour: new Date().getHours(), defaultMinute: new Date().getMinutes() }) ||
    nowIso();
  const source = merchantFrom(ctx.prompt) || cleanTaskText(ctx.prompt).slice(0, 60);
  const row = {
    id: newId('inc'),
    user_id: ctx.userId,
    amount,
    currency,
    source,
    category: inferCategory(ctx.prompt),
    occurred_at: occurredAt,
    created_at: nowIso(),
  };
  insertRow(ctx.db, 'income', row);
  pushUndo(ctx.db, ctx.userId, 'income', 'insert', String(row.id), null);
  const reply = `Receita registrada: ${formatMoney(amount, currency)}${source ? ` de ${source}` : ''}.`;
  return ok(reply, {
    card: card('observacoes', 'Receita registrada', 'Finanças', reply, 'Assistente pessoal'),
    data: row,
  });
};

export const checkBudget: IntentHandler = (ctx: IntentContext): IntentResult => {
  const { iso, label } = periodStart(ctx.prompt);
  const expenses = listRows(ctx.db, 'expenses', ctx.userId, {
    where: 'occurred_at >= ?',
    params: [iso],
    orderBy: 'occurred_at DESC',
    limit: 500,
  });
  const income = listRows(ctx.db, 'income', ctx.userId, {
    where: 'occurred_at >= ?',
    params: [iso],
    orderBy: 'occurred_at DESC',
    limit: 500,
  });
  const expenseTotal = sum(expenses, 'amount');
  const incomeTotal = sum(income, 'amount');
  const balance = incomeTotal - expenseTotal;
  const byCategory = new Map<string, number>();
  for (const expense of expenses) {
    const category = String(expense.category || 'Geral');
    byCategory.set(category, (byCategory.get(category) || 0) + Number(expense.amount || 0));
  }
  const top = [...byCategory.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const lines = [
    `${capitalize(label)}: ${formatMoney(expenseTotal, 'BRL')} em despesas e ${formatMoney(incomeTotal, 'BRL')} em receitas.`,
    `Saldo do período: ${formatMoney(balance, 'BRL')}.`,
    top.length ? `Maiores gastos: ${top.map(([category, value]) => `${category} ${formatMoney(value, 'BRL')}`).join(' · ')}.` : 'Nenhuma despesa registrada ainda.',
  ];
  return ok(lines.join(' '), {
    card: card('observacoes', `Orçamento — ${label}`, 'Finanças', lines.join('\n'), 'Assistente pessoal', {
      healthMetrics: [
        { label: 'Despesas', value: formatMoney(expenseTotal, 'BRL') },
        { label: 'Receitas', value: formatMoney(incomeTotal, 'BRL') },
        { label: 'Saldo', value: formatMoney(balance, 'BRL') },
      ],
    }),
    data: { expenseTotal, incomeTotal, balance, byCategory: Object.fromEntries(byCategory) },
  });
};

export const trackBill: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const wantsList = /\b(listar?|quais|mostrar?|ver|pendentes?|vencimento|vence)\b/.test(normalized);
  const wantsPaid = /\b(paga|pago|quitar|quitei|marcar)\b/.test(normalized);
  const rawName =
    extractAfter(ctx.prompt, ['\\bconta\\s+de\\b', '\\bfatura\\s+(?:da|do|de)\\b', '\\bboleto\\s+(?:da|do|de)\\b']) ||
    cleanTaskText(ctx.prompt);
  const name = rawName
    .replace(/\b(de|por|no valor de)\s+(?:r\$|€|us\$)?\s*\d[\d.,]*.*$/i, '')
    .replace(/\b(vence|vencimento|para o dia|dia)\b.*$/i, '')
    .replace(/\b(esta|esse|este)\s+mes\b.*$/i, '')
    .trim()
    .slice(0, 60) || 'Conta';
  const { amount, currency } = extractMoney(ctx.prompt);

  if (wantsPaid && !wantsList) {
    const bills = listRows(ctx.db, 'bills', ctx.userId, {
      where: "status = 'pending'",
      orderBy: 'created_at DESC',
      limit: 100,
    });
    const matching = bills.find((bill) =>
      normalizeIntentText(String(bill.name || '')).includes(normalizeIntentText(name).slice(0, 12))
    ) || bills[0];
    if (matching) {
      updateRow(ctx.db, 'bills', ctx.userId, String(matching.id), {
        status: 'paid',
        updated_at: nowIso(),
      });
      return ok(`Conta "${matching.name}" marcada como paga.`, {
        card: card('observacoes', 'Conta paga', 'Finanças', `"${matching.name}" foi marcada como paga.`, 'Assistente pessoal'),
      });
    }
    return ok('Não encontrei essa conta pendente. Diga “adicionar conta de luz de 120 reais vence dia 10” para cadastrar.');
  }

  if (wantsList || (!amount && !wantsPaid)) {
    const bills = listRows(ctx.db, 'bills', ctx.userId, {
      where: "status = 'pending'",
      orderBy: 'due_date ASC',
      limit: 20,
    });
    if (bills.length === 0) {
      return ok('Nenhuma conta pendente cadastrada. Diga “conta de luz de 120 reais vence dia 10”.');
    }
    const lines = bills.map(
      (bill) =>
        `${bill.name}: ${bill.amount ? formatMoney(Number(bill.amount), String(bill.currency || 'BRL')) : 'valor não informado'}${
          bill.due_date ? ` — vence ${humanizeDate(String(bill.due_date))}` : ''
        }`
    );
    return ok(`Você tem ${bills.length} conta(s) pendente(s): ${lines.join('; ')}.`, {
      card: card('observacoes', 'Contas pendentes', 'Finanças', lines.join('\n'), 'Assistente pessoal'),
    });
  }

  const dueDate = resolveDateTime(ctx.prompt, { defaultHour: 12, defaultMinute: 0 });
  const row = {
    id: newId('bill'),
    user_id: ctx.userId,
    name: name || 'Conta',
    amount: amount ?? null,
    currency,
    due_date: dueDate,
    status: 'pending',
    created_at: nowIso(),
    updated_at: nowIso(),
  };
  insertRow(ctx.db, 'bills', row);
  pushUndo(ctx.db, ctx.userId, 'bills', 'insert', String(row.id), null);
  const reply = `Conta "${row.name}" cadastrada${amount ? ` (${formatMoney(amount, currency)})` : ''}${
    dueDate ? ` para ${humanizeDate(dueDate)}` : ''
  }.`;
  return ok(reply, { card: card('observacoes', 'Conta cadastrada', 'Finanças', reply, 'Assistente pessoal') });
};

export const FINANCE_HANDLERS: Record<string, IntentHandler> = {
  log_expense: logExpense,
  log_income: logIncome,
  check_budget: checkBudget,
  track_bill: trackBill,
};
