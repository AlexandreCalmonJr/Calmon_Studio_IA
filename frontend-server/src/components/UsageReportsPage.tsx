import { ChevronDown, Download, ShieldCheck } from 'lucide-react';

const STATS = [
  {
    label: 'Consumo de Tokens Locais',
    caption: 'Total de Tokens Processados',
    value: '12.4M',
    detail: '9.2M prompt • 3.2M geração • Local',
  },
  {
    label: 'Atividades Executadas',
    caption: 'Execuções de Agentes & Fluxos',
    value: '1.248',
    detail: 'Taxa de sucesso: 99.2% • Sem falhas críticas',
  },
  {
    label: 'Latência Média',
    caption: 'Tempo Médio de Resposta',
    value: '1.42s',
    detail: 'Inferência local GPU • ~42.5 tok/s',
  },
  {
    label: 'Economia Local',
    caption: 'Economia Estimada',
    value: '100% On-Premise',
    detail: 'Zero chamadas externas faturadas • Privado',
  },
];

const AGENT_ACTIVITY = [
  { name: 'Orion (Infraestrutura)', runs: 384, share: 31 },
  { name: 'Dante (Full-Stack)', runs: 312, share: 25 },
  { name: 'Sentinela (Segurança)', runs: 220, share: 18 },
  { name: 'Atlas (Pesquisador)', runs: 184, share: 15 },
  { name: 'Maya (Criativa)', runs: 148, share: 11 },
];

const HARDWARE = [
  { label: 'Média de Uso GPU VRAM', value: '72% (8.6 GB / 12 GB)', percent: 72 },
  { label: 'Média de Uso RAM', value: '54% (17.3 GB / 32 GB)', percent: 54 },
];

const TOKENS_PATH =
  'M0,140 C40,132 80,124 120,118 C160,112 200,120 240,108 C280,96 320,104 360,88 C400,72 440,82 480,62 C520,44 560,42 600,26';
const LATENCY_PATH =
  'M0,120 L30,132 L60,118 L90,128 L120,104 L150,96 L180,110 L210,88 L240,104 L270,92 L300,106 L330,98 L360,110 L390,102 L420,112 L450,104 L480,116 L510,106 L540,118 L570,104 L600,96';

export function UsageReportsPage() {
  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="text-[12.5px]">
          <span className="text-[#7A756C]">Estúdio</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">Relatórios &amp; Métricas de Uso</span>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
              Relatórios e Métricas de Uso
            </h1>
            <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
              Análise de consumo de tokens locais, atividade de agentes, latência e eficiência de
              hardware.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
            >
              <Download className="h-3.5 w-3.5" /> Exportar Relatório (PDF / CSV)
            </button>
            <button
              type="button"
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
            >
              Últimos 30 Dias <ChevronDown className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {STATS.map((stat) => (
            <div key={stat.label} className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
              <p className="m-0 text-[11.5px] font-medium text-[#1E1D1B]">{stat.label}</p>
              <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">{stat.caption}</p>
              <p className="m-0 mt-1.5 text-[20px] font-semibold leading-tight text-[#1E1D1B]">
                {stat.value}
              </p>
              <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">{stat.detail}</p>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
              Uso de Tokens Locais (Últimos 30 dias)
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Consumo diário acumulado em milhões de tokens
            </p>
            <div className="mt-3 flex gap-2">
              <div className="flex flex-col justify-between text-[10px] text-[#8C877E]">
                <span>0.6M</span>
                <span>0.4M</span>
                <span>0.2M</span>
                <span>0</span>
              </div>
              <svg
                viewBox="0 0 600 160"
                className="h-[150px] min-w-0 flex-1"
                role="img"
                aria-label="Gráfico de uso de tokens locais nos últimos 30 dias"
                preserveAspectRatio="none"
              >
                <defs>
                  <linearGradient id="tokensFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#D98A6C" stopOpacity="0.28" />
                    <stop offset="100%" stopColor="#D98A6C" stopOpacity="0.03" />
                  </linearGradient>
                </defs>
                {[20, 60, 100, 140].map((y) => (
                  <line key={y} x1="0" y1={y} x2="600" y2={y} stroke="#EAE6DF" strokeDasharray="4 4" />
                ))}
                <path d={`${TOKENS_PATH} L600,160 L0,160 Z`} fill="url(#tokensFill)" />
                <path d={TOKENS_PATH} fill="none" stroke="#D98A6C" strokeWidth="2" />
              </svg>
            </div>
            <div className="ml-7 mt-1 flex justify-between text-[10px] text-[#8C877E]">
              <span>01 Nov</span>
              <span>07 Nov</span>
              <span>14 Nov</span>
              <span>21 Nov</span>
              <span>28 Nov</span>
            </div>
            <div className="mt-2 flex gap-4 text-[10.5px] text-[#6E6A63]">
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[#D98A6C]" /> Prompt (Local)
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-[#E8C4B2]" /> Geração (Local)
              </span>
            </div>
          </section>

          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
              Atividade por Agente (Top Execuções)
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Participação no volume total de tarefas e tokens
            </p>
            <ul className="m-0 mt-3 flex list-none flex-col gap-3 p-0">
              {AGENT_ACTIVITY.map((agent) => (
                <li key={agent.name}>
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="text-[#4A4640]">
                      {agent.name}: <span className="text-[#8C877E]">{agent.runs} execuções</span>
                    </span>
                    <span className="tabular-nums text-[#6E6A63]">{agent.share}%</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#EAE6DF]">
                    <div className="h-full rounded-full bg-[#D9CBB8]" style={{ width: `${agent.share}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
              Tendência de Latência &amp; Desempenho (ms)
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Tempo de resposta por prompt ao longo do mês
            </p>
            <div className="mt-3 flex gap-2">
              <div className="flex flex-col justify-between text-[10px] text-[#8C877E]">
                <span>1.6s</span>
                <span>1.4s</span>
                <span>1.1s</span>
              </div>
              <svg
                viewBox="0 0 600 160"
                className="h-[130px] min-w-0 flex-1"
                role="img"
                aria-label="Tendência de latência ao longo do mês"
                preserveAspectRatio="none"
              >
                {[40, 100, 150].map((y) => (
                  <line key={y} x1="0" y1={y} x2="600" y2={y} stroke="#EAE6DF" strokeDasharray="4 4" />
                ))}
                <path d={LATENCY_PATH} fill="none" stroke="#C9B8A4" strokeWidth="2" />
                {LATENCY_PATH.match(/(\d+),(\d+)/g)?.map((pair, index) => {
                  const [x, y] = pair.split(',');
                  return <circle key={index} cx={x} cy={y} r="3" fill="#FDFBF7" stroke="#C9B8A4" strokeWidth="1.5" />;
                })}
              </svg>
            </div>
          </section>

          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
              Eficiência de Hardware &amp; Recursos
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Média de alocação de recursos locais durante inferência
            </p>
            <div className="mt-3 flex flex-col gap-3">
              {HARDWARE.map((item) => (
                <div key={item.label}>
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="text-[#4A4640]">{item.label}</span>
                    <span className="text-[#6E6A63]">{item.value}</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#EAE6DF]">
                    <div className="h-full rounded-full bg-[#D9CBB8]" style={{ width: `${item.percent}%` }} />
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#EFECE5] pt-2.5 text-[11.5px] text-[#4A4640]">
              <span>
                Temperatura Média GPU: <strong className="font-medium">58°C</strong>
              </span>
              <span>
                Temperatura Média CPU: <strong className="font-medium">51°C</strong>
              </span>
            </div>
            <p className="m-0 mt-1.5 flex items-center gap-1 text-[11px] text-[#6E6A63]">
              <ShieldCheck className="h-3 w-3 text-[#3A7D52]" aria-hidden="true" />
              Velocidade Média de Geração: 42.5 tokens/segundo
            </p>
          </section>
        </div>
      </div>
    </main>
  );
}
