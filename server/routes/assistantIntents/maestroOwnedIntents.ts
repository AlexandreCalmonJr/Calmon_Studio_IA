import { detectIntent } from '../../../src/services/assistant/intents/intentDetector.ts';

/**
 * Intenções cujo Maestro já resolve melhor quando escolheu uma rota de ação
 * específica (clima, notícias, mídia, cálculo, casa, economia...).
 *
 * Fonte única: o executor de intenções (`assistantIntents/index.ts`) e o
 * orquestrador de chat (`streamOrchestrator.ts`) leem esta lista, para que a
 * sessão dedicada a um especialista só mantenha o Maestro no plano quando a
 * intenção realmente pertence a ele.
 */
export const MAESTRO_OWNED_INTENTS = new Set([
  'get_weather',
  'get_news',
  'play_media',
  'control_media',
  'identify_media',
  'calculate',
  'convert_units',
  'control_device',
  'check_device_status',
  'run_routine',
  'trigger_scene',
]);

/** `true` quando o prompt casa uma intenção que pertence ao Maestro. */
export function isMaestroOwnedIntent(prompt: string): boolean {
  const detected = detectIntent(prompt);
  return Boolean(detected && MAESTRO_OWNED_INTENTS.has(detected.name));
}
