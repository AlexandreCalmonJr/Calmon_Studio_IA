import { useCallback, useEffect, useState } from 'react';
import { Activity, RefreshCw, Server } from 'lucide-react';
import { fetchSystemResources, type SystemResources } from '../lib/models';
import {
  fetchOnboardingStatus,
  fetchSidecarStatus,
  fetchSystemHealth,
  type HealthResponse,
  type OnboardingStatus,
  type SidecarStatus,
} from '../lib/system';
import { McpServersCard } from './McpServersCard';
import { RuntimeMetricsCard } from './RuntimeMetricsCard';
import { LiveSessionsCard } from './LiveSessionsCard';
import { InfraDiagnosticsCard } from './InfraDiagnosticsCard';
import { PythonRuntimeCard } from './PythonRuntimeCard';
import { Alert, Badge, Button, Card, Spinner } from './ui';

interface Diagnostics {
  health: HealthResponse | null;
  resources: SystemResources | null;
  sidecar: SidecarStatus | null;
  onboarding: OnboardingStatus | null;
}

function HealthRow({ label, value, tone }: { label: string; value: string; tone: 'success' | 'warning' | 'neutral' }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[12px]">
      <span className="text-[#7A756C]">{label}</span>
      <Badge tone={tone} className="min-w-0 break-all text-right">
        {value}
      </Badge>
    </div>
  );
}

function formatPercent(value: number | undefined): string {
  return typeof value === 'number' ? `${value}%` : 'indisponível';
}

/**
 * Aba Servidor & Cérebro: diagnóstico somente leitura do runtime (saúde,
 * recursos, sidecar Python, onboarding e MCP). Nada aqui escreve no backend.
 */
export function ServerPanel() {
  const [data, setData] = useState<Diagnostics>({
    health: null,
    resources: null,
    sidecar: null,
    onboarding: null,
  });
  const [failures, setFailures] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const [health, resources, sidecar, onboarding] = await Promise.allSettled([
      fetchSystemHealth(),
      fetchSystemResources(),
      fetchSidecarStatus(),
      fetchOnboardingStatus(),
    ]);
    setData({
      health: health.status === 'fulfilled' ? health.value : null,
      resources: resources.status === 'fulfilled' ? resources.value : null,
      sidecar: sidecar.status === 'fulfilled' ? sidecar.value : null,
      onboarding: onboarding.status === 'fulfilled' ? onboarding.value : null,
    });
    const failed: string[] = [];
    if (health.status === 'rejected') failed.push('saúde do backend');
    if (resources.status === 'rejected') failed.push('recursos do computador');
    if (sidecar.status === 'rejected') failed.push('sidecar Python');
    if (onboarding.status === 'rejected') failed.push('onboarding');
    setFailures(failed);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const { health, resources, sidecar, onboarding } = data;
  const components = health?.components;
  const healthy = health?.status === 'healthy';

  return (
    <div className="flex flex-col gap-5">
      {failures.length > 0 ? (
        <Alert tone="warning" title="Diagnóstico parcial">
          Sem resposta de: {failures.join(', ')}. Os cartões abaixo mostram apenas dados reais do
          backend.
        </Alert>
      ) : null}

      <Card
        title="Saúde do backend"
        description="Componentes reportados por GET /system/health."
        actions={
          <div className="flex items-center gap-2">
            <Badge tone={healthy ? 'success' : health ? 'warning' : 'neutral'}>
              {health?.status ?? 'indisponível'}
            </Badge>
            <Button
              variant="ghost"
              size="sm"
              disabled={loading}
              onClick={() => void load()}
              aria-label="Atualizar diagnóstico"
              icon={<RefreshCw size={13} aria-hidden="true" />}
            />
          </div>
        }
      >
        {loading && !health ? (
          <Spinner label="Consultando saúde do backend" />
        ) : components ? (
          <div className="flex flex-col gap-2">
            <HealthRow
              label="Núcleo de segurança"
              value={components.security_core ?? 'desconhecido'}
              tone={components.security_core === 'active' ? 'success' : 'warning'}
            />
            <HealthRow
              label="Motor de aprovações"
              value={components.approval_engine ?? 'desconhecido'}
              tone={components.approval_engine === 'ready' ? 'success' : 'warning'}
            />
            <HealthRow
              label="Runtime de modelos"
              value={components.model_runtime ?? 'desconhecido'}
              tone={components.model_runtime === 'online' ? 'success' : 'warning'}
            />
            <HealthRow
              label="Fila de inferência"
              value={`${components.inference_queue?.active ?? 0} ativas · ${
                components.inference_queue?.waiting ?? 0
              } aguardando`}
              tone="neutral"
            />
            <HealthRow
              label="Kill switch"
              value={components.kill_switch?.global_killed ? 'acionado' : 'normal'}
              tone={components.kill_switch?.global_killed ? 'warning' : 'success'}
            />
          </div>
        ) : (
          <Alert tone="danger" title="Backend indisponível">
            Não foi possível ler a saúde do servidor.
          </Alert>
        )}
      </Card>

      <Card
        title="Recursos do computador"
        description="Uso real medido pelo servidor local."
        actions={<Activity size={15} aria-hidden="true" className="text-[#8C877E]" />}
      >
        {resources ? (
          <div className="flex flex-col gap-2 text-[12px]">
            <HealthRow label="CPU" value={formatPercent(resources.cpu_percent)} tone="neutral" />
            <HealthRow
              label="Memória RAM"
              value={
                typeof resources.ram_percent === 'number'
                  ? `${formatPercent(resources.ram_percent)} · ${Math.round(
                      resources.ram_used_mb ?? 0
                    )} de ${Math.round(resources.ram_total_mb ?? 0)} MB`
                  : 'indisponível'
              }
              tone="neutral"
            />
            <HealthRow
              label="Disco"
              value={
                typeof resources.disk_total_gb === 'number' && resources.disk_total_gb > 0
                  ? `${resources.disk_free_gb ?? 0} GB livres de ${resources.disk_total_gb} GB`
                  : 'indisponível'
              }
              tone="neutral"
            />
            <HealthRow
              label="Fila de inferência"
              value={`${resources.inference_queue_active ?? 0} ativas · ${
                resources.inference_queue_waiting ?? 0
              } aguardando`}
              tone="neutral"
            />
            <HealthRow
              label="Modo offline"
              value={resources.offline_mode_active ? 'ativo' : 'desligado'}
              tone={resources.offline_mode_active ? 'warning' : 'success'}
            />
            <HealthRow
              label="Throttling"
              value={resources.is_throttled ? 'ativo' : 'normal'}
              tone={resources.is_throttled ? 'warning' : 'success'}
            />
          </div>
        ) : (
          <Alert tone="danger" title="Recursos indisponíveis">
            O servidor não respondeu à leitura de recursos.
          </Alert>
        )}
      </Card>

      <Card
        title="Sidecar Python"
        description="Supervisor do worker Python do cérebro local."
        actions={<Server size={15} aria-hidden="true" className="text-[#8C877E]" />}
      >
        {sidecar ? (
          <div className="flex flex-col gap-2">
            <HealthRow
              label="Estado"
              value={sidecar.state}
              tone={sidecar.state === 'running' ? 'success' : 'warning'}
            />
            <HealthRow label="URL" value={sidecar.url ?? 'indisponível'} tone="neutral" />
            <HealthRow
              label="PID"
              value={sidecar.pid ? String(sidecar.pid) : 'indisponível'}
              tone="neutral"
            />
            <HealthRow
              label="Reinícios"
              value={String(sidecar.restarts ?? 0)}
              tone={(sidecar.restarts ?? 0) > 0 ? 'warning' : 'neutral'}
            />
            {sidecar.lastError ? (
              <Alert tone="danger" title="Último erro do sidecar">
                {sidecar.lastError}
              </Alert>
            ) : null}
          </div>
        ) : (
          <Alert tone="danger" title="Sidecar indisponível">
            O servidor não respondeu ao estado do sidecar.
          </Alert>
        )}
      </Card>

      <McpServersCard />

      <RuntimeMetricsCard />
      <LiveSessionsCard />
      <InfraDiagnosticsCard />
      <PythonRuntimeCard />

      <Card title="Onboarding" description="Estado do setup inicial do estúdio.">
        {onboarding ? (
          <HealthRow
            label="Setup inicial"
            value={onboarding.completed ? 'concluído' : 'pendente'}
            tone={onboarding.completed ? 'success' : 'warning'}
          />
        ) : (
          <Alert tone="danger" title="Onboarding indisponível">
            O servidor não respondeu ao estado do onboarding.
          </Alert>
        )}
      </Card>
    </div>
  );
}
