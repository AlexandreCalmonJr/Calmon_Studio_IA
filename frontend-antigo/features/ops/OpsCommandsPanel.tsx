import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Play, Search, Terminal, Zap } from 'lucide-react';
import { notify } from '../../shared/common/Toast';
import {
  executeControlPlaneCommand,
  fetchCommandHelp,
  fetchControlPlaneCapabilities,
  fetchControlPlaneCommands,
  resolveControlPlaneCommand,
  type CommandHelpGroup,
  type ControlPlaneCapabilities,
  type ControlPlaneCommands,
} from '../../services/api/opsCenter';
import { JsonBlock, OpsEmpty, OpsError, OpsLoading, OpsSection } from './OpsCommon';
import { Button } from '../../components/ui';

const RISK_ORDER: Record<string, number> = { write: 2, destructive: 3, external: 2, read: 0 };

export const OpsCommandsPanel: React.FC = () => {
  const [commands, setCommands] = useState<ControlPlaneCommands | null>(null);
  const [capabilities, setCapabilities] = useState<ControlPlaneCapabilities | null>(null);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<unknown>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [help, setHelp] = useState<CommandHelpGroup[] | null>(null);
  const [helpBusy, setHelpBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [commandsData, capabilitiesData] = await Promise.all([
        fetchControlPlaneCommands(),
        fetchControlPlaneCapabilities(),
      ]);
      setCommands(commandsData);
      setCapabilities(capabilitiesData);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar comandos.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const riskByCapability = useMemo(() => {
    const map = new Map<string, string>();
    capabilities?.capabilities.forEach((capability) => {
      if (capability.risk) map.set(capability.id, capability.risk);
    });
    return map;
  }, [capabilities]);

  const filtered = useMemo(() => {
    const list = commands?.commands || [];
    const needle = query.trim().toLowerCase();
    if (!needle) return list;
    return list.filter((command) =>
      [command.id, command.title, command.description, command.capabilityId]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(needle)
    );
  }, [commands, query]);

  const handleResolve = async (text: string) => {
    setBusyId(`resolve:${text}`);
    try {
      setResult(await resolveControlPlaneCommand(text));
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao resolver.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleExecute = async (id: string, text: string, risk: string) => {
    const requiresConfirmation = (RISK_ORDER[risk] ?? 0) > 0;
    if (requiresConfirmation && confirmingId !== id) {
      setConfirmingId(id);
      return;
    }
    setBusyId(`exec:${id}`);
    setConfirmingId(null);
    try {
      const outcome = await executeControlPlaneCommand(text);
      setResult(outcome);
      notify(`Comando executado: ${String(outcome?.status || 'ok')}.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao executar.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  if (loading) return <OpsLoading label="Carregando comandos e capacidades…" />;
  if (error) return <OpsError message={error} />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <OpsSection
        title="Catálogo de comandos"
        description={`${commands?.total ?? 0} comandos · ${capabilities?.total ?? 0} capacidades em ${
          capabilities?.namespaces.length ?? 0
        } namespace(s).`}
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={helpBusy}
            onClick={async () => {
              setHelpBusy(true);
              try {
                const data = await fetchCommandHelp();
                setHelp(data.groups || []);
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao carregar ajuda.', 'error');
              } finally {
                setHelpBusy(false);
              }
            }}
          >
            <Terminal size={13} /> Ajuda
          </Button>
        }
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Search size={15} />
          <input
            type="text"
            className="calmon-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar comando, descrição ou capacidade…"
            aria-label="Buscar comandos do Control Plane"
            style={{ flex: 1 }}
          />
        </div>
        {capabilities && capabilities.namespaces.length > 0 && (
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {capabilities.namespaces.map((namespace) => (
              <span key={namespace} className="badge badge-info">
                {namespace}
              </span>
            ))}
          </div>
        )}
        {help && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {help.length === 0 ? (
              <OpsEmpty>Ajuda indisponível.</OpsEmpty>
            ) : (
              help.map((group) => (
                <div key={group.group}>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600 }}>{group.group}</div>
                  <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                    {group.commands.map((command) => (
                      <li key={command.id}>
                        <code style={{ fontSize: '0.7rem' }}>{command.id}</code> — {command.title}
                        {command.universal ? ' (universal)' : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </div>
        )}
      </OpsSection>

      <OpsSection title="Comandos" description="Teste a resolução ou execute com confirmação para ações de escrita.">
        {filtered.length === 0 ? (
          <OpsEmpty>Nenhum comando encontrado.</OpsEmpty>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {filtered.map((command) => {
              const risk = (command.capabilityId && riskByCapability.get(command.capabilityId)) || 'read';
              const example = command.examples?.[0] || command.title;
              const isBusy = busyId === `exec:${command.id}` || busyId === `resolve:${example}`;
              return (
                <li
                  key={command.id}
                  style={{
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '8px',
                    padding: '8px 10px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <Terminal size={13} />
                    <strong style={{ fontSize: '0.8rem' }}>{command.title}</strong>
                    <code style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{command.id}</code>
                    <span className={`badge ${risk === 'read' ? 'badge-success' : 'badge-warning'}`}>{risk}</span>
                    {command.universal && <span className="badge badge-purple">universal</span>}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{command.description}</div>
                  {command.examples && command.examples.length > 0 && (
                    <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                      {command.examples.slice(0, 3).map((exampleText) => (
                        <Button
                          key={exampleText}
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => void handleResolve(exampleText)}
                        >
                          <Search size={11} /> {exampleText}
                        </Button>
                      ))}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handleResolve(example)}
                    >
                      <Zap size={12} /> Testar
                    </Button>
                    <Button
                      type="button"
                      variant={confirmingId === command.id ? 'danger' : 'primary'}
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handleExecute(command.id, example, risk)}
                    >
                      <Play size={12} /> {confirmingId === command.id ? 'Confirmar execução' : 'Executar'}
                    </Button>
                    {confirmingId === command.id && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setConfirmingId(null)}
                      >
                        Cancelar
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </OpsSection>

      {result !== null && (
        <OpsSection
          title="Resultado"
          actions={
            <Button type="button"
              variant="ghost"
              size="sm" onClick={() => setResult(null)}>
              Limpar
            </Button>
          }
        >
          <JsonBlock value={result} />
        </OpsSection>
      )}
    </div>
  );
};
