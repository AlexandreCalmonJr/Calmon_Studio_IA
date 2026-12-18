import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Database, HardDrive, Layers, RefreshCw, ShieldCheck } from 'lucide-react';
import { fetchInfraDiagnostics, type InfraDiagnostics } from '../lib/system';
import { Alert, Button, Card, Spinner } from './ui';

function Subsystem({
  icon,
  title,
  label,
  detail,
}: {
  icon: ReactNode;
  title: string;
  label: string;
  detail: string;
}) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] px-3 py-2">
      <span className="inline-flex items-center gap-1.5 text-[10.5px] uppercase tracking-wide text-[#8C877E]">
        {icon}
        {title}
      </span>
      <span className="text-[13px] font-semibold text-[#1E1D1B]">{label}</span>
      <span className="text-[10.5px] leading-relaxed text-[#7A756C]">{detail}</span>
    </div>
  );
}

/**
 * Diagnóstico somente-leitura dos subsistemas plugáveis do cérebro
 * (banco, fila, armazenamento e sandbox) via /brain/infra/diagnostics.
 */
export function InfraDiagnosticsCard() {
  const [diag, setDiag] = useState<InfraDiagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDiag(await fetchInfraDiagnostics());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar diagnósticos.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card
      title="Infraestrutura & serviços"
      description="Drivers ativos do cérebro: banco, fila durável, armazenamento e sandbox."
      actions={
        <Button
          variant="ghost"
          size="sm"
          disabled={loading}
          onClick={() => void load()}
          aria-label="Atualizar diagnóstico de infraestrutura"
          icon={
            loading ? (
              <Spinner label="Atualizando" className="h-3 w-3" />
            ) : (
              <RefreshCw size={13} aria-hidden="true" />
            )
          }
        />
      }
    >
      {error ? (
        <Alert tone="danger" title="Infraestrutura indisponível">
          {error}
        </Alert>
      ) : loading && !diag ? (
        <div className="flex items-center gap-2 text-[12px] text-[#8C877E]" role="status">
          <Spinner label="Carregando infraestrutura" />
          Carregando diagnósticos…
        </div>
      ) : diag ? (
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          <Subsystem
            icon={<Database size={12} aria-hidden="true" />}
            title="Motor de banco de dados"
            label={diag.database.engine_label}
            detail={
              diag.database.postgres_configured
                ? `pgvector: ${diag.database.pgvector_ready ? 'ativo' : 'pendente'} · ${
                    diag.database.postgres_reachable === true
                      ? 'conectado'
                      : diag.database.postgres_reachable === false
                        ? 'inacessível'
                        : 'não sondado'
                  }`
                : `busy_timeout ${diag.database.sqlite_busy_timeout_ms ?? '—'} ms · ${
                    diag.database.composite_indexes_count ?? 0
                  } índices · ${diag.database.recoverable_runs_count ?? 0} retomável(is)`
            }
          />
          <Subsystem
            icon={<Layers size={12} aria-hidden="true" />}
            title="Fila durável"
            label={diag.queue.driver_label}
            detail={
              diag.queue.redis_configured
                ? `Redis: ${
                    diag.queue.redis_reachable === true
                      ? `online (${diag.queue.redis_latency_ms ?? 1} ms)`
                      : diag.queue.redis_reachable === false
                        ? 'fallback SQLite'
                        : 'configurado'
                  } · ${diag.queue.active_lanes ?? 0} faixa(s)`
                : `${diag.queue.active_lanes ?? 0} faixa(s) ativa(s) · ${
                    diag.queue.total_executed ?? 0
                  } job(s) · ${diag.queue.pending_jobs ?? 0} pendente(s)`
            }
          />
          <Subsystem
            icon={<HardDrive size={12} aria-hidden="true" />}
            title="Armazenamento de objetos"
            label={diag.storage.mode_label}
            detail={
              diag.storage.bucket
                ? `Bucket: ${diag.storage.bucket} · SigV4: ${
                    diag.storage.sigv4_enabled ? 'ativo' : 'pendente'
                  } · ${diag.storage.remote_synced_count ?? 0} sync(s)`
                : `Confinado em ${diag.storage.base_dir ?? '.calmon-brain/artifacts'} · ${
                    diag.storage.multi_replica_ready ? 'multi-réplica pronto' : 'réplica única'
                  }`
            }
          />
          <Subsystem
            icon={<ShieldCheck size={12} aria-hidden="true" />}
            title="Sandbox & containers"
            label={diag.sandbox.driver_label}
            detail={
              diag.sandbox.docker_available === true
                ? `Docker Engine v${diag.sandbox.docker_version || 'ativo'} · imagem ${
                    diag.sandbox.docker_image || 'node:22-alpine'
                  }`
                : diag.sandbox.docker_available === false
                  ? `Host sem daemon Docker · modo local confinado (${
                      diag.sandbox.allowlisted_binaries?.length ?? 0
                    } binários)`
                  : `Allowlist: ${diag.sandbox.allowlisted_binaries?.join(', ') || '—'} · timeout ${
                      diag.sandbox.max_timeout_ms ?? '—'
                    } ms`
            }
          />
        </div>
      ) : null}
    </Card>
  );
}
