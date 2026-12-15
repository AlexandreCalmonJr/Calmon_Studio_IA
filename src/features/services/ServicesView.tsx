import React, { useCallback, useEffect, useState } from 'react';
import { Database, RefreshCw, Server } from 'lucide-react';
import { Alert, Badge, Button } from '../../components/ui';
import {
  DataTable,
  Page,
  PageHeader,
  Section,
  type DataTableColumn,
} from '../../components/ui/layout';
import { fetchBrainInfoApi, type BrainInfoResponse } from '../../services/api/brainServer';
import type { SystemHealth } from '../../types';
import { BrainInfraRuntimePanel } from '../brain/BrainInfraRuntimePanel';
import { BrainMcpPanel } from '../brain/BrainMcpPanel';
import { BrainPythonLanesPanel } from '../brain/BrainPythonLanesPanel';
import { buildHealthRows, overallHealth, type HealthRow } from '../monitoring/health';
import { PythonSidecarCard } from '../settings/PythonSidecarCard';
import { formatBytes } from '../storage/format';

export interface ServicesViewProps {
  health: SystemHealth | null;
  healthLoading: boolean;
  healthError: string | null;
  onNavigate?: (tab: string) => void;
}

interface BrainRow {
  id: string;
  label: string;
  value: React.ReactNode;
}

const healthColumns: Array<DataTableColumn<HealthRow>> = [
  { key: 'component', header: 'Componente', render: (row) => row.component },
  {
    key: 'state',
    header: 'Estado',
    align: 'end',
    render: (row) => <Badge tone={row.tone}>{row.state}</Badge>,
  },
];

const brainColumns: Array<DataTableColumn<BrainRow>> = [
  { key: 'label', header: 'Indicador', render: (row) => row.label },
  { key: 'value', header: 'Valor', align: 'end', render: (row) => row.value },
];

/**
 * Agregador de Services: estado dos serviços locais (Node/Express, sidecar
 * Python, SQLite, workers e gateway MCP) reaproveitando os painéis existentes.
 */
export const ServicesView: React.FC<ServicesViewProps> = ({
  health,
  healthLoading,
  healthError,
  onNavigate,
}) => {
  const overview = overallHealth(health, healthLoading);
  const [brainInfo, setBrainInfo] = useState<BrainInfoResponse | null>(null);
  const [brainLoading, setBrainLoading] = useState(true);
  const [brainError, setBrainError] = useState<string | null>(null);

  const loadBrain = useCallback(async () => {
    setBrainLoading(true);
    try {
      setBrainInfo(await fetchBrainInfoApi());
      setBrainError(null);
    } catch (error) {
      setBrainError(
        error instanceof Error ? error.message : 'Falha ao consultar o servidor do cérebro.',
      );
    } finally {
      setBrainLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBrain();
  }, [loadBrain]);

  const databaseOnline = brainInfo?.services.database === 'online';
  const brainRows: BrainRow[] = brainInfo
    ? [
        {
          id: 'engine',
          label: 'Motor do banco',
          value: brainInfo.database_engine,
        },
        {
          id: 'status',
          label: 'Serviço do banco',
          value: (
            <Badge tone={databaseOnline ? 'success' : 'danger'}>
              {databaseOnline ? 'Online' : 'Offline'}
            </Badge>
          ),
        },
        {
          id: 'journal',
          label: 'Journal mode',
          value: brainInfo.journal_mode ? brainInfo.journal_mode.toUpperCase() : '—',
        },
        {
          id: 'path',
          label: 'Caminho do banco',
          value: <code className="ds-mono">{brainInfo.storage_path || '—'}</code>,
        },
        {
          id: 'size',
          label: 'Tamanho em disco',
          value: formatBytes(brainInfo.db_size_bytes),
        },
        {
          id: 'backups',
          label: 'Backups registrados',
          value:
            typeof brainInfo.backups_count === 'number' ? brainInfo.backups_count : '—',
        },
        {
          id: 'workspace',
          label: 'Workspace ativo',
          value: brainInfo.active_workspace_name || brainInfo.active_workspace_slug || '—',
        },
      ]
    : [];

  return (
    <Page width="catalog">
      <PageHeader
        icon={<Server size={18} aria-hidden />}
        title="Serviços"
        subtitle="Estado dos serviços locais: Núcleo Node/Express, sidecar Python, banco SQLite, workers e gateway MCP."
        meta={[
          <Badge key="health" tone={overview.tone}>
            {overview.label}
          </Badge>,
          'Dados reais desta instância',
        ]}
        actions={
          onNavigate ? (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => onNavigate('brain_server')}
              >
                Cérebro & dados
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => onNavigate('server_logs')}
              >
                Logs do servidor
              </Button>
            </>
          ) : undefined
        }
      />

      {healthError && (
        <Alert tone="danger" title="Falha ao consultar a saúde do sistema">
          {healthError}
        </Alert>
      )}

      <Section
        panel
        title="Núcleo do aplicativo (Node/Express)"
        subtitle="Componentes reportados por /api/v1/system/health."
      >
        {healthLoading && !health && <p role="status">Consultando componentes…</p>}
        <DataTable
          label="Componentes do núcleo Node/Express"
          rows={buildHealthRows(health)}
          columns={healthColumns}
          getRowKey={(row) => row.id}
          emptyMessage="O backend ainda não respondeu com o estado dos componentes."
        />
      </Section>

      <Section
        title="Servidor Python (sidecar)"
        subtitle="Supervisor do processo Python usado por voz, embeddings e ferramentas."
      >
        <PythonSidecarCard />
      </Section>

      <Section
        panel
        title="Banco de dados SQLite"
        subtitle="Persistência local do cérebro, em WAL, e seus backups."
        actions={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void loadBrain()}
            disabled={brainLoading}
            aria-label="Atualizar informações do banco SQLite"
          >
            <RefreshCw size={13} className={brainLoading ? 'spin' : ''} aria-hidden />
            <span>{brainLoading ? 'Atualizando…' : 'Atualizar'}</span>
          </Button>
        }
      >
        {brainError && (
          <Alert tone="warning" title="Banco indisponível">
            {brainError}
          </Alert>
        )}
        {brainLoading && !brainInfo && <p role="status">Consultando o banco…</p>}
        <DataTable
          label="Informações do banco SQLite"
          rows={brainRows}
          columns={brainColumns}
          getRowKey={(row) => row.id}
          emptyMessage="Sem informações do banco até o cérebro responder."
        />
        {onNavigate && (
          <div className="ds-inline">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => onNavigate('storage')}
            >
              <Database size={13} aria-hidden />
              <span>Gerenciar backup & armazenamento</span>
            </Button>
          </div>
        )}
      </Section>

      <BrainPythonLanesPanel />
      <BrainMcpPanel />
      <BrainInfraRuntimePanel />
    </Page>
  );
};
