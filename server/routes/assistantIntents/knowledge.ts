import type { IntentContext, IntentHandler, IntentResult } from './types.ts';
import { card, ok } from './types.ts';
import { cleanTaskText, extractAfter, extractNumber, normalizeIntentText } from './parsing.ts';
import { getNews, getWeather, webSearch } from './info.ts';
import { evaluateQuickMathOrConversion } from '../../maestro/maestroEngine.ts';

export const webSearchIntent: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const query = (
    extractAfter(ctx.prompt, [
      '\\bpesquis\\w*\\b',
      '\\bbusc\\w*\\b',
      '\\bprocur\\w*\\b',
      '\\bsobre\\b',
      '\\bna web\\b',
      '\\bna internet\\b',
    ]) || cleanTaskText(ctx.prompt)
  )
    .replace(/^(na internet|na web|no google)\s+/i, '')
    .replace(/^(sobre|a respeito de)\s+/i, '')
    .trim();
  const result = await webSearch(query);
  if (!result) return ok(`Não consegui pesquisar "${query}" agora. Tente novamente em instantes.`);
  return ok(result.summary, {
    card: card('noticias', `Pesquisa: ${query}`, 'Busca web', result.summary, 'Web', { linkUrl: result.url }),
  });
};

export const getAnswer: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const llm = await ctx.llm(
    `Responda em português do Brasil, de forma direta e verificável, à pergunta: "${ctx.prompt}". ` +
      'Se não houver certeza, diga o que falta e indique uma fonte. Máximo de 8 linhas.'
  );
  if (llm) return ok(llm, { card: card('observacoes', 'Resposta', 'Conhecimento', llm, 'Assistente pessoal') });
  const search = await webSearch(ctx.prompt);
  if (search) {
    return ok(search.summary, {
      card: card('noticias', 'Resposta', 'Conhecimento', search.summary, 'Busca web', { linkUrl: search.url }),
    });
  }
  return ok('Não consegui responder agora. Tente reformular a pergunta.');
};

export const getWeatherIntent: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const normalized = normalizeIntentText(ctx.prompt);
  const location =
    extractAfter(ctx.prompt, ['\\bem\\b', '\\bpara\\b', '\\bde\\b', '\\bno\\b', '\\bna\\b']) ||
    (/\b(clima|tempo)\s+(em|de|para)\s+([a-z ]+)/i.exec(ctx.prompt)?.[3] as string | undefined) ||
    '';
  const report = await getWeather(location.replace(/\?.*$/, '').trim());
  if (!report) return ok('Não consegui consultar a previsão agora.');
  const today = report.daily[0];
  const lines = [
    `Em ${report.place}: ${report.temperature.toFixed(0)}°C, sensação de ${report.apparent.toFixed(0)}°C, ${report.description}.`,
    `Umidade ${report.humidity}% · vento ${report.wind.toFixed(0)} km/h.`,
    today ? `Hoje: mínima ${today.min.toFixed(0)}°C, máxima ${today.max.toFixed(0)}°C, chance de chuva ${today.rain}%.` : null,
  ].filter(Boolean) as string[];
  if (/\b(chover|chuva)\b/.test(normalized)) {
    lines.push(today && today.rain >= 50 ? 'Sim, há chance relevante de chuva. Leve guarda-chuva.' : 'A chance de chuva é baixa.');
  }
  return ok(lines.join(' '), {
    card: card('clima', 'Previsão do tempo', 'Clima', lines.join('\n'), 'Open-Meteo', {
      healthMetrics: [
        { label: 'Agora', value: `${report.temperature.toFixed(0)}°C` },
        ...(today ? [{ label: 'Máx', value: `${today.max.toFixed(0)}°C` }] : []),
        ...(today ? [{ label: 'Chuva', value: `${today.rain}%` }] : []),
      ],
    }),
  });
};

export const getNewsIntent: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const normalized = normalizeIntentText(ctx.prompt);
  const topic = extractAfter(ctx.prompt, ['\\bsobre\\b', '\\bde\\b', '\\bem\\b']) || '';
  const report = await getNews(topic.replace(/\?.*$/, '').trim());
  if (!report) return ok('Não consegui carregar as notícias agora.');
  const lines = report.items.map((item, index) => `${index + 1}. ${item.title}`);
  const reply = `Principais notícias (${report.source}): ${lines.join(' ')}`;
  return ok(reply, {
    card: card('noticias', /\btecnologia\b/.test(normalized) ? 'Notícias de tecnologia' : 'Notícias', 'Notícias', lines.join('\n'), report.source, {
      linkUrl: report.items[0]?.link,
    }),
  });
};

// ── Cálculo seguro (sem eval) ───────────────────────────────────────────────
function tokenize(expression: string): string[] {
  return expression
    .replace(/,/g, '.')
    .replace(/\s+/g, '')
    .match(/\d+(?:\.\d+)?|[()+\-*/%]/g) || [];
}

function evaluateTokens(tokens: string[]): number {
  let index = 0;
  const peek = () => tokens[index];
  const parsePrimary = (): number => {
    const token = peek();
    if (token === '(') {
      index += 1;
      const value = parseExpression();
      if (peek() === ')') index += 1;
      return value;
    }
    if (token === '-') {
      index += 1;
      return -parsePrimary();
    }
    const value = Number(token);
    index += 1;
    return Number.isFinite(value) ? value : 0;
  };
  const parseTerm = (): number => {
    let value = parsePrimary();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const operator = tokens[index];
      index += 1;
      const right = parsePrimary();
      if (operator === '*') value *= right;
      else if (operator === '/') value = right === 0 ? 0 : value / right;
      else value = right === 0 ? 0 : value % right;
    }
    return value;
  };
  const parseExpression = (): number => {
    let value = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const operator = tokens[index];
      index += 1;
      const right = parseTerm();
      value = operator === '+' ? value + right : value - right;
    }
    return value;
  };
  return parseExpression();
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace('.', ',');
}

export const calculateIntent: IntentHandler = (ctx: IntentContext): IntentResult => {
  const shortcut = evaluateQuickMathOrConversion(ctx.prompt);
  if (shortcut) return ok(shortcut);

  const percent = /(\d+(?:[.,]\d+)?)\s*%\s*(?:de|do|da)\s*(\d+(?:[.,]\d+)?)/i.exec(ctx.prompt);
  if (percent) {
    const rate = Number(percent[1].replace(',', '.'));
    const base = Number(percent[2].replace(',', '.'));
    const value = (rate / 100) * base;
    return ok(`${rate}% de ${base} = ${formatNumber(value)}.`);
  }

  const expression = extractAfter(ctx.prompt, ['\\bcalcular?\\b', '\\bcalcule\\b', '\\bresultado de\\b', '\\bquanto (?:e|da|fica)\\b']).replace(/[?=]/g, '');
  const tokens = tokenize(expression);
  if (tokens.length === 0) return ok('Qual cálculo devo fazer? Exemplo: “calcula 15% de 240” ou “(12+8)*3”.');
  try {
    const value = evaluateTokens(tokens);
    return ok(`${expression.trim()} = ${formatNumber(value)}.`);
  } catch {
    return ok('Não consegui interpretar esse cálculo. Use números, parênteses e + - * /.');
  }
};

const UNIT_ALIASES: Record<string, { dimension: string; factor: number; symbol: string }> = {
  km: { dimension: 'length', factor: 1000, symbol: 'km' },
  quilometro: { dimension: 'length', factor: 1000, symbol: 'km' },
  quilometros: { dimension: 'length', factor: 1000, symbol: 'km' },
  m: { dimension: 'length', factor: 1, symbol: 'm' },
  metro: { dimension: 'length', factor: 1, symbol: 'm' },
  metros: { dimension: 'length', factor: 1, symbol: 'm' },
  cm: { dimension: 'length', factor: 0.01, symbol: 'cm' },
  milha: { dimension: 'length', factor: 1609.344, symbol: 'mi' },
  milhas: { dimension: 'length', factor: 1609.344, symbol: 'mi' },
  mi: { dimension: 'length', factor: 1609.344, symbol: 'mi' },
  pe: { dimension: 'length', factor: 0.3048, symbol: 'ft' },
  pes: { dimension: 'length', factor: 0.3048, symbol: 'ft' },
  kg: { dimension: 'mass', factor: 1, symbol: 'kg' },
  quilo: { dimension: 'mass', factor: 1, symbol: 'kg' },
  quilos: { dimension: 'mass', factor: 1, symbol: 'kg' },
  g: { dimension: 'mass', factor: 0.001, symbol: 'g' },
  grama: { dimension: 'mass', factor: 0.001, symbol: 'g' },
  gramas: { dimension: 'mass', factor: 0.001, symbol: 'g' },
  lb: { dimension: 'mass', factor: 0.45359237, symbol: 'lb' },
  libra: { dimension: 'mass', factor: 0.45359237, symbol: 'lb' },
  libras: { dimension: 'mass', factor: 0.45359237, symbol: 'lb' },
  l: { dimension: 'volume', factor: 1, symbol: 'L' },
  litro: { dimension: 'volume', factor: 1, symbol: 'L' },
  litros: { dimension: 'volume', factor: 1, symbol: 'L' },
  ml: { dimension: 'volume', factor: 0.001, symbol: 'mL' },
  gal: { dimension: 'volume', factor: 3.785411784, symbol: 'gal' },
  galao: { dimension: 'volume', factor: 3.785411784, symbol: 'gal' },
};

export const convertUnits: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const celsiusToF = /(\d+(?:[.,]\d+)?)\s*(?:°?\s*c|celsius)\s*(?:em|para)\s*(?:°?\s*f|fahrenheit)/i.exec(ctx.prompt);
  if (celsiusToF) {
    const value = Number(celsiusToF[1].replace(',', '.'));
    return ok(`${value}°C = ${formatNumber((value * 9) / 5 + 32)}°F.`);
  }
  const fahrenheitToC = /(\d+(?:[.,]\d+)?)\s*(?:°?\s*f|fahrenheit)\s*(?:em|para)\s*(?:°?\s*c|celsius)/i.exec(ctx.prompt);
  if (fahrenheitToC) {
    const value = Number(fahrenheitToC[1].replace(',', '.'));
    return ok(`${value}°F = ${formatNumber(((value - 32) * 5) / 9)}°C.`);
  }
  const value = extractNumber(ctx.prompt);
  const units = [...normalized.matchAll(/\b([a-z]+)\b/g)].map((match) => match[1]);
  const known = units
    .map((unit) => UNIT_ALIASES[unit])
    .filter((unit): unit is { dimension: string; factor: number; symbol: string } => Boolean(unit));
  if (value === null || known.length < 2) {
    return ok('Exemplo de conversão: “converte 10 km em milhas” ou “converte 30 celsius em fahrenheit”.');
  }
  const [from, to] = known;
  if (from.dimension !== to.dimension) return ok('As unidades precisam ser da mesma grandeza (comprimento, massa ou volume).');
  const result = (value * from.factor) / to.factor;
  return ok(`${value} ${from.symbol} = ${formatNumber(result)} ${to.symbol}.`);
};

export const KNOWLEDGE_HANDLERS: Record<string, IntentHandler> = {
  web_search: webSearchIntent,
  get_answer: getAnswer,
  get_weather: getWeatherIntent,
  get_news: getNewsIntent,
  calculate: calculateIntent,
  convert_units: convertUnits,
};
