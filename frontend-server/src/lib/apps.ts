/**
 * Contrato do Estúdio de Aplicativos (`/apps`) do backend:
 *
 * - `GET /apps` — presets e projetos gerados nesta sessão do servidor;
 * - `POST /apps/scaffold` — monta blueprint + arquivos + ZIP do app;
 * - `GET /apps/:id/download` — pacote ZIP;
 * - `DELETE /apps/:id` — remove o projeto da sessão.
 *
 * Os tipos espelham `src/services/studios/appBuilderEngine.ts` sem importar
 * código do frontend legado.
 */
import { apiFetch, apiJson } from './api';

export type AppTargetPlatform = 'android' | 'windows' | 'both';
export type AppPresetId = 'vendas_loja' | 'habitos_diarios' | 'agenda_servicos' | 'lista_compras';
export type AppFieldType = 'text' | 'number' | 'currency' | 'select';

export interface AppFieldSpec {
  key: string;
  label: string;
  type: AppFieldType;
  placeholder?: string;
  options?: string[];
  required?: boolean;
}

export interface AppBlueprint {
  id: string;
  name: string;
  slug: string;
  packageId: string;
  tagline: string;
  description: string;
  platform: AppTargetPlatform;
  accentColor: string;
  entityName: string;
  entityPlural: string;
  primaryMetricLabel: string;
  metricMode: 'sum_currency' | 'count_done' | 'count_all';
  valueFieldKey?: string;
  statusOptions: string[];
  fields: AppFieldSpec[];
  sampleItems: Array<Record<string, string | number | boolean>>;
  source: 'modelo_pronto' | 'gemini_ai';
  modelUsed: string;
  createdAt: string;
}

export interface GeneratedProjectFile {
  path: string;
  language: 'html' | 'json' | 'javascript' | 'markdown';
  content: string;
}

export interface AppProject {
  blueprint: AppBlueprint;
  files: GeneratedProjectFile[];
  preview_html: string;
  download_zip_url: string;
  zip_size_bytes: number;
}

export interface AppPresetInfo {
  id: AppPresetId;
  name: string;
  description: string;
  defaultPlatform: AppTargetPlatform;
  accentColor: string;
  highlights: string[];
}

export interface AppsResponse {
  presets: AppPresetInfo[];
  items: AppProject[];
}

export interface ScaffoldAppInput {
  prompt?: string;
  presetId?: AppPresetId;
  name?: string;
  platform?: AppTargetPlatform;
  accentColor?: string;
  useAi?: boolean;
}

export const fetchApps = (): Promise<AppsResponse> => apiJson<AppsResponse>('/apps');

export const scaffoldApp = (input: ScaffoldAppInput): Promise<AppProject> =>
  apiJson<AppProject>('/apps/scaffold', {
    method: 'POST',
    body: JSON.stringify(input),
  });

export const deleteApp = (id: string): Promise<{ deleted: boolean; id: string }> =>
  apiJson<{ deleted: boolean; id: string }>(`/apps/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

/** Baixa o ZIP do projeto pela sessão autenticada. */
export async function downloadAppZip(id: string): Promise<Blob> {
  const res = await apiFetch(`/apps/${encodeURIComponent(id)}/download`);
  return res.blob();
}

export const PLATFORM_LABEL: Record<AppTargetPlatform, string> = {
  android: 'Android',
  windows: 'Windows',
  both: 'Android + Windows',
};
