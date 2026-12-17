import React, { useState } from 'react';
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, Cpu, Palette, RefreshCw, ShieldCheck, Sparkles, Zap } from 'lucide-react';
import { API_BASE } from '../../services/api/client';
import {
  applyAgentModelRecommendations,
  registerVaultKey,
  saveSessionProviderKey,
  testSessionProviderKey,
  type ExternalProviderSlug,
} from '../../services/api/models';
import { ProviderModelSelector } from '../../features/settings/ProviderModelSelector';
import { AgentModelRecommendationsPanel } from '../../features/settings/AgentModelRecommendationsPanel';
import { Button } from '../../components/ui';
import { getUserProfile, saveUserProfile, type UserProfileData } from '../../services/security/userProfile';
import styles from './SetupWizardModal.module.css';

interface SetupWizardModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCompleted?: () => void;
}

type CloudProvider = 'gemini' | 'openai' | 'groq' | 'deepseek' | 'anthropic' | 'openrouter' | 'xai' | 'custom' | 'nvidia';

const CLOUD_PRESETS: Record<CloudProvider, { model: string; baseUrl: string }> = {
  gemini: { model: 'gemini-2.5-flash', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  openai: { model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1' },
  groq: { model: 'llama-3.3-70b-versatile', baseUrl: 'https://api.groq.com/openai/v1' },
  deepseek: { model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/v1' },
  anthropic: { model: 'claude-3-5-haiku-20241022', baseUrl: 'https://api.anthropic.com/v1' },
  openrouter: { model: 'openai/gpt-4o-mini', baseUrl: 'https://openrouter.ai/api/v1' },
  xai: { model: 'grok-2-latest', baseUrl: 'https://api.x.ai/v1' },
  nvidia: { model: 'nvidia/nemotron-3.5-lightning-30b-a3b', baseUrl: 'https://integrate.api.nvidia.com/v1' },
  custom: { model: '', baseUrl: '' },
};

const STEPS = [
  { id: 1, title: 'Boas-vindas' },
  { id: 2, title: 'Perfil' },
  { id: 3, title: 'Modo' },
  { id: 4, title: 'Provedor' },
  { id: 5, title: 'Tema' },
  { id: 6, title: 'Segurança' },
];

const AVATAR_OPTIONS = ['🙂', '🤖', '🧠', '🚀', '🎯', '💡', '🛠️', '📊', '🌟', '🔥'];

export const SetupWizardModal: React.FC<SetupWizardModalProps> = ({ isOpen, onClose, onCompleted }) => {
  const [step, setStep] = useState(1);
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  // Profile
  const [profile, setProfile] = useState<UserProfileData>(() => getUserProfile());

  // Mode
  const [mode, setMode] = useState<'cloud' | 'local'>('local');

  // Cloud provider
  const [cloudProvider, setCloudProvider] = useState<CloudProvider>('nvidia');
  const [cloudApiKey, setCloudApiKey] = useState('');
  const [cloudModel, setCloudModel] = useState(CLOUD_PRESETS.nvidia.model);
  const [cloudBaseUrl, setCloudBaseUrl] = useState(CLOUD_PRESETS.nvidia.baseUrl);

  // Environment
  const [saving, setSaving] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [environmentStatus, setEnvironmentStatus] = useState<any>(null);
  const [checkingEnvironment, setCheckingEnvironment] = useState(false);
  const [probingModels, setProbingModels] = useState(false);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [enabledModels, setEnabledModels] = useState<string[]>([]);
  const [probeMessage, setProbeMessage] = useState<string | null>(null);
  const [agentAssignments, setAgentAssignments] = useState<Array<{ role: string; model: string }>>([]);

  // Theme
  const [themeChoice, setThemeChoice] = useState<'dark' | 'light' | 'system'>('dark');

  // Security
  const [securityMethod, setSecurityMethod] = useState<'none' | 'password' | 'biometric' | 'face'>('none');
  const [securityPassword, setSecurityPassword] = useState('');
  const [securityFallbackPassword, setSecurityFallbackPassword] = useState('');

  React.useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setCheckingEnvironment(true);
    fetch(`${API_BASE}/system/onboarding`, { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Não foi possível consultar o estado do servidor.');
        return response.json();
      })
      .then((status) => { if (!cancelled) setEnvironmentStatus(status); })
      .catch((error) => { if (!cancelled) setFinishError(error.message || 'Falha ao verificar o ambiente.'); })
      .finally(() => { if (!cancelled) setCheckingEnvironment(false); });
    return () => { cancelled = true; };
  }, [isOpen]);

  const handleProviderChange = (provider: CloudProvider) => {
    setCloudProvider(provider);
    setCloudModel(CLOUD_PRESETS[provider].model);
    setCloudBaseUrl(CLOUD_PRESETS[provider].baseUrl);
    setDiscoveredModels([]);
    setEnabledModels([]);
    setProbeMessage(null);
  };

  const handleProbeModels = async () => {
    const apiKey = cloudApiKey.trim();
    if (!apiKey) {
      setFinishError('Cole sua chave de API antes de descobrir os modelos.');
      return;
    }
    if (cloudProvider === 'gemini') {
      setProbeMessage('Chave Gemini pronta para salvar.');
      return;
    }
    setProbingModels(true);
    setFinishError(null);
    setProbeMessage(null);
    try {
      const res = await testSessionProviderKey(cloudProvider as ExternalProviderSlug, {
        api_key: apiKey,
        base_url: cloudBaseUrl.trim() || undefined,
      });
      if (!res.ok) {
        setFinishError(res.message || 'Falha ao validar a chave de API.');
        return;
      }
      const list = res.models_detected || [];
      setDiscoveredModels(list);
      if (list.length > 0) {
        const initialDefault = cloudModel.trim() && list.includes(cloudModel.trim()) ? cloudModel.trim() : list[0];
        setCloudModel(initialDefault);
        setEnabledModels([initialDefault]);
      }
      setProbeMessage(res.message);
    } catch (e: any) {
      setFinishError(e?.message || 'Erro ao consultar modelos da chave.');
    } finally {
      setProbingModels(false);
    }
  };

  const handleFinish = async () => {
    setSaving(true);
    setFinishError(null);
    try {
      // Save profile
      saveUserProfile({ ...profile, experienceMode: profile.experienceMode || 'engineering' });

      // Apply theme
      try {
        localStorage.setItem('calmon_theme_mode', themeChoice);
      } catch {}

      if (mode === 'cloud') {
        const apiKey = cloudApiKey.trim();
        if (apiKey) {
          if (cloudProvider === 'gemini') {
            await registerVaultKey({
              key_id: 'account_primary',
              label: `${cloudProvider.toUpperCase()} — chave da minha conta`,
              provider: cloudProvider,
              api_key: apiKey,
              base_url: cloudBaseUrl.trim() || undefined,
              default_model: cloudModel.trim() || undefined,
              is_active: true,
              is_default: true,
              scope: 'account',
            });
          } else {
            await saveSessionProviderKey(cloudProvider as ExternalProviderSlug, {
              api_key: apiKey,
              base_url: cloudBaseUrl.trim() || undefined,
              default_model: cloudModel.trim() || enabledModels[0] || undefined,
              detected_models: discoveredModels,
              enabled_models: enabledModels.length > 0 ? enabledModels : cloudModel.trim() ? [cloudModel.trim()] : [],
              is_default: true,
            });
            if (agentAssignments.length > 0) {
              await applyAgentModelRecommendations(agentAssignments).catch(() => {});
            }
          }
          setCloudApiKey('');
        }
      }
      if (securityMethod !== 'none') {
        let body: Record<string, unknown> = { method: securityMethod };
        if (securityMethod === 'password') {
          body.password = securityPassword;
        }
        if (securityMethod === 'biometric' || securityMethod === 'face') {
          try {
            const { registerBiometric } = await import('../../services/security/localSecurity');
            const reg = await registerBiometric();
            body.credentialId = reg.credentialId;
            body.publicKey = reg.publicKey;
            if (securityFallbackPassword) body.password = securityFallbackPassword;
          } catch (e: any) {
            throw new Error(e?.message || 'Falha no registro biométrico.');
          }
        }
        const secRes = await fetch(`${API_BASE}/auth/local-security/setup`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!secRes.ok) {
          const d = await secRes.json().catch(() => ({}));
          throw new Error(d.detail || 'Falha ao configurar segurança local.');
        }
      }
      const response = await fetch(`${API_BASE}/system/onboarding/complete`, { method: 'POST', credentials: 'include' });
      if (!response.ok) throw new Error('O servidor não confirmou a conclusão da configuração.');
      if (onCompleted) onCompleted();
      onClose();
    } catch (e: any) {
      setFinishError(e?.message || 'Não foi possível concluir a configuração.');
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen) return null;

  const canAdvance = () => {
    if (step === 1) return acceptedTerms;
    if (step === 2) return profile.displayName.trim().length > 0;
    if (step === 4 && mode === 'cloud') return true;
    return true;
  };

  const wizardFooter = (
    <div className={styles.wizardFooter}>
      {step > 1 ? (
        <Button
          type="button"
          onClick={() => setStep((s) => s - 1)}
          variant="secondary"
        >
          <ArrowLeft size={15} />
          <span>Voltar</span>
        </Button>
      ) : (
        <div />
      )}

      {step < 6 ? (
        <Button
          type="button"
          onClick={() => setStep((s) => s + 1)}
          variant="primary"
          disabled={!canAdvance()}
        >
          <span>Avançar</span>
          <ArrowRight size={15} />
        </Button>
      ) : (
        <Button
          type="button"
          onClick={handleFinish}
          disabled={saving}
          variant="primary"
        >
          {saving ? <RefreshCw size={15} className="spin" /> : <CheckCircle2 size={16} />}
          <span>Concluir e Iniciar</span>
        </Button>
      )}
    </div>
  );

  return (
    <div className={styles.overlay}>
      {/* Progress bar */}
      <div className={styles.progressWrap}>
        <div className={styles.progressTrack}>
          {STEPS.map((s) => (
            <div
              key={s.id}
              className={styles.progressSegment}
              data-complete={step >= s.id}
            />
          ))}
        </div>
        <div className={styles.progressCaption}>
          Passo {step} de {STEPS.length} — {STEPS[step - 1].title}
        </div>
      </div>

      {/* Body */}
      <div className={styles.body}>
        <div className={styles.bodyInner}>
          {step === 1 && (
            <div className={styles.stepColumn}>
              <div className={styles.hero}>
                <Sparkles size={48} color="var(--accent-light)" className={styles.heroIcon} />
                <h2 className={styles.heroTitle}>
                  Bem-vindo ao Calmon Studio
                </h2>
                <p className={styles.heroDesc}>
                  Configure seu perfil, escolha como rodar a IA e personalize a experiência. Leva menos de 2 minutos.
                </p>
              </div>

              <div className={styles.panelBox}>
                <h3 className={styles.panelTitle}>Termos de uso</h3>
                <p className={styles.panelText}>
                  Ao usar o Calmon Studio, você concorda que suas chaves de API ficam cifradas no cofre da sua conta, que chamadas externas seguem a política de dados sensíveis e que o uso local é de sua responsabilidade.
                </p>
                <label className={styles.termsLabel}>
                  <input
                    type="checkbox"
                    checked={acceptedTerms}
                    onChange={(e) => setAcceptedTerms(e.target.checked)}
                  />
                  Li e aceito os termos de uso
                </label>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className={styles.stepColumn}>
              <div>
                <h3 className={styles.stepTitle}>Passo 2: Seu perfil</h3>
                <p className={styles.stepDesc}>Como você quer ser chamado?</p>
              </div>

              <div className={`${styles.panelBoxColumn}`}>
                <div>
                  <label htmlFor="setup-display-name" className={styles.fieldLabel}>Nome de exibição</label>
                  <input
                    id="setup-display-name"
                    type="text"
                    value={profile.displayName}
                    onChange={(e) => setProfile({ ...profile, displayName: e.target.value })}
                    placeholder="Seu nome"
                    className={styles.textInput}
                  />
                </div>

                <div>
                  <span className={styles.fieldLabel} id="setup-avatar-label">Avatar</span>
                  <div className={styles.avatarRow} role="group" aria-labelledby="setup-avatar-label">
                    {AVATAR_OPTIONS.map((a) => (
                      <button
                        key={a}
                        type="button"
                        onClick={() => setProfile({ ...profile, avatarIcon: a })}
                        className={styles.avatarButton}
                        data-active={profile.avatarIcon === a}
                      >
                        {a}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label htmlFor="setup-assistant-name" className={styles.fieldLabel}>Nome do assistente</label>
                  <input
                    id="setup-assistant-name"
                    type="text"
                    value={profile.assistantName || ''}
                    onChange={(e) => setProfile({ ...profile, assistantName: e.target.value })}
                    placeholder="Calmon"
                    className={styles.textInput}
                  />
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className={styles.stepColumn}>
              <div>
                <h3 className={styles.stepTitle}>Passo 3: Como rodar a IA?</h3>
                <p className={styles.stepDesc}>Escolha o modo de execução.</p>
              </div>

              <div className={styles.modeGrid}>
                <div
                  onClick={() => setMode('cloud')}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setMode('cloud'); }}
                  className={styles.modeCard}
                  data-active={mode === 'cloud'}
                >
                  <div className={styles.modeCardHead}>
                    <div className={styles.modeIcon}>
                      <Zap size={20} />
                    </div>
                    <span className={`badge badge-success ${styles.modeBadge}`}>Nuvem</span>
                  </div>
                  <div>
                    <h4 className={styles.modeTitle}>Modo Nuvem Híbrido</h4>
                    <p className={styles.modeDesc}>Conecte seu provedor (NVIDIA, OpenAI, Claude, Groq, etc.). Chave cifrada no cofre.</p>
                  </div>
                </div>

                <div
                  onClick={() => setMode('local')}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setMode('local'); }}
                  className={styles.modeCard}
                  data-active={mode === 'local'}
                >
                  <div className={styles.modeCardHead}>
                    <div className={styles.modeIcon}>
                      <Cpu size={20} />
                    </div>
                    <span className={`badge badge-purple ${styles.modeBadge}`}>Offline</span>
                  </div>
                  <div>
                    <h4 className={styles.modeTitle}>Modo Ollama Local</h4>
                    <p className={styles.modeDesc}>Execução 100% no seu computador. Requer Ollama instalado.</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className={styles.stepColumn}>
              <div>
                <h3 className={styles.stepTitle}>
                  {mode === 'cloud' ? 'Passo 4: Provedor e chave de API' : 'Passo 4: Verificação do Ollama'}
                </h3>
                <p className={styles.stepDesc}>
                  {mode === 'cloud' ? 'Escolha o provedor e conecte sua chave.' : 'Certifique-se de que o Ollama está em execução.'}
                </p>
              </div>

              <div className={`glass-panel ${styles.envPanel}`}>
                <div><strong className={styles.envTitle}>Ambiente</strong><div className={styles.envHint}>{checkingEnvironment ? 'Consultando…' : 'Estado recebido'}</div></div>
                {[
                  ['Base de dados', environmentStatus?.database_available],
                  ['Modelo local', environmentStatus?.local_model_available],
                  ['Cofre cifrado', environmentStatus?.vault_encryption_ready],
                ].map(([label, ready]) => {
                  const readyState = ready === true ? 'true' : ready === false ? 'false' : 'pending';
                  return (
                    <div key={String(label)} className={styles.envItem}>
                      {label}:{' '}
                      <strong className={styles.envValue} data-ready={readyState}>
                        {ready === true ? 'Disponível' : ready === false ? 'Não configurado' : 'A verificar'}
                      </strong>
                    </div>
                  );
                })}
              </div>

              {mode === 'cloud' ? (
                <div className={styles.providerPanel}>
                  <label className={styles.fieldLabelGrid}>
                    Provedor
                    <select
                      value={cloudProvider}
                      onChange={(e) => handleProviderChange(e.target.value as CloudProvider)}
                      className={styles.selectInput}
                    >
                      <option value="nvidia">NVIDIA NIM</option>
                      <option value="openai">OpenAI</option>
                      <option value="groq">Groq</option>
                      <option value="deepseek">DeepSeek</option>
                      <option value="anthropic">Anthropic (Claude)</option>
                      <option value="openrouter">OpenRouter</option>
                      <option value="xai">xAI (Grok)</option>
                      <option value="gemini">Google Gemini</option>
                      <option value="custom">Custom (OpenAI-compatível)</option>
                    </select>
                  </label>

                  <label className={styles.fieldLabelGrid}>
                    Chave de API
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={cloudApiKey}
                      onChange={(e) => setCloudApiKey(e.target.value)}
                      placeholder="Cole sua chave de API"
                      className={styles.selectInput}
                    />
                  </label>

                  <div className={styles.fieldGrid}>
                    <label className={styles.fieldLabelGrid}>
                      Modelo predefinido
                      <input
                        value={cloudModel}
                        onChange={(e) => setCloudModel(e.target.value)}
                        placeholder="ex.: nvidia/nemotron-3.5-lightning-30b-a3b"
                        className={styles.selectInput}
                      />
                    </label>
                    <label className={styles.fieldLabelGrid}>
                      Base URL
                      <input
                        value={cloudBaseUrl}
                        onChange={(e) => setCloudBaseUrl(e.target.value)}
                        placeholder="https://api.provedor.com/v1"
                        className={styles.selectInput}
                      />
                    </label>
                  </div>

                  {cloudProvider !== 'gemini' && (
                    <div className={styles.probeRow}>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={probingModels || !cloudApiKey.trim()}
                        onClick={() => void handleProbeModels()}
                      >
                        <RefreshCw size={14} className={probingModels ? 'animate-spin' : undefined} />
                        {probingModels ? 'Buscando catálogo…' : 'Testar & Descobrir Modelos'}
                      </Button>
                      {probeMessage && (
                        <span className={styles.probeMessage}>{probeMessage}</span>
                      )}
                    </div>
                  )}

                  {discoveredModels.length > 0 && (
                    <>
                      <ProviderModelSelector
                        provider={cloudProvider}
                        discoveredModels={discoveredModels}
                        enabledModels={enabledModels}
                        defaultModel={cloudModel}
                        onChangeEnabledModels={setEnabledModels}
                        onSelectDefaultModel={setCloudModel}
                      />
                      {discoveredModels.length > 1 && (
                        <AgentModelRecommendationsPanel
                          discoveredModels={discoveredModels}
                          compact
                          showApplyButton={false}
                          onSelectionChange={setAgentAssignments}
                        />
                      )}
                    </>
                  )}

                  <span className={styles.hintText}>
                    Pode alterar, testar ou remover a chave mais tarde em Modelos → Cofre de Chaves.
                  </span>
                </div>
              ) : (
                <div className={styles.localPanel}>
                  <div className={styles.localModelsRow}>
                    <Cpu size={20} color="var(--success-color)" />
                    <span className={styles.localModelsTitle}>Modelos Locais Recomendados</span>
                  </div>
                  <div className={styles.localModelsDesc}>
                    O Calmon utiliza <code>llama3.2:3b</code> para triagem e <code>qwen2.5-coder:7b</code> para código.
                  </div>
                  <div className={styles.codeBlock}>
                    ollama run llama3.2:3b
                  </div>
                </div>
              )}
            </div>
          )}

          {step === 5 && (
            <div className={styles.stepColumn}>
              <div>
                <h3 className={styles.stepTitle}>Passo 5: Aparência</h3>
                <p className={styles.stepDesc}>Escolha o tema da interface.</p>
              </div>

              <div className={styles.themeGrid}>
                {(['dark', 'light', 'system'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setThemeChoice(t)}
                    className={styles.themeCard}
                    data-active={themeChoice === t}
                  >
                    <Palette size={24} color="var(--accent-light)" />
                    {t === 'dark' ? 'Escuro' : t === 'light' ? 'Claro' : 'Sistema'}
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 6 && (
            <div className={styles.stepColumn}>
              <div>
                <h3 className={styles.stepTitle}>Passo 6: Segurança e conclusão</h3>
                <p className={styles.stepDesc}>Configure a segurança local (opcional).</p>
              </div>

              <div className={styles.securityBanner}>
                <ShieldCheck size={22} color="var(--success-color)" className={styles.securityIcon} />
                <div>
                  <h4 className={styles.securityTitle}>Políticas de segurança</h4>
                  <p className={styles.securityDesc}>
                    As políticas de autenticação, permissões e auditoria podem ser consultadas no Security Center.
                  </p>
                </div>
              </div>

              <div className={styles.summaryBox}>
                <div>
                  <span className={styles.summaryLabel}>Modo configurado</span>
                  <span className={styles.summaryValue}>
                    {mode === 'cloud' ? `Nuvem (${cloudProvider})` : '100% Offline (Ollama)'}
                  </span>
                </div>
                <div>
                  <span className={styles.summaryLabel}>Perfil</span>
                  <span className={styles.summaryValueAccent}>
                    {profile.displayName || 'Usuário'}
                  </span>
                </div>
              </div>

              <div>
                <label htmlFor="setup-security-method" className={styles.fieldLabel}>Segurança local (opcional)</label>
                <select
                  id="setup-security-method"
                  value={securityMethod}
                  onChange={(e) => setSecurityMethod(e.target.value as any)}
                  className={styles.selectInput}
                >
                  <option value="none">Nenhuma (padrão)</option>
                  <option value="password">Senha / PIN</option>
                  <option value="biometric">Biometria</option>
                  <option value="face">Facial</option>
                </select>
                {securityMethod === 'password' && (
                  <input
                    type="password"
                    value={securityPassword}
                    onChange={(e) => setSecurityPassword(e.target.value)}
                    placeholder="Senha ou PIN (mín. 4 caracteres)"
                    className={styles.spacedInput}
                  />
                )}
                {(securityMethod === 'biometric' || securityMethod === 'face') && (
                  <input
                    type="password"
                    value={securityFallbackPassword}
                    onChange={(e) => setSecurityFallbackPassword(e.target.value)}
                    placeholder="Senha de fallback (opcional)"
                    className={styles.spacedInput}
                  />
                )}
              </div>
            </div>
          )}

          {finishError && (
            <div className={`calmon-callout calmon-callout--danger ${styles.finishError}`} role="alert">
              <AlertCircle size={15} />
              <span>{finishError}</span>
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      <div className={styles.footer}>
        {wizardFooter}
      </div>
    </div>
  );
};
