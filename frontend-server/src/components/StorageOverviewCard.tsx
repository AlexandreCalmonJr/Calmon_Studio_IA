import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Database, Download, HardDrive, RefreshCw } from 'lucide-react';
import { fetchSystemResources, type SystemResources } from '../lib/models';
import {
  createBrainBackup,
  createSystemBackup,
  fetchBrainInfo,
  formatBytes,
  type BrainInfoResponse,
} from '../lib/storage';
import { Alert, Badge, Button, Card, Spinner } from './ui';

function InfoRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[12px]">
      <span className="text-[#7A756C]">{label}</span>
      <span className="min-w-0 break-all text-right text-[#2C2A27]">{value}</span>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] px-3 py-2">
      <p className="m-0 text-[10.5px] uppercase tracking-wide text-[#8C877E]">{label}</p>
      <p className="m-0 text-[15px] font-semibold text-[#1E1D1B]">{value}</p>
      {hint ? <p className="m-0 text-[10.5px] text-[#9A948A]">{hint}</p> : null}
    </div>
  );
}

/**
 * Uso real de armazenamento: disco do anfitrião, banco do cérebro, backups e
 * informações do SQLite ativo, com as ações reais de backup.
 */
export function StorageOverviewCard() {
  const [info, setInfo] = useState<BrainInfoResponse | null>(null);
  const [resources, setResources] = useState<SystemResources | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<'system' | 'brain' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [infoRes, resourcesRes] = await Promise.allSettled([
      fetchBrainInfo(),
      fetchSystemResources(),
    ]);
    if (infoRes.status === 'fulfilled') {
      setInfo(infoRes.value);
      setError(null);
    } else {
      setError(
        infoRes.reason instanceof Error
          ? infoRes.reason.message
          : 'Falha ao consultar o armazenamento.'
      );
    }
    if (resourcesRes.status === 'fulfilled') setResources(resourcesRes.value);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (kind: 'system' | 'brain', task: () => Promise<string>) => {
    if (action) return;
    setAction(kind);
    setError(null);
    setNotice(null);
    try {
      setNotice(await task());
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível concluir a ação.');
    } finally {
      setAction(null);
    }
  };

  const diskAvailable = Boolean(resources && (resources.disk_total_gb ?? 0) > 0);
  const busy = action !== null;

  return (
    <Card
      title="Uso de armazenamento"
      description="Disco real do anfitrião, banco do cérebro e backups registrados."
      actions={
        <div className="flex items-center gap-2">
          <Badge tone="accent">
            {info?.mode === 'docker_postgres' ? 'PostgreSQL + pgvector' : 'SQLite WAL'}
          </Badge>
          <Button
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={() => void load()}
            aria-label="Atualizar armazenamento"
            icon={
              loading ? (
                <Spinner label="Atualizando" className="h-3 w-3" />
              ) : (
                <RefreshCw size={13} aria-hidden="true" />
              )
            }
          />
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          <Stat
            label="Disco em uso"
            value={diskAvailable ? `${resources?.disk_percent}%` : 'indisponível'}
            hint={
              diskAvailable
                ? `${resources?.disk_free_gb} GB livres de ${resources?.disk_total_gb} GB`
                : 'Leitura de disco indisponível'
            }
          />
          <Stat
            label="Banco do cérebro"
            value={formatBytes(info?.db_size_bytes)}
            hint="Tamanho em disco do SQLite ativo"
          />
          <Stat
            label="Backups"
            value={typeof info?.backups_count === 'number' ? String(info.backups_count) : 'indisponível'}
            hint="Backups SQLite registrados"
          />
          <Stat
            label="Workspace ativo"
            value={info?.active_workspace_name || info?.active_workspace_slug || 'indisponível'}
            hint={info?.active_workspace_slug ?? undefined}
          />
        </div>

        <div className="flex flex-col gap-2 rounded-xl border border-[#EAE6DF] bg-white p-3">
          <InfoRow label="Motor do banco" value={info?.database_engine ?? 'indisponível'} />
          <InfoRow
            label="Journal mode"
            value={(info?.journal_mode ?? 'indisponível').toString().toUpperCase()}
          />
          <InfoRow label="Versão do schema" value={info?.schema_version ?? 'indisponível'} />
          <InfoRow
            label="Caminho do banco"
            value={<code className="text-[11px]">{info?.storage_path ?? 'indisponível'}</code>}
          />
        </div>

        {error ? (
          <Alert tone="danger" title="Armazenamento indisponível">
            {error}
          </Alert>
        ) : null}
        {notice ? <Alert tone="success">{notice}</Alert> : null}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() =>
              void run('system', async () => {
                const result = await createSystemBackup();
                return `Backup do sistema gerado (${result.status}).`;
              })
            }
            icon={<Download size={13} aria-hidden="true" />}
          >
            {action === 'system' ? 'Gerando…' : 'Backup do sistema'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() =>
              void run('brain', async () => {
                const result = await createBrainBackup();
                return result.message;
              })
            }
            icon={<Database size={13} aria-hidden="true" />}
          >
            {action === 'brain' ? 'Salvando…' : 'Backup do cérebro'}
          </Button>
          <span className="inline-flex items-center gap-1 text-[11px] text-[#8C877E]">
            <HardDrive size={12} aria-hidden="true" />
            Backups ficam no diretório de dados local.
          </span>
        </div>
      </div>
    </Card>
  );
}
