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
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', maxWidth: 900, margin: '0 auto' }}>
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
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        backgroundColor: 'var(--bg-primary)',
        backgroundImage: 'var(--app-canvas-gradient)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'auto',
      }}
    >
      {/* Progress bar */}
      <div style={{ padding: '24px 32px 0', maxWidth: 900, margin: '0 auto', width: '100%' }}>
        <div style={{ display: 'flex', gap: '8px', marginBottom: 8 }}>
          {STEPS.map((s) => (
            <div
              key={s.id}
              style={{
                flex: 1,
                height: '4px',
                borderRadius: '2px',
                backgroundColor: step >= s.id ? 'var(--accent-light)' : 'var(--border-subtle)',
                transition: 'background-color 0.3s',
              }}
            />
          ))}
        </div>
        <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', textAlign: 'center' }}>
          Passo {step} de {STEPS.length} — {STEPS[step - 1].title}
        </div>
      </div>

      {/* Body */}
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px 32px' }}>
        <div style={{ width: '100%', maxWidth: 900, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {step === 1 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <div style={{ textAlign: 'center' }}>
                <Sparkles size={48} color="var(--accent-light)" style={{ marginBottom: 12 }} />
                <h2 style={{ fontSize: '1.6rem', fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 8px' }}>
                  Bem-vindo ao Calmon Studio
                </h2>
                <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', margin: 0, maxWidth: 600, marginLeft: 'auto', marginRight: 'auto' }}>
                  Configure seu perfil, escolha como rodar a IA e personalize a experiência. Leva menos de 2 minutos.
                </p>
              </div>

              <div style={{ backgroundColor: 'rgba(255,255,255,0.03)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', padding: 20 }}>
                <h3 style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 8 }}>Termos de uso</h3>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.5, margin: '0 0 12px' }}>
                  Ao usar o Calmon Studio, você concorda que suas chaves de API ficam cifradas no cofre da sua conta, que chamadas externas seguem a política de dados sensíveis e que o uso local é de sua responsabilidade.
                </p>
                <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', fontSize: '0.84rem', color: 'var(--text-primary)' }}>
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>Passo 2: Seu perfil</h3>
                <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', margin: 0 }}>Como você quer ser chamado?</p>
              </div>

              <div style={{ backgroundColor: 'rgba(255,255,255,0.03)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: 6 }}>Nome de exibição</label>
                  <input
                    type="text"
                    value={profile.displayName}
                    onChange={(e) => setProfile({ ...profile, displayName: e.target.value })}
                    placeholder="Seu nome"
                    style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: 6 }}>Avatar</label>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {AVATAR_OPTIONS.map((a) => (
                      <button
                        key={a}
                        type="button"
                        onClick={() => setProfile({ ...profile, avatarIcon: a })}
                        style={{
                          width: 40, height: 40, borderRadius: 8, border: profile.avatarIcon === a ? '2px solid var(--accent-light)' : '1px solid var(--border-color)',
                          background: 'var(--bg-input)', fontSize: '1.2rem', cursor: 'pointer',
                        }}
                      >
                        {a}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: 6 }}>Nome do assistente</label>
                  <input
                    type="text"
                    value={profile.assistantName || ''}
                    onChange={(e) => setProfile({ ...profile, assistantName: e.target.value })}
                    placeholder="Calmon"
                    style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}
                  />
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>Passo 3: Como rodar a IA?</h3>
                <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', margin: 0 }}>Escolha o modo de execução.</p>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
                <div
                  onClick={() => setMode('cloud')}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setMode('cloud'); }}
                  style={{
                    padding: '18px 20px', borderRadius: 14, cursor: 'pointer',
                    backgroundColor: mode === 'cloud' ? 'var(--accent-glow)' : 'rgba(255,255,255,0.03)',
                    border: mode === 'cloud' ? '2px solid var(--accent-light)' : '1px solid rgba(255,255,255,0.08)',
                    display: 'flex', flexDirection: 'column', gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: 'var(--accent-glow)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-light)' }}>
                      <Zap size={20} />
                    </div>
                    <span className="badge badge-success" style={{ fontSize: '0.7rem' }}>Nuvem</span>
                  </div>
                  <div>
                    <h4 style={{ fontSize: '0.98rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 4 }}>Modo Nuvem Híbrido</h4>
                    <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.45, margin: 0 }}>Conecte seu provedor (NVIDIA, OpenAI, Claude, Groq, etc.). Chave cifrada no cofre.</p>
                  </div>
                </div>

                <div
                  onClick={() => setMode('local')}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setMode('local'); }}
                  style={{
                    padding: '18px 20px', borderRadius: 14, cursor: 'pointer',
                    backgroundColor: mode === 'local' ? 'var(--accent-glow)' : 'rgba(255,255,255,0.03)',
                    border: mode === 'local' ? '2px solid var(--accent-light)' : '1px solid rgba(255,255,255,0.08)',
                    display: 'flex', flexDirection: 'column', gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: 'var(--accent-glow)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-light)' }}>
                      <Cpu size={20} />
                    </div>
                    <span className="badge badge-purple" style={{ fontSize: '0.7rem' }}>Offline</span>
                  </div>
                  <div>
                    <h4 style={{ fontSize: '0.98rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 4 }}>Modo Ollama Local</h4>
                    <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.45, margin: 0 }}>Execução 100% no seu computador. Requer Ollama instalado.</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {step === 4 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>
                  {mode === 'cloud' ? 'Passo 4: Provedor e chave de API' : 'Passo 4: Verificação do Ollama'}
                </h3>
                <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', margin: 0 }}>
                  {mode === 'cloud' ? 'Escolha o provedor e conecte sua chave.' : 'Certifique-se de que o Ollama está em execução.'}
                </p>
              </div>

              <div className="glass-panel" style={{ padding: '14px 16px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                <div><strong style={{ color: 'var(--text-primary)', fontSize: '.8rem' }}>Ambiente</strong><div style={{ color: 'var(--text-muted)', fontSize: '.72rem', marginTop: 4 }}>{checkingEnvironment ? 'Consultando…' : 'Estado recebido'}</div></div>
                {[
                  ['Base de dados', environmentStatus?.database_available],
                  ['Modelo local', environmentStatus?.local_model_available],
                  ['Cofre cifrado', environmentStatus?.vault_encryption_ready],
                ].map(([label, ready]) => <div key={String(label)} style={{ fontSize: '.78rem', color: 'var(--text-secondary)' }}>{label}: <strong style={{ color: ready === true ? 'var(--success-color)' : ready === false ? 'var(--warning-color)' : 'var(--text-muted)' }}>{ready === true ? 'Disponível' : ready === false ? 'Não configurado' : 'A verificar'}</strong></div>)}
              </div>

              {mode === 'cloud' ? (
                <div style={{ backgroundColor: 'rgba(255,255,255,0.03)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <label style={{ display: 'grid', gap: 6, fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    Provedor
                    <select
                      value={cloudProvider}
                      onChange={(e) => handleProviderChange(e.target.value as CloudProvider)}
                      style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}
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

                  <label style={{ display: 'grid', gap: 6, fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    Chave de API
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={cloudApiKey}
                      onChange={(e) => setCloudApiKey(e.target.value)}
                      placeholder="Cole sua chave de API"
                      style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}
                    />
                  </label>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                    <label style={{ display: 'grid', gap: 6, fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Modelo predefinido
                      <input
                        value={cloudModel}
                        onChange={(e) => setCloudModel(e.target.value)}
                        placeholder="ex.: nvidia/nemotron-3.5-lightning-30b-a3b"
                        style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}
                      />
                    </label>
                    <label style={{ display: 'grid', gap: 6, fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      Base URL
                      <input
                        value={cloudBaseUrl}
                        onChange={(e) => setCloudBaseUrl(e.target.value)}
                        placeholder="https://api.provedor.com/v1"
                        style={{ padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}
                      />
                    </label>
                  </div>

                  {cloudProvider !== 'gemini' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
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
                        <span style={{ fontSize: '0.76rem', color: '#4ade80' }}>{probeMessage}</span>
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

                  <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                    Pode alterar, testar ou remover a chave mais tarde em Modelos → Cofre de Chaves.
                  </span>
                </div>
              ) : (
                <div style={{ backgroundColor: 'rgba(255,255,255,0.03)', borderRadius: 12, border: '1px solid rgba(255,255,255,0.08)', padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Cpu size={20} color="#34d399" />
                    <span style={{ fontSize: '0.94rem', fontWeight: 600, color: 'var(--text-primary)' }}>Modelos Locais Recomendados</span>
                  </div>
                  <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    O Calmon utiliza <code>llama3.2:3b</code> para triagem e <code>qwen2.5-coder:7b</code> para código.
                  </div>
                  <div style={{ backgroundColor: 'var(--bg-input)', padding: '10px 14px', borderRadius: 8, fontFamily: "'JetBrains Mono', monospace", fontSize: '0.78rem', color: 'var(--accent-light)', border: '1px solid var(--border-color)' }}>
                    ollama run llama3.2:3b
                  </div>
                </div>
              )}
            </div>
          )}

          {step === 5 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>Passo 5: Aparência</h3>
                <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', margin: 0 }}>Escolha o tema da interface.</p>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                {(['dark', 'light', 'system'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setThemeChoice(t)}
                    style={{
                      padding: '16px', borderRadius: 12, cursor: 'pointer',
                      backgroundColor: themeChoice === t ? 'var(--accent-glow)' : 'rgba(255,255,255,0.03)',
                      border: themeChoice === t ? '2px solid var(--accent-light)' : '1px solid rgba(255,255,255,0.08)',
                      color: 'var(--text-primary)', fontSize: '0.86rem', fontWeight: 600,
                      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8,
                    }}
                  >
                    <Palette size={24} color="var(--accent-light)" />
                    {t === 'dark' ? 'Escuro' : t === 'light' ? 'Claro' : 'Sistema'}
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 6 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              <div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 6 }}>Passo 6: Segurança e conclusão</h3>
                <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', margin: 0 }}>Configure a segurança local (opcional).</p>
              </div>

              <div style={{ backgroundColor: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.25)', borderRadius: 12, padding: 16, display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                <ShieldCheck size={22} color="#10b981" style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <h4 style={{ fontSize: '0.9rem', fontWeight: 700, color: '#34d399', margin: '0 0 4px' }}>Políticas de segurança</h4>
                  <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.5, margin: 0 }}>
                    As políticas de autenticação, permissões e auditoria podem ser consultadas no Security Center.
                  </p>
                </div>
              </div>

              <div style={{ backgroundColor: 'rgba(255,255,255,0.02)', borderRadius: 10, border: '1px solid rgba(255,255,255,0.06)', padding: 14, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', display: 'block' }}>Modo configurado</span>
                  <span style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                    {mode === 'cloud' ? `Nuvem (${cloudProvider})` : '100% Offline (Ollama)'}
                  </span>
                </div>
                <div>
                  <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', display: 'block' }}>Perfil</span>
                  <span style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--accent-light)' }}>
                    {profile.displayName || 'Usuário'}
                  </span>
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: 6 }}>Segurança local (opcional)</label>
                <select
                  value={securityMethod}
                  onChange={(e) => setSecurityMethod(e.target.value as any)}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}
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
                    style={{ width: '100%', marginTop: 8, padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}
                  />
                )}
                {(securityMethod === 'biometric' || securityMethod === 'face') && (
                  <input
                    type="password"
                    value={securityFallbackPassword}
                    onChange={(e) => setSecurityFallbackPassword(e.target.value)}
                    placeholder="Senha de fallback (opcional)"
                    style={{ width: '100%', marginTop: 8, padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border-color)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}
                  />
                )}
              </div>
            </div>
          )}

          {finishError && (
            <div className="calmon-callout calmon-callout--danger" role="alert" style={{ fontSize: '0.82rem', display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertCircle size={15} />
              <span>{finishError}</span>
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      <div style={{ padding: '16px 32px 24px', borderTop: '1px solid var(--border-subtle)' }}>
        {wizardFooter}
      </div>
    </div>
  );
};
