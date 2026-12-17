import { useState } from 'react';
import { RefreshCw, RotateCw, Settings } from 'lucide-react';

type ModelTab = 'Todos' | 'Ativos' | 'Disponíveis para baixar';

interface HardwareModel {
  id: string;
  name: string;
  meta: string;
  badge: string;
  loaded: boolean;
  installed: boolean;
}

const INITIAL_HARDWARE_MODELS: HardwareModel[] = [
  {
    id: 'hm1',
    name: 'Llama 3.2 8B (Calmon Local)',
    meta: '4.7 GB • Q4_K_M',
    badge: 'Ativo na GPU (VRAM)',
    loaded: true,
    installed: true,
  },
  {
    id: 'hm2',
    name: 'Phi-3.5 3.8B (Mini Local)',
    meta: '2.2 GB • FP16',
    badge: 'Instalado',
    loaded: false,
    installed: true,
  },
  {
    id: 'hm3',
    name: 'DeepSeek Coder 7B (Local)',
    meta: '4.3 GB • Q4',
    badge: 'Instalado',
    loaded: false,
    installed: true,
  },
  {
    id: 'hm4',
    name: 'Mistral 7B Instruct (v0.3)',
    meta: '4.1 GB • Q4',
    badge: 'Disponível',
    loaded: false,
    installed: false,
  },
  {
    id: 'hm5',
    name: 'Qwen 2.5 7B (Local)',
    meta: '4.5 GB • Q4',
    badge: 'Disponível',
    loaded: false,
    installed: false,
  },
];

export function HardwareMonitorPage() {
  const [models, setModels] = useState<HardwareModel[]>(INITIAL_HARDWARE_MODELS);
  const [tab, setTab] = useState<ModelTab>('Todos');
  const [restarting, setRestarting] = useState(false);

  const toggleLoad = (id: string) => {
    setModels((prev) =>
      prev.map((m) =>
        m.id === id
          ? {
              ...m,
              loaded: !m.loaded,
              badge: !m.loaded ? 'Ativo na GPU (VRAM)' : 'Instalado',
            }
          : m
      )
    );
  };

  const installModel = (id: string) => {
    setModels((prev) =>
      prev.map((m) =>
        m.id === id ? { ...m, installed: true, badge: 'Instalado' } : m
      )
    );
  };

  const filtered = models.filter((m) => {
    if (tab === 'Ativos') return m.loaded;
    if (tab === 'Disponíveis para baixar') return !m.installed;
    return true;
  });

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
      {/* Breadcrumb */}
      <div className="px-7 py-3.5 border-b border-[#EAE6DF] text-[13px] shrink-0">
        <span className="text-[#7A756C]">Estúdio</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="font-semibold text-[#1E1D1B]">Hardware &amp; Modelos</span>
      </div>

      <div className="px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
        {/* Header */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Monitor de Hardware e Modelos Locais
            </h1>
            <p className="text-[12.5px] text-[#7A756C] mt-1">
              Acompanhamento em tempo real de recursos locais, aceleração por GPU e gerenciamento de modelos.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Atualizar</span>
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Configurações de Recursos</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setRestarting(true);
                setTimeout(() => setRestarting(false), 900);
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <RotateCw className={`w-3.5 h-3.5 ${restarting ? 'animate-spin' : ''}`} />
              <span>{restarting ? 'Reiniciando...' : 'Reiniciar Motor Local'}</span>
            </button>
          </div>
        </div>

        {/* 4 Telemetry Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5">
            <div className="text-[12px] text-[#6E6A63]">Uso da GPU (VRAM)</div>
            <div className="mt-1.5 flex items-baseline justify-between">
              <span className="text-[20px] font-semibold text-[#1E1D1B]">
                8.4 GB <span className="text-[13px] font-normal text-[#7A756C]">/ 12.0 GB</span>
              </span>
              <span className="text-[11px] text-[#6E6A63]">70% em uso</span>
            </div>
            <div className="text-[11px] text-[#7A756C] mt-1">
              NVIDIA GeForce RTX 4070 • Ativa
            </div>
            <div className="mt-3 h-1.5 rounded-full bg-[#EAE6DF] overflow-hidden">
              <div className="h-full rounded-full bg-[#B49A86] w-[70%]" />
            </div>
          </div>

          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5">
            <div className="text-[12px] text-[#6E6A63]">Memória RAM do Sistema</div>
            <div className="mt-1.5 flex items-baseline justify-between">
              <span className="text-[20px] font-semibold text-[#1E1D1B]">
                18.2 GB <span className="text-[13px] font-normal text-[#7A756C]">/ 32.0 GB</span>
              </span>
              <span className="text-[11px] text-[#6E6A63]">56% em uso</span>
            </div>
            <div className="text-[11px] text-[#7A756C] mt-1">
              Alocação do sistema e cache de contexto
            </div>
            <div className="mt-3 h-1.5 rounded-full bg-[#EAE6DF] overflow-hidden">
              <div className="h-full rounded-full bg-[#B49A86] w-[56%]" />
            </div>
          </div>

          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5">
            <div className="text-[12px] text-[#6E6A63]">Temperatura</div>
            <div className="mt-1.5 text-[24px] font-semibold text-[#1E1D1B]">62°C</div>
            <div className="text-[11px] text-[#7A756C] mt-1">
              GPU: 62°C • CPU: 54°C • Cooler: 68%
            </div>
            <div className="mt-3 text-[11px] text-[#57534E]">✓ Temperatura estável</div>
          </div>

          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5">
            <div className="text-[12px] text-[#6E6A63]">Fila de Inferência</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-[20px] font-semibold text-[#1E1D1B]">0 na fila</span>
              <span className="text-[11.5px] text-[#6E6A63]">• Em execução: 1</span>
            </div>
            <div className="text-[11px] text-[#7A756C] mt-1">
              Latência média: 24ms • 42.5 tok/s
            </div>
            <div className="mt-3 flex items-center gap-1.5 text-[11px] text-[#7A756C]">
              <span className="w-1.5 h-1.5 rounded-full bg-[#D9A183]" />
              <span>Inativa / Em espera</span>
            </div>
          </div>
        </div>

        {/* Bottom 2-Column Body */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pb-6">
          {/* Left: Installed Local Models */}
          <section className="lg:col-span-8 rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5">
            <div className="flex items-center justify-between gap-3 flex-wrap pb-3.5 border-b border-[#EFECE5]">
              <div>
                <h2 className="text-[14.5px] font-semibold text-[#1E1D1B]">
                  Modelos Locais Instalados
                </h2>
                <div className="text-[11.5px] text-[#7A756C]">
                  4 modelos disponíveis • {models.filter((m) => m.loaded).length} ativo
                </div>
              </div>

              <div className="flex items-center bg-[#F1EEE8] border border-[#E5E0D6] rounded-xl p-0.5">
                {(['Todos', 'Ativos', 'Disponíveis para baixar'] as ModelTab[]).map(
                  (t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTab(t)}
                      className={`px-3 py-1 rounded-lg text-[11.5px] transition-colors cursor-pointer ${
                        tab === t
                          ? 'bg-white text-[#1E1D1B] font-medium shadow-xs'
                          : 'text-[#6E6A63] hover:text-[#1E1D1B]'
                      }`}
                    >
                      {t}
                    </button>
                  )
                )}
              </div>
            </div>

            <div className="divide-y divide-[#EFECE5]">
              {filtered.map((m) => (
                <div
                  key={m.id}
                  className="py-3.5 flex items-center justify-between gap-4 flex-wrap"
                >
                  <div>
                    <div className="text-[13.5px] font-semibold text-[#1E1D1B]">
                      {m.name}
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[11.5px] text-[#7A756C]">
                      <span>{m.meta}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium ${
                          m.loaded
                            ? 'bg-[#F5EAE1] text-[#8C5B3E]'
                            : 'bg-[#EFECE5] text-[#57534E]'
                        }`}
                      >
                        {m.badge}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {m.installed ? (
                      <>
                        <span className="text-[11.5px] text-[#6E6A63] mr-1">
                          {m.loaded ? '• Carregado • Em execução' : 'Pronto'}
                        </span>
                        <button
                          type="button"
                          onClick={() => toggleLoad(m.id)}
                          className="px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] hover:border-[#CFC9BD] text-[12px] font-medium text-[#1E1D1B] cursor-pointer"
                        >
                          {m.loaded ? 'Descarregar' : 'Carregar'}
                        </button>
                        <button
                          type="button"
                          className="px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] hover:border-[#CFC9BD] text-[12px] text-[#57534E] cursor-pointer"
                        >
                          Desinstalar
                        </button>
                      </>
                    ) : (
                      <>
                        <span className="text-[11.5px] text-[#8C877E] mr-1">
                          Não instalado
                        </span>
                        <button
                          type="button"
                          onClick={() => installModel(m.id)}
                          className="px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] hover:border-[#CFC9BD] text-[12px] font-medium text-[#1E1D1B] cursor-pointer"
                        >
                          Baixar
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Right: Engine Config + Studio Storage */}
          <div className="lg:col-span-4 flex flex-col gap-4">
            <section className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5">
              <h2 className="text-[14px] font-semibold text-[#1E1D1B] mb-3.5">
                Configuração do Motor
              </h2>
              <div className="flex flex-col gap-2.5 text-[12px]">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-[#7A756C]">Provider</span>
                  <span className="font-medium text-[#1E1D1B] text-right">
                    Motor Local
                    <br />
                    <span className="text-[11px] font-normal text-[#6E6A63]">
                      (llama.cpp / Ollama integrado)
                    </span>
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#7A756C]">Versão</span>
                  <span className="font-medium text-[#1E1D1B]">v1.4.2</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#7A756C]">Porta Local</span>
                  <span className="font-medium text-[#1E1D1B]">localhost:11434</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#7A756C]">Contexto padrão</span>
                  <span className="font-medium text-[#1E1D1B]">8192 tokens</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#7A756C]">Aceleração</span>
                  <span className="font-medium text-[#1E1D1B]">CUDA / Metal ativo</span>
                </div>
              </div>
            </section>

            <section className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5">
              <h2 className="text-[14px] font-semibold text-[#1E1D1B] mb-3.5">
                Armazenamento do Estúdio
              </h2>
              <div className="flex flex-col gap-2.5 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#7A756C]">Pasta local</span>
                  <span className="font-medium text-[#1E1D1B]">~/.calmon/models</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#7A756C]">Espaço usado por modelos</span>
                  <span className="font-medium text-[#1E1D1B]">11.2 GB</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#7A756C]">Espaço livre em disco</span>
                  <span className="font-medium text-[#1E1D1B]">242.4 GB</span>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <div className="flex-1 h-1.5 rounded-full bg-[#EAE6DF] overflow-hidden">
                  <div className="h-full rounded-full bg-[#B49A86] w-[5%]" />
                </div>
                <span className="text-[11px] text-[#7A756C]">5%</span>
              </div>
            </section>
          </div>
        </div>
      </div>
    </main>
  );
}
