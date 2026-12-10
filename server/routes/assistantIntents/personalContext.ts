/**
 * Contexto pessoal injetado no system prompt do assistente.
 *
 * O resumo de sessão (`memorySummarizer`) cobre a conversa. Aqui entram os
 * fatos duráveis que o usuário pediu para guardar (`assistant_intent_memory`) e
 * as pendências reais do dia — lembretes, tarefas e avisos não lidos. Assim o
 * modelo responde “o que tenho hoje?” sem precisar de uma intenção específica.
 */
import type { DatabaseSync } from 'node:sqlite';
import { ensureAssistantIntentSchema } from './schema.ts';

function formatDue(raw: unknown): string {
  const date = new Date(String(raw || ''));
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function buildPersonalContext(
  db: DatabaseSync,
  userId: string,
  options: { maxMemory?: number; maxNotifications?: number; maxReminders?: number; maxTasks?: number } = {}
): string {
  if (!userId) return '';
  try {
    ensureAssistantIntentSchema(db);
  } catch {
    return '';
  }

  const sections: string[] = [];

  try {
    const memory = db
      .prepare(
        `SELECT key, value FROM assistant_intent_memory
         WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?`
      )
      .all(userId, Math.max(1, Math.min(30, options.maxMemory ?? 12))) as Array<{
      key: string;
      value: string;
    }>;
    if (memory.length > 0) {
      sections.push(
        `Fatos que o usuário pediu para lembrar:\n${memory
          .map((row) => `- ${row.key}: ${row.value}`)
          .join('\n')}`
      );
    }
  } catch {
    // Memória é contexto opcional; nunca bloqueia a resposta.
  }

  try {
    const notifications = db
      .prepare(
        `SELECT title, body FROM assistant_intent_notifications
         WHERE user_id = ? AND status = 'unread'
         ORDER BY created_at DESC LIMIT ?`
      )
      .all(userId, Math.max(1, Math.min(20, options.maxNotifications ?? 5))) as Array<{
      title: string;
      body: string;
    }>;
    if (notifications.length > 0) {
      sections.push(
        `Avisos não lidos:\n${notifications.map((row) => `- ${row.title}: ${row.body}`).join('\n')}`
      );
    }
  } catch {
    // ignore
  }

  try {
    const reminders = db
      .prepare(
        `SELECT task, due_at FROM assistant_intent_reminders
         WHERE user_id = ? AND status = 'pending' AND due_at IS NOT NULL
         ORDER BY due_at ASC LIMIT ?`
      )
      .all(userId, Math.max(1, Math.min(20, options.maxReminders ?? 5))) as Array<{
      task: string;
      due_at: string;
    }>;
    if (reminders.length > 0) {
      sections.push(
        `Lembretes pendentes:\n${reminders
          .map((row) => `- ${row.task} (${formatDue(row.due_at)})`)
          .join('\n')}`
      );
    }
  } catch {
    // ignore
  }

  try {
    const tasks = db
      .prepare(
        `SELECT title, list_name FROM assistant_intent_tasks
         WHERE user_id = ? AND status != 'done'
         ORDER BY created_at DESC LIMIT ?`
      )
      .all(userId, Math.max(1, Math.min(20, options.maxTasks ?? 5))) as Array<{
      title: string;
      list_name: string;
    }>;
    if (tasks.length > 0) {
      sections.push(
        `Tarefas em aberto:\n${tasks.map((row) => `- ${row.title} (${row.list_name})`).join('\n')}`
      );
    }
  } catch {
    // ignore
  }

  if (sections.length === 0) return '';
  return `Contexto pessoal do usuário (use quando for relevante e não repita literalmente):\n${sections.join(
    '\n\n'
  )}`.slice(0, 2_200);
}
