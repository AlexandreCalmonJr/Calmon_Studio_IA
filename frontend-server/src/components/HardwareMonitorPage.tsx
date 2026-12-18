import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Gauge, HardDrive, MemoryStick, RefreshCw, Zap } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Tabs,
  type BadgeTone,
} from './ui';
import { ModelDownloadPanel } from './ModelDownloadPanel';
import {
  fetchHardwareAdvisor,
  fetchModelsInventory,
  fetchSystemResources,
  type HardwareAdvisor,
  type ModelsInventory,
  type SystemResources,
} from '../lib/models';

type ModelTab = 'todos' | 'ativos' | 'online' | 'disponiveis';

const number = (value?: number, digits = 0): string =>
  typeof value === 'number' && Number.isFinite(value)
    ? value.toLocaleString('pt-BR', { maximumFractionDigits: digits })
    : '—';

const clampPercent = (value?: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;

function TelemetryCard({
  icon,
  label,
  value,
  hint,
  percent,
  children,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  hint: string;
  percent?: number;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-5">
      <div className="flex items-center gap-1.5 text-[12px] text-[#6E6A63]">
        {icon}
        {label}
      </div>
      <div className="mt-1.5 text-[20px] font-semibold text-[#1E1D1B]">{value}</div>
      <div className="mt-1 text-[11px] text-[#7A756C]">{hint}</div>
      {typeof percent === 'number' ? (
        <div
          role="progressbar"
          aria-label={label}
          aria-valuenow={Math.round(clampPercent(percent))}
          aria-valuemin={0}
          aria-valuemax={100}
          className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#EAE6DF]"
        >
          <div className="h-full rounded-full bg-[#B49A86]" style={{ width: `${clampPercent(percent)}%` }} />
        </div>
      ) : null}
      {children}
    </div>
  );
}

/**
 * Hardware & Modelos com dados reais: inventário de modelos, perfil de hardware,
 * conectividade e recursos do anfitrião (`/models`, `/models/hardware`,
 * `/system/resources`).
 */
export function HardwareMonitorPage() {
  const [inventory, setInventory] = useState<ModelsInventory | null>(null);
  const [advisor, setAdvisor] = useState<HardwareAdvisor | null>(null);
  const [resources, setResources] = useState<SystemResources | null>(null);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<
    Partial<Record<'models' | 'hardware' | 'resources', string>>
  >({});
  const [tab, setTab] = useState<ModelTab>('todos');

  const load = useCallback(async () => {
    setLoading(true);
    setErrors({});
    const [inv, adv, res] = await Promise.allSettled([
      fetchModelsInventory(),
      fetchHardwareAdvisor(),
      fetchSystemResources(),
    ]);
    const next: Partial<Record<'models' | 'hardware' | 'resources', string>> = {};
    const reason = (error: unknown) =>
      error instanceof Error ? error.message : 'falha ao carregar';
    if (inv.status === 'fulfilled') setInventory(inv.value);
    else next.models = reason(inv.reason);
    if (adv.status === 'fulfilled') setAdvisor(adv.value);
    else next.hardware = reason(adv.reason);
    if (res.status === 'fulfilled') setResources(res.value);
    else next.resources = reason(res.reason);
    setErrors(next);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Telemetria leve a cada 60s enquanto a página estiver visível.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      fetchSystemResources()
        .then(setResources)
        .catch(() => undefined);
    }, 60_000);
    return () => window.clearInterval(id);
  }, []);

  const activeProfile = advisor?.profiles?.find((profile) => profile.is_active);
  const providers = advisor?.providers;
  const localModels = inventory?.local_models ?? [];
  const onlineModels = inventory?.online_models ?? [];
  const recommendations = advisor?.recommendations ?? [];
  const activeModel = inventory?.active_model ?? '';
  // LM Studio é um servidor OpenAI-compatible local: aparece como provedor
  // configurado (não há sonda própria no backend ainda).
  const lmStudioModels = onlineModels.filter((model) =>
    /lm.?studio/i.test(`${model.provider} ${model.name}`)
  );
  const hasLocalRuntime =
    Boolean(inventory?.ollama_reachable) || localModels.length > 0 || lmStudioModels.length > 0;

  const filtered = localModels.filter((model) => {
    if (tab === 'ativos') return model.name === activeModel;
    return true;
  });

  const ramUsedGb = ((resources?.ram_used_mb ?? 0) / 1024).toFixed(1);
  const ramTotalGb = ((resources?.ram_total_mb ?? 0) / 1024).toFixed(1);

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="shrink-0 border-b border-[#EAE6DF] px-4 md:px-7 py-3.5 text-[13px]">
        <span className="text-[#7A756C]">Configurações</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="font-semibold text-[#1E1D1B]">Hardware &amp; Modelos</span>
      </div>

      <div className="mx-auto flex w-full max-w-[1260px] flex-col gap-5 px-4 md:px-7 py-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[21px] font-semibold leading-tight tracking-[-0.02em] text-[#1E1D1B]">
              Hardware &amp; Modelos
            </h1>
            <p className="mt-1 text-[12.5px] text-[#7A756C]">
              Recursos reais do anfitrião, modelos instalados e conectividade dos provedores.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Badge tone={inventory?.ollama_reachable ? 'success' : 'warning'}>
              Ollama {inventory?.ollama_reachable ? 'conectado' : 'offline'}
            </Badge>
            {onlineModels.length > 0 ? (
              <Badge tone="accent">{onlineModels.length} via API</Badge>
            ) : null}
            {lmStudioModels.length > 0 ? <Badge tone="success">LM Studio</Badge> : null}
            <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
              <RefreshCw size={13} aria-hidden="true" />
              {loading ? 'Atualizando…' : 'Atualizar'}
            </Button>
          </div>
        </div>

        {Object.entries(errors).map(([source, message]) => (
          <Alert key={source} tone="danger" title={`Falha ao carregar ${source}`}>
            {message}
          </Alert>
        ))}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <TelemetryCard
            icon={<Gauge size={13} aria-hidden="true" />}
            label="CPU"
            value={`${number(resources?.cpu_percent, 1)}%`}
            hint={resources?.is_throttled ? 'Recursos com throttle aplicado' : 'Uso do processador'}
            percent={resources?.cpu_percent}
          />
          <TelemetryCard
            icon={<MemoryStick size={13} aria-hidden="true" />}
            label="Memória RAM"
            value={`${ramUsedGb} GB / ${ramTotalGb} GB`}
            hint={`${number(resources?.ram_percent, 1)}% em uso`}
            percent={resources?.ram_percent}
          />
          <TelemetryCard
            icon={<HardDrive size={13} aria-hidden="true" />}
            label="Disco"
            value={`${number(resources?.disk_free_gb, 1)} GB livres`}
            hint={`${number(resources?.disk_percent, 1)}% usado de ${number(resources?.disk_total_gb, 1)} GB`}
            percent={resources?.disk_percent}
          />
          <TelemetryCard
            icon={<Zap size={13} aria-hidden="true" />}
            label="Fila de inferência"
            value={`${number(resources?.inference_queue_active)} ativa`}
            hint={`${number(resources?.inference_queue_waiting)} aguardando · ${number(providers?.ollama_latency_ms)} ms Ollama`}
          >
            <div className="mt-2 flex items-center gap-1.5 text-[11px] text-[#7A756C]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#D9A183]" />
              <span>{resources?.offline_mode_active ? 'Rede isolada' : 'Rede conectada'}</span>
            </div>
          </TelemetryCard>
        </div>

        <div className="grid grid-cols-1 gap-4 pb-6 lg:grid-cols-12">
          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-5 lg:col-span-8">
            {!loading && !hasLocalRuntime ? (
              <Alert
                tone="warning"
                title="Nenhum runtime local detectado"
                className="mb-4"
              >
                Abra o Ollama (porta 11434) ou o LM Studio (servidor local em 1234) e clique em
                Atualizar. Sem um deles, modelos locais não aparecem.
              </Alert>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EFECE5] pb-3.5">
              <div>
                <h2 className="text-[14.5px] font-semibold text-[#1E1D1B]">Modelos Locais</h2>
              </div>
              <Tabs<ModelTab>
                label="Filtro de modelos locais"
                value={tab}
                onChange={setTab}
                items={[
                  { id: 'todos', label: 'Todos' },
                  { id: 'ativos', label: 'Ativos' },
                  { id: 'online', label: 'Online' },
                  { id: 'disponiveis', label: 'Disponíveis para baixar' },
                ]}
              />
            </div>

            <div className="divide-y divide-[#EFECE5]">
              {tab === 'todos' ? (
                <p className="m-0 py-2.5 text-[11.5px] text-[#7A756C]">
                  {localModels.length} local(is) · {onlineModels.length} online
                </p>
              ) : null}
              {tab === 'disponiveis' ? (
                <ModelDownloadPanel
                  huggingFaceConnected={Boolean(providers?.huggingface_connected)}
                  onInstalled={() => void load()}
                />
              ) : tab === 'online' ? (
                onlineModels.length === 0 ? (
                  <p className="m-0 py-6 text-[12px] text-[#7A756C]">
                    Nenhum modelo online configurado.
                  </p>
                ) : (
                  onlineModels.map((model) => (
                    <div
                      key={`${model.provider}-${model.name}`}
                      className="flex flex-wrap items-center justify-between gap-4 py-3.5"
                    >
                      <div>
                        <div className="text-[13.5px] font-semibold text-[#1E1D1B]">
                          {model.name}
                        </div>
                        <div className="mt-1 text-[11.5px] text-[#7A756C]">
                          {model.provider} · {model.role || 'online'}
                        </div>
                      </div>
                    </div>
                  ))
                )
              ) : filtered.length === 0 ? (
                <p className="m-0 py-6 text-[12px] text-[#7A756C]">
                  {loading
                    ? 'Carregando modelos…'
                    : tab === 'ativos'
                      ? 'Nenhum modelo marcado como ativo no momento.'
                      : 'Nenhum modelo local instalado no Ollama.'}
                </p>
              ) : (
                filtered.map((model) => (
                  <div
                    key={model.name}
                    className="flex flex-wrap items-center justify-between gap-4 py-3.5"
                  >
                    <div>
                      <div className="text-[13.5px] font-semibold text-[#1E1D1B]">
                        {model.name}
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11.5px] text-[#7A756C]">
                        <span>
                          {number(model.size_gb, 1)} GB • {model.quantization || model.family || 'local'}
                        </span>
                        <Badge tone={model.name === activeModel ? 'accent' : 'neutral'}>
                          {model.name === activeModel ? 'Ativo' : 'Instalado'}
                        </Badge>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          <div className="flex flex-col gap-4 lg:col-span-4">
            <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-5">
              <h2 className="mb-3.5 text-[14px] font-semibold text-[#1E1D1B]">Motor &amp; Provedores</h2>
              <dl className="m-0 flex flex-col gap-2.5 text-[12px]">
                {[
                  ['Runtime', inventory?.runtime ?? '—'],
                  ['Status', inventory?.status ?? '—'],
                  ['Roteamento padrão', activeModel || '—'],
                  ['Ollama', providers?.ollama_reachable ? 'alcançável' : 'offline'],
                  ['Latência', `${number(providers?.ollama_latency_ms)} ms`],
                  ['Gemini', providers?.gemini_connected ? 'conectado' : 'desconectado'],
                  ['Gateway', inventory?.hybrid_gateway?.provider || 'desativado'],
                ].map(([key, value]) => (
                  <div key={key} className="flex items-center justify-between gap-2">
                    <dt className="text-[#7A756C]">{key}</dt>
                    <dd className="m-0 truncate text-right font-medium text-[#1E1D1B]">{value}</dd>
                  </div>
                ))}
              </dl>
            </section>

            <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-5">
              <h2 className="mb-3.5 text-[14px] font-semibold text-[#1E1D1B]">
                Perfil de Hardware
              </h2>
              {activeProfile ? (
                <dl className="m-0 flex flex-col gap-2.5 text-[12px]">
                  {[
                    ['Perfil', activeProfile.label || activeProfile.id],
                    ['CPU', activeProfile.cpu || '—'],
                    ['RAM', `${number(activeProfile.ram_gb, 1)} GB`],
                    ['GPU', activeProfile.gpu_name || '—'],
                    ['VRAM', `${number(activeProfile.vram_gb, 1)} GB`],
                    ['Ollama', activeProfile.ollama_url || '—'],
                  ].map(([key, value]) => (
                    <div key={key} className="flex items-center justify-between gap-2">
                      <dt className="text-[#7A756C]">{key}</dt>
                      <dd className="m-0 truncate text-right font-medium text-[#1E1D1B]">
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="m-0 text-[12px] text-[#7A756C]">Nenhum perfil de hardware carregado.</p>
              )}
            </section>

            <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-5">
              <h2 className="mb-2.5 text-[14px] font-semibold text-[#1E1D1B]">
                Recomendações por agente
              </h2>
              {recommendations.length === 0 ? (
                <p className="m-0 text-[12px] text-[#7A756C]">Sem recomendações no momento.</p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-2 p-0 text-[11.5px]">
                  {recommendations.slice(0, 4).map((rec) => (
                    <li key={rec.agent_role} className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-[#4A4640]">
                        {rec.proper_name || rec.agent_name || rec.agent_role}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className="font-mono text-[#6E6A63]">{rec.recommended_model}</span>
                        <BadgeTonePill mode={rec.execution_mode} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}

function BadgeTonePill({ mode }: { mode?: 'LOCAL' | 'ONLINE' }) {
  const tone: BadgeTone = mode === 'ONLINE' ? 'accent' : 'success';
  return <Badge tone={tone}>{mode ?? 'LOCAL'}</Badge>;
}
