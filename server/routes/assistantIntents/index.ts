import type { Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { LocalSqliteBrainStore } from '../../brain/sqliteBrainStore.ts';
import type { OfflineBrainEngine } from '../../brain/offlineBrainEngine.ts';
import {
  normalizeIntentText,
  type DetectedIntent,
} from '../../../frontend-antigo/services/assistant/intents/intentDetector.ts';
import { isLikelyQuestion } from './parsing.ts';
import { resolveAssistantIntent } from './intentResolution.ts';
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
import { MAESTRO_OWNED_INTENTS } from './maestroOwnedIntents.ts';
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

/**
 * `greeting` e `farewell` são determinísticos (plano F1): respondem mesmo em
 * air-gapped, sem depender de LLM. Conversa livre continua fora daqui.
 *
 * `small_talk`, `fallback` e `unknown` são conversacionais: no modo híbrido o
 * LLM é dono da resposta (o handler só existe para o modo local); em
 * air-gapped eles respondem localmente, para nenhum handler ficar inalcançável.
 */
const CONVERSATIONAL_INTENTS = new Set(['small_talk', 'unknown', 'fallback']);

/** Saudação/despedida só é interceptada quando o texto é basicamente isso. */
const GREETING_LEAD =
  /^(oi|ola|bom dia|boa tarde|boa noite|e ai|eae|hey|salve|opa|tchau|ate logo|ate mais|falou|adeus)\b[\s,.!?]*/;

function isSmallGreeting(prompt: string): boolean {
  const rest = normalizeIntentText(prompt).replace(GREETING_LEAD, '').trim();
  return rest.split(/\s+/).filter(Boolean).length <= 4;
}

/**
 * Modo 100% local: só executa intenções que não fazem chamadas externas.
 * Qualquer outra cai no bloqueio do pipeline Air-Gapped, que é explícito com
 * o usuário em vez de vazar dados silenciosamente.
 *
 * Esta lista é sobre REDE, não sobre risco: ações locais poderosas continuam
 * aqui e são protegidas por `SENSITIVE_LOCAL_INTENTS` (confirmação explícita).
 */
export const NETWORK_FREE_INTENTS = new Set([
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
  'greeting',
  'farewell',
  'small_talk',
  'fallback',
  'unknown',
  // `toggle_privacy_mode` é local, mas desligar o air-gapped por voz é
  // recusado dentro do próprio handler (mudança só pela UI de governança).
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

/**
 * Ações locais com impacto relevante: exigem confirmação explícita. Não têm
 * relação com rede — `execute_command` e `run_script` nunca ligam para fora.
 */
export const SENSITIVE_LOCAL_INTENTS = new Set([
  'execute_command',
  'run_script',
  'manage_memory',
  'confirm_action',
  'cancel',
  'undo',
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
  const privacyMode =
    input.privacyMode ?? input.offlineBrain.getGovernancePrefs(input.userId).privacyMode;
  const isAirGapped = privacyMode === 'air_gapped';

  let detected = resolveAssistantIntent(input.prompt);

  // Sem intenção no modo local: responde deterministicamente em vez de deixar
  // `fallback`/`unknown` mortos. No modo híbrido o LLM continua dono do turno.
  if (!detected) {
    if (!isAirGapped) return { handled: false };
    detected = {
      name: isLikelyQuestion(input.prompt) ? 'unknown' : 'fallback',
      confidence: 0.3,
      matchedBy: 'air-gapped-local-fallback',
    };
  }

  if (CONVERSATIONAL_INTENTS.has(detected.name)) {
    console.log(
      JSON.stringify({
        event: 'assistant.intent_conversational',
        intent: detected.name,
        privacyMode,
        owner: isAirGapped ? 'local-handler' : 'llm',
      })
    );
    if (!isAirGapped) return { handled: false };
  }

  // "oi, organiza minha agenda" não é saudação: segue para o LLM/Maestro.
  if (
    (detected.name === 'greeting' || detected.name === 'farewell') &&
    !isSmallGreeting(input.prompt)
  ) {
    return { handled: false };
  }
  if (
    input.routeActionKind &&
    input.routeActionKind !== 'chat' &&
    MAESTRO_OWNED_INTENTS.has(detected.name)
  ) {
    return { handled: false };
  }

  const handler = HANDLERS[detected.name];
  if (!handler) return { handled: false };
  if (isAirGapped && !NETWORK_FREE_INTENTS.has(detected.name)) {
    return { handled: false };
  }
  if (SENSITIVE_LOCAL_INTENTS.has(detected.name)) {
    console.log(
      JSON.stringify({
        event: 'assistant.intent_sensitive',
        intent: detected.name,
        privacyMode,
      })
    );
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
