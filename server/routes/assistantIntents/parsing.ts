import { normalizeIntentText } from '../../../frontend-antigo/services/assistant/intents/intentDetector.ts';

export { normalizeIntentText };

export const MONTHS_PT: Record<string, number> = {
  janeiro: 0,
  fevereiro: 1,
  marco: 2,
  abril: 3,
  maio: 4,
  junho: 5,
  julho: 6,
  agosto: 7,
  setembro: 8,
  outubro: 9,
  novembro: 10,
  dezembro: 11,
};

const WEEKDAYS_PT: Record<string, number> = {
  domingo: 0,
  segunda: 1,
  terca: 2,
  quarta: 3,
  quinta: 4,
  sexta: 5,
  sabado: 6,
};

const STOP_TRIGGER_PREFIXES = [
  /^(calmon,?\s*)/i,
  /^(por favor,?\s*)/i,
  /^(me\s+)?(lembra(-me)?|lembre(-me)?)\s+(de\s+)?/i,
  /^(cria|crie|criar|adiciona|adicione|adicionar|marca|marque|marcar|agenda|agende|agendar)\s+(um\s+|uma\s+)?(lembrete|tarefa|evento|nota|alarme)\s+(de\s+|para\s+|sobre\s+)?/i,
  /^(anota|anote|anotar|registra|registre|registrar|guarda|guarde|guardar|salva|salve|salvar)\s+(que\s+|isso\s*:?\s*|uma?\s+)?/i,
  /^(toma|tome|tomar|bebe|beba|beber)\s+(nota\s+)?(de\s+|que\s+)?/i,
];

/** Remove o verbo de comando e devolve o conteúdo útil. */
export function cleanTaskText(text: string): string {
  let result = String(text || '').trim().replace(/[.!?]+$/g, '');
  for (const prefix of STOP_TRIGGER_PREFIXES) {
    result = result.replace(prefix, '');
  }
  return result.replace(/\s+/g, ' ').trim();
}

/**
 * Extrai o primeiro número do texto, entendendo `1.234,56`, `1,234.56`,
 * `18,50`, `18.50` e `2,5`.
 */
export function extractNumber(text: string): number | null {
  const match = /(-?\d+(?:[.,]\d+)*)/.exec(String(text || ''));
  if (!match) return null;
  return parseLocalizedNumber(match[1]);
}

export function parseLocalizedNumber(raw: string): number | null {
  let value = String(raw || '').trim();
  if (!value) return null;
  const hasComma = value.includes(',');
  const hasDot = value.includes('.');
  if (hasComma && hasDot) {
    const lastComma = value.lastIndexOf(',');
    const lastDot = value.lastIndexOf('.');
    const decimalSeparator = lastComma > lastDot ? ',' : '.';
    const thousandsSeparator = decimalSeparator === ',' ? '.' : ',';
    value = value.split(thousandsSeparator).join('');
    value = value.replace(decimalSeparator, '.');
  } else if (hasComma) {
    const decimals = value.length - value.lastIndexOf(',') - 1;
    value = decimals <= 2 ? value.replace(',', '.') : value.replace(/,/g, '');
  } else if (hasDot) {
    const decimals = value.length - value.lastIndexOf('.') - 1;
    value = decimals <= 2 ? value : value.replace(/\./g, '');
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function extractMoney(text: string): { amount: number | null; currency: string } {
  const source = String(text || '');
  let currency = 'BRL';
  if (/\b(euros?|eur)\b|€/i.test(source)) currency = 'EUR';
  else if (/\b(d[oó]lares?|usd)\b|\$/i.test(source)) currency = 'USD';
  else if (/\b(libras?|gbp)\b|£/i.test(source)) currency = 'GBP';
  return { amount: extractNumber(source), currency };
}

export function formatMoney(amount: number, currency = 'BRL'): string {
  const symbol = currency === 'EUR' ? '€' : currency === 'USD' ? 'US$' : currency === 'GBP' ? '£' : 'R$';
  return `${symbol} ${amount.toFixed(2).replace('.', ',')}`;
}

/** `25`, `25 min`, `1h30`, `duas horas e meia`. */
export function extractDurationMinutes(text: string): number | null {
  const source = normalizeIntentText(text);
  const hours = /(\d+)\s*(?:h\b|hora|horas)/.exec(source);
  const minutes = /(\d+)\s*(?:m\b|min|minuto|minutos)/.exec(source);
  const halfHour = /\bmeia hora\b/.test(source);
  if (!hours && !minutes && !halfHour) {
    const bare = /(\d+)\s*(?:minutos?|min)\b/.exec(source);
    if (bare) return Number(bare[1]);
    return null;
  }
  const total = (hours ? Number(hours[1]) * 60 : 0) + (minutes ? Number(minutes[1]) : 0) + (halfHour ? 30 : 0);
  return total > 0 ? total : null;
}

export function extractTimeOfDay(text: string): { hours: number; minutes: number } | null {
  const source = normalizeIntentText(text);
  const match = /(?:as|a partir das|por volta das|pelas|ate as)?\s*(\d{1,2})(?:\s*[:h]\s*(\d{2}))?\s*(?:h|horas?|hrs?)?\b/.exec(
    source
  );
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = match[2] ? Number(match[2]) : 0;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  if (/(?:da noite|a noite|tarde|vespera)/.test(source) && hours < 12) hours += 12;
  if (/\bmanha\b/.test(source) && hours === 12) hours = 0;
  return { hours, minutes };
}

export function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

export function toLocalIso(date: Date, hours = 9, minutes = 0): string {
  const value = new Date(date.getFullYear(), date.getMonth(), date.getDate(), hours, minutes, 0, 0);
  return value.toISOString();
}

/**
 * Resolve data/hora em linguagem natural.
 * - sem referência: hoje na hora indicada (ou amanhã, se a hora já passou);
 * - `amanhã`, `depois de amanhã`, dias da semana, `dia 12`, `12/12`.
 */
export function resolveDateTime(
  text: string,
  options: { defaultHour?: number; defaultMinute?: number; forReminder?: boolean } = {}
): string | null {
  const source = normalizeIntentText(text);
  const time = extractTimeOfDay(source);
  const base = startOfToday();
  let target: Date | null = null;
  let explicitDate = false;

  if (/\bdepois de amanha\b/.test(source)) {
    target = new Date(base.getTime() + 2 * 86_400_000);
    explicitDate = true;
  } else if (/\bamanha\b/.test(source)) {
    target = new Date(base.getTime() + 86_400_000);
    explicitDate = true;
  } else if (/\bhoje\b/.test(source)) {
    target = new Date(base);
    explicitDate = true;
  } else if (/\bontem\b/.test(source)) {
    target = new Date(base.getTime() - 86_400_000);
    explicitDate = true;
  }

  if (!target) {
    for (const [name, weekday] of Object.entries(WEEKDAYS_PT)) {
      if (new RegExp(`\\b${name}\\b`).test(source)) {
        const current = base.getDay();
        let delta = (weekday - current + 7) % 7;
        if (delta === 0) delta = 7;
        target = new Date(base.getTime() + delta * 86_400_000);
        explicitDate = true;
        break;
      }
    }
  }

  if (!target) {
    const dayMonth = /\b(\d{1,2})\s*(?:de\s*)?([a-z]+)\b/.exec(source);
    if (dayMonth && MONTHS_PT[dayMonth[2]] !== undefined) {
      const day = Number(dayMonth[1]);
      const month = MONTHS_PT[dayMonth[2]];
      let year = base.getFullYear();
      if (month < base.getMonth()) year += 1;
      target = new Date(year, month, Math.min(28, Math.max(1, day)));
      explicitDate = true;
    } else {
      const numericDate = /\b(\d{1,2})[/](\d{1,2})(?:[/](\d{2,4}))?\b/.exec(source);
      if (numericDate) {
        const day = Number(numericDate[1]);
        const month = Number(numericDate[2]) - 1;
        let year = numericDate[3] ? Number(numericDate[3]) : base.getFullYear();
        if (year < 100) year += 2000;
        target = new Date(year, month, Math.min(28, Math.max(1, day)));
        explicitDate = true;
      }
    }
  }

  if (!target) {
    if (!time && !options.forReminder) return null;
    target = new Date(base);
  }

  const hours = time ? time.hours : options.defaultHour ?? 9;
  const minutes = time ? time.minutes : options.defaultMinute ?? 0;
  const resolved = new Date(target.getFullYear(), target.getMonth(), target.getDate(), hours, minutes, 0, 0);

  if (!explicitDate && options.forReminder && resolved.getTime() <= Date.now()) {
    resolved.setDate(resolved.getDate() + 1);
  }
  return resolved.toISOString();
}

export function extractRecurrence(text: string): string | null {
  const source = normalizeIntentText(text);
  if (/\b(todo dia|todos os dias|diariamente|diario)\b/.test(source)) return 'daily';
  if (/\b(toda semana|semanalmente|todas as semanas)\b/.test(source)) return 'weekly';
  if (/\b(todo mes|mensalmente|todos os meses)\b/.test(source)) return 'monthly';
  const everyHours = /\b(de\s+)?(\d+)\s*(?:em|a cada)\s*(\d+)\s*horas?\b/.exec(source);
  if (everyHours) return `every_${everyHours[2]}_hours`;
  const every = /\b(a cada|de)\s+(\d+)\s*(horas?|dias?|semanas?)\b/.exec(source);
  if (every) return `every_${every[2]}_${every[3].replace(/s$/, '')}`;
  return null;
}

/** Extrai um e-mail do texto. */
export function extractEmail(text: string): string | null {
  const match = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.exec(String(text || ''));
  return match ? match[0] : null;
}

/** Extrai telefone (com DDI opcional). */
export function extractPhone(text: string): string | null {
  const match = /(\+?\d[\d\s().-]{8,}\d)/.exec(String(text || ''));
  if (!match) return null;
  const digits = match[1].replace(/[^\d+]/g, '');
  return digits.length >= 8 ? digits : null;
}

/** `para o João`, `para a Maria`, `para +55...`, `para joao@x.com`. */
export function extractRecipient(text: string): string | null {
  const source = String(text || '');
  const email = extractEmail(source);
  if (email) return email;
  const phone = extractPhone(source);
  if (phone) return phone;
  const match = /\b(?:para|ao|à|a|com)\s+(?:o\s+|a\s+|os\s+|as\s+)?([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ' -]{1,40}?)(?=\s+(?:dizendo|que|com|no|na|pelo|pela|via|por|$)|[,.!?:]|$)/i.exec(
    source
  );
  const candidate = match ? match[1].trim() : '';
  if (!candidate || /^(dizer|avisar|informar|contar|comunicar|mandar|enviar)$/i.test(candidate)) {
    return null;
  }
  return candidate;
}

/** Texto após `dizendo`, `que`, `:`. */
export function extractMessageBody(text: string): string | null {
  const source = String(text || '');
  const match = /(?:dizendo|que|:)\s*["']?(.+?)["']?$/i.exec(source);
  return match ? match[1].trim() : null;
}

/** Extrai o alvo de uma busca/comando após palavras-chave. */
export function extractAfter(text: string, keywords: string[]): string {
  const source = String(text || '');
  for (const keyword of keywords) {
    const regex = new RegExp(`${keyword}\\s+(.+)$`, 'i');
    const match = regex.exec(source);
    if (match) return match[1].trim().replace(/[.!?]+$/g, '');
  }
  return source.trim().replace(/[.!?]+$/g, '');
}

export function extractQuoted(text: string): string | null {
  const quoted = /["“”']([^"“”']{2,})["“”']/.exec(String(text || ''));
  return quoted ? quoted[1].trim() : null;
}

export function capitalize(value: string): string {
  const trimmed = String(value || '').trim();
  if (!trimmed) return trimmed;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function humanizeDate(iso: string | null | undefined): string {
  if (!iso) return 'sem data';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

export function todayDateKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;
}

export function isLikelyQuestion(text: string): boolean {
  const source = normalizeIntentText(text);
  return /^(o que|quem|qual|quais|quando|onde|como|por que|porque|quanto|quantos|quantas|tem|ha)\b/.test(
    source
  ) || source.includes('?');
}

export function extractAsset(text: string): string | null {
  const source = String(text || '').toUpperCase();
  const aliases: Array<[RegExp, string]> = [
    [/\bBITCOIN|\bBTC\b/, 'BTC'],
    [/\bETHEREUM|\bETH\b/, 'ETH'],
    [/\bD[OÓ]LAR|\bUSD\b/, 'USD'],
    [/\bEURO|\bEUR\b/, 'EUR'],
    [/\bIBOVESPA|\bIBOV\b/, 'IBOV'],
    [/\bOURO|\bXAU\b/, 'XAU'],
    [/\bPETROBRAS|\bPETR4\b/, 'PETR4'],
    [/\bVALE3\b/, 'VALE3'],
    [/\bNASDAQ\b/, 'NASDAQ'],
    [/\bS&P\s*500|\bSP500\b/, 'SP500'],
  ];
  for (const [regex, asset] of aliases) if (regex.test(source)) return asset;
  const ticker = /\b([A-Z]{3,5}\d{1,2})\b/.exec(source);
  return ticker ? ticker[1] : null;
}
