import additional from './additionalAssistantIntents.json';
import assistant from './assistantIntents.json';
import specialized from './specializedAssistantIntents.json';
import { detectIntent, type DetectedIntent } from './intentDetector';

export interface AssistantIntentSlot {
  [key: string]: unknown;
}

export interface AssistantIntent {
  name: string;
  description: string;
  slots: string[];
  examples: string[];
  category: string;
}

export interface AssistantIntentCategory {
  category: string;
  intents: AssistantIntent[];
}

const rawCategories = [
  ...additional.additional_assistant_intents,
  ...assistant.assistant_intents,
  ...specialized.specialized_assistant_intents,
];

export const INTENT_CATEGORIES: AssistantIntentCategory[] = rawCategories.map((category) => ({
  category: category.category,
  intents: category.intents.map((intent) => ({
    name: intent.name,
    description: intent.description,
    slots: intent.slots || [],
    examples: intent.examples || [],
    category: category.category,
  })),
}));

export const ALL_INTENTS: AssistantIntent[] = INTENT_CATEGORIES.flatMap((category) => category.intents);

const INTENTS_BY_NAME = new Map(ALL_INTENTS.map((intent) => [intent.name, intent]));

/**
 * Detecta a intenção usando regras explícitas (ver `intentDetector.ts`).
 *
 * A implementação antiga comparava tokens e exigia score >= 4, o que fazia
 * `tocar lofi`, `ouvir notícias` e dezenas de exemplos legítimos retornarem
 * `null`. O detector atual cobre as 90 intenções com confiança explícita.
 */
export function findIntent(text: string): AssistantIntent | null {
  const detected = detectIntent(text);
  if (!detected) return null;
  return INTENTS_BY_NAME.get(detected.name) || null;
}

export function findIntentWithConfidence(text: string): {
  intent: AssistantIntent;
  detection: DetectedIntent;
} | null {
  const detection = detectIntent(text);
  if (!detection) return null;
  const intent = INTENTS_BY_NAME.get(detection.name);
  if (!intent) return null;
  return { intent, detection };
}

export function listCapabilitiesText(): string {
  const total = ALL_INTENTS.length;
  return `Tenho ${total} capacidades em ${INTENT_CATEGORIES.length} categorias. Posso detalhar uma categoria se pedir.`;
}
