import { useEffect, useState, type FormEvent } from 'react';
import {
  Bot,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogIn,
  Radio,
  Server,
  ShieldCheck,
  Sparkles,
  User,
  UserPlus,
} from 'lucide-react';
import {
  fetchAuthMode,
  fetchMe,
  localLogin,
  login,
  registerPersonal,
  unlockLocalSecurity,
  type ApiError,
  type Principal,
} from '../lib/api';
import { OrbAvatar } from './OrbAvatar';
import { Alert, Badge, Button, Field, Spinner, TextInput } from './ui';

interface LoginPageProps {
  onAuthenticated: (principal: Principal) => void;
}

const HIGHLIGHTS = [
  {
    icon: Radio,
    title: 'Modo Live',
    description: 'Voz em tempo real com escuta contínua, barge-in e dados do sistema.',
  },
  {
    icon: Sparkles,
    title: 'Estúdios criativos',
    description: 'Mídias, vídeo, apresentações, voz e aplicativos num só lugar.',
  },
  {
    icon: Bot,
    title: 'Agentes & Fluxos',
    description: 'Especialistas com skills, memórias e automações agendadas.',
  },
  {
    icon: Server,
    title: 'Backend Rust + SQLite',
    description: 'Rotas, permissões e dados rodando localmente neste computador.',
  },
];

/**
 * Entrada local-first: em loopback entra em 1 clique (/auth/local). Se a
 * segurança local estiver ativa, desbloqueia; o login por senha continua
 * como alternativa (modo servidor ou conta específica).
 */
export function LoginPage({ onAuthenticated }: LoginPageProps) {
  const [localAvailable, setLocalAvailable] = useState(false);
  const [needsUnlock, setNeedsUnlock] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchAuthMode()
      .then((mode) => {
        if (!cancelled) setLocalAvailable(Boolean(mode.local_login_available));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const finish = async () => {
    onAuthenticated(await fetchMe());
  };

  const handleLocal = async () => {
    setBusy(true);
    setError(null);
    try {
      await localLogin();
      await finish();
    } catch (err) {
      const apiError = err as ApiError;
      if (apiError?.code === 'local_security_enabled') {
        setNeedsUnlock(true);
        setError('Segurança local ativa: informe a senha/PIN para desbloquear.');
      } else {
        setError(err instanceof Error ? err.message : 'Falha ao entrar localmente.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleUnlock = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await unlockLocalSecurity(unlockPassword);
      await finish();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Senha/PIN inválido.');
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordLogin = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(username.trim(), password);
      await finish();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao entrar.');
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (event: FormEvent) => {
    event.preventDefault();
    if (password !== passwordConfirmation) {
      setError('As senhas não coincidem.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await registerPersonal({
        username: username.trim(),
        display_name: displayName.trim(),
        password,
      });
      await finish();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao criar a conta.');
    } finally {
      setBusy(false);
    }
  };

  const toggleAccountMode = () => {
    setCreatingAccount((value) => !value);
    setNeedsUnlock(false);
    setError(null);
  };

  const inputIconClass =
    'pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]';

  return (
    <div className="thin-scroll flex h-full min-h-full w-full overflow-y-auto bg-[#F7F5F0] text-[#1E1D1B]">
      <div className="mx-auto grid min-h-full w-full max-w-[1160px] grid-cols-1 items-stretch gap-6 px-5 py-8 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:gap-10 lg:px-10 lg:py-10">
        {/* Apresentação do estúdio */}
        <section className="order-2 hidden min-w-0 flex-col justify-between rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-8 shadow-[0_1px_3px_rgba(30,29,27,0.02)] lg:order-1 lg:flex">
          <div>
            <div className="flex items-center gap-3">
              <OrbAvatar size="lg" />
              <div className="min-w-0">
                <p className="m-0 text-[15px] font-semibold leading-tight tracking-[-0.01em]">
                  Calmon Studio
                </p>
                <p className="m-0 mt-0.5 text-[12px] text-[#7A756C]">
                  Central de IA local-first
                </p>
              </div>
            </div>

            <h1 className="m-0 mt-8 text-[28px] font-semibold leading-[1.15] tracking-[-0.02em] text-[#1E1D1B]">
              Seus agentes, estúdios e dados — rodando no seu computador.
            </h1>
            <p className="m-0 mt-3 max-w-[48ch] text-[13px] leading-relaxed text-[#6E6A63]">
              Entre para conversar com o Maestro, orquestrar especialistas, gerar mídias e
              acompanhar tudo pela Visão Geral.
            </p>

            <ul className="m-0 mt-7 flex list-none flex-col gap-2.5 p-0">
              {HIGHLIGHTS.map(({ icon: Icon, title, description }) => (
                <li
                  key={title}
                  className="flex items-start gap-3 rounded-xl border border-[#EAE6DF] bg-white px-3.5 py-3"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EFECE5] text-[#57534E]">
                    <Icon size={15} aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[12.5px] font-medium text-[#1E1D1B]">
                      {title}
                    </span>
                    <span className="block text-[11.5px] leading-snug text-[#7A756C]">
                      {description}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-2 text-[11px] text-[#8C877E]">
            <Badge tone="success">
              <ShieldCheck size={11} aria-hidden="true" /> Local-first
            </Badge>
            <span>Dados no seu computador • API em 127.0.0.1</span>
          </div>
        </section>

        {/* Cartão de entrada */}
        <section className="order-1 flex min-w-0 flex-col justify-center lg:order-2">
          <div
            aria-label={creatingAccount ? 'Criar conta no Calmon Studio' : 'Entrar no Calmon Studio'}
            className="mx-auto w-full max-w-[420px] rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-6 shadow-[0_10px_28px_rgba(30,29,27,0.06)] sm:p-7"
          >
            <div className="mb-6 flex items-center gap-3 lg:hidden">
              <OrbAvatar size="sm" />
              <span className="text-[14px] font-semibold tracking-[-0.01em]">Calmon Studio</span>
            </div>

            <div>
              <h2 className="m-0 text-[21px] font-semibold leading-tight tracking-[-0.02em] text-[#1E1D1B]">
                {creatingAccount ? 'Criar conta local' : 'Entrar no Calmon Studio'}
              </h2>
              <p className="m-0 mt-1 text-[12.5px] text-[#7A756C]">
                {creatingAccount
                  ? 'Crie seu usuário para acessar o estúdio neste dispositivo.'
                  : 'Acesse o estúdio local neste dispositivo ou entre com sua conta.'}
              </p>
            </div>

            {error ? (
              <Alert
                tone="danger"
                title={creatingAccount ? 'Não foi possível criar a conta' : 'Não foi possível entrar'}
                className="mt-5"
              >
                {error}
              </Alert>
            ) : null}

            {localAvailable && !creatingAccount ? (
              <div className="mt-5 flex flex-col gap-2">
                <Button
                  variant="primary"
                  className="h-10 w-full text-[13px]"
                  onClick={() => void handleLocal()}
                  disabled={busy}
                  icon={
                    busy ? (
                      <Spinner label="Entrando" className="h-4 w-4 text-white" />
                    ) : (
                      <LogIn size={15} aria-hidden="true" />
                    )
                  }
                >
                  {busy ? 'Entrando…' : 'Entrar localmente'}
                </Button>
                <p className="m-0 text-center text-[11px] text-[#8C877E]">
                  Entrada em 1 clique na sessão local (127.0.0.1), sem enviar dados para a nuvem.
                </p>
              </div>
            ) : null}

            {needsUnlock && !creatingAccount ? (
              <form
                onSubmit={handleUnlock}
                className="mt-5 flex flex-col gap-3 rounded-xl border border-[#EAD9B2] bg-[#FBF1DF]/60 p-3.5"
              >
                <p className="m-0 flex items-center gap-1.5 text-[12px] font-medium text-[#8A6A24]">
                  <KeyRound size={13} aria-hidden="true" /> Segurança local ativa
                </p>
                <Field label="Senha/PIN da segurança local" htmlFor="unlock-password">
                  <TextInput
                    id="unlock-password"
                    type="password"
                    autoComplete="current-password"
                    value={unlockPassword}
                    onChange={(event) => setUnlockPassword(event.target.value)}
                    required
                  />
                </Field>
                <Button
                  type="submit"
                  variant="secondary"
                  disabled={busy}
                  icon={<ShieldCheck size={14} aria-hidden="true" />}
                >
                  {busy ? 'Desbloqueando…' : 'Desbloquear'}
                </Button>
              </form>
            ) : null}

            <div className="my-6 flex items-center gap-3">
              <span className="h-px flex-1 bg-[#EAE6DF]" aria-hidden="true" />
              <span className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#8C877E]">
                {creatingAccount ? 'ou entre com conta' : 'ou use sua conta'}
              </span>
              <span className="h-px flex-1 bg-[#EAE6DF]" aria-hidden="true" />
            </div>

            <form
              onSubmit={creatingAccount ? handleRegister : handlePasswordLogin}
              aria-label={creatingAccount ? 'Criar conta com usuário e senha' : 'Entrar com usuário e senha'}
              className="flex flex-col gap-3.5"
            >
              {creatingAccount ? (
                <Field label="Nome de exibição" htmlFor="register-display-name">
                  <TextInput
                    id="register-display-name"
                    type="text"
                    autoComplete="name"
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    required
                    minLength={2}
                    maxLength={80}
                    placeholder="Seu nome"
                  />
                </Field>
              ) : null}

              <Field label="Usuário" htmlFor="login-username">
                <div className="relative">
                  <User className={inputIconClass} aria-hidden="true" />
                  <TextInput
                    id="login-username"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    required
                    minLength={creatingAccount ? 3 : undefined}
                    maxLength={creatingAccount ? 32 : undefined}
                    pattern={creatingAccount ? '[a-zA-Z0-9._\\-]+' : undefined}
                    className="pl-9"
                    placeholder={creatingAccount ? 'meu.usuario' : 'admin'}
                  />
                </div>
              </Field>

              <Field label="Senha" htmlFor="login-password">
                <div className="relative">
                  <Lock className={inputIconClass} aria-hidden="true" />
                  <TextInput
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={creatingAccount ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    required
                    minLength={creatingAccount ? 8 : undefined}
                    className="pl-9 pr-10"
                    placeholder={creatingAccount ? 'Mínimo de 8 caracteres' : '••••••••'}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    title={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-[#8C877E] transition-colors hover:bg-[#EFECE5] hover:text-[#1E1D1B]"
                  >
                    {showPassword ? (
                      <EyeOff size={14} aria-hidden="true" />
                    ) : (
                      <Eye size={14} aria-hidden="true" />
                    )}
                  </button>
                </div>
              </Field>

              {creatingAccount ? (
                <Field label="Confirmar senha" htmlFor="register-password-confirmation">
                  <TextInput
                    id="register-password-confirmation"
                    type="password"
                    autoComplete="new-password"
                    value={passwordConfirmation}
                    onChange={(event) => setPasswordConfirmation(event.target.value)}
                    required
                    minLength={8}
                  />
                </Field>
              ) : null}

              <Button
                type="submit"
                variant={creatingAccount ? 'primary' : 'secondary'}
                className="h-10 w-full text-[13px]"
                disabled={busy}
                icon={
                  busy ? (
                    <Spinner
                      label={creatingAccount ? 'Criando conta' : 'Entrando'}
                      className="h-4 w-4"
                    />
                  ) : creatingAccount ? (
                    <UserPlus size={14} aria-hidden="true" />
                  ) : (
                    <KeyRound size={14} aria-hidden="true" />
                  )
                }
              >
                {busy
                  ? creatingAccount
                    ? 'Criando conta…'
                    : 'Entrando…'
                  : creatingAccount
                    ? 'Criar conta'
                    : 'Entrar com senha'}
              </Button>
            </form>

            <p className="m-0 mt-4 flex items-center justify-center gap-1 text-[11.5px] text-[#7A756C]">
              {creatingAccount ? 'Já tem uma conta?' : 'Ainda não tem uma conta?'}
              <Button variant="ghost" size="sm" onClick={toggleAccountMode} disabled={busy}>
                {creatingAccount ? 'Entrar' : 'Criar conta'}
              </Button>
            </p>

            <p className="m-0 mt-5 flex items-start gap-1.5 border-t border-[#EFECE5] pt-4 text-[11px] leading-relaxed text-[#8C877E]">
              <ShieldCheck size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                Sua sessão é guardada em cookie HttpOnly e os dados permanecem neste computador.
              </span>
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
