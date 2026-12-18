/** Agentes do backend (lista resumida usada por Skills e Agentes & API). */
import { apiJson } from './api';

export interface AgentSummary {
  role: string;
  name?: string;
  proper_name?: string;
  status?: string;
  mission?: string;
  allowed_tools?: string[];
  is_read_only?: boolean;
  preferred_model?: string;
  mascot?: { color?: string };
}

export const fetchAgents = (): Promise<AgentSummary[]> => apiJson<AgentSummary[]>('/agents');
