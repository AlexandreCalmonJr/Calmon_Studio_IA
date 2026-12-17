import { useEffect, useState } from 'react';
import { LogOut } from 'lucide-react';
import { fetchMe, logout, type Principal } from '../lib/api';
import { fetchUserProfile, saveUserProfile, type UserProfileData } from '../lib/profile';
import {
  Alert,
  Badge,
  Button,
  Card,
  Field,
  SelectInput,
  Switch,
  TextInput,
  Textarea,
} from './ui';

const ROLE_LABEL: Record<string, string> = {
  admin: 'Administrador',
  developer: 'Desenvolvedor',
  auditor: 'Auditor',
};

const RESPONSE_STYLES = [
  { id: 'concise', label: 'Conciso' },
  { id: 'detailed', label: 'Detalhado' },
  { id: 'creative', label: 'Criativo' },
];

interface StudioExtra {
  studioName: string;
  workspaceUrl: string;
  retention: string;
  shareAnonymous: boolean;
}

const EXTRA_KEY = 'calmon_new_ui_profile_extra';

const EXTRA_DEFAULTS: StudioExtra = {
  studioName: 'Calmon Studio',
  workspaceUrl: 'calmon.studio/workspace-ia',
  retention: '90 dias (Padrão do estúdio)',
  shareAnonymous: false,
};

function loadExtra(): StudioExtra {
  try {
    const raw = localStorage.getItem(EXTRA_KEY);
    return raw ? { ...EXTRA_DEFAULTS, ...(JSON.parse(raw) as Partial<StudioExtra>) } : EXTRA_DEFAULTS;
  } catch {
    return EXTRA_DEFAULTS;
  }
}

/**
 * Aba Perfil & Conta: identidade autenticada (com sair) e o perfil persistido
 * no backend (`/user/profile`), incluindo modo de experiência.
 */
export function ProfileAccountPanel() {
  const [principal, setPrincipal] = useState<Principal | null>(null);
  const [profile, setProfile] = useState<UserProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [extra, setExtra] = useState<StudioExtra>(loadExtra);

  useEffect(() => {
    try {
      localStorage.setItem(EXTRA_KEY, JSON.stringify(extra));
    } catch {
      // storage indisponível
    }
  }, [extra]);

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([fetchMe(), fetchUserProfile()]).then(([meRes, profileRes]) => {
      if (cancelled) return;
      if (meRes.status === 'fulfilled') setPrincipal(meRes.value);
      if (profileRes.status === 'fulfilled') setProfile(profileRes.value);
      const failure = [meRes, profileRes].find((item) => item.status === 'rejected');
      if (failure && failure.status === 'rejected') {
        setError(
          failure.reason instanceof Error ? failure.reason.message : 'Falha ao carregar o perfil.'
        );
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const update = <K extends keyof UserProfileData>(key: K, value: UserProfileData[K]) =>
    setProfile((prev) => ({ ...(prev ?? {}), [key]: value }));

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!profile) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const saved = await saveUserProfile(profile);
      setProfile(saved.profile);
      setFeedback('Perfil salvo no backend.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar o perfil.');
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = async () => {
    await logout().catch(() => undefined);
    window.location.reload();
  };

  return (
    <div className="flex flex-col gap-5">
      {error ? (
        <Alert tone="danger" title="Perfil & Conta">
          {error}
        </Alert>
      ) : null}
      {feedback ? <Alert tone="success">{feedback}</Alert> : null}

      <Card
        title="Conta & Sessão"
        description="Quem está autenticado neste dispositivo."
        actions={
          principal ? (
            <Badge tone="success">{ROLE_LABEL[principal.role] ?? principal.role}</Badge>
          ) : null
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 text-[12.5px]">
            <p className="m-0 font-medium text-[#1E1D1B]">
              {principal?.display_name || principal?.username || 'Carregando…'}
            </p>
            <p className="m-0 mt-0.5 font-mono text-[11px] text-[#7A756C]">
              {principal?.username || '—'} · {principal?.kind ?? 'sessão'}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void handleLogout()}>
            <LogOut size={13} aria-hidden="true" />
            Sair
          </Button>
        </div>
      </Card>

      <Card title="Perfil" description="Dados salvos no backend e usados pelo assistente.">
        {loading || !profile ? (
          <p className="m-0 text-[12px] text-[#7A756C]">Carregando perfil…</p>
        ) : (
          <form onSubmit={handleSave} className="flex flex-col gap-3.5">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Field label="Nome de exibição" htmlFor="profile-display-name">
                <TextInput
                  id="profile-display-name"
                  value={profile.displayName ?? ''}
                  maxLength={80}
                  onChange={(event) => update('displayName', event.target.value)}
                />
              </Field>
              <Field label="Avatar (2 caracteres)" htmlFor="profile-avatar">
                <TextInput
                  id="profile-avatar"
                  value={profile.avatarIcon ?? ''}
                  maxLength={2}
                  onChange={(event) => update('avatarIcon', event.target.value)}
                />
              </Field>
              <Field label="Nome do assistente" htmlFor="profile-assistant-name">
                <TextInput
                  id="profile-assistant-name"
                  value={profile.assistantName ?? ''}
                  maxLength={40}
                  onChange={(event) => update('assistantName', event.target.value)}
                />
              </Field>
              <Field label="Estilo de resposta" htmlFor="profile-response-style">
                <SelectInput
                  id="profile-response-style"
                  value={profile.responseStyle ?? 'detailed'}
                  onChange={(event) => update('responseStyle', event.target.value)}
                >
                  {RESPONSE_STYLES.map((style) => (
                    <option key={style.id} value={style.id}>
                      {style.label}
                    </option>
                  ))}
                </SelectInput>
              </Field>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12.5px] text-[#2C2A27]">Modo de experiência</span>
              {(['simple', 'engineering'] as const).map((mode) => (
                <Button
                  key={mode}
                  variant="chip"
                  size="sm"
                  active={(profile.experienceMode ?? 'engineering') === mode}
                  onClick={() => update('experienceMode', mode)}
                >
                  {mode === 'simple' ? 'Simples' : 'Engenharia'}
                </Button>
              ))}
            </div>

            <Field label="Instruções personalizadas" htmlFor="profile-instructions">
              <Textarea
                id="profile-instructions"
                rows={3}
                placeholder="Contexto opcional usado para personalizar as respostas."
                value={profile.customInstructions ?? ''}
                onChange={(event) => update('customInstructions', event.target.value)}
                className="rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2"
              />
            </Field>

            <div className="flex justify-end">
              <Button type="submit" variant="primary" size="sm" disabled={saving}>
                {saving ? 'Salvando…' : 'Salvar perfil'}
              </Button>
            </div>
          </form>
        )}
      </Card>

      <Card
        title="Estúdio & Dados"
        description="Identidade do estúdio e políticas locais (salvas neste navegador)."
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Field label="Nome do estúdio" htmlFor="studio-name">
            <TextInput
              id="studio-name"
              value={extra.studioName}
              onChange={(event) => setExtra((prev) => ({ ...prev, studioName: event.target.value }))}
            />
          </Field>
          <Field label="URL do workspace" htmlFor="studio-url">
            <TextInput
              id="studio-url"
              readOnly
              value={extra.workspaceUrl}
              className="bg-[#FDFBF7] text-[#6E6A63]"
            />
          </Field>
          <Field label="Retenção de dados" htmlFor="studio-retention">
            <SelectInput
              id="studio-retention"
              value={extra.retention}
              onChange={(event) => setExtra((prev) => ({ ...prev, retention: event.target.value }))}
            >
              <option>90 dias (Padrão do estúdio)</option>
              <option>30 dias</option>
              <option>1 ano</option>
              <option>Indeterminado</option>
            </SelectInput>
          </Field>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="m-0 text-[12.5px] text-[#2C2A27]">Compartilhamento de dados</p>
              <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
                Envia dados anônimos para melhoria do modelo.
              </p>
            </div>
            <Switch
              checked={extra.shareAnonymous}
              onChange={(next) => setExtra((prev) => ({ ...prev, shareAnonymous: next }))}
              label="Compartilhamento de dados"
            />
          </div>
        </div>
      </Card>
    </div>
  );
}
