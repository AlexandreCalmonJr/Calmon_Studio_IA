import type { Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { LocalSqliteBrainStore } from '../../brain/sqliteBrainStore.ts';
import type { OfflineBrainEngine } from '../../brain/offlineBrainEngine.ts';
import { detectIntent, type DetectedIntent } from '../../../src/services/assistant/intents/intentDetector.ts';
import { generateAssistantReply } from '../../maestro/assistantLlm.ts';
import { FINANCE_HANDLERS } from './finance.ts';
import { HEALTH_HANDLERS } from './health.ts';
import { PRODUCTIVITY_HANDLERS } from './productivity.ts';
import { STUDY_HANDLERS } from './study.ts';
import { MARKET_HANDLERS } from './market.ts';
import { PLACES_HANDLERS } from './places.ts';
import { COMMUNICATION_HANDLERS } from './communication.ts';
import { META_HANDLERS } from './meta.ts';
import { SYSTEM_HANDLERS } from './system.ts';
import { KNOWLEDGE_HANDLERS } from './knowledge.ts';
import { CONNECTORS_HANDLERS } from './connectors.ts';
import { ensureAssistantIntentSchema } from './schema.ts';
import type { IntentContext, IntentHandler, IntentResult } from './types.ts';

/**
 * Executor das 90 intenções pessoais catalogadas no frontend.
 *
 * O catálogo JSON descreve o que o assistente deve saber fazer; este módulo é
 * quem realmente faz. Todas as intenções têm um handler dedicado que persiste
 * dados locais, consulta um conector real ou devolve uma instrução honesta de
 * configuração — nunca apenas "intenção detectada".
 */
const HANDLERS: Record<string, IntentHandler> = {
  ...FINANCE_HANDLERS,
  ...HEALTH_HANDLERS,
  ...PRODUCTIVITY_HANDLERS,
  ...STUDY_HANDLERS,
  ...MARKET_HANDLERS,
  ...PLACES_HANDLERS,
  ...COMMUNICATION_HANDLERS,
  ...META_HANDLERS,
  ...SYSTEM_HANDLERS,
  ...KNOWLEDGE_HANDLERS,
  ...CONNECTORS_HANDLERS,
};

export const ASSISTANT_INTENT_HANDLERS: Record<string, IntentHandler> = HANDLERS;

const NON_INTERCEPTED_INTENTS = new Set(['greeting', 'farewell', 'small_talk', 'unknown', 'fallback']);

/**
 * Intenções cujo Maestro já resolve melhor quando escolheu uma rota de ação
 * específica (clima, notícias, mídia, cálculo, casa, economia...). Nesses casos
 * o bloco do Maestro roda primeiro e este executor não sequestra o turno.
 */
const MAESTRO_OWNED_INTENTS = new Set([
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

/**
 * Modo 100% local: só executa intenções que não fazem chamadas externas.
 * Qualquer outra cai no bloqueio do pipeline Air-Gapped, que é explícito com
 * o usuário em vez de vazar dados silenciosamente.
 */
const AIR_GAPPED_SAFE_INTENTS = new Set([
  // Finanças
  'log_expense',
  'log_income',
  'check_budget',
  'track_bill',
  // Produtividade
  'create_reminder',
  'set_alarm',
  'manage_calendar',
  'manage_tasks',
  'todo_list',
  'take_note',
  'search_notes',
  'manage_memory',
  'manage_project_task',
  // Saúde (persistência local)
  'log_health_metric',
  'track_habit',
  'manage_medication',
  'log_symptom_or_vital',
  'query_health_history',
  'manage_health_appointment',
  'log_mood_and_energy',
  'start_wellbeing_exercise',
  'suggest_wind_down_routine',
  // Estudos
  'start_focus_session',
  'plan_study_schedule',
  'log_study_session',
  'review_spaced_repetition',
  // Mercado (alertas/portfólio locais)
  'set_price_alert',
  'track_portfolio',
  'calculate_position_size',
  // Sistema local
  'system_monitoring',
  'search_files',
  'execute_command',
  'run_script',
  'control_media',
  // Meta
  'toggle_privacy_mode',
  'confirm_action',
  'cancel',
  'stop',
  'undo',
  'help',
  'list_capabilities',
  // Conectores locais
  'studio_status',
  // Cálculo
  'calculate',
  'convert_units',
]);

export interface AssistantIntentInput {
  db: DatabaseSync;
  req: Request;
  userId: string;
  store: LocalSqliteBrainStore;
  offlineBrain: OfflineBrainEngine;
  prompt: string;
  /** Rota escolhida pelo Maestro; `chat` libera o executor para qualquer intenção. */
  routeActionKind?: string;
  privacyMode?: string;
}

export interface AssistantIntentExecution {
  handled: boolean;
  detected?: DetectedIntent;
  result?: IntentResult;
}

export async function tryExecuteAssistantIntent(
  input: AssistantIntentInput
): Promise<AssistantIntentExecution> {
  const detected = detectIntent(input.prompt);
  if (!detected) return { handled: false };
  if (NON_INTERCEPTED_INTENTS.has(detected.name)) return { handled: false };
  if (
    input.routeActionKind &&
    input.routeActionKind !== 'chat' &&
    MAESTRO_OWNED_INTENTS.has(detected.name)
  ) {
    return { handled: false };
  }

  const handler = HANDLERS[detected.name];
  if (!handler) return { handled: false };
  const privacyMode =
    input.privacyMode ?? input.offlineBrain.getGovernancePrefs(input.userId).privacyMode;
  if (privacyMode === 'air_gapped' && !AIR_GAPPED_SAFE_INTENTS.has(detected.name)) {
    return { handled: false };
  }

  let ctx: IntentContext;
  try {
    ensureAssistantIntentSchema(input.db);
    ctx = {
      db: input.db,
      req: input.req,
      userId: input.userId,
      store: input.store,
      offlineBrain: input.offlineBrain,
      prompt: input.prompt,
      detected,
      llm: async (instruction: string) => {
        try {
          const reply = await generateAssistantReply({
            req: input.req,
            store: input.store,
            userId: input.userId,
            prompt: instruction,
            privacyMode,
          });
          return reply?.text || null;
        } catch {
          return null;
        }
      },
    };
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: 'assistant.intent_setup_error',
        intent: detected.name,
        reason: (error instanceof Error ? error.message : 'erro desconhecido').slice(0, 180),
      })
    );
    return { handled: false };
  }

  try {
    const result = await handler(ctx);
    if (!result?.handled) return { handled: false };
    return { handled: true, detected, result };
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: 'assistant.intent_error',
        intent: detected.name,
        reason: (error instanceof Error ? error.message : 'erro desconhecido')
          .replace(/\s+/g, ' ')
          .slice(0, 180),
      })
    );
    return { handled: false };
  }
}

export type { IntentContext, IntentHandler, IntentResult };
