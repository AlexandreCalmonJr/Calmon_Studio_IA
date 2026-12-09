import type { IntentContext, IntentHandler, IntentResult } from './types.ts';
import { card, ok } from './types.ts';
import { insertRow, listRows, newId, nowIso } from './dbHelpers.ts';
import { extractAsset, extractNumber, formatMoney, normalizeIntentText } from './parsing.ts';
import {
  computeRsi,
  formatPercent,
  getMarketHistory,
  getMarketQuote,
  simpleMovingAverage,
  supportResistance,
  webSearch,
} from './info.ts';
import { fetchBcbSelicSnapshot, fetchIbgeIpcaSnapshot } from '../../integrations/domainConnectors.ts';

export const checkMarketPrice: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const asset = extractAsset(ctx.prompt);
  if (!asset) return ok('Qual ativo? Exemplo: “qual a cotação do dólar?” ou “quanto está o Bitcoin?”.');
  const quote = await getMarketQuote(asset);
  if (!quote) {
    const search = await webSearch(`cotação ${asset} hoje`);
    if (search) {
      return ok(search.summary, {
        card: card('noticias', `Cotação — ${asset}`, 'Mercado', search.summary, 'Busca web', {
          linkUrl: search.url,
        }),
      });
    }
    return ok(`Não consegui obter a cotação de ${asset} agora. Tente novamente em instantes.`);
  }
  const reply = `${quote.label}: ${formatMoney(quote.price, quote.currency)} (${formatPercent(
    quote.changePercent
  )} nas últimas 24h). Fonte: ${quote.source}.`;
  return ok(reply, {
    card: card('noticias', `Cotação — ${quote.label}`, 'Mercado', reply, quote.source),
    data: quote,
  });
};

export const analyzeChartOrSetup: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const asset = extractAsset(ctx.prompt);
  if (!asset) return ok('Qual ativo devo analisar? Exemplo: “analisa o gráfico do Bitcoin”.');
  const [quote, history] = await Promise.all([getMarketQuote(asset), getMarketHistory(asset, 30)]);
  if (!quote) return ok(`Não consegui carregar dados de ${asset} agora.`);

  const sma20 = simpleMovingAverage(history, 20);
  const sma50 = simpleMovingAverage(history, 50);
  const rsi = computeRsi(history);
  const levels = supportResistance(history);
  const trend =
    sma20 !== null && sma50 !== null
      ? sma20 > sma50
        ? 'alta (média curta acima da longa)'
        : 'baixa (média curta abaixo da longa)'
      : 'indefinida (histórico insuficiente)';
  const lines = [
    `${quote.label}: ${formatMoney(quote.price, quote.currency)} (${formatPercent(quote.changePercent)}).`,
    `Tendência: ${trend}.`,
    sma20 !== null ? `Média 20: ${formatMoney(sma20, quote.currency)}.` : null,
    sma50 !== null ? `Média 50: ${formatMoney(sma50, quote.currency)}.` : null,
    rsi !== null ? `RSI(14): ${rsi.toFixed(1)} ${rsi > 70 ? '(sobrecompra)' : rsi < 30 ? '(sobrevenda)' : '(neutro)'}.` : null,
    levels
      ? `Suporte recente: ${formatMoney(levels.support, quote.currency)} · Resistência: ${formatMoney(levels.resistance, quote.currency)}.`
      : null,
    'Isto é análise técnica educativa, não recomendação de investimento.',
  ].filter(Boolean) as string[];
  const reply = lines.join(' ');
  return ok(reply, {
    card: card('noticias', `Análise — ${quote.label}`, 'Trader', lines.join('\n'), 'Dados públicos + indicadores', {
      deltaText: formatPercent(quote.changePercent),
    }),
  });
};

function namedNumber(text: string, names: string[]): number | null {
  for (const name of names) {
    const regex = new RegExp(`${name}[^\\d]{0,20}(\\d+(?:[.,]\\d+)?%?)`, 'i');
    const match = regex.exec(text);
    if (match) {
      const raw = match[1].replace('%', '');
      const value = Number(raw.replace(/\./g, '').replace(',', '.'));
      if (Number.isFinite(value)) return value;
    }
  }
  return null;
}

export const calculatePositionSize: IntentHandler = (ctx: IntentContext): IntentResult => {
  const source = ctx.prompt;
  const balance = namedNumber(source, ['banca', 'conta', 'capital', 'saldo']) ?? extractNumber(source);
  const riskPercent = namedNumber(source, ['risco', 'risk']) ?? 1;
  const entry = namedNumber(source, ['entrada', 'entry', 'comprar em', 'preco de entrada']);
  const stop = namedNumber(source, ['stop', 'stop loss', 'perda maxima']);
  const target = namedNumber(source, ['alvo', 'take profit', 'target']);
  const leverage = namedNumber(source, ['alavancagem', 'leverage']) ?? 1;

  if (balance === null || entry === null || stop === null) {
    return ok(
      'Informe banca, entrada e stop. Exemplo: “banca 10.000, risco 1%, entrada 100, stop 95, alvo 110”.'
    );
  }
  const riskAmount = (balance * riskPercent) / 100;
  const stopDistance = Math.abs(entry - stop);
  if (stopDistance <= 0) return ok('O stop precisa ser diferente do preço de entrada.');
  const quantity = (riskAmount / stopDistance) * leverage;
  const positionValue = quantity * entry;
  const reward = target !== null ? Math.abs(target - entry) : null;
  const riskReward = reward !== null ? reward / stopDistance : null;
  const lines = [
    `Risco máximo: ${formatMoney(riskAmount)} (${riskPercent}% de ${formatMoney(balance)}).`,
    `Distância do stop: ${formatMoney(stopDistance)}.`,
    `Tamanho sugerido: ${quantity.toFixed(4)} unidades (posição de ${formatMoney(positionValue)}).`,
    riskReward !== null
      ? `Relação risco/retorno: 1:${riskReward.toFixed(2)}${riskReward < 1.5 ? ' (abaixo do ideal de 1:1,5)' : ''}.`
      : 'Informe um alvo para calcular risco/retorno.',
  ];
  return ok(lines.join(' '), {
    card: card('observacoes', 'Dimensionamento de posição', 'Trader', lines.join('\n'), 'Cálculo local', {
      healthMetrics: [
        { label: 'Risco', value: formatMoney(riskAmount) },
        { label: 'Quantidade', value: quantity.toFixed(4) },
        { label: 'Posição', value: formatMoney(positionValue) },
      ],
    }),
  });
};

export const setPriceAlert: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  if (/\b(listar?|quais|ver|mostrar?)\b/.test(normalized)) {
    const rows = listRows(ctx.db, 'market_alerts', ctx.userId, {
      where: "status = 'active'",
      orderBy: 'created_at DESC',
      limit: 30,
    });
    if (rows.length === 0) return ok('Nenhum alerta de preço ativo.');
    const lines = rows.map(
      (row) => `${row.asset} ${row.condition} ${formatMoney(Number(row.target_value) || 0)}`
    );
    return ok(`Alertas ativos: ${lines.join('; ')}.`, {
      card: card('observacoes', 'Alertas de preço', 'Mercado', lines.join('\n'), 'Assistente pessoal'),
    });
  }
  const asset = extractAsset(ctx.prompt);
  const target = extractNumber(ctx.prompt);
  if (!asset || target === null) {
    return ok('Diga o ativo e o valor. Exemplo: “avise quando o Bitcoin passar de 95.000 dólares”.');
  }
  const condition = /\b(abaixo|abaixar|cair|menor|inferior)\b/.test(normalized) ? 'abaixo de' : 'acima de';
  insertRow(ctx.db, 'market_alerts', {
    id: newId('alert'),
    user_id: ctx.userId,
    asset,
    condition,
    target_value: target,
    status: 'active',
    created_at: nowIso(),
  });
  const reply = `Alerta criado: ${asset} ${condition} ${formatMoney(target)}.`;
  return ok(reply, { card: card('observacoes', 'Alerta de preço', 'Mercado', reply, 'Assistente pessoal') });
};

export const checkEconomicCalendar: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const [selic, ipca, search] = await Promise.all([
    fetchBcbSelicSnapshot().catch(() => null),
    fetchIbgeIpcaSnapshot().catch(() => null),
    webSearch('calendário econômico Brasil próximos eventos Copom IPCA PIB emprego'),
  ]);
  const lines = [
    selic ? `Selic: ${selic.summary}` : null,
    ipca ? `IPCA: ${ipca.summary}` : null,
    search ? `Agenda: ${search.summary}` : null,
    'Fonte: Banco Central, IBGE e busca pública. Confirme horários no calendário oficial.',
  ].filter(Boolean) as string[];
  const reply = lines.join(' ');
  return ok(reply, {
    card: card('noticias', 'Calendário econômico', 'Economia', reply, 'BCB/IBGE + busca web', {
      linkUrl: search?.url,
    }),
  });
};

export const trackPortfolio: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const normalized = normalizeIntentText(ctx.prompt);
  const asset = extractAsset(ctx.prompt);
  const wantsRegister = /\b(registrar?|comprei|vendi|compra|venda|ordem|adicionar?)\b/.test(normalized);

  if (wantsRegister && asset) {
    const numbers = (ctx.prompt.match(/\d+(?:[.,]\d+)?/g) || []).map((value) =>
      Number(value.replace(/\./g, '').replace(',', '.'))
    );
    const quantity = numbers[0] ?? 1;
    const price = numbers[1] ?? 0;
    const operation = /\b(vendi|venda)\b/.test(normalized) ? 'sell' : 'buy';
    insertRow(ctx.db, 'portfolio', {
      id: newId('pos'),
      user_id: ctx.userId,
      asset,
      quantity,
      price,
      operation,
      created_at: nowIso(),
    });
    return ok(`Operação registrada: ${operation === 'buy' ? 'compra' : 'venda'} de ${quantity} ${asset} a ${formatMoney(price)}.`, {
      card: card('observacoes', 'Portfólio', 'Mercado', `${quantity} ${asset} @ ${formatMoney(price)}`, 'Assistente pessoal'),
    });
  }

  const rows = listRows(ctx.db, 'portfolio', ctx.userId, { orderBy: 'created_at ASC', limit: 500 });
  if (rows.length === 0) return ok('Sua carteira está vazia. Diga “registra a compra de 10 PETR4 a 38 reais”.');

  const holdings = new Map<string, { quantity: number; cost: number }>();
  for (const row of rows) {
    const symbol = String(row.asset);
    const quantity = Number(row.quantity) || 0;
    const price = Number(row.price) || 0;
    const sign = row.operation === 'sell' ? -1 : 1;
    const current = holdings.get(symbol) || { quantity: 0, cost: 0 };
    holdings.set(symbol, {
      quantity: current.quantity + quantity * sign,
      cost: current.cost + quantity * price,
    });
  }

  const lines: string[] = [];
  let totalCost = 0;
  let totalValue = 0;
  for (const [symbol, holding] of holdings) {
    if (holding.quantity <= 0) continue;
    const quote = await getMarketQuote(symbol);
    const marketValue = quote ? holding.quantity * quote.price : holding.cost / holding.quantity * holding.quantity;
    totalCost += holding.cost;
    totalValue += marketValue;
    const pnl = marketValue - holding.cost;
    lines.push(
      `${symbol}: ${holding.quantity} un. · custo ${formatMoney(holding.cost)} · mercado ${formatMoney(
        marketValue
      )} · ${pnl >= 0 ? '+' : ''}${formatMoney(pnl)}`
    );
  }
  const totalPnl = totalValue - totalCost;
  const reply = `${lines.join('; ')}. Resultado total: ${totalPnl >= 0 ? '+' : ''}${formatMoney(totalPnl)}.`;
  return ok(reply, {
    card: card('observacoes', 'Portfólio', 'Mercado', reply, 'Assistente pessoal', {
      healthMetrics: [
        { label: 'Investido', value: formatMoney(totalCost) },
        { label: 'Valor atual', value: formatMoney(totalValue) },
        { label: 'Resultado', value: `${totalPnl >= 0 ? '+' : ''}${formatMoney(totalPnl)}` },
      ],
    }),
  });
};

export const explainMacroOrMarketEvent: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const llm = await ctx.llm(
    `Explique em português do Brasil, em até 6 linhas, com linguagem simples e sem recomendação de investimento: "${ctx.prompt}". ` +
      'Cite o mecanismo econômico e quem é afetado.'
  );
  if (llm) return ok(llm, { card: card('noticias', 'Explicação de mercado', 'Economia', llm, 'Assistente pessoal') });
  const search = await webSearch(ctx.prompt);
  if (search) {
    return ok(search.summary, {
      card: card('noticias', 'Explicação de mercado', 'Economia', search.summary, 'Busca web', {
        linkUrl: search.url,
      }),
    });
  }
  return ok('Não consegui consultar uma fonte agora. Tente reformular o evento econômico.');
};

export const MARKET_HANDLERS: Record<string, IntentHandler> = {
  check_market_price: checkMarketPrice,
  analyze_chart_or_setup: analyzeChartOrSetup,
  calculate_position_size: calculatePositionSize,
  set_price_alert: setPriceAlert,
  check_economic_calendar: checkEconomicCalendar,
  track_portfolio: trackPortfolio,
  explain_macro_or_market_event: explainMacroOrMarketEvent,
};

