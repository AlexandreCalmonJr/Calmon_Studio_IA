import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Database,
  Download,
  FileArchive,
  HardDrive,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { Alert, Badge, Button, Stat, StatGrid } from '../../components/ui';
import {
  DataTable,
  Page,
  PageHeader,
  Section,
  Toolbar,
  type DataTableColumn,
} from '../../components/ui/layout';
import {
  createSqliteBackupApi,
  downloadDualModeBundleZipApi,
  exportBrainPackApi,
  fetchBrainInfoApi,
  fetchBrainSchemaApi,
  importBrainPackApi,
  type BrainInfoResponse,
  type BrainSchemaResponse,
} from '../../services/api/brainServer';
import { createSystemBackup, type SystemResourceUsage } from '../../services/api/system';
import { DEFAULT_DEPLOYMENT_OPTIONS } from '../../services/brain/brainArchitectureEngine';
import { notify } from '../../shared/common/Toast';
import { TeamQuotasSection } from '../usage/TeamQuotasSection';
import { formatBytes, formatGb } from './format';
import styles from './StorageView.module.css';

export interface StorageViewProps {
  systemResources: SystemResourceUsage | null;
  onNavigate?: (tab: string) => void;
}

type StorageAction = 'system-backup' | 'brain-backup' | 'export-pack' | 'import-pack' | 'bundle';

interface InfoRow {
  id: string;
  label: string;
  value: React.ReactNode;
}

interface SchemaRow {
  table: string;
  rows: number;
}

const infoColumns: Array<DataTableColumn<InfoRow>> = [
  { key: 'label', header: 'Indicador', render: (row) => row.label },
  { key: 'value', header: 'Valor', align: 'end', render: (row) => row.value },
];

const schemaColumns: Array<DataTableColumn<SchemaRow>> = [
  {
    key: 'table',
    header: 'Tabela',
    render: (row) => <code className="ds-mono">{row.table}</code>,
  },
  {
    key: 'rows',
    header: 'Linhas',
    align: 'end',
    render: (row) => row.rows.toLocaleString('pt-BR'),
  },
];

/**
 * Agregador de Storage & Backup: uso de disco, banco SQLite, backups,
 * schema/pgvector, cotas e exportação, reaproveitando as ações existentes.
 */
export const StorageView: React.FC<StorageViewProps> = ({ systemResources, onNavigate }) => {
  const [brainInfo, setBrainInfo] = useState<BrainInfoResponse | null>(null);
  const [schema, setSchema] = useState<BrainSchemaResponse | null>(null);
  const [backupCount, setBackupCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [action, setAction] = useState<StorageAction | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadStorage = useCallback(async () => {
    setLoading(true);
    const [infoResult, schemaResult] = await Promise.allSettled([
      fetchBrainInfoApi(),
      fetchBrainSchemaApi(),
    ]);
    if (infoResult.status === 'fulfilled') {
      setBrainInfo(infoResult.value);
      setBackupCount(infoResult.value.backups_count ?? null);
    }
    if (schemaResult.status === 'fulfilled') {
      setSchema(schemaResult.value);
    }
    if (infoResult.status === 'rejected' || schemaResult.status === 'rejected') {
      const reason =
        infoResult.status === 'rejected'
          ? infoResult.reason
          : schemaResult.status === 'rejected'
            ? schemaResult.reason
            : null;
      setLoadError(
        reason instanceof Error ? reason.message : 'Falha ao consultar o armazenamento.',
      );
    } else {
      setLoadError(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadStorage();
  }, [loadStorage]);

  const runAction = async (kind: StorageAction, task: () => Promise<string>) => {
    if (action) return;
    setAction(kind);
    setActionError(null);
    try {
      notify(await task(), 'success');
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Não foi possível concluir a ação.';
      setActionError(message);
      notify(message, 'error');
    } finally {
      setAction(null);
    }
  };

  const handleSystemBackup = () =>
    runAction('system-backup', async () => {
      const result = await createSystemBackup();
      return `Backup do sistema gerado (${result.status}).`;
    });

  const handleBrainBackup = () =>
    runAction('brain-backup', async () => {
      const result = await createSqliteBackupApi();
      setBackupCount(result.backups.length);
      return result.message;
    });

  const handleExportPack = () =>
    runAction('export-pack', async () => {
      const pack = await exportBrainPackApi();
      const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `calmon-brain-pack-${new Date().toISOString().slice(0, 10)}.calmon-pack.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      return 'Pacote .calmon-pack exportado.';
    });

  const handleImportPack = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await runAction('import-pack', async () => {
      const parsed: unknown = JSON.parse(await file.text());
      const result = await importBrainPackApi(parsed);
      await loadStorage();
      return result.message;
    });
  };

  const handleDownloadBundle = () =>
    runAction('bundle', async () => {
      await downloadDualModeBundleZipApi(DEFAULT_DEPLOYMENT_OPTIONS);
      return 'Stack poliglota (.zip) baixada.';
    });

  const diskAvailable = Boolean(systemResources && systemResources.disk_total_gb > 0);
  const databaseRows: InfoRow[] = [
    {
      id: 'engine',
      label: 'Motor do banco',
      value: brainInfo?.database_engine || schema?.mode || '—',
    },
    {
      id: 'journal',
      label: 'Journal mode',
      value:
        (brainInfo?.journal_mode || schema?.journal_mode || '—').toString().toUpperCase(),
    },
    {
      id: 'path',
      label: 'Caminho do banco',
      value: (
        <code className="ds-mono">
          {brainInfo?.storage_path || schema?.storage_path || '—'}
        </code>
      ),
    },
    {
      id: 'size',
      label: 'Tamanho em disco',
      value: formatBytes(brainInfo?.db_size_bytes ?? schema?.db_size_bytes),
    },
    {
      id: 'backups',
      label: 'Backups registrados',
      value: backupCount ?? '—',
    },
    {
      id: 'schema',
      label: 'Versão do schema',
      value: schema?.schema_version || brainInfo?.schema_version || '—',
    },
    {
      id: 'workspace',
      label: 'Workspace ativo',
      value: brainInfo?.active_workspace_name || brainInfo?.active_workspace_slug || '—',
    },
  ];

  const busy = action !== null;

  return (
    <Page width="catalog">
      <PageHeader
        icon={<HardDrive size={18} aria-hidden />}
        title="Armazenamento & Backup"
        subtitle="Uso de disco, banco SQLite, backups, schema vetorial, cotas e exportação de dados."
        meta={[
          <Badge key="engine" tone="accent">
            {schema?.mode === 'docker_postgres' ? 'PostgreSQL + pgvector' : 'SQLite WAL'}
          </Badge>,
          schema?.schema_version ? `Schema ${schema.schema_version}` : null,
          formatBytes(brainInfo?.db_size_bytes ?? schema?.db_size_bytes),
        ]}
        actions={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void loadStorage()}
            disabled={loading}
          >
            <RefreshCw size={13} className={loading ? 'spin' : ''} aria-hidden />
            <span>{loading ? 'Atualizando…' : 'Atualizar'}</span>
          </Button>
        }
      />

      {loadError && (
        <Alert tone="warning" title="Armazenamento parcialmente indisponível">
          {loadError}
        </Alert>
      )}
      {actionError && (
        <Alert tone="danger" title="Ação não concluída">
          {actionError}
        </Alert>
      )}

      <Section
        panel
        title="Uso de armazenamento"
        subtitle="Disco real do anfitrião e tamanho do banco do cérebro."
      >
        {!systemResources && <p role="status">Aguardando métricas do servidor…</p>}
        <StatGrid>
          <Stat
            label="Disco em uso"
            value={diskAvailable ? `${systemResources?.disk_percent}%` : '—'}
            hint={
              diskAvailable
                ? `${formatGb(systemResources?.disk_free_gb)} livres de ${formatGb(systemResources?.disk_total_gb)}`
                : 'Leitura de disco indisponível neste ambiente'
            }
          />
          <Stat
            label="Banco do cérebro"
            value={formatBytes(brainInfo?.db_size_bytes ?? schema?.db_size_bytes)}
            hint={brainInfo?.storage_path || schema?.storage_path || 'Caminho ainda não informado'}
          />
          <Stat
            label="Backups"
            value={backupCount ?? '—'}
            hint="Backups SQLite registrados pelo cérebro"
          />
          <Stat
            label="Tabelas"
            value={schema ? schema.tables.length : '—'}
            hint={
              schema
                ? `${schema.tables.reduce((sum, table) => sum + table.rows, 0).toLocaleString('pt-BR')} linhas no total`
                : 'Schema ainda não consultado'
            }
          />
        </StatGrid>
      </Section>

      <Section
        panel
        title="Banco SQLite & backups"
        subtitle="Persistência local em WAL; backup físico do sistema e backup do cérebro."
      >
        <DataTable
          label="Informações do banco e backups"
          rows={databaseRows}
          columns={infoColumns}
          getRowKey={(row) => row.id}
          emptyMessage="Sem informações do banco até o cérebro responder."
        />

        <Toolbar label="Ações de backup do banco">
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => void handleSystemBackup()}
            disabled={busy}
          >
            <Download size={13} aria-hidden />
            <span>{action === 'system-backup' ? 'Gerando…' : 'Backup do sistema'}</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleBrainBackup()}
            disabled={busy}
          >
            <Database size={13} aria-hidden />
            <span>{action === 'brain-backup' ? 'Salvando…' : 'Backup do cérebro'}</span>
          </Button>
          {onNavigate && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onNavigate('server_logs')}
            >
              <span>Ver logs & exportar auditoria</span>
            </Button>
          )}
        </Toolbar>
      </Section>

      <Section
        panel
        title="Schema do banco"
        subtitle={
          schema
            ? `${schema.mode} · ${schema.journal_mode.toUpperCase()} · ${schema.storage_path}`
            : 'Tabelas e contagem de linhas do banco ativo.'
        }
      >
        <DataTable
          label="Tabelas do schema do banco ativo"
          rows={schema?.tables ?? []}
          columns={schemaColumns}
          getRowKey={(row) => row.table}
          emptyMessage="Schema indisponível até o cérebro responder."
        />
      </Section>

      <TeamQuotasSection />

      <Section
        panel
        title="Exportação & portabilidade"
        subtitle="Leve o cérebro entre instalações sem exportar chaves de API."
      >
        <Toolbar label="Ações de exportação e portabilidade">
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={() => void handleExportPack()}
            disabled={busy}
          >
            <Download size={13} aria-hidden />
            <span>{action === 'export-pack' ? 'Exportando…' : 'Exportar .calmon-pack'}</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy}
          >
            <Upload size={13} aria-hidden />
            <span>{action === 'import-pack' ? 'Importando…' : 'Importar .calmon-pack'}</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleDownloadBundle()}
            disabled={busy}
          >
            <FileArchive size={13} aria-hidden />
            <span>{action === 'bundle' ? 'Empacotando…' : 'Baixar stack poliglota (.zip)'}</span>
          </Button>
        </Toolbar>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,.calmon-pack.json"
          onChange={(event) => void handleImportPack(event)}
          className={styles.hiddenInput}
          tabIndex={-1}
        />
        <p className="ds-muted">
          A importação substitui o conteúdo do cérebro ativo conforme o pacote escolhido. Chaves de
          API nunca são incluídas na exportação.
        </p>
      </Section>
    </Page>
  );
};
