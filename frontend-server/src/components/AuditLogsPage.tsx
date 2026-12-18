import { useState } from 'react';
import { Calendar, Download, Search, Settings, Trash2 } from 'lucide-react';

interface AuditLogRow {
  id: string;
  time: string;
  origin: string;
  actor: string;
  action: string;
  latency: string;
  tokens: string;
  status: 'Sucesso' | 'Falha';
}

const LOG_ROWS: AuditLogRow[] = [
  {
    id: 'l1',
    time: '18:02:41',
    origin: 'Fluxo • Relatório Mensal',
    actor: 'Atlas (Pesquisador)',
    action: 'Web Search • Extração de dados',
    latency: '2.41s',
    tokens: '3.420',
    status: 'Sucesso',
  },
  {
    id: 'l2',
    time: '17:58:14',
    origin: 'Chat • Projeto Alpha',
    actor: 'Dante (Full-Stack)',
    action: 'Local Code Review • Node.js',
    latency: '1.15s',
    tokens: '1.840',
    status: 'Sucesso',
  },
  {
    id: 'l3',
    time: '17:54:02',
    origin: 'Agente • Segurança',
    actor: 'Sentinela',
    action: 'Análise estática • Guardrails',
    latency: '0.85s',
    tokens: '920',
    status: 'Sucesso',
  },
  {
    id: 'l4',
    time: '17:49:33',
    origin: 'Fluxo • Automação',
    actor: 'Orion (Infraestrutura)',
    action: 'Deploy Local • Executar Script',
    latency: '3.12s',
    tokens: '1.450',
    status: 'Sucesso',
  },
  {
    id: 'l5',
    time: '17:41:19',
    origin: 'Chat • Prática Conversa',
    actor: 'Clara (Idiomas)',
    action: 'Áudio TTS • Conversação local',
    latency: '0.62s',
    tokens: '410',
    status: 'Sucesso',
  },
  {
    id: 'l6',
    time: '17:35:50',
    origin: 'Fluxo • Mídias',
    actor: 'Vetor (Imagens)',
    action: 'Geração local • Diffusers',
    latency: '4.82s',
    tokens: '5.120',
    status: 'Sucesso',
  },
  {
    id: 'l7',
    time: '17:28:11',
    origin: 'Agente • Documentação',
    actor: 'Maya (Criativa)',
    action: 'Processamento Markdown',
    latency: '1.30s',
    tokens: '1.250',
    status: 'Sucesso',
  },
  {
    id: 'l8',
    time: '17:15:04',
    origin: 'Fluxo • Web Search',
    actor: 'Atlas (Pesquisador)',
    action: 'Web Search • Falha de timeout',
    latency: '5.00s',
    tokens: '0',
    status: 'Falha',
  },
  {
    id: 'l9',
    time: '17:08:22',
    origin: 'Chat • Desenvolvimento',
    actor: 'Dante (Full-Stack)',
    action: 'Refatoração • TypeScript',
    latency: '1.02s',
    tokens: '1.180',
    status: 'Sucesso',
  },
];

export function AuditLogsPage() {
  const [search, setSearch] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [statusFilter, setStatusFilter] = useState('Todos');

  const filtered = LOG_ROWS.filter((row) => {
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      row.origin.toLowerCase().includes(q) ||
      row.actor.toLowerCase().includes(q) ||
      row.action.toLowerCase().includes(q);
    const matchesStatus =
      statusFilter === 'Todos' ? true : row.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
      {/* Breadcrumb */}
      <div className="px-4 md:px-7 py-3.5 border-b border-[#EAE6DF] text-[13px] shrink-0">
        <span className="text-[#7A756C]">Sistema</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="font-semibold text-[#1E1D1B]">Auditoria &amp; Logs</span>
      </div>

      <div className="px-4 md:px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
        {/* Header */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Histórico de Execução &amp; Auditoria
            </h1>
            <p className="text-[12.5px] text-[#7A756C] mt-1">
              Histórico detalhado de execuções locais, chamadas de agentes, fluxos e uso de ferramentas.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar CSV</span>
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Limpar Histórico</span>
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Configurações de Log</span>
            </button>
          </div>
        </div>

        {/* 4 KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] px-5 py-4">
            <div className="text-[12px] text-[#6E6A63]">Total de Execuções</div>
            <div className="text-[24px] font-semibold text-[#1E1D1B] mt-1">1.248</div>
            <div className="text-[11.5px] text-[#8C877E] mt-1">Últimas 24h</div>
          </div>
          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] px-5 py-4">
            <div className="text-[12px] text-[#6E6A63]">Taxa de Sucesso</div>
            <div className="text-[24px] font-semibold text-[#1E1D1B] mt-1">99.2%</div>
            <div className="text-[11.5px] text-[#8C877E] mt-1">10 falhas resolvidas</div>
          </div>
          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] px-5 py-4">
            <div className="text-[12px] text-[#6E6A63]">Tempo Médio (Latência)</div>
            <div className="text-[24px] font-semibold text-[#1E1D1B] mt-1">1.42s</div>
            <div className="text-[11.5px] text-[#8C877E] mt-1">Inferência local</div>
          </div>
          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] px-5 py-4">
            <div className="text-[12px] text-[#6E6A63]">Tokens Consumidos</div>
            <div className="text-[24px] font-semibold text-[#1E1D1B] mt-1">412.5k</div>
            <div className="text-[11.5px] text-[#8C877E] mt-1">Processamento local</div>
          </div>
        </div>

        {/* Search & Filters */}
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="relative flex-1 min-w-[260px]">
              <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar nos logs por agente, fluxo ou ferramenta..."
                className="w-full h-9 pl-9 pr-3 rounded-xl bg-white/90 border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
              />
            </div>

            <label className="flex items-center gap-2 text-[12px] text-[#4A4640] cursor-pointer">
              <button
                type="button"
                role="switch"
                aria-checked={autoRefresh}
                onClick={() => setAutoRefresh((v) => !v)}
                className={`w-8 h-4.5 rounded-full p-0.5 transition-colors cursor-pointer ${
                  autoRefresh ? 'bg-[#3A9B5C]' : 'bg-[#D6D0C4]'
                }`}
              >
                <span
                  className={`block w-3.5 h-3.5 rounded-full bg-white transition-transform ${
                    autoRefresh ? 'translate-x-3.5' : 'translate-x-0'
                  }`}
                />
              </button>
              <span>Auto-refresh (Live)</span>
            </label>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <select className="h-8 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B]">
                <option>Todos os Tipos</option>
                <option>Fluxo</option>
                <option>Chat</option>
                <option>Agente</option>
              </select>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-8 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B]"
              >
                <option value="Todos">Status: Todos</option>
                <option value="Sucesso">Status: Sucesso</option>
                <option value="Falha">Status: Falha</option>
              </select>
              <select className="h-8 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B]">
                <option>Agente: Todos</option>
                <option>Atlas</option>
                <option>Dante</option>
                <option>Sentinela</option>
              </select>
              <div className="h-8 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-[#6E6A63]" />
                <span>Últimas 24 horas</span>
              </div>
              <select className="h-8 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B]">
                <option>Nível: Info / Debug</option>
                <option>Nível: Erro</option>
              </select>
            </div>

            <span className="text-[11.5px] text-[#7A756C]">Exibindo 42 logs</span>
          </div>
        </div>

        {/* Logs Table */}
        <section className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] overflow-hidden shadow-[0_1px_3px_rgba(30,29,27,0.02)] mb-4">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[780px]">
              <thead>
                <tr className="bg-[#F6F3EC] border-b border-[#EAE6DF] text-[11.5px] font-medium text-[#6E6A63]">
                  <th className="py-2.5 px-4">Data / Hora</th>
                  <th className="py-2.5 px-4">Tipo / Origem</th>
                  <th className="py-2.5 px-4">Executante / Agente</th>
                  <th className="py-2.5 px-4">Ação / Ferramenta</th>
                  <th className="py-2.5 px-4">Latência</th>
                  <th className="py-2.5 px-4">Tokens</th>
                  <th className="py-2.5 px-4 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFECE5] text-[12px]">
                {filtered.map((row) => (
                  <tr key={row.id} className="hover:bg-[#FAF8F4]/80">
                    <td className="py-3 px-4 text-[#4A4640] tabular-nums">
                      {row.time}
                    </td>
                    <td className="py-3 px-4 text-[#1E1D1B]">{row.origin}</td>
                    <td className="py-3 px-4 text-[#1E1D1B]">{row.actor}</td>
                    <td className="py-3 px-4 text-[#4A4640]">{row.action}</td>
                    <td className="py-3 px-4 text-[#4A4640] tabular-nums">
                      {row.latency}
                    </td>
                    <td className="py-3 px-4 text-[#4A4640] tabular-nums">
                      {row.tokens}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <span
                        className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-medium ${
                          row.status === 'Sucesso'
                            ? 'bg-[#E7F4EC] text-[#2F7A4D]'
                            : 'bg-[#FBE8E6] text-[#B34336]'
                        }`}
                      >
                        {row.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="px-4 py-3 border-t border-[#EFECE5] flex items-center justify-between gap-3 flex-wrap text-[11.5px] text-[#7A756C]">
            <span>Exibindo 1-9 de 1.248 logs • Armazenamento local: 142 MB</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className="px-2.5 py-1 rounded-lg bg-white border border-[#E5E0D6] text-[#8C877E] cursor-pointer"
              >
                Anterior
              </button>
              <button
                type="button"
                className="w-7 h-7 rounded-lg bg-[#EFECE5] text-[#1E1D1B] font-medium cursor-pointer"
              >
                1
              </button>
              <button
                type="button"
                className="w-7 h-7 rounded-lg bg-white border border-[#E5E0D6] text-[#4A4640] cursor-pointer"
              >
                2
              </button>
              <button
                type="button"
                className="w-7 h-7 rounded-lg bg-white border border-[#E5E0D6] text-[#4A4640] cursor-pointer"
              >
                3
              </button>
              <span className="px-1">...</span>
              <button
                type="button"
                className="px-2 h-7 rounded-lg bg-white border border-[#E5E0D6] text-[#4A4640] cursor-pointer"
              >
                139
              </button>
              <button
                type="button"
                className="px-2.5 py-1 rounded-lg bg-white border border-[#E5E0D6] text-[#1E1D1B] font-medium cursor-pointer"
              >
                Próximo
              </button>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
