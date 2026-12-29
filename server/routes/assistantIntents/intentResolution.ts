import {
  detectIntent,
  normalizeIntentText,
  type DetectedIntent,
} from '../../../frontend-antigo/services/assistant/intents/intentDetector.ts';

/**
 * Resolução determinística de prioridade entre intenções sobrepostas.
 *
 * O detector vive no frontend compartilhado e é uma lista ordenada: a primeira
 * regra que casa vence. Isso faz "temperatura da CPU" virar clima e "lista de
 * tarefas" virar o gerenciador genérico. Aqui aplicamos desempate explícito,
 * por contexto do pedido, sem tocar no detector:
 *
 *  1. Pergunta sobre hardware/sistema nunca é clima.
 *  2. Temperatura/estado de um dispositivo da casa é `check_device_status`.
 *  3. Pedido sobre uma lista nomeada é `todo_list`; ciclo de vida de tarefa
 *     (concluir, prioridade, status) é `manage_tasks`.
 *  4. Verbo de resumo sobre mensagens/e-mails é `summarize_messages`.
 *
 * A ordem das checagens é a prioridade: hardware > dispositivo > lista >
 * resumo > resultado bruto do detector.
 */

const HARDWARE_TERMS =
  /\b(cpu|processador|gpu|placa de video|ram|memoria ram|memoria do sistema|disco|ssd|hd|hardware|ventoinha|nucleos?|uso de (cpu|memoria|disco)|temperatura do (pc|computador|notebook|maquina|servidor))\b/;

const DEVICE_TERMS =
  /\b(dispositivo|luz|lampada|ar.condicionado|ar condicionado|tomada|cortina|sensor|camera|ventilador|televisao|tv)\b/;

const DEVICE_READING_TERMS = /\b(temperatura|status|estado|bateria|sensor|umidade)\b/;

const EXPLICIT_WEATHER_TERMS =
  /\b(clima|previsao do tempo|vai chover|vai fazer sol|como esta o tempo|tempo em|temperatura ambiente)\b/;

const LIST_NOUNS =
  /\b(lista de compras|lista de tarefas|lista de pendencias|minha lista|na lista|da lista|a lista)\b/;

const TASK_LIFECYCLE_TERMS =
  /\b(concluir?|concluida|feita|finalizar?|prioridade|status|marcar como)\b/;

const SUMMARY_VERBS = /\b(resum\w*|sintetiz\w*)\b/;

const MESSAGE_NOUNS = /\b(mensagens|emails|e-mails|caixa de entrada|conversas|inbox)\b/;

function withName(
  detected: DetectedIntent,
  name: string,
  reason: string,
  confidence = 0.9
): DetectedIntent {
  return { ...detected, name, confidence, matchedBy: `priority:${reason}` };
}

export function resolveAssistantIntent(prompt: string): DetectedIntent | null {
  const detected = detectIntent(prompt);
  const normalized = normalizeIntentText(prompt);
  if (!normalized) return detected;

  // 1. Hardware/sistema tem precedência sobre clima. "Temperatura da CPU",
  //    "memória RAM" e "saúde do servidor" são telemetria local, não previsão.
  if (HARDWARE_TERMS.test(normalized)) {
    if (!detected || detected.name === 'get_weather' || detected.name === 'check_device_status') {
      return withName(
        detected ?? { name: 'system_monitoring', confidence: 0.82, matchedBy: 'priority' },
        'system_monitoring',
        'hardware-over-weather'
      );
    }
  }

  // 2. Leitura de temperatura/estado de dispositivo da casa (ar-condicionado,
  //    sensor, câmera) é status do dispositivo — desde que não seja clima
  //    explícito ("temperatura ambiente", "previsão do tempo").
  if (
    DEVICE_TERMS.test(normalized) &&
    DEVICE_READING_TERMS.test(normalized) &&
    !EXPLICIT_WEATHER_TERMS.test(normalized) &&
    (!detected || detected.name === 'get_weather')
  ) {
    return withName(
      detected ?? { name: 'check_device_status', confidence: 0.82, matchedBy: 'priority' },
      'check_device_status',
      'device-over-weather'
    );
  }

  // 3. Listas nomeadas: `todo_list` é dono de itens de lista; `manage_tasks`
  //    fica com o ciclo de vida da tarefa (concluir/priorizar/status).
  if (LIST_NOUNS.test(normalized) && !TASK_LIFECYCLE_TERMS.test(normalized)) {
    if (!detected || detected.name === 'manage_tasks' || detected.name === 'todo_list') {
      return withName(
        detected ?? { name: 'todo_list', confidence: 0.84, matchedBy: 'priority' },
        'todo_list',
        'named-list'
      );
    }
  }
  if (
    TASK_LIFECYCLE_TERMS.test(normalized) &&
    /\btarefas?\b/.test(normalized) &&
    (!detected || detected.name === 'todo_list' || detected.name === 'manage_tasks')
  ) {
    return withName(
      detected ?? { name: 'manage_tasks', confidence: 0.84, matchedBy: 'priority' },
      'manage_tasks',
      'task-lifecycle'
    );
  }

  // 4. "resume minhas mensagens não lidas" é resumo, não listagem.
  if (SUMMARY_VERBS.test(normalized) && MESSAGE_NOUNS.test(normalized)) {
    if (!detected || detected.name === 'read_notifications' || detected.name === 'summarize_messages') {
      return withName(
        detected ?? { name: 'summarize_messages', confidence: 0.86, matchedBy: 'priority' },
        'summarize_messages',
        'summary-verb'
      );
    }
  }

  return detected;
}
