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

function notifyTimersChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('calmon:timers-updated'));
}

export const createAssistantTimer = async (seconds: number): Promise<{ timer: AssistantTimer }> => {
  const result = await apiJson<{ timer: AssistantTimer }>('/assistant/timers', {
    method: 'POST',
    body: JSON.stringify({ seconds }),
  });
  notifyTimersChanged();
  return result;
};

export const cancelAssistantTimer = async (id: string): Promise<{ cancelled: boolean }> => {
  const result = await apiJson<{ cancelled: boolean }>(`/assistant/timers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  notifyTimersChanged();
  return result;
};

export interface TimerPromptDispatch {
  handled: boolean;
  reply?: string;
  timer?: AssistantTimer;
}

export const dispatchAssistantTimerPrompt = async (prompt: string): Promise<TimerPromptDispatch> => {
  const result = await apiJson<TimerPromptDispatch>('/assistant/timers/dispatch', {
    method: 'POST',
    body: JSON.stringify({ prompt }),
  });
  if (result.handled) notifyTimersChanged();
  return result;
};
