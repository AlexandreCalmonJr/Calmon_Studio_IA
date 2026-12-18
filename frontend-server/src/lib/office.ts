/** Contratos do Escritório dos agentes e da Mesa Redonda. */
import { apiJson } from './api';

export interface OfficeLiveStatus {
  agent_role: string;
  agent_name?: string;
  zone?: string;
  activity?: string;
  mood?: string;
  updated_at?: string;
}

export interface RoundtableTurn {
  id: string;
  agent_role: string;
  agent_name?: string;
  agent_proper_name: string;
  department?: string;
  stance: string;
  key_point: string;
  recommendation: string;
  created_at?: string;
}

export interface RoundtableParticipant {
  role: string;
  name?: string;
  proper_name?: string;
  department?: string;
}

export interface RoundtableSession {
  id: string;
  topic: string;
  assistant_name: string;
  status?: 'running' | 'completed';
  participants: RoundtableParticipant[];
  turns: RoundtableTurn[];
  verdict: string;
  action_items: string[];
  model_used?: string;
  created_at?: string;
}

export interface OfficeState {
  statuses: OfficeLiveStatus[];
  active_roundtable: RoundtableSession | null;
  recent_roundtables: RoundtableSession[];
}

export const fetchOfficeState = (): Promise<OfficeState> =>
  apiJson<OfficeState>('/office/state');

export const startRoundtable = (input: {
  topic: string;
  participant_roles: string[];
  assistant_name?: string;
}): Promise<RoundtableSession> =>
  apiJson<RoundtableSession>('/office/roundtable', {
    method: 'POST',
    body: JSON.stringify(input),
  });
