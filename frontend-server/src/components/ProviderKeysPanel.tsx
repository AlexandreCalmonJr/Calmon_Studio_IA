import { useCallback, useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import {
  PROVIDER_OPTIONS,
  deleteVaultKey,
  listVaultKeys,
  saveVaultKey,
  setDefaultVaultKey,
  testVaultKey,
  getVaultKeyCapabilities,
  testWebSearchKey,
  type ModelCapabilityEvidence,
  type VaultKey,
} from '../lib/providerKeys';
import { ProviderModelSelector } from './ProviderModelSelector';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Page,
  SelectInput,
  Spinner,
  TextInput,
} from './ui';
type Feedback = { tone: 'success' | 'warning'; message: string } | null;
interface EnabledModelsPerKey {[key: string]: string[];}
/**
 * Página do cofre de chaves de provedores: listar mascaradas, adicionar,
 * testar, definir padrão e remover. A chave em texto nunca é exibida de volta.
 */
export function ProviderKeysPanel() {
  const [keys, setKeys] = useState<VaultKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [provider, setProvider] = useState<string>(PROVIDER_OPTIONS[0].id);
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [defaultModel, setDefaultModel] = useState('');
  const [keyId, setKeyId] = useState('');
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [capabilityKey, setCapabilityKey] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<Record<string, ModelCapabilityEvidence[]>>({});
  const [loadingCapabilities, setLoadingCapabilities] = useState<string | null>(null);
  const [enabledModelsPerKey, setEnabledModelsPerKey] = useState<EnabledModelsPerKey>({});
  const [detectedModelsPerKey, setDetectedModelsPerKey] = useState<Record<string, string[]>>({});
  const isSearchProvider = ['brave', 'tavily', 'exa'].includes(provider);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listVaultKeys();
      setKeys(data.keys);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar o cofre.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!apiKey.trim()) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      await saveVaultKey({
        provider,
        apiKey,
        baseUrl: isSearchProvider ? undefined : baseUrl,
        defaultModel: isSearchProvider ? undefined : defaultModel,
        detectedModels: detectedModelsPerKey[keyId] || [],
        enabledModels: enabledModelsPerKey[keyId] || [],
        keyId,
        label,
      });
      setApiKey('');
      setBaseUrl('');
      setDefaultModel('');
      setKeyId('');
      setLabel('');
      setFeedback({ tone: 'success', message: 'Chave salva no cofre com sucesso.' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar a chave.');
    } finally {
      setSaving(false);
    }
  };

  const runKeyTest = async (keyId: string) => {
    setBusyKey(keyId);
    setError(null);
    setFeedback(null);
    try {
      const configuredKey = keys.find((item) => item.key_id === keyId);
      if (configuredKey && ['brave', 'tavily', 'exa'].includes(configuredKey.provider)) {
        const searchResult = await testWebSearchKey(keyId);
        setFeedback({
          tone: 'success',
          message: `Busca validada em ${searchResult.latency_ms} ms; ${searchResult.results_count} resultado(s) recebido(s).`,
        });
        await load();
        return;
      }
      const result = await testVaultKey(keyId);
      const detected = Array.isArray(result.models_detected)
        ? result.models_detected.filter((item): item is string => typeof item === 'string')
        : [];
      setDetectedModelsPerKey((prev) => ({ ...prev, [keyId]: detected }))
      const detail = detected.length > 0
        ? ` Modelos encontrados: ${detected.slice(0, 8).join(', ')}${detected.length > 8 ? '…' : ''}.`
        : '';
      const capabilityProbe = result.capability_probe as
        | { model?: string; capabilities?: Record<string, unknown> }
        | null
        | undefined;
      const evaluatedCapabilities = Object.values(capabilityProbe?.capabilities || {})
        .filter((value) => value !== null).length;
      const probeDetail = capabilityProbe
        ? ` ${evaluatedCapabilities} capacidades avaliadas para ${capabilityProbe.model || 'o modelo padrão'}; confira o resultado abaixo.`
        : ' Nenhum modelo padrão configurado para executar os probes.';
      setFeedback({ tone: 'success', message: `Conexão validada.${probeDetail}${detail}` });
      const capabilityData = await getVaultKeyCapabilities(keyId);
      setCapabilities((current) => ({ ...current, [keyId]: capabilityData.models }));
      setCapabilityKey(keyId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao testar o provedor.');
    } finally {
      setBusyKey(null);
    }
  };

  const toggleCapabilities = async (keyId: string) => {
    if (capabilityKey === keyId) {
      setCapabilityKey(null);
      return;
    }
    setCapabilityKey(keyId);
    if (capabilities[keyId]) return;
    setLoadingCapabilities(keyId);
    try {
      const result = await getVaultKeyCapabilities(keyId);
      setCapabilities((current) => ({ ...current, [keyId]: result.models }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar capacidades do modelo.');
      setCapabilityKey(null);
    } finally {
      setLoadingCapabilities(null);
    }
  };

  const capabilityLabel = (value: string | null | undefined) => {
    if (value === 'supported') return 'Suportado';
    if (value === 'unsupported') return 'Não suportado';
    return 'Não testado';
  };

  const runKeyAction = async (keyId: string, action: () => Promise<unknown>, done: string) => {
    setBusyKey(keyId);
    setError(null);
    setFeedback(null);
    try {
      await action();
      setFeedback({ tone: 'success', message: done });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na operação do cofre.');
    } finally {
      setBusyKey(null);
      setConfirmRemove(null);
    }
  };

  return (
    <Page>
      <div className="mx-auto flex w-full max-w-[920px] flex-col gap-5 px-7 py-5">
        <div>
          <p className="m-0 mt-1 text-[12.5px] text-[#7A756C]">
            Cofre criptografado no backend. A chave é salva mascarada e nunca volta em texto.
          </p>
          <p className="m-0 mt-1 text-[11px] text-[#7A756C]">
            Pesquisa web: Brave, Tavily e Exa. Se nenhuma chave estiver configurada, os agentes podem usar o acesso gratuito keyless do Tavily, sujeito a limites.
          </p>
        </div>

        {error ? (
          <Alert tone="danger" title="Cofre de chaves">
            {error}
          </Alert>
        ) : null}
        {feedback ? <Alert tone={feedback.tone}>{feedback.message}</Alert> : null}

        <Card
          title="Chaves configuradas"
          description="Provedores LLM recebem probes sintéticos de texto, streaming, tools, JSON Schema e visão. Provedores de busca executam uma consulta real ao testar e podem consumir créditos."
          actions={<Badge tone="neutral">{keys.length}</Badge>}
        >
          {loading ? (
            <div className="flex items-center gap-2 text-[12px] text-[#6E6A63]">
              <Spinner /> Carregando chaves…
            </div>
          ) : keys.length === 0 ? (
            <EmptyState
              icon={<KeyRound size={22} aria-hidden="true" />}
              title="Nenhuma chave configurada"
              description="Adicione a primeira chave no formulário abaixo para habilitar provedores externos."
            />
          ) : (
            <div className="flex flex-col gap-2">
              {keys.map((key) => (
                <div
                  key={key.key_id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EAE6DF] bg-white px-3 py-2"
                >
                  <div className="min-w-0 text-[12px]">
                    <p className="m-0 flex flex-wrap items-center gap-1.5 font-medium text-[#1E1D1B]">
                      {key.provider_name || key.provider}
                      {key.is_default && !['brave', 'tavily', 'exa'].includes(key.provider) ? <Badge tone="accent">padrão</Badge> : null}
                      {key.last_test_status ? (
                        <Badge tone={key.last_test_status === 'ok' ? 'success' : 'warning'}>
                          {key.last_test_status}
                        </Badge>
                      ) : null}
                    </p>
                    <p className="m-0 mt-0.5 truncate font-mono text-[11px] text-[#7A756C]">
                      {key.masked_key || key.key_id}
                      {key.default_model ? ` · ${key.default_model}` : ''}
                      {key.base_url ? ` · ${key.base_url}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busyKey === key.key_id}
                      onClick={() =>
                        void runKeyTest(key.key_id)
                      }
                    >
                      {['brave', 'tavily', 'exa'].includes(key.provider)
                        ? 'Testar busca (1 consulta)'
                        : 'Testar conexão + capacidades'}
                    </Button>
                    {!key.is_default && !['brave', 'tavily', 'exa'].includes(key.provider) ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busyKey === key.key_id}
                        onClick={() =>
                          void runKeyAction(
                            key.key_id,
                            () => setDefaultVaultKey(key.key_id),
                            'Chave definida como padrão.'
                          )
                        }
                      >
                        Padrão
                      </Button>
                    ) : null}
                    <Button
                      variant={confirmRemove === key.key_id ? 'primary' : 'ghost'}
                      size="sm"
                      disabled={busyKey === key.key_id}
                      onClick={() => {
                        if (confirmRemove !== key.key_id) {
                          setConfirmRemove(key.key_id);
                          return;
                        }
                        void runKeyAction(
                          key.key_id,
                          () => deleteVaultKey(key.key_id),
                          'Chave removida do cofre.'
                        );
                      }}
                    >
                      {confirmRemove === key.key_id ? 'Confirmar?' : 'Remover'}
                    </Button>
                  </div>
                  {!['brave', 'tavily', 'exa'].includes(key.provider) ? (
                    <>
                      <div className="mt-2 flex w-full justify-end">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={loadingCapabilities === key.key_id}
                          onClick={() => void toggleCapabilities(key.key_id)}
                        >
                          {loadingCapabilities === key.key_id
                            ? 'Carregando…'
                            : capabilityKey === key.key_id
                              ? 'Ocultar capacidades'
                              : 'Ver capacidades'}
                        </Button>
                      </div>
                      {capabilityKey === key.key_id ? (
                    <div className="w-full rounded-lg border border-[#EAE6DF] bg-[#FAF9F6] px-3 py-2">
                      {(capabilities[key.key_id] || []).length === 0 ? (
                        <p className="m-0 text-[11px] text-[#7A756C]">
                          Ainda não há evidências registradas para os modelos desta conexão.
                        </p>
                      ) : (
                        (capabilities[key.key_id] || []).map((item) => (
                          <div key={item.model} className="border-b border-[#EAE6DF] py-2 last:border-0">
                            <p className="m-0 mb-1 text-[11px] font-medium text-[#1E1D1B]">{item.model}</p>
                            <div className="flex flex-wrap gap-1">
                              {Object.entries(item.evidence?.capabilities || {}).map(([name, value]) => (
                                <Badge
                                  key={name}
                                  tone={value === 'supported' ? 'success' : value === 'unsupported' ? 'warning' : 'neutral'}
                                >
                                  {name.replace(/_/g, ' ')}: {capabilityLabel(value)}
                                </Badge>
                              ))}
                            </div>
                            <p className="m-0 mt-1 text-[10px] text-[#7A756C]">
                              {item.evidence?.probe?.kind || 'Probe'} · HTTP {item.evidence?.probe?.status_code ?? '—'} · {item.evidence?.probe?.latency_ms ?? '—'} ms
                            </p>
                            {Object.entries(item.evidence?.probes || {}).map(([probeName, probe]) => probe ? (
                              <p key={probeName} className="m-0 mt-1 text-[10px] text-[#7A756C]">
                                {({
                                  streaming: 'Streaming SSE',
                                  tools: 'Function calling',
                                  structured_output: 'JSON Schema',
                                  vision: 'Visão',
                                  audio: 'Áudio',
                                } as Record<string, string>)[probeName] || probeName}
                                {' · '}HTTP {probe.status_code ?? '—'} · {probe.latency_ms ?? '—'} ms
                              </p>
                            ) : null)}
                          </div>
                        ))
                      )}
                    </div>
                      ) : null}
                    </>
                  ) : null}
                  {key.last_test_status === "ok" && !["brave", "tavily", "exa"].includes(key.provider) ? (
                    <ProviderModelSelector
                      provider={key.provider}
                      discoveredModels={detectedModelsPerKey[key.key_id] || []}
                      enabledModels={enabledModelsPerKey[key.key_id] || []}
                      defaultModel={key.default_model || ""}
                      onChangeEnabledModels={(next) => setEnabledModelsPerKey((prev) => ({ ...prev, [key.key_id]: next }))}
                      onSelectDefaultModel={(modelId) => {
                        setDefaultModel(modelId);
                        setEnabledModelsPerKey((prev) => {
                          const newEnabled = [...(prev[key.key_id] || [])];
                          if (!newEnabled.includes(modelId)) {
                            newEnabled.push(modelId);
                          }
                          return { ...prev, [key.key_id]: newEnabled };
                        });
                      }}
                    />
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card
          title="Adicionar ou atualizar chave"
          description="Use um identificador diferente para manter várias contas ou endpoints do mesmo provedor. A chave nunca é exibida novamente."
        >
          <form onSubmit={handleSave} className="flex flex-col gap-3">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Field label="Identificação da conexão (opcional)" htmlFor="vault-key-id" hint="Permite cadastrar mais de uma conta ou endpoint do mesmo tipo.">
                <TextInput id="vault-key-id" placeholder="nvidia-principal, mistral-lab..." value={keyId} onChange={(event) => setKeyId(event.target.value)} />
              </Field>
              <Field label="Nome exibido (opcional)" htmlFor="vault-label">
                <TextInput id="vault-label" placeholder="NVIDIA NIM - conta principal" value={label} onChange={(event) => setLabel(event.target.value)} />
              </Field>
              <Field label="Provedor" htmlFor="vault-provider">
                <SelectInput
                  id="vault-provider"
                  value={provider}
                  onChange={(event) => {
                    setProvider(event.target.value);
                    setApiKey('');
                    setBaseUrl('');
                    setDefaultModel('');
                  }}
                >
                  {PROVIDER_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </SelectInput>
              </Field>
              <Field label="Chave de API" htmlFor="vault-key">
                <TextInput
                  id="vault-key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={isSearchProvider ? 'Chave de API do provedor' : 'sk-...'}
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                />
              </Field>
              {isSearchProvider ? (
                <p className="m-0 text-[11px] text-[#77716A]">
                  O endpoint oficial é configurado automaticamente. A chave fica no cofre e é usada somente pelo serviço de pesquisa web.
                </p>
              ) : (
                <>
                  <Field
                    label="Base URL (opcional)"
                    htmlFor="vault-base-url"
                    hint="Para endpoints HTTPS compatíveis com OpenAI. Cloudflare exige a URL com seu Account ID; provedores locais são configurados no gerenciador de modelos local."
                  >
                    <TextInput
                      id="vault-base-url"
                      placeholder="https://integrate.api.nvidia.com/v1"
                      value={baseUrl}
                      onChange={(event) => setBaseUrl(event.target.value)}
                    />
                  </Field>
                  <Field label="Modelo padrão (opcional)" htmlFor="vault-model">
                    <TextInput
                      id="vault-model"
                      placeholder="nvidia/nemotron-3.5-lightning-30b-a3b"
                      value={defaultModel}
                      onChange={(event) => setDefaultModel(event.target.value)}
                    />
                  </Field>
                </>
              )}
            </div>
            <div className="flex justify-end">
              <Button type="submit" variant="primary" size="sm" disabled={saving || !apiKey.trim()}>
                {saving ? 'Salvando…' : 'Salvar chave'}
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </Page>
  );
}
