/** Contratos de modelos/hardware/recursos do backend usados pelo novo frontend. */
import { apiFetch, apiJson } from './api';

export interface LocalModel {
  name: string;
  size_gb?: number;
  quantization?: string;
  family?: string;
  status?: string;
}

export interface OnlineModel {
  name: string;
  provider: string;
  role?: string;
  /** Modalidades suportadas (`text`, `image`, `video`, `embedding`). */
  capabilities?: string[];
}

export interface HybridGateway {
  enabled?: boolean;
  provider?: string;
  model?: string;
  current_spend_usd?: number;
  max_budget_usd?: number;
}

export interface ModelsInventory {
  runtime?: string;
  status?: string;
  active_model?: string;
  hybrid_gateway?: HybridGateway;
  online_models?: OnlineModel[];
  local_models?: LocalModel[];
  ollama_reachable?: boolean;
}

export interface HardwareProfile {
  id: string;
  label?: string;
  cpu?: string;
  ram_gb?: number;
  gpu_name?: string;
  vram_gb?: number;
  ollama_url?: string;
  is_active?: boolean;
}

export interface ProviderConnectivity {
  ollama_connected?: boolean;
  gemini_connected?: boolean;
  huggingface_connected?: boolean;
  ollama_reachable?: boolean;
  ollama_latency_ms?: number;
  gemini_api_configured?: boolean;
}

export interface AgentRecommendation {
  agent_role: string;
  agent_name?: string;
  proper_name?: string;
  recommended_model: string;
  execution_mode?: 'LOCAL' | 'ONLINE';
  provider?: string;
  fit_label?: string;
  reason?: string;
  required_vram_gb?: number;
}

export interface HardwareAdvisor {
  profiles?: HardwareProfile[];
  active_profile_id?: string;
  providers?: ProviderConnectivity;
  recommendations?: AgentRecommendation[];
}

export interface SystemResources {
  cpu_percent?: number;
  ram_percent?: number;
  ram_used_mb?: number;
  ram_total_mb?: number;
  disk_percent?: number;
  disk_free_gb?: number;
  disk_total_gb?: number;
  inference_queue_active?: number;
  inference_queue_waiting?: number;
  is_throttled?: boolean;
  offline_mode_active?: boolean;
}

export const fetchModelsInventory = (): Promise<ModelsInventory> =>
  apiJson<ModelsInventory>('/models');

export const fetchHardwareAdvisor = (): Promise<HardwareAdvisor> =>
  apiJson<HardwareAdvisor>('/models/hardware');

export const fetchSystemResources = (): Promise<SystemResources> =>
  apiJson<SystemResources>('/system/resources');

/** Item do catálogo/busca do Hugging Face (campos variam; a UI lê com fallback). */
export interface HfModel {
  id?: string;
  modelId?: string;
  model_tag?: string;
  display_name?: string;
  name?: string;
  downloads?: number;
  likes?: number;
  pipeline_tag?: string;
  tags?: string[];
}

export const fetchCuratedModels = (): Promise<HfModel[]> =>
  apiJson<HfModel[]>('/models/huggingface/curated');

export const searchModels = (query: string, limit = 10): Promise<HfModel[]> =>
  apiJson<HfModel[]>(`/models/huggingface/search?q=${encodeURIComponent(query)}&limit=${limit}`);

export interface InstallEvent {
  status?: string;
  message?: string;
  progress?: number;
}

/** Instala um modelo e acompanha o stream SSE de progresso do backend. */
export async function installModel(
  modelTag: string,
  displayName: string,
  onEvent: (event: InstallEvent) => void
): Promise<void> {
  const res = await apiFetch('/models/huggingface/install', {
    method: 'POST',
    body: JSON.stringify({ model_tag: modelTag, display_name: displayName }),
  });
  const reader = res.body?.getReader();
  if (!reader) throw new Error('O servidor não iniciou o stream de progresso da instalação.');
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const data = frame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('\n');
        if (data) {
          let event: InstallEvent;
          try {
            event = JSON.parse(data) as InstallEvent;
          } catch {
            // frame não-JSON: ignora
            continue;
          }
          onEvent(event);
          if (event.status === 'error') {
            throw new Error(event.message || 'Ollama não concluiu a instalação do modelo.');
          }
        }
        index = buffer.indexOf('\n\n');
      }
    }
  } finally {
    reader.releaseLock();
  }
}

