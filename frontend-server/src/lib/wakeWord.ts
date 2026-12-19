export interface WakeWordDetectionResult {
  detected: boolean;
  triggerPhrase: string | null;
  command: string;
}

export interface OfflineCommandItem {
  id: string;
  text: string;
  target: 'voice' | 'companion';
  createdAt: string;
}

export interface DailyBriefingInput {
  assistantName: string;
  userName: string;
  hour: number;
  pendingApprovals: number;
  openIncidents: number;
  activeWorkflows: number;
}

function stripDiacritics(input: string): string {
  return (input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Detecta palavra de ativaÃ§Ã£o dinÃ¢mica ("Ei Calmon IA", "Ei calmon", "Hey Maria", "Oi JoÃ£o", etc.)
 * e extrai o comando falado logo apÃ³s a saudaÃ§Ã£o.
 * Suporta pontuaÃ§Ã£o natural (ex: "Ei, calmon!"), variaÃ§Ãµes fonÃ©ticas do Web Speech API em PT-BR
 * e comandos emitidos com ou sem pausa.
 */
export function detectWakeWord(transcript: string, assistantName: string): WakeWordDetectionResult {
  const raw = (transcript || '').trim();
  if (!raw) {
    return { detected: false, triggerPhrase: null, command: '' };
  }

  const displayAssistant = (assistantName || 'Calmon IA').trim() || 'Calmon IA';
  const cleanAssistant = stripDiacritics(displayAssistant);
  const compactAssistant = cleanAssistant.replace(/[^a-z0-9]/g, '');
  const iscalmon = compactAssistant === 'calmon';
  const isCalmon = compactAssistant === 'calmonia' || compactAssistant === 'calmon';

  // VariaÃ§Ãµes e transcriÃ§Ãµes fonÃ©ticas comuns do Web Speech API em PT-BR
  const namePattern = iscalmon
    ? '(?:calmon|jarves|jarbas|iarvis|iarves|jervis|jarvys|gervis|gerbis|jarbis|jarviz|dcalmon|jarve|joao|j\\.?a\\.?r\\.?v\\.?i\\.?s\\.?)'
    : isCalmon
      ? '(?:calmon\\s+ia|calmon|calmom|calman|kalmon|carol\\s+ia|calmon\\s+ai)'
      : cleanAssistant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const norm = stripDiacritics(raw);

  // Aceita prefixos naturais em portuguÃªs e inglÃªs com pontuaÃ§Ãµes naturais
  const prefixPattern =
    '(?:ei|hey|oi|oie|ola|ok|fala(?:\\s+(?:ai|tu))?|diga(?:\\s+(?:ai|la))?|chama(?:\\s+[oa])?|e\\s*ai|eae|eai|bom\\s+dia|boa\\s+tarde|boa\\s+noite|beleza|blz|opa|alo|salve|o|ai|ae|ow|e|acorda|ajuda)';
  const wakeRegex = new RegExp(`(?:^|[\\s,!?:;.-]+)${prefixPattern}[\\s,!?:;.-]+${namePattern}\\b[\\s,!?:;.-]*`, 'i');
  const match = norm.match(wakeRegex);

  if (match && typeof match.index === 'number') {
    const endIndex = match.index + match[0].length;
    const command = raw.slice(endIndex).replace(/^[\s,!?:;.-]+/, '').trim();
    return {
      detected: true,
      triggerPhrase: `Ei ${displayAssistant}`,
      command,
    };
  }

  // TambÃ©m detecta menÃ§Ã£o direta isolada ou apÃ³s fronteira de frase ("calmon, me ajude", "Calmon, ...")
  const directRegex = new RegExp(`(?:^|[!?:;.-]+|,[\\s]*)${namePattern}\\b[\\s,!?:;.-]*`, 'i');
  const directMatch = norm.match(directRegex);
  if (directMatch && typeof directMatch.index === 'number') {
    const endIndex = directMatch.index + directMatch[0].length;
    const command = raw.slice(endIndex).replace(/^[\s,!?:;.-]+/, '').trim();
    return {
      detected: true,
      triggerPhrase: displayAssistant,
      command,
    };
  }

  return {
    detected: false,
    triggerPhrase: null,
    command: raw,
  };
}
