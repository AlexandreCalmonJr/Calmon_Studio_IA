import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { notify } from '../../shared/common/Toast';
import {
  fetchHybridConfig,
  saveHybridConfig,
  testHybridConnection,
} from '../../services/api/models';
import type { ProviderCard } from './HybridGatewayConfig';
import { HybridGatewayConfig } from './HybridGatewayConfig';
import { Button } from '../../components/ui';

interface HybridConfigResponse {
  provider_name?: string;
  enabled?: boolean;
  base_url?: string;
  default_model?: string;
  max_budget_usd?: number;
  has_api_key?: boolean;
}

interface HybridTestResult {
  success: boolean;
  message?: string;
  error?: string;
}

const DEFAULT_PROVIDER: ProviderCard = {
  id: 'gemini',
  name: 'Gemini (servidor)',
  defaultModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  baseUrl: 'https://generativelanguage.googleapis.com',
};

export const HybridGatewayPanel: React.FC = () => {
  const [provider, setProvider] = useState(DEFAULT_PROVIDER.id);
  const [enabled, setEnabled] = useState(true);
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [defaultModel, setDefaultModel] = useState(DEFAULT_PROVIDER.defaultModel);
  const [baseUrl, setBaseUrl] = useState(DEFAULT_PROVIDER.baseUrl);
  const [maxBudget, setMaxBudget] = useState(25);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [testLoading, setTestLoading] = useState(false);
  const [testResult, setTestResult] = useState<HybridTestResult | null>(null);
  const [saveLoading, setSaveLoading] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const applyConfig = useCallback((config: HybridConfigResponse) => {
    setProvider(config.provider_name || DEFAULT_PROVIDER.id);
    setEnabled(config.enabled !== false);
    setDefaultModel(config.default_model || DEFAULT_PROVIDER.defaultModel);
    setBaseUrl(config.base_url || DEFAULT_PROVIDER.baseUrl);
    setMaxBudget(
      typeof config.max_budget_usd === 'number' && Number.isFinite(config.max_budget_usd)
        ? config.max_budget_usd
        : 25
    );
    setHasApiKey(config.has_api_key === true);
    setApiKey('');
    setShowKey(false);
  }, []);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const config = (await fetchHybridConfig()) as HybridConfigResponse;
      applyConfig(config);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Falha ao carregar o gateway híbrido.';
      setLoadError(message);
    } finally {
      setLoading(false);
    }
  }, [applyConfig]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleProviderSelect = (card: ProviderCard) => {
    setProvider(card.id);
    if (card.id !== provider) setHasApiKey(false);
    setDefaultModel(card.defaultModel);
    setBaseUrl(card.baseUrl);
    setApiKey('');
    setShowKey(false);
    setTestResult(null);
    setSaveMessage(null);
    setSaveError(null);
  };

  const requiresApiKey = provider !== 'gemini' && provider !== 'ollama';
  const credentialNote =
    provider === 'gemini'
      ? hasApiKey
        ? 'Credencial Gemini disponível no ambiente do servidor. Não é necessário colar uma chave nesta tela.'
        : 'GEMINI_API_KEY não está configurada no ambiente do servidor.'
      : provider === 'ollama'
        ? 'Ollama usa o runtime local configurado no servidor e não exige chave de API.'
        : hasApiKey
          ? 'Uma credencial já está guardada no KeyVault. Deixe o campo vazio para mantê-la.'
          : 'Nenhuma credencial foi guardada para este provedor.';

  const handleTestConnection = async () => {
    setTestLoading(true);
    setTestResult(null);
    setSaveError(null);
    try {
      const result = (await testHybridConnection({
        provider_name: provider,
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
        base_url: baseUrl,
        default_model: defaultModel,
      })) as HybridTestResult;
      setTestResult(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Falha ao testar a ligação.';
      setTestResult({ success: false, error: message });
    } finally {
      setTestLoading(false);
    }
  };

  const handleSaveConfig = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaveLoading(true);
    setSaveMessage(null);
    setSaveError(null);
    try {
      const result = (await saveHybridConfig({
        provider_name: provider,
        enabled,
        ...(requiresApiKey && apiKey.trim() ? { api_key: apiKey.trim() } : {}),
        base_url: baseUrl,
        default_model: defaultModel,
        max_budget_usd: Math.max(0, maxBudget),
      })) as HybridConfigResponse;
      setHasApiKey(result.has_api_key === true || (requiresApiKey && Boolean(apiKey.trim())));
      setApiKey('');
      setShowKey(false);
      setSaveMessage('Configuração do gateway híbrido guardada com sucesso.');
      setTestResult(null);
      notify('Gateway híbrido atualizado.', 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Falha ao guardar a configuração.';
      setSaveError(message);
      notify(message, 'error');
    } finally {
      setSaveLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="jarvis-settings-card" role="status" aria-label="A carregar gateway híbrido">
        <div className="jarvis-skeleton" style={{ height: 24, width: '42%' }} />
        <div className="jarvis-skeleton" style={{ height: 92, width: '100%' }} />
        <div className="jarvis-skeleton" style={{ height: 44, width: '100%' }} />
      </div>
    );
  }

  return (
    <section className="jarvis-page-shell" data-testid="hybrid-gateway-panel">
      {loadError && (
        <div role="alert" className="jarvis-error-banner">
          <AlertCircle size={15} />
          <span>{loadError}</span>
          <Button type="button"
            variant="ghost"
            size="sm" onClick={() => void loadConfig()}>
            <RefreshCw size={13} />
            Tentar novamente
          </Button>
        </div>
      )}
      <HybridGatewayConfig
        provider={provider}
        enabled={enabled}
        apiKey={apiKey}
        showKey={showKey}
        defaultModel={defaultModel}
        baseUrl={baseUrl}
        maxBudget={maxBudget}
        testLoading={testLoading}
        testResult={testResult}
        saveLoading={saveLoading}
        saveMessage={saveMessage}
        requiresApiKey={requiresApiKey}
        credentialNote={credentialNote}
        onProviderSelect={handleProviderSelect}
        onToggleEnabled={setEnabled}
        onApiKeyChange={setApiKey}
        onToggleShowKey={() => setShowKey((value) => !value)}
        onDefaultModelChange={setDefaultModel}
        onBaseUrlChange={setBaseUrl}
        onMaxBudgetChange={setMaxBudget}
        onTestConnection={() => void handleTestConnection()}
        onSaveConfig={handleSaveConfig}
      />
      {saveError && (
        <div role="alert" className="jarvis-error-banner">
          <AlertCircle size={15} />
          <span>{saveError}</span>
        </div>
      )}
    </section>
  );
};
