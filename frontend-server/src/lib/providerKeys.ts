/** Cofre de chaves de provedores externos (`/models/vault`). */
import { apiJson } from './api';

export interface VaultKey {
  key_id: string;
  provider: string;
  provider_name?: string;
  masked_key?: string;
  base_url?: string;
  default_model?: string;
  detected_models?: string[];
  enabled_models?: string[];
  is_active?: boolean;
  is_default?: boolean;
  last_test_status?: string;
  last_test_message?: string;
  last_tested_at?: string;
}

export const PROVIDER_OPTIONS = [
  { id: 'openai', label: 'OpenAI' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'groq', label: 'Groq' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'nvidia', label: 'NVIDIA NIM' },
  { id: 'gemini', label: 'Google Gemini API' },
  { id: 'cloudflare', label: 'Cloudflare Workers AI' },
  { id: 'cohere', label: 'Cohere' },
  { id: 'sambanova', label: 'SambaNova Cloud' },
  { id: 'hetzner', label: 'Hetzner Inference API (experimental)' },
  { id: 'mistral', label: 'Mistral API' },
  { id: 'xai', label: 'xAI' },
  { id: 'brave', label: 'Brave Search' },
  { id: 'tavily', label: 'Tavily Search' },
  { id: 'exa', label: 'Exa Search' },
  { id: 'huggingface', label: 'Hugging Face' },
  { id: 'freeai', label: 'FreeAI' },
  { id: 'free_ai', label: 'Free.ai' },
  { id: 'custom', label: 'Personalizado (OpenAI-compatible)' },
] as const;

export const listVaultKeys = (): Promise<{ keys: VaultKey[] }> =>
  apiJson<{ keys: VaultKey[] }>('/models/vault');

export interface SaveVaultKeyInput {
  provider: string;
  apiKey: string;
  baseUrl?: string;
  defaultModel?: string;
  detectedModels?: string[];
  enabledModels?: string[];
  keyId?: string;
  label?: string;
}

export const saveVaultKey = (input: SaveVaultKeyInput): Promise<VaultKey> =>
  apiJson<VaultKey>('/models/vault', {
    method: 'POST',
    body: JSON.stringify({
      provider: input.provider,
      api_key: input.apiKey,
      ...(input.keyId?.trim() ? { key_id: input.keyId.trim() } : {}),
      ...(input.label?.trim() ? { label: input.label.trim() } : {}),
      ...(input.baseUrl?.trim() ? { base_url: input.baseUrl.trim() } : {}),
      ...(input.defaultModel?.trim() ? { default_model: input.defaultModel.trim() } : {}),
      ...(input.detectedModels?.length ? { detected_models: input.detectedModels } : {}),
      ...(input.enabledModels?.length ? { enabled_models: input.enabledModels } : {}),
    }),
  });

const keyPath = (keyId: string): string => `/models/vault/${encodeURIComponent(keyId)}`;

export const deleteVaultKey = (keyId: string): Promise<{ deleted: boolean }> =>
  apiJson<{ deleted: boolean }>(keyPath(keyId), { method: 'DELETE' });

export const setDefaultVaultKey = (keyId: string): Promise<{ status: string }> =>
  apiJson<{ status: string }>(`${keyPath(keyId)}/default`, { method: 'POST' });

export const testVaultKey = (keyId: string): Promise<Record<string, unknown>> =>
  apiJson<Record<string, unknown>>(`${keyPath(keyId)}/test`, { method: 'POST' });

export interface ModelCapabilityEvidence {
  key_id: string;
  provider: string;
  model: string;
  evidence?: {
    capabilities?: Record<string, 'supported' | 'unsupported' | 'unknown' | null>;
    probe?: { kind?: string; status_code?: number; latency_ms?: number };
    probes?: Record<string, { kind?: string; status_code?: number; latency_ms?: number } | null>;
    checked_at?: string;
    evidence_source?: string;
  };
  recorded_at?: string;
}

export const getVaultKeyCapabilities = (
  keyId: string
): Promise<{ schema_version: number; key_id: string; models: ModelCapabilityEvidence[] }> =>
  apiJson<{ schema_version: number; key_id: string; models: ModelCapabilityEvidence[] }>(
    `${keyPath(keyId)}/capabilities`
  );


export interface WebSearchProviderStatus {
  provider: string;
  name: string;
  active: boolean;
  is_default: boolean;
  keyless?: boolean;
}

export const listWebSearchProviders = (): Promise<{ providers: WebSearchProviderStatus[] }> =>
  apiJson<{ providers: WebSearchProviderStatus[] }>('/web-search/providers');

export const testWebSearchKey = (
  keyId: string
): Promise<{ ok: boolean; provider: string; latency_ms: number; results_count: number }> =>
  apiJson<{ ok: boolean; provider: string; latency_ms: number; results_count: number }>(
    `/web-search/test/${encodeURIComponent(keyId)}`,
    { method: 'POST' }
  );


export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  published_date?: string | null;
  source?: string | null;
}

export interface WebSearchResponse {
  provider: string;
  query: string;
  results: WebSearchResultItem[];
  notice?: string;
}

export const searchWeb = (input: {
  query: string;
  provider?: 'brave' | 'tavily' | 'exa';
  max_results?: number;
  topic?: 'general' | 'news';
  country?: string;
  language?: string;
}): Promise<WebSearchResponse> =>
  apiJson<WebSearchResponse>('/web-search/search', {
    method: 'POST',
    body: JSON.stringify(input),
  });
