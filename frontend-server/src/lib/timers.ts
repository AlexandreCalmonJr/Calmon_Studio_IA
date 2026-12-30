import { apiJson } from './api';

export interface AssistantTimer {
  id: string;
  title: string;
  body: string;
  status: string;
  scheduled_for: string;
  created_at: string;
  delivered_at?: string | null;
}

export const listAssistantTimers = (): Promise<{ timers: AssistantTimer[] }> =>
  apiJson<{ timers: AssistantTimer[] }>('/assistant/timers');

export const createAssistantTimer = (seconds: number): Promise<{ timer: AssistantTimer }> =>
  apiJson<{ timer: AssistantTimer }>('/assistant/timers', {
    method: 'POST',
    body: JSON.stringify({ seconds }),
  });

export const cancelAssistantTimer = (id: string): Promise<{ cancelled: boolean }> =>
  apiJson<{ cancelled: boolean }>(`/assistant/timers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

export interface TimerPromptDispatch {
  handled: boolean;
  reply?: string;
  timer?: AssistantTimer;
}

export const dispatchAssistantTimerPrompt = (prompt: string): Promise<TimerPromptDispatch> =>
  apiJson<TimerPromptDispatch>('/assistant/timers/dispatch', {
    method: 'POST',
    body: JSON.stringify({ prompt }),
  });
