/** Contratos do catálogo de habilidades (skills) dos agentes. */
import { apiJson } from './api';

export interface SkillInfo {
  id: string;
  name: string;
  version?: string;
  origin?: string;
  license?: string;
  description: string;
  domain: string;
  allowed_tools?: string[];
  required_permissions?: string[];
  assigned_agents?: string[];
  content_hash?: string;
  is_approved: boolean;
  is_revoked?: boolean;
  instructions?: string;
  created_at?: string;
  updated_at?: string;
}

export interface PonytailState {
  level: string;
  active?: boolean;
  description?: string;
}

export const fetchSkills = (): Promise<SkillInfo[]> => apiJson<SkillInfo[]>('/skills');

export const toggleSkill = (skillId: string): Promise<SkillInfo> =>
  apiJson<SkillInfo>(`/skills/${encodeURIComponent(skillId)}/toggle`, { method: 'POST' });

export const assignSkillAgents = (skillId: string, agentRoles: string[]): Promise<SkillInfo> =>
  apiJson<SkillInfo>(`/skills/${encodeURIComponent(skillId)}/assign-agents`, {
    method: 'POST',
    body: JSON.stringify({ agent_roles: agentRoles }),
  });

export const fetchPonytail = (): Promise<PonytailState> =>
  apiJson<PonytailState>('/skills/ponytail');

export const savePonytailLevel = (level: string): Promise<PonytailState> =>
  apiJson<PonytailState>('/skills/ponytail', {
    method: 'POST',
    body: JSON.stringify({ level }),
  });

export interface CreateSkillInput {
  name: string;
  description: string;
  domain: string;
  instructions: string;
  assigned_agents?: string[];
}

export const createSkill = (input: CreateSkillInput): Promise<SkillInfo> =>
  apiJson<SkillInfo>('/skills/create', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const importEccSkill = (content: string): Promise<{ skill: SkillInfo }> =>
  apiJson<{ skill: SkillInfo }>('/skills/import-ecc', {
    method: 'POST',
    body: JSON.stringify({ content }),
  });

export const deleteSkill = (
  skillId: string
): Promise<{ deleted?: boolean; status?: string }> =>
  apiJson<{ deleted?: boolean; status?: string }>(
    `/skills/${encodeURIComponent(skillId)}`,
    { method: 'DELETE' }
  );
