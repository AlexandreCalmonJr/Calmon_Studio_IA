import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Cpu, HardDrive, ListChecks, MemoryStick, RefreshCw } from 'lucide-react';
import {
  fetchSidecarStatus,
  fetchSystemHealth,
  fetchSystemResources,
  normalizeHealthComponents,
  type SidecarStatusResponse,
  type SystemHealthResponse,
  type SystemResourcesResponse,
} from '../lib/monitoring';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Page,
  Spinner,
  Table,
  TableBody,
  TableHead,
  TableRow,
  TableWrap,
  Td,
  Th,
  type BadgeTone,
} from './ui';

const AUTO_REFRESH_MS = 60_000;

const STATE_TONES: Record<string, BadgeTone> = {
  ok: 'success', healthy: 'success', up: 'success', online: 'success', active: 'success',
  ready: 'success', running: 'success', available: 'success', connected: 'success',
  external: 'success', operational: 'success',
  degraded: 'warning', warning: 'warning', warn: 'warning', starting: 'warning',
  initializing: 'warning', busy: 'warning', partial: 'warning', restarting: 'warning',
  error: 'danger', failed: 'danger', failure: 'danger', down: 'danger', offline: 'danger',
  unhealthy: 'danger', critical: 'danger', unavailable: 'danger', dead: 'danger', stopped: 'danger',
};

function toneForStatus(status?: string): BadgeTone {
  return status ? (STATE_TONES[status.toLowerCase()] ?? 'neutral') : 'neutral';
}

function formatPercent(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value)}%` : 'indisponível';
}

function formatMegabytes(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return value >= 1024 ? `${(value / 1024).toFixed(1)} GB` : `${Math.round(value)} MB`;
}

function formatGigabytes(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)} GB` : '—';
}

function formatLatency(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ms`
    : '—';
}

function ratio(part: number | undefined, total: number | undefined): number | null {
  if (typeof part !== 'number' || typeof total !== 'number' || !Number.isFinite(part) || total <= 0) {
    return null;
  }
  return (part / total) * 100;
}

/** Barra de progresso acessível; valor dinâmico entra por custom property. */
function Meter({ value, label }: { value: number | null; label: string }) {
  const raw = value === null ? 0 : Math.min(100, Math.max(0, value));
  const clamped = Number.isFinite(raw) ? raw : 0;
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={value === null ? undefined : Math.round(clamped)}
      className="h-1.5 w-full overflow-hidden rounded-full bg-[#EFECE5]">
      <div className="h-full w-[var(--meter-value)] rounded-full bg-[#D98A6C] transition-[width] duration-300"
        style={{ '--meter-value': `${clamped}%` } as CSSProperties} />
    </div>
  );
}

interface MetricCardProps {
  icon: ReactNode; label: string; value: string; hint: string; percent: number | null; meterLabel: string;
}

function MetricCard({ icon, label, value, hint, percent, meterLabel }: MetricCardProps) {
  return (
    <Card padding="sm" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] font-medium uppercase tracking-wide text-[#8C877E]">{label}</span>
        <span aria-hidden="true" className="text-[#B4AEA2]">{icon}</span>
      </div>
      <span className="text-[15px] font-semibold leading-tight text-[#1E1D1B]">{value}</span>
      <Meter value={percent} label={meterLabel} />
      <span className="text-[10.5px] leading-snug text-[#8C877E]">{hint}</span>
    </Card>
  );
}

function InfoRow({ label, value, tone = 'neutral' }: { label: string; value: string; tone?: BadgeTone }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12px]">
      <span className="text-[#6E6A63]">{label}</span>
      <Badge tone={tone} className="min-w-0 break-all text-right">{value}</Badge>
    </div>
  );
}

interface MonitoringData {
  health: SystemHealthResponse | null;
  resources: SystemResourcesResponse | null;
  sidecar: SidecarStatusResponse | null;
}

interface SourceErrors { health?: string; resources?: string; sidecar?: string }

const EMPTY_DATA: MonitoringData = { health: null, resources: null, sidecar: null };

function errorMessage(result: PromiseRejectedResult): string {
  return result.reason instanceof Error ? result.reason.message : 'Falha ao consultar o servidor.';
}

/** Agregador de monitoramento: saúde, recursos do anfitrião, workers e fila. */
export function MonitoringPage() {
  const [data, setData] = useState<MonitoringData>(EMPTY_DATA);
  const [errors, setErrors] = useState<SourceErrors>({});
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [health, resources, sidecar] = await Promise.allSettled([
      fetchSystemHealth(),
      fetchSystemResources(),
      fetchSidecarStatus(),
    ]);
    setData((previous) => ({
      health: health.status === 'fulfilled' ? health.value : previous.health,
      resources: resources.status === 'fulfilled' ? resources.value : previous.resources,
      sidecar: sidecar.status === 'fulfilled' ? sidecar.value : previous.sidecar,
    }));
    setErrors({
      health: health.status === 'rejected' ? errorMessage(health) : undefined,
      resources: resources.status === 'rejected' ? errorMessage(resources) : undefined,
      sidecar: sidecar.status === 'rejected' ? errorMessage(sidecar) : undefined,
    });
    setLastUpdated(new Date());
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(interval);
  }, [load]);

  const { health, resources, sidecar } = data;
  const components = normalizeHealthComponents(health?.components);
  const cpu = resources?.cpu_percent;
  const ramUsed = resources?.ram_used_mb;
  const ramTotal = resources?.ram_total_mb;
  const diskFree = resources?.disk_free_gb;
  const diskTotal = resources?.disk_total_gb;
  const diskUsed =
    typeof diskTotal === 'number' && typeof diskFree === 'number' ? diskTotal - diskFree : undefined;
  const queueActive = resources?.inference_queue_active ?? 0;
  const queueWaiting = resources?.inference_queue_waiting ?? 0;
  const queueTotal = queueActive + queueWaiting;
  const sidecarState = sidecar?.state ?? sidecar?.status;
  const sidecarPid = sidecar?.pid;
  const sidecarError = sidecar?.lastError ?? sidecar?.last_error ?? null;
  const hasErrors = Boolean(errors.health || errors.resources || errors.sidecar);

  return (
    <Page>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#EAE6DF] px-8 pb-4 pt-5">
        <p className="m-0 text-[12.5px] text-[#7A756C]">
          Saúde do servidor, recursos do anfitrião, workers e fila de inferência em um só lugar.
        </p>
        <div className="flex shrink-0 items-center gap-2">
          {lastUpdated ? (
            <span className="text-[11px] text-[#8C877E]">
              Atualizado às {lastUpdated.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
            </span>
          ) : null}
          <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}
            icon={loading ? <Spinner label="Atualizando" className="h-3 w-3" /> : <RefreshCw size={13} aria-hidden="true" />}>
            Atualizar
          </Button>
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-5 px-8 py-5">
        {hasErrors ? (
          <div className="flex flex-col gap-2">
            {errors.health ? <Alert tone="danger" title="Saúde do servidor indisponível">{errors.health}</Alert> : null}
            {errors.resources ? <Alert tone="danger" title="Recursos do anfitrião indisponíveis">{errors.resources}</Alert> : null}
            {errors.sidecar ? <Alert tone="danger" title="Sidecar indisponível">{errors.sidecar}</Alert> : null}
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            icon={<Cpu size={14} />} label="CPU" value={formatPercent(cpu)}
            hint="Uso do processador do anfitrião" percent={typeof cpu === 'number' ? cpu : null}
            meterLabel="Uso de CPU"
          />
          <MetricCard
            icon={<MemoryStick size={14} />} label="Memória RAM"
            value={`${formatMegabytes(ramUsed)} / ${formatMegabytes(ramTotal)}`}
            hint={`${formatPercent(resources?.ram_percent)} em uso pelo estúdio e workers`}
            percent={resources?.ram_percent ?? ratio(ramUsed, ramTotal)} meterLabel="Uso de memória RAM"
          />
          <MetricCard
            icon={<HardDrive size={14} />} label="Disco" value={`${formatGigabytes(diskFree)} livres`}
            hint={`de ${formatGigabytes(diskTotal)} · ${formatPercent(resources?.disk_percent)} em uso`}
            percent={resources?.disk_percent ?? ratio(diskUsed, diskTotal)} meterLabel="Uso de disco"
          />
          <MetricCard
            icon={<ListChecks size={14} />} label="Fila de inferência"
            value={`${queueActive} ativa(s) · ${queueWaiting} aguardando`}
            hint={resources ? 'Execuções em andamento e requisições na fila' : 'Recursos indisponíveis'}
            percent={resources ? (queueTotal > 0 ? (queueActive / queueTotal) * 100 : 0) : null}
            meterLabel="Fila de inferência"
          />
        </div>

        <Card
          title="Saúde do servidor"
          description="Componentes reportados por GET /system/health."
          actions={health?.status ? <Badge tone={toneForStatus(health.status)}>{health.status}</Badge> : null}
        >
          {components.length === 0 ? (
            <EmptyState
              title="Sem componentes reportados"
              description="O endpoint de saúde não devolveu detalhes de componentes. Tente atualizar em instantes."
            />
          ) : (
            <TableWrap className="rounded-xl border border-[#EAE6DF]">
              <Table>
                <TableHead>
                  <TableRow>
                    <Th>Componente</Th>
                    <Th>Estado</Th>
                    <Th className="text-right">Latência</Th>
                    <Th>Detalhe</Th>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {components.map((component, index) => (
                    <TableRow key={`${component.name}-${index}`}>
                      <Td className="font-medium text-[#1E1D1B]">{component.name}</Td>
                      <Td>
                        <Badge tone={toneForStatus(component.status)}>
                          {component.status ?? 'desconhecido'}
                        </Badge>
                      </Td>
                      <Td className="text-right tabular-nums">{formatLatency(component.latency_ms)}</Td>
                      <Td className="max-w-[36ch] truncate text-[#6E6A63]" title={component.detail}>
                        {component.detail ?? '—'}
                      </Td>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableWrap>
          )}
        </Card>

        <Card title="Serviços & workers" description="Sidecar Python, throttling do anfitrião e modo offline.">
          <div className="flex flex-col gap-2">
            <InfoRow label="Sidecar Python" value={sidecarState ?? 'indisponível'} tone={toneForStatus(sidecarState)} />
            <InfoRow label="URL do sidecar" value={sidecar?.url ?? 'indisponível'} />
            <InfoRow label="PID" value={sidecarPid != null ? String(sidecarPid) : 'indisponível'} />
            <InfoRow label="Reinícios" value={String(sidecar?.restarts ?? 0)} tone={(sidecar?.restarts ?? 0) > 0 ? 'warning' : 'neutral'} />
            <InfoRow label="Throttling do anfitrião" value={resources ? (resources.is_throttled ? 'ativo' : 'normal') : 'indisponível'}
              tone={resources?.is_throttled ? 'warning' : resources ? 'success' : 'neutral'} />
            <InfoRow label="Modo offline" value={resources ? (resources.offline_mode_active ? 'ativo' : 'desligado') : 'indisponível'}
              tone={resources?.offline_mode_active ? 'warning' : resources ? 'success' : 'neutral'} />
            {sidecarError ? <Alert tone="danger" title="Último erro do sidecar">{sidecarError}</Alert> : null}
          </div>
        </Card>
      </div>
    </Page>
  );
}
