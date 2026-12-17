import { useState } from 'react';
import {
  ChevronRight,
  Code2,
  Cpu,
  FileText,
  Folder,
  Hand,
  History,
  Mail,
  Maximize2,
  Minus,
  Play,
  Plus,
  Save,
  Search,
  X,
  ZoomIn,
} from 'lucide-react';

type FlowsTab = 'Meus Fluxos' | 'Modelos' | 'Histórico';

interface FlowListItem {
  id: string;
  name: string;
  status: 'Ativo' | 'Em pausa';
  updated: string;
}

const FLOWS_LIST: FlowListItem[] = [
  { id: 'f1', name: 'Automação de Relatórios Mensais', status: 'Ativo', updated: 'há 2h' },
  { id: 'f2', name: 'Triagem de Suporte com IA', status: 'Ativo', updated: 'há 1d' },
  { id: 'f3', name: 'Pipeline de Análise de Código', status: 'Em pausa', updated: 'há 3d' },
  { id: 'f4', name: 'Extração & Resumo de Artigos', status: 'Ativo', updated: 'há 4d' },
  { id: 'f5', name: 'Notificação de Alertas Críticos', status: 'Ativo', updated: 'há 1 sem' },
];

export function FlowsPage() {
  const [drawerTab, setDrawerTab] = useState<FlowsTab>('Meus Fluxos');
  const [search, setSearch] = useState('');
  const [selectedFlowId, setSelectedFlowId] = useState('f1');
  const [selectedNodeId, setSelectedNodeId] = useState<string>('atlas');
  const [showNodeConfig, setShowNodeConfig] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [savedNotice, setSavedNotice] = useState(false);

  const selectedFlow =
    FLOWS_LIST.find((f) => f.id === selectedFlowId) ?? FLOWS_LIST[0];

  const filteredFlows = FLOWS_LIST.filter((f) => {
    const q = search.trim().toLowerCase();
    return !q || f.name.toLowerCase().includes(q);
  });

  return (
    <div className="flex-1 min-w-0 h-full flex overflow-hidden">
      {/* Secondary Flows Drawer */}
      <aside className="w-[248px] shrink-0 h-full bg-[#F8F6F1] border-r border-[#EAE6DF] flex flex-col select-none">
        {/* Search + Plus */}
        <div className="px-3 pt-3 pb-2.5 flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar fluxos..."
              className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
            />
          </div>
          <button
            type="button"
            title="Novo fluxo"
            className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4 stroke-[1.75]" />
          </button>
        </div>

        {/* Segmented Tabs */}
        <div className="px-3 pb-3">
          <div className="grid grid-cols-3 bg-[#EFECE5]/80 p-0.5 rounded-xl border border-[#EAE6DF]">
            {(['Meus Fluxos', 'Modelos', 'Histórico'] as FlowsTab[]).map((tab) => {
              const active = drawerTab === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setDrawerTab(tab)}
                  className={`py-1 rounded-lg text-[11px] transition-all cursor-pointer truncate px-1 ${
                    active
                      ? 'bg-white text-[#1E1D1B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                      : 'text-[#6E6A63] hover:text-[#1E1D1B]'
                  }`}
                >
                  {tab}
                </button>
              );
            })}
          </div>
        </div>

        {/* Flows List */}
        <div className="flex-1 overflow-y-auto thin-scroll px-2.5 pb-4 flex flex-col gap-1">
          {filteredFlows.map((flow) => {
            const active = flow.id === selectedFlowId;
            return (
              <button
                key={flow.id}
                type="button"
                onClick={() => setSelectedFlowId(flow.id)}
                className={`w-full text-left px-2.5 py-2.5 rounded-xl transition-colors cursor-pointer ${
                  active ? 'bg-[#EFECE5]' : 'hover:bg-[#EFECE5]/60'
                }`}
              >
                <div className="text-[12.5px] font-medium text-[#1E1D1B] leading-snug">
                  {flow.name}
                </div>
                <div className="text-[11px] text-[#7A756C] mt-0.5">
                  <span
                    className={
                      flow.status === 'Ativo'
                        ? 'text-[#3A7D52] font-medium'
                        : 'text-[#7A756C]'
                    }
                  >
                    {flow.status}
                  </span>
                  <span className="mx-1">•</span>
                  <span>{flow.updated}</span>
                </div>
              </button>
            );
          })}

          <button
            type="button"
            className="mt-2 px-2.5 py-2 rounded-xl text-[12.5px] font-medium text-[#57534E] hover:text-[#1E1D1B] hover:bg-[#EFECE5]/60 flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Novo Fluxo</span>
          </button>
        </div>
      </aside>

      {/* Main Canvas Area */}
      <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] flex flex-col overflow-hidden">
        {/* Top Header */}
        <header className="px-6 pt-4 pb-3 border-b border-[#EAE6DF] bg-[#F7F5F0] shrink-0">
          <div className="text-[12px] text-[#8C877E]">
            Fluxos <span className="mx-1.5">/</span>
            <span className="text-[#1E1D1B] font-medium">{selectedFlow.name}</span>
          </div>

          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[#1E1D1B] mt-1 leading-tight">
            {selectedFlow.name}
          </h1>

          <div className="mt-3 flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#E7F4EC] text-[#2F7A4D] text-[12px] font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-[#3A8E59]" />
                <span>{selectedFlow.status}</span>
              </span>

              <button
                type="button"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
              >
                <Play className="w-3.5 h-3.5 text-[#4A4640] stroke-[1.8]" />
                <span>Executar agora</span>
              </button>
            </div>

            <div className="flex items-center gap-3 text-[12px] text-[#4A4640] flex-wrap">
              <button
                type="button"
                onClick={() => setZoom(100)}
                className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[#EFECE5] transition-colors cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5 text-[#6E6A63]" />
                <span>Zoom {zoom}%</span>
              </button>
              <button
                type="button"
                className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[#EFECE5] transition-colors cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5 text-[#6E6A63]" />
                <span>Variáveis</span>
              </button>
              <button
                type="button"
                className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[#EFECE5] transition-colors cursor-pointer"
              >
                <History className="w-3.5 h-3.5 text-[#6E6A63]" />
                <span>Histórico de Versões</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSavedNotice(true);
                  setTimeout(() => setSavedNotice(false), 1600);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
              >
                <Save className="w-3.5 h-3.5 text-[#57534E]" />
                <span>{savedNotice ? 'Salvo!' : 'Salvar Fluxo'}</span>
              </button>
            </div>
          </div>
        </header>

        {/* Dotted Canvas */}
        <div
          className="flex-1 relative overflow-auto thin-scroll"
          style={{
            backgroundColor: '#F7F5F0',
            backgroundImage: 'radial-gradient(#D8D2C7 1px, transparent 1px)',
            backgroundSize: '16px 16px',
          }}
        >
          {/* Floating Node Config Card */}
          {showNodeConfig && (
            <div className="absolute top-5 right-5 z-20 w-[224px] rounded-2xl bg-[#FDFBF7] border border-[#E5E0D6] shadow-[0_6px_20px_rgba(30,29,27,0.06)] overflow-hidden">
              <div className="px-4 py-3 flex items-center justify-between border-b border-[#EFECE5]">
                <span className="text-[12.5px] font-semibold text-[#1E1D1B]">
                  Configurações do Nó
                </span>
                <button
                  type="button"
                  onClick={() => setShowNodeConfig(false)}
                  className="text-[#7A756C] hover:text-[#1E1D1B] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="divide-y divide-[#EFECE5]">
                {[
                  'Parâmetros',
                  'Prompt do Agente',
                  'Modelo: GPT-4o',
                  'Testar nó',
                ].map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="w-full px-4 py-2.5 flex items-center justify-between text-[12px] text-[#2C2A27] hover:bg-[#F7F5F0] transition-colors cursor-pointer"
                  >
                    <span>{item}</span>
                    <ChevronRight className="w-3.5 h-3.5 text-[#8C877E]" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Bottom-Left Zoom / Pan Controls */}
          <div className="absolute bottom-5 left-5 z-20 rounded-xl bg-[#FDFBF7] border border-[#E5E0D6] shadow-[0_2px_8px_rgba(30,29,27,0.05)] flex flex-col divide-y divide-[#EFECE5] overflow-hidden">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(150, z + 10))}
              title="Aumentar zoom"
              className="w-8 h-8 flex items-center justify-center text-[#57534E] hover:bg-[#F3F0EA] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(70, z - 10))}
              title="Diminuir zoom"
              className="w-8 h-8 flex items-center justify-center text-[#57534E] hover:bg-[#F3F0EA] cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(100)}
              title="Ajustar à tela"
              className="w-8 h-8 flex items-center justify-center text-[#57534E] hover:bg-[#F3F0EA] cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="Mover canvas"
              className="w-8 h-8 flex items-center justify-center text-[#57534E] hover:bg-[#F3F0EA] cursor-pointer"
            >
              <Hand className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Workflow Graph */}
          <div
            className="min-w-[940px] min-h-[520px] h-full flex items-center justify-center p-10 origin-center transition-transform"
            style={{ transform: `scale(${zoom / 100})` }}
          >
            <div className="relative w-[880px] h-[300px]">
              {/* SVG Connectors */}
              <svg
                viewBox="0 0 880 300"
                className="absolute inset-0 w-full h-full pointer-events-none"
              >
                <defs>
                  <marker
                    id="flow-arrow"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 8 5 L 0 9 z" fill="#C4BEB2" />
                  </marker>
                </defs>

                {/* Trigger -> Atlas */}
                <line
                  x1="196"
                  y1="150"
                  x2="254"
                  y2="150"
                  stroke="#C4BEB2"
                  strokeWidth="1.5"
                  markerEnd="url(#flow-arrow)"
                />

                {/* Atlas -> Dante */}
                <line
                  x1="446"
                  y1="150"
                  x2="504"
                  y2="150"
                  stroke="#C4BEB2"
                  strokeWidth="1.5"
                  markerEnd="url(#flow-arrow)"
                />

                {/* Dante -> PDF */}
                <path
                  d="M 686 150 C 718 150, 708 75, 738 75"
                  fill="none"
                  stroke="#C4BEB2"
                  strokeWidth="1.5"
                  markerEnd="url(#flow-arrow)"
                />

                {/* Dante -> Notify */}
                <path
                  d="M 686 150 C 718 150, 708 225, 738 225"
                  fill="none"
                  stroke="#C4BEB2"
                  strokeWidth="1.5"
                  markerEnd="url(#flow-arrow)"
                />
              </svg>

              {/* Node 1: Gatilho */}
              <button
                type="button"
                onClick={() => {
                  setSelectedNodeId('trigger');
                  setShowNodeConfig(true);
                }}
                className={`absolute left-[10px] top-[98px] w-[186px] text-left rounded-2xl bg-[#FDFBF7] border p-3.5 shadow-[0_2px_10px_rgba(30,29,27,0.04)] transition-colors cursor-pointer ${
                  selectedNodeId === 'trigger'
                    ? 'border-[#9E978B] ring-1 ring-[#9E978B]/30'
                    : 'border-[#E5E0D6] hover:border-[#C9C2B6]'
                }`}
              >
                <div className="w-7 h-7 rounded-lg bg-[#EFECE5] flex items-center justify-center">
                  <Folder className="w-3.5 h-3.5 text-[#57534E]" />
                </div>
                <div className="mt-2.5 text-[12px] font-semibold text-[#1E1D1B]">
                  Gatilho: Novo Arquivo
                </div>
                <div className="mt-0.5 text-[10.5px] text-[#7A756C]">
                  Pasta de entrada (Drive / Estúdio)
                </div>
                <span className="w-2.5 h-2.5 rounded-full bg-white border border-[#C4BEB2] absolute -right-1.5 top-1/2 -translate-y-1/2" />
              </button>

              {/* Node 2: Atlas */}
              <button
                type="button"
                onClick={() => {
                  setSelectedNodeId('atlas');
                  setShowNodeConfig(true);
                }}
                className={`absolute left-[260px] top-[88px] w-[186px] text-left rounded-2xl bg-[#FDFBF7] border p-3.5 shadow-[0_2px_10px_rgba(30,29,27,0.04)] transition-colors cursor-pointer ${
                  selectedNodeId === 'atlas'
                    ? 'border-[#9E978B] ring-1 ring-[#9E978B]/30'
                    : 'border-[#E5E0D6] hover:border-[#C9C2B6]'
                }`}
              >
                <span className="w-2.5 h-2.5 rounded-full bg-white border border-[#C4BEB2] absolute -left-1.5 top-1/2 -translate-y-1/2" />
                <div className="w-7 h-7 rounded-lg bg-[#EFECE5] flex items-center justify-center">
                  <Cpu className="w-3.5 h-3.5 text-[#57534E]" />
                </div>
                <div className="mt-2.5 text-[12px] font-semibold text-[#1E1D1B]">
                  Agente: Atlas (Pesquisa)
                </div>
                <div className="mt-0.5 text-[10.5px] text-[#7A756C]">
                  Extrair dados e validar fontes
                </div>
                <div className="mt-2 inline-block px-2 py-0.5 rounded-full bg-[#EFECE5] text-[10px] text-[#57534E]">
                  IA Processamento
                </div>
                <span className="w-2.5 h-2.5 rounded-full bg-white border border-[#C4BEB2] absolute -right-1.5 top-1/2 -translate-y-1/2" />
              </button>

              {/* Node 3: Dante */}
              <button
                type="button"
                onClick={() => {
                  setSelectedNodeId('dante');
                  setShowNodeConfig(true);
                }}
                className={`absolute left-[510px] top-[88px] w-[176px] text-left rounded-2xl bg-[#FDFBF7] border p-3.5 shadow-[0_2px_10px_rgba(30,29,27,0.04)] transition-colors cursor-pointer ${
                  selectedNodeId === 'dante'
                    ? 'border-[#9E978B] ring-1 ring-[#9E978B]/30'
                    : 'border-[#E5E0D6] hover:border-[#C9C2B6]'
                }`}
              >
                <span className="w-2.5 h-2.5 rounded-full bg-white border border-[#C4BEB2] absolute -left-1.5 top-1/2 -translate-y-1/2" />
                <div className="w-7 h-7 rounded-lg bg-[#EFECE5] flex items-center justify-center">
                  <Code2 className="w-3.5 h-3.5 text-[#57534E]" />
                </div>
                <div className="mt-2.5 text-[12px] font-semibold text-[#1E1D1B]">
                  Agente: Dante (Resumo)
                </div>
                <div className="mt-0.5 text-[10.5px] text-[#7A756C]">
                  Gerar síntese e formatar Markdown
                </div>
                <div className="mt-2 inline-block px-2 py-0.5 rounded-full bg-[#EFECE5] text-[10px] text-[#57534E]">
                  IA Geração
                </div>
                <span className="w-2.5 h-2.5 rounded-full bg-white border border-[#C4BEB2] absolute -right-1.5 top-1/2 -translate-y-1/2" />
              </button>

              {/* Node 4: Gerar Relatório PDF */}
              <button
                type="button"
                onClick={() => {
                  setSelectedNodeId('pdf');
                  setShowNodeConfig(true);
                }}
                className={`absolute left-[744px] top-[24px] w-[166px] text-left rounded-2xl bg-[#FDFBF7] border p-3.5 shadow-[0_2px_10px_rgba(30,29,27,0.04)] transition-colors cursor-pointer ${
                  selectedNodeId === 'pdf'
                    ? 'border-[#9E978B] ring-1 ring-[#9E978B]/30'
                    : 'border-[#E5E0D6] hover:border-[#C9C2B6]'
                }`}
              >
                <span className="w-2.5 h-2.5 rounded-full bg-white border border-[#C4BEB2] absolute -left-1.5 top-1/2 -translate-y-1/2" />
                <div className="w-7 h-7 rounded-lg bg-[#EFECE5] flex items-center justify-center">
                  <FileText className="w-3.5 h-3.5 text-[#57534E]" />
                </div>
                <div className="mt-2.5 text-[12px] font-semibold text-[#1E1D1B]">
                  Gerar Relatório PDF
                </div>
                <div className="mt-0.5 text-[10.5px] text-[#7A756C]">
                  Exportar arquivo formatado
                </div>
              </button>

              {/* Node 5: Notificar Equipe */}
              <button
                type="button"
                onClick={() => {
                  setSelectedNodeId('notify');
                  setShowNodeConfig(true);
                }}
                className={`absolute left-[744px] top-[174px] w-[166px] text-left rounded-2xl bg-[#FDFBF7] border p-3.5 shadow-[0_2px_10px_rgba(30,29,27,0.04)] transition-colors cursor-pointer ${
                  selectedNodeId === 'notify'
                    ? 'border-[#9E978B] ring-1 ring-[#9E978B]/30'
                    : 'border-[#E5E0D6] hover:border-[#C9C2B6]'
                }`}
              >
                <span className="w-2.5 h-2.5 rounded-full bg-white border border-[#C4BEB2] absolute -left-1.5 top-1/2 -translate-y-1/2" />
                <div className="w-7 h-7 rounded-lg bg-[#EFECE5] flex items-center justify-center">
                  <Mail className="w-3.5 h-3.5 text-[#57534E]" />
                </div>
                <div className="mt-2.5 text-[12px] font-semibold text-[#1E1D1B]">
                  Notificar Equipe
                </div>
                <div className="mt-0.5 text-[10.5px] text-[#7A756C]">
                  Canal Slack / Email com anexo
                </div>
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
