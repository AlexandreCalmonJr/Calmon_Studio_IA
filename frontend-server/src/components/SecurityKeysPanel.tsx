import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { fetchMe, type Principal } from '../lib/api';
import {
  fetchCyberShieldStatus,
  fetchLocalSecurity,
  fetchSentinelState,
  setNetworkIsolation,
  updateSentinelVault,
  type CyberShieldStatus,
  type LocalSecurityState,
  type SentinelState,
} from '../lib/security';
import { LocalSecuritySetupCard } from './LocalSecuritySetupCard';
import { Alert, Badge, Button, Card, Field, TextInput } from './ui';

function StatusRow({ label, value, tone }: { label: string; value: string; tone: 'success' | 'warning' | 'neutral' }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[12px]">
      <span className="text-[#7A756C]">{label}</span>
      <Badge tone={tone} className="min-w-0 break-all text-right">
        {value}
      </Badge>
    </div>
  );
}

/**
 * Aba Segurança & Chaves: Cyber Shield (isolamento de rede), Sentinela/cofre
 * local e o estado da sessão. Chaves de provedores ficam em Modelos & Hardware.
 */
export function SecurityKeysPanel() {
  const [shield, setShield] = useState<CyberShieldStatus | null>(null);
  const [sentinel, setSentinel] = useState<SentinelState | null>(null);
  const [localSecurity, setLocalSecurity] = useState<LocalSecurityState | null>(null);
  const [principal, setPrincipal] = useState<Principal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [vaultPin, setVaultPin] = useState('');
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [shieldRes, sentinelRes, localRes, meRes] = await Promise.allSettled([
      fetchCyberShieldStatus(),
      fetchSentinelState(),
      fetchLocalSecurity(),
      fetchMe(),
    ]);
    if (shieldRes.status === 'fulfilled') setShield(shieldRes.value);
    if (sentinelRes.status === 'fulfilled') setSentinel(sentinelRes.value);
    if (localRes.status === 'fulfilled') setLocalSecurity(localRes.value);
    if (meRes.status === 'fulfilled') setPrincipal(meRes.value);
    const failure = [shieldRes, sentinelRes, localRes, meRes].find((r) => r.status === 'rejected');
    setError(
      failure && failure.status === 'rejected'
        ? failure.reason instanceof Error
          ? failure.reason.message
          : 'Falha ao carregar segurança.'
        : null
    );
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const isolated = Boolean(shield?.network_isolated ?? sentinel?.kill_switch_active);
  const canManage = principal?.role === 'admin' || principal?.role === 'developer';
  const isAdmin = principal?.role === 'admin';

  const handleToggleNetwork = async () => {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    setBusy(true);
    try {
      await setNetworkIsolation(!isolated);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao alterar o isolamento de rede.');
    } finally {
      setBusy(false);
    }
  };

  const handleVault = async (action: 'lock_vault' | 'unlock_vault') => {
    setVaultBusy(true);
    setVaultError(null);
    try {
      await updateSentinelVault(action, action === 'unlock_vault' ? vaultPin.trim() : undefined);
      setVaultPin('');
      await load();
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Falha ao alterar o cofre.');
    } finally {
      setVaultBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {error ? (
        <Alert tone="danger" title="Falha ao carregar segurança">
          {error}
        </Alert>
      ) : null}

      <Card
        title="Cyber Shield"
        description="Isolamento de rede do ambiente e proteções ativas."
        actions={<ShieldCheck size={15} aria-hidden="true" className="text-[#8C877E]" />}
      >
        <div className="flex flex-col gap-2">
          <StatusRow
            label="Estado"
            value={shield?.status ?? 'desconhecido'}
            tone={shield?.status === 'active' || shield?.status === 'ok' ? 'success' : 'neutral'}
          />
          <StatusRow
            label="Rede"
            value={isolated ? 'isolada' : 'conectada'}
            tone={isolated ? 'warning' : 'success'}
          />
          <StatusRow
            label="Escudo PII"
            value={sentinel?.pii_shield_enabled ? 'ativo' : 'inativo'}
            tone={sentinel?.pii_shield_enabled ? 'success' : 'neutral'}
          />
          <StatusRow
            label="Kill switch"
            value={sentinel?.kill_switch_active ? 'acionado' : 'normal'}
            tone={sentinel?.kill_switch_active ? 'warning' : 'success'}
          />
        </div>
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <Button
            variant={confirming ? 'primary' : 'secondary'}
            size="sm"
            disabled={!canManage || busy}
            onClick={() => void handleToggleNetwork()}
          >
            {busy
              ? 'Aplicando…'
              : confirming
                ? 'Confirmar alteração de rede'
                : isolated
                  ? 'Restaurar rede'
                  : 'Isolar rede agora'}
          </Button>
          {confirming ? (
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              Cancelar
            </Button>
          ) : null}
          {!canManage ? (
            <span className="text-[11px] text-[#8C877E]">Requer administrador.</span>
          ) : null}
        </div>
      </Card>

      <Card title="Sentinela & Cofre local" description="Proteção do cérebro local neste dispositivo.">
        <div className="flex flex-col gap-2">
          <StatusRow
            label="Cofre"
            value={sentinel?.vault_locked ? 'bloqueado' : 'liberado'}
            tone={sentinel?.vault_locked ? 'warning' : 'success'}
          />
          <StatusRow
            label="Segurança local"
            value={localSecurity?.enabled ? localSecurity.method || 'ativa' : 'desativada'}
            tone={localSecurity?.enabled ? 'success' : 'neutral'}
          />
          <StatusRow
            label="Fallback por senha"
            value={localSecurity?.hasPasswordFallback ? 'disponível' : 'não'}
            tone={localSecurity?.hasPasswordFallback ? 'success' : 'neutral'}
          />
          <StatusRow
            label="Agentes em quarentena"
            value={String(sentinel?.quarantined_agents?.length ?? 0)}
            tone={(sentinel?.quarantined_agents?.length ?? 0) > 0 ? 'warning' : 'success'}
          />
          <StatusRow
            label="Incidentes recentes"
            value={String(sentinel?.incidents?.length ?? 0)}
            tone={(sentinel?.incidents?.length ?? 0) > 0 ? 'warning' : 'success'}
          />
        </div>

        <div className="mt-3.5 flex flex-col gap-2">
          {sentinel?.vault_locked ? (
            <>
              <Field
                label="PIN do cofre"
                htmlFor="vault-pin"
                hint="PIN do cofre configurado no servidor."
              >
                <TextInput
                  id="vault-pin"
                  type="password"
                  autoComplete="off"
                  value={vaultPin}
                  disabled={!isAdmin || vaultBusy}
                  onChange={(event) => setVaultPin(event.target.value)}
                />
              </Field>
              <div className="flex items-center gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!isAdmin || vaultBusy || !vaultPin.trim()}
                  onClick={() => void handleVault('unlock_vault')}
                >
                  {vaultBusy ? 'Aplicando…' : 'Desbloquear cofre'}
                </Button>
              </div>
            </>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              disabled={!isAdmin || vaultBusy}
              onClick={() => void handleVault('lock_vault')}
            >
              {vaultBusy ? 'Aplicando…' : 'Bloquear cofre'}
            </Button>
          )}
          {vaultError ? (
            <Alert tone="danger" title="Falha no cofre">
              {vaultError}
            </Alert>
          ) : null}
        </div>
      </Card>

      <LocalSecuritySetupCard state={localSecurity} canManage={isAdmin} onChanged={load} />

      <Card title="Sessão" description="Credenciais desta sessão e onde cada coisa mora.">
        <div className="flex flex-col gap-2 text-[12px] text-[#4A4640]">
          <p className="m-0">
            Conta:{' '}
            <span className="font-medium text-[#1E1D1B]">
              {principal?.display_name || principal?.username || '—'}
            </span>{' '}
            ({principal?.role ?? '—'} · {principal?.kind ?? 'sessão'})
          </p>
          <p className="m-0 text-[#7A756C]">
            Chaves de provedores de IA ficam em <strong>Modelos &amp; Hardware</strong>; a troca de
            senha da conta local, em <strong>Geral</strong>.
          </p>
        </div>
      </Card>
    </div>
  );
}
