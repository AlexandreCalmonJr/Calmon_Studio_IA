import { useCallback, useEffect, useState } from 'react';
import { Laptop, Lock, ShieldAlert } from 'lucide-react';
import { fetchMe, type Principal } from '../lib/api';
import {
  fetchPermissionsMatrix,
  updateAgentPermissionRule,
  type AgentPermissionRule,
  type PermissionAction,
  type PermissionMode,
} from '../lib/security';
import { Alert, Badge, Button, Card, EmptyState, Field, SelectInput, TextInput } from './ui';

const MODES: Array<{ value: PermissionMode; label: string }> = [
  { value: 'read_only', label: 'Somente leitura (plano)' },
  { value: 'ask_approval', label: 'Pedir aprovação' },
  { value: 'autonomous', label: 'Autônomo no workspace' },
  { value: 'blocked', label: 'Bloqueado' },
];

const CAPABILITIES: Array<{ key: PermissionAction; label: string }> = [
  { key: 'read', label: 'Ler' },
  { key: 'create', label: 'Criar' },
  { key: 'modify_diff', label: 'Modificar (diff)' },
  { key: 'run_terminal', label: 'Terminal' },
  { key: 'network', label: 'Rede' },
  { key: 'integrations', label: 'Integrações' },
];

const modeLabel = (mode: PermissionMode) =>
  MODES.find((item) => item.value === mode)?.label ?? mode;

const enabledCapabilities = (rule: AgentPermissionRule) =>
  CAPABILITIES.filter((cap) => rule.capabilities[cap.key]).map((cap) => cap.label);

/**
 * Aba Uso do computador: matriz granular de permissões (terminal, rede,
 * integrações, escopo de pastas e modo) por agente. Toda gravação passa por
 * confirmação explícita e é registrada na auditoria pelo backend.
 */
export function ComputerUsePanel() {
  const [rules, setRules] = useState<AgentPermissionRule[]>([]);
  const [vaultLocked, setVaultLocked] = useState(false);
  const [principal, setPrincipal] = useState<Principal | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [confirming, setConfirming] = useState<Record<string, boolean>>({});
  const [savingRole, setSavingRole] = useState<string | null>(null);
  const [savedRole, setSavedRole] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    const [matrix, me] = await Promise.allSettled([fetchPermissionsMatrix(), fetchMe()]);
    if (matrix.status === 'fulfilled') {
      setRules(matrix.value.rules ?? []);
      setVaultLocked(Boolean(matrix.value.vault_locked));
      setLoadError(null);
    } else {
      setLoadError(
        matrix.reason instanceof Error
          ? matrix.reason.message
          : 'Falha ao carregar a matriz de permissões.'
      );
    }
    if (me.status === 'fulfilled') setPrincipal(me.value);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const canManage = principal?.role === 'admin';

  const updateRule = (role: string, updater: (rule: AgentPermissionRule) => AgentPermissionRule) => {
    setRules((prev) => prev.map((rule) => (rule.agent_role === role ? updater(rule) : rule)));
    setDirty((prev) => ({ ...prev, [role]: true }));
    setErrors((prev) => ({ ...prev, [role]: '' }));
    if (savedRole === role) setSavedRole(null);
  };

  const saveRule = async (rule: AgentPermissionRule) => {
    setSavingRole(rule.agent_role);
    setErrors((prev) => ({ ...prev, [rule.agent_role]: '' }));
    try {
      const updated = await updateAgentPermissionRule(rule.agent_role, {
        mode: rule.mode,
        folder_scope: rule.folder_scope,
        capabilities: rule.capabilities,
      });
      setRules((prev) =>
        prev.map((item) => (item.agent_role === updated.agent_role ? updated : item))
      );
      setDirty((prev) => ({ ...prev, [rule.agent_role]: false }));
      setConfirming((prev) => ({ ...prev, [rule.agent_role]: false }));
      setSavedRole(rule.agent_role);
    } catch (err) {
      setErrors((prev) => ({
        ...prev,
        [rule.agent_role]:
          err instanceof Error ? err.message : 'Falha ao salvar a política do agente.',
      }));
    } finally {
      setSavingRole(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <Card
        title="Uso do computador"
        description="O que cada agente pode fazer no seu computador e no workspace."
        actions={
          <div className="flex items-center gap-2">
            <Badge tone={vaultLocked ? 'warning' : 'success'}>
              {vaultLocked ? 'Cofre travado' : 'Cofre aberto'}
            </Badge>
            <Laptop size={15} aria-hidden="true" className="text-[#8C877E]" />
          </div>
        }
      >
        <p className="m-0 text-[12px] leading-relaxed text-[#7A756C]">
          Cada alteração é versionada e fica registrada na auditoria do servidor. Agentes em
          <span className="mx-1 font-medium text-[#1E1D1B]">somente leitura</span> ou
          <span className="mx-1 font-medium text-[#1E1D1B]">bloqueados</span> não executam comandos,
          mesmo com a capacidade de terminal marcada.
        </p>
        {!canManage ? (
          <Alert tone="warning" title="Somente administrador" className="mt-3">
            Sua sessão pode consultar a matriz, mas não alterar as permissões.
          </Alert>
        ) : null}
        {vaultLocked ? (
          <p className="m-0 mt-3 inline-flex items-center gap-1.5 text-[11px] text-[#8A6A24]">
            <Lock size={12} aria-hidden="true" />
            O cofre está travado: desbloqueie na aba Segurança antes de liberar capacidades.
          </p>
        ) : null}
      </Card>

      {loadError ? (
        <Alert tone="danger" title="Matriz indisponível">
          {loadError}
        </Alert>
      ) : null}

      {loading ? (
        <p className="m-0 text-[12px] text-[#8C877E]" role="status">
          Carregando permissões…
        </p>
      ) : null}

      {!loading && !loadError && rules.length === 0 ? (
        <EmptyState
          title="Nenhum agente na matriz de permissões"
          description="As regras de sandbox aparecem aqui quando houver agentes cadastrados no backend."
          icon={<Laptop size={22} aria-hidden="true" />}
        />
      ) : null}

      {rules.map((rule) => {
        const busy = savingRole === rule.agent_role;
        const caps = enabledCapabilities(rule);
        return (
          <Card
            key={rule.agent_role}
            title={rule.proper_name || rule.agent_role}
            description={rule.agent_name || rule.agent_role}
            actions={
              <Badge tone={rule.mode === 'blocked' ? 'danger' : rule.mode === 'autonomous' ? 'warning' : 'neutral'}>
                {modeLabel(rule.mode)}
              </Badge>
            }
          >
            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Modo de execução" htmlFor={`agent-mode-${rule.agent_role}`}>
                  <SelectInput
                    id={`agent-mode-${rule.agent_role}`}
                    value={rule.mode}
                    disabled={!canManage || busy}
                    onChange={(event) =>
                      updateRule(rule.agent_role, (current) => ({
                        ...current,
                        mode: event.target.value as PermissionMode,
                      }))
                    }
                  >
                    {MODES.map((mode) => (
                      <option key={mode.value} value={mode.value}>
                        {mode.label}
                      </option>
                    ))}
                  </SelectInput>
                </Field>
                <Field label="Pasta / escopo" htmlFor={`agent-scope-${rule.agent_role}`}>
                  <TextInput
                    id={`agent-scope-${rule.agent_role}`}
                    value={rule.folder_scope}
                    disabled={!canManage || busy}
                    onChange={(event) =>
                      updateRule(rule.agent_role, (current) => ({
                        ...current,
                        folder_scope: event.target.value,
                      }))
                    }
                  />
                </Field>
              </div>

              <fieldset className="m-0 border-0 p-0">
                <legend className="mb-1.5 text-[12.5px] text-[#2C2A27]">Capacidades</legend>
                <div className="flex flex-wrap gap-1.5">
                  {CAPABILITIES.map((cap) => (
                    <Button
                      key={cap.key}
                      variant="chip"
                      size="sm"
                      active={Boolean(rule.capabilities[cap.key])}
                      disabled={!canManage || busy}
                      onClick={() =>
                        updateRule(rule.agent_role, (current) => ({
                          ...current,
                          capabilities: {
                            ...current.capabilities,
                            [cap.key]: !current.capabilities[cap.key],
                          },
                        }))
                      }
                    >
                      {cap.label}
                    </Button>
                  ))}
                </div>
              </fieldset>

              {confirming[rule.agent_role] ? (
                <Alert tone="warning" title="Confirmar alteração de permissões?">
                  <p className="m-0">
                    {rule.proper_name || rule.agent_role} · {modeLabel(rule.mode)} ·{' '}
                    {rule.folder_scope || 'sem escopo'}
                  </p>
                  <p className="m-0 mt-1">
                    Capacidades: {caps.length > 0 ? caps.join(', ') : 'nenhuma'}.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void saveRule(rule)}
                    >
                      {busy ? 'Gravando…' : 'Confirmar gravação'}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        setConfirming((prev) => ({ ...prev, [rule.agent_role]: false }))
                      }
                    >
                      Cancelar
                    </Button>
                  </div>
                </Alert>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant={dirty[rule.agent_role] ? 'primary' : 'secondary'}
                    size="sm"
                    disabled={!canManage || busy}
                    onClick={() =>
                      setConfirming((prev) => ({ ...prev, [rule.agent_role]: true }))
                    }
                  >
                    {busy ? 'Salvando…' : dirty[rule.agent_role] ? 'Revisar e salvar' : 'Salvar política'}
                  </Button>
                  {savedRole === rule.agent_role ? (
                    <span className="text-[11px] text-[#3A7D52]" role="status">
                      Salvo e registrado na auditoria.
                    </span>
                  ) : null}
                </div>
              )}

              {errors[rule.agent_role] ? (
                <Alert tone="danger" title="Falha ao salvar">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldAlert size={12} aria-hidden="true" />
                    {errors[rule.agent_role]}
                  </span>
                </Alert>
              ) : null}
            </div>
          </Card>
        );
      })}
    </div>
  );
}
