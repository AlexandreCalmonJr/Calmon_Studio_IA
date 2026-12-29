import React from 'react';
import {
  Activity,
  Cpu,
  HardDrive,
  ListOrdered,
  MemoryStick,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { Alert, Badge, Button, Stat, StatGrid } from '../../components/ui';
import {
  DataTable,
  Page,
  PageHeader,
  Section,
  type DataTableColumn,
} from '../../components/ui/layout';
import type { SystemResourceUsage } from '../../services/api/system';
import type { SystemHealth } from '../../types';
import { ServerLogsView } from '../logs/ServerLogsView';
import { RuntimeMetricsPanel } from '../settings/sections/RuntimeMetricsPanel';
import { UsageAnalyticsView } from '../usage/UsageAnalyticsView';
import { buildHealthRows, overallHealth, type HealthRow } from './health';

export interface MonitoringViewProps {
  health: SystemHealth | null;
  healthLoading: boolean;
  healthError: string | null;
  systemResources: SystemResourceUsage | null;
  onNavigate?: (tab: string) => void;
}

const percent = (value?: number | null): string =>
  typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value)}%` : '—';

const integer = (value?: number | null): string =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.round(value).toLocaleString('pt-BR')
    : '—';

const healthColumns: Array<DataTableColumn<HealthRow>> = [
  {
    key: 'component',
    header: 'Componente',
    render: (row) => row.component,
  },
  {
    key: 'state',
    header: 'Estado',
    align: 'end',
    render: (row) => <Badge tone={row.tone}>{row.state}</Badge>,
  },
];

/**
 * Agregador de Monitoring: saúde do servidor, recursos do anfitrião, runtime,
 * sidecar Python, uso de modelos e logs. Cada bloco reutiliza o painel real já
 * existente; esta página apenas compõe a moldura do kit.
 */
export const MonitoringView: React.FC<MonitoringViewProps> = ({
  health,
  healthLoading,
  healthError,
  systemResources,
  onNavigate,
}) => {
  const overview = overallHealth(health, healthLoading);
  const resources = systemResources;
  const diskAvailable = Boolean(resources && resources.disk_total_gb > 0);

  return (
    <Page width="catalog">
      <PageHeader
        icon={<Activity size={18} aria-hidden />}
        title="Monitoramento"
        subtitle="Saúde do servidor, recursos do anfitrião, runtime, workers Python, uso de modelos e logs em um só lugar."
        meta={[
          <Badge key="health" tone={overview.tone}>
            {overview.label}
          </Badge>,
          'Recursos a cada 60 s',
          'Runtime a cada 15 s',
        ]}
        actions={
          onNavigate ? (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => onNavigate('usage')}
              >
                Uso & custos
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
          {healthError} — os indicadores abaixo não são substituídos por valores fictícios.
        </Alert>
      )}

      <Section
        panel
        title="Recursos do anfitrião"
        subtitle="Leitura real de CPU, RAM, disco e fila devolvida por /api/v1/system/resources."
      >
        {!resources && <p role="status">Aguardando métricas do servidor…</p>}
        <StatGrid>
          <Stat
            label="CPU"
            value={percent(resources?.cpu_percent)}
            hint="Uso médio do processador"
            icon={<Cpu size={14} aria-hidden />}
          />
          <Stat
            label="RAM"
            value={percent(resources?.ram_percent)}
            hint={
              resources
                ? `${integer(resources.ram_used_mb)} MB de ${integer(resources.ram_total_mb)} MB`
                : 'Sem leitura'
            }
            icon={<MemoryStick size={14} aria-hidden />}
          />
          <Stat
            label="Disco"
            value={diskAvailable ? percent(resources?.disk_percent) : '—'}
            hint={
              diskAvailable
                ? `${resources?.disk_free_gb} GB livres de ${resources?.disk_total_gb} GB`
                : 'Leitura de disco indisponível neste ambiente'
            }
            icon={<HardDrive size={14} aria-hidden />}
          />
          <Stat
            label="Fila de inferência"
            value={resources ? `${resources.inference_queue_active} ativa(s)` : '—'}
            hint={resources ? `${resources.inference_queue_waiting} aguardando` : 'Sem leitura'}
            icon={<ListOrdered size={14} aria-hidden />}
          />
          <Stat
            label="Throttle de recursos"
            value={resources ? (resources.is_throttled ? 'Ativo' : 'Inativo') : '—'}
            hint="Limitação aplicada pelo backend"
            icon={<ShieldCheck size={14} aria-hidden />}
          />
          <Stat
            label="Modo offline"
            value={resources ? (resources.offline_mode_active ? 'Ativo' : 'Inativo') : '—'}
            hint="Isolamento de rede do runtime"
            icon={<WifiOff size={14} aria-hidden />}
          />
        </StatGrid>
      </Section>

      <Section
        panel
        title="Saúde do servidor"
        subtitle="Componentes reportados por /api/v1/system/health."
      >
        <DataTable
          label="Componentes de saúde do servidor"
          rows={buildHealthRows(health)}
          columns={healthColumns}
          getRowKey={(row) => row.id}
          emptyMessage="O backend ainda não respondeu com o estado dos componentes."
        />
      </Section>

      <RuntimeMetricsPanel />

      <Section
        title="Uso, tokens e custos"
        subtitle="Telemetria real de inferências, hardware e cotas por conta."
      >
        <UsageAnalyticsView embedded />
      </Section>

      <Section
        title="Métricas de modelo & logs"
        subtitle="Latência, taxa de sucesso, histórico de inferências e stream de logs do servidor."
      >
        <ServerLogsView embedded />
      </Section>
    </Page>
  );
};
