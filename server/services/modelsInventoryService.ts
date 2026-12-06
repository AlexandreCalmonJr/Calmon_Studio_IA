import type { Request } from 'express';
import {
  buildSessionProviderKeysPayload,
  getActiveHardwareProfile,
  getOwnerUserId,
  serverState,
} from '../state/serverState.ts';
import { fetchOllamaLocalModels, isGeminiApiConfigured } from '../providers/hybridAiEngine.ts';
import { resolveModelCapabilities, isDeprecatedModelName, type ModelCapability } from '../providers/modelCapabilities.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';

/**
 * Monta o inventário consolidado de modelos locais (Ollama) e online
 * para o endpoint GET /models.
 */
export async function buildModelsInventoryPayload(req: Request, store: LocalSqliteBrainStore) {
  const ownerUserId = getOwnerUserId(req);
  const activeHw = getActiveHardwareProfile();
  const ollamaProbe = serverState.providerConnectivity.ollama_connected
    ? await fetchOllamaLocalModels(activeHw.ollama_url)
    : { reachable: false, latencyMs: 0, models: [] };

  const realLocalModels = ollamaProbe.reachable ? ollamaProbe.models : [];
  const providerState = buildSessionProviderKeysPayload(req, store, ownerUserId);

  const onlineModels: Array<{
    name: string;
    provider: string;
    role: string;
    capabilities: ModelCapability[];
  }> = [];
  if (serverState.providerConnectivity.gemini_connected && isGeminiApiConfigured()) {
    onlineModels.push(
      {
        name: 'gemini-4-hydrogen',
        provider: 'Gemini Online · Web',
        role: 'Híbrido + Pesquisa Web',
        capabilities: resolveModelCapabilities('gemini-4-hydrogen'),
      },
      {
        name: 'gemini-3.1-flash-lite',
        provider: 'Gemini Online · Rápido',
        role: 'Respostas Instantâneas',
        capabilities: resolveModelCapabilities('gemini-3.1-flash-lite'),
      }
    );
  }
  for (const p of providerState.providers) {
    if (!p.configured) continue;
    const selectedModels =
      Array.isArray(p.enabled_models) && p.enabled_models.length > 0
        ? p.enabled_models
        : p.default_model
          ? [p.default_model]
          : [];
    const seen = new Set<string>();
    const cleanSelected = selectedModels
      .map((modelName) => String(modelName || '').trim())
      .filter(Boolean);
    // F2.4 — esconde modelos aposentados, mas nunca deixa o provedor sem
    // nenhuma opção (se todos forem antigos, ainda os expõe para troca).
    const visibleModels = cleanSelected.filter((modelName) => !isDeprecatedModelName(modelName));
    const modelsToExpose = visibleModels.length > 0 ? visibleModels : cleanSelected;
    for (const clean of modelsToExpose) {
      if (seen.has(clean)) continue;
      seen.add(clean);
      onlineModels.push({
        name: clean,
        provider: `${p.name}${p.is_default && clean === p.default_model ? ' · Padrão' : ''}`,
        role: p.source === 'env' ? 'Variável de Ambiente' : 'Cofre Protegido da Sessão',
        capabilities: resolveModelCapabilities(clean),
      });
    }
  }

  const defaultExternal = providerState.providers.find((p) => p.configured && p.is_default);
  const defaultExternalModel = defaultExternal ? String(defaultExternal.default_model || '').trim() : '';
  const firstVisibleExternalModel = defaultExternal
    ? (Array.isArray(defaultExternal.enabled_models) ? defaultExternal.enabled_models : [])
        .map((m) => String(m || '').trim())
        .find((m) => m && !isDeprecatedModelName(m))
    : undefined;
  const resolvedActiveModel = defaultExternal
    ? isDeprecatedModelName(defaultExternalModel) && firstVisibleExternalModel
      ? firstVisibleExternalModel
      : defaultExternalModel || firstVisibleExternalModel || 'auto'
    : isGeminiApiConfigured()
      ? 'gemini-4-hydrogen'
      : realLocalModels[0]?.name || serverState.hybridConfig.default_model;

  return {
    runtime: serverState.providerConnectivity.ollama_connected && ollamaProbe.reachable ? 'hybrid' : 'online',
    status: 'online',
    active_model: resolvedActiveModel,
    hybrid_gateway: {
      enabled: serverState.providerConnectivity.gemini_connected || Boolean(defaultExternal),
      provider: defaultExternal ? defaultExternal.name : 'Gemini Online',
      model: resolvedActiveModel,
      current_spend_usd: serverState.hybridConfig.current_spend_usd,
      max_budget_usd: serverState.hybridConfig.max_budget_usd,
    },
    online_models: onlineModels,
    local_models: realLocalModels.map((m: any) => ({
      name: m.name,
      size_gb: Number(((m.size || 0) / 1e9).toFixed(1)),
      quantization: 'Local',
      family: m.family || 'ollama',
      status: 'online',
    })),
    models: realLocalModels,
    ollama_reachable: ollamaProbe.reachable,
  };
}
