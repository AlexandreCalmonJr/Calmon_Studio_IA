/**
 * Contratos da Loja Unificada (`/packs`) no novo frontend.
 *
 * Espelha o payload real do `packsRouter` (catálogo + estado por usuário):
 *  - `GET  /packs`                    → catálogo com `installed` por pacote;
 *  - `POST /packs/:id/install`         → instala e provisiona agentes/skills;
 *  - `DELETE /packs/:id`              → desinstala e remove o que o pacote criou.
 */
import { apiJson } from './api';

export type StorePackCategory =
  | 'engineering'
  | 'development'
  | 'security'
  | 'productivity'
  | 'infrastructure';

export interface StorePackAgent {
  role: string;
  name?: string;
  proper_name?: string;
  handle?: string;
  category?: string;
  mission?: string;
  preferred_model?: string;
  autonomy_level?: 'read_only' | 'ask_approval' | 'autonomous';
  installed_skills?: string[];
  allowed_tools?: string[];
}

export interface StorePackStudyTrack {
  id: string;
  title?: string;
  level?: 'essencial' | 'intermediario' | 'avancado';
  summary?: string;
  document_name?: string;
}

/** Pacote modular como o backend devolve em `/packs` (definição + estado). */
export interface StorePack {
  id: string;
  name: string;
  tagline?: string;
  description?: string;
  category?: StorePackCategory | string;
  category_label?: string;
  version?: string;
  tabs?: string[];
  tab_labels?: Record<string, string>;
  agents?: StorePackAgent[];
  skills?: string[];
  mcp_presets?: string[];
  workflows?: string[];
  study_tracks?: StorePackStudyTrack[];
  recommended?: boolean;
  is_custom?: boolean;
  created_by?: string;
  installed: boolean;
  installed_version?: string | null;
  installed_at?: string | null;
}

export interface StorePackSummary {
  totalPacks?: number;
  installedCount?: number;
  unlockedModulesCount?: number;
  bundledAgentsCount?: number;
  studyTracksCount?: number;
}

export interface StorePacksPayload {
  packs: StorePack[];
  custom_packs?: StorePack[];
  installed_pack_ids?: string[];
  unlocked_tabs?: string[];
  summary?: StorePackSummary;
  pack_id?: string;
  installed?: boolean;
  provisioned_agents?: string[];
}

/** Catálogo completo com o estado de instalação do usuário atual. */
export const fetchStorePacks = (): Promise<StorePacksPayload> =>
  apiJson<StorePacksPayload>('/packs');

/** Instala um pacote e devolve o catálogo já atualizado pelo backend. */
export const installStorePack = (packId: string): Promise<StorePacksPayload> =>
  apiJson<StorePacksPayload>(`/packs/${encodeURIComponent(packId)}/install`, {
    method: 'POST',
  });

/** Remove um pacote instalado (módulos, agentes e skills provisionados). */
export const uninstallStorePack = (packId: string): Promise<StorePacksPayload> =>
  apiJson<StorePacksPayload>(`/packs/${encodeURIComponent(packId)}`, {
    method: 'DELETE',
  });
