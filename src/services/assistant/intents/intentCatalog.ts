import additional from './additionalAssistantIntents.json';
import assistant from './assistantIntents.json';
import specialized from './specializedAssistantIntents.json';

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

function normalize(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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

export function findIntent(text: string): AssistantIntent | null {
  const normalizedText = normalize(text);
  if (!normalizedText) return null;

  let best: { intent: AssistantIntent; score: number } | null = null;
  for (const intent of ALL_INTENTS) {
    const tokens = new Set(
      normalize(`${intent.name} ${intent.description} ${intent.examples.join(' ')}`)
        .split(' ')
        .filter((token) => token.length > 3)
    );
    let score = 0;
    for (const token of tokens) {
      if (normalizedText.includes(token)) score += 1;
    }
    if (!best || score > best.score) {
      best = { intent, score };
    }
  }

  if (!best || best.score < 4) return null;
  return best.intent;
}

export function listCapabilitiesText(): string {
  const total = ALL_INTENTS.length;
  return `Tenho ${total} capacidades em ${INTENT_CATEGORIES.length} categorias. Posso detalhar uma categoria se pedir.`;
}
