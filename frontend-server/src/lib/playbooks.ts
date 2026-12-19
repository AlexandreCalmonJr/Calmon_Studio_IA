/** Playbooks do Maestro (`GET /assistant/playbooks`): metodologia por especialista. */
import { apiJson } from './api';

export interface AgentPlaybookSpec {
  id: string;
  namePt: string;
  domain: string;
  methodologyPt: string;
  tools: string[];
  validationCriteriaPt: string;
  autoWebFallback: boolean;
}

export const fetchAgentPlaybooks = (): Promise<AgentPlaybookSpec[]> =>
  apiJson<{ playbooks?: AgentPlaybookSpec[] }>('/assistant/playbooks').then(
    (data) => data.playbooks ?? []
  );
