import { useState } from 'react';
import {
  Database,
  FileSpreadsheet,
  FileText,
  Folder,
  Github,
  Plug,
  Plus,
  Presentation,
  RefreshCw,
  Search,
  Upload,
} from 'lucide-react';

type KnowledgeTab = 'Todos' | 'Manuais' | 'Políticas' | 'Arquivos';

interface KnowledgeFolder {
  id: string;
  name: string;
  count: string;
}

interface KnowledgeDoc {
  id: string;
  name: string;
  type: string;
  size: string;
  updated: string;
  author: string;
  icon: 'doc' | 'sheet' | 'slides';
  category: Exclude<KnowledgeTab, 'Todos'>;
}

const KNOWLEDGE_FOLDERS: KnowledgeFolder[] = [
  { id: 'kf1', name: 'Documentação Técnica', count: '6 itens' },
  { id: 'kf2', name: 'Políticas & Compliance', count: '4 itens' },
  { id: 'kf3', name: 'Guias de Integração', count: '8 itens' },
  { id: 'kf4', name: 'Pesquisas & Relatórios', count: '12 itens' },
  { id: 'kf5', name: 'Atas e Reuniões', count: '5 itens' },
  { id: 'kf6', name: 'Manuais de Onboarding', count: '3 itens' },
];

const KNOWLEDGE_DOCS: KnowledgeDoc[] = [
  {
    id: 'kd1',
    name: 'Manual de Arquitetura de Software v2.4.pdf',
    type: 'PDF Document',
    size: '4.2 MB',
    updated: 'Atualizado hoje',
    author: 'por Dante',
    icon: 'doc',
    category: 'Manuais',
  },
  {
    id: 'kd2',
    name: 'Diretrizes de Segurança e Guardrails 2026.docx',
    type: 'DOCX Document',
    size: '1.8 MB',
    updated: 'Atualizado há 1 dia',
    author: 'por Sentinela',
    icon: 'doc',
    category: 'Políticas',
  },
  {
    id: 'kd3',
    name: 'Base_Conhecimento_Clientes.csv',
    type: 'CSV Data',
    size: '12.4 MB',
    updated: 'Atualizado há 3 dias',
    author: 'por Atlas',
    icon: 'sheet',
    category: 'Arquivos',
  },
  {
    id: 'kd4',
    name: 'Wiki Interna - Regras de Estilo Minimalista.md',
    type: 'Markdown',
    size: '340 KB',
    updated: 'Atualizado há 5 dias',
    author: 'por Maya',
    icon: 'doc',
    category: 'Manuais',
  },
  {
    id: 'kd5',
    name: 'Política de Governança de Dados.pdf',
    type: 'PDF Document',
    size: '2.1 MB',
    updated: 'Atualizado há 1 semana',
    author: 'por Sentinela',
    icon: 'doc',
    category: 'Políticas',
  },
  {
    id: 'kd6',
    name: 'Apresentação de Onboarding_2026.pptx',
    type: 'Slides',
    size: '8.6 MB',
    updated: 'Atualizado há 2 semanas',
    author: 'por Clara',
    icon: 'slides',
    category: 'Arquivos',
  },
];

export function KnowledgePage() {
  const [activeTab, setActiveTab] = useState<KnowledgeTab>('Todos');
  const [search, setSearch] = useState('');

  const filteredDocs = KNOWLEDGE_DOCS.filter((doc) => {
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      doc.name.toLowerCase().includes(q) ||
      doc.type.toLowerCase().includes(q) ||
      doc.author.toLowerCase().includes(q);
    const matchesTab = activeTab === 'Todos' ? true : doc.category === activeTab;
    return matchesSearch && matchesTab;
  });

  const renderDocIcon = (icon: KnowledgeDoc['icon']) => {
    const cls = 'w-4 h-4 text-[#57534E] stroke-[1.65]';
    if (icon === 'sheet') return <FileSpreadsheet className={cls} />;
    if (icon === 'slides') return <Presentation className={cls} />;
    return <FileText className={cls} />;
  };

  return (
    <div className="flex-1 min-w-0 h-full flex overflow-hidden">
      {/* Secondary Knowledge Drawer */}
      <aside className="w-[248px] shrink-0 h-full bg-[#F8F6F1] border-r border-[#EAE6DF] flex flex-col justify-between select-none">
        <div className="flex flex-col min-h-0 flex-1">
          {/* Search + Plus */}
          <div className="px-3 pt-3 pb-2.5 flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar base de conhe..."
                className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
              />
            </div>
            <button
              type="button"
              title="Adicionar documento"
              className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4 stroke-[1.75]" />
            </button>
          </div>

          {/* Underline Filter Tabs */}
          <div className="px-3 border-b border-[#EAE6DF] flex items-center justify-between gap-1">
            {(['Todos', 'Manuais', 'Políticas', 'Arquivos'] as KnowledgeTab[]).map(
              (tab) => {
                const active = activeTab === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    className={`pb-2 text-[11.5px] border-b-2 transition-colors cursor-pointer ${
                      active
                        ? 'border-[#1E1D1B] text-[#1E1D1B] font-medium'
                        : 'border-transparent text-[#7A756C] hover:text-[#1E1D1B]'
                    }`}
                  >
                    {tab}
                  </button>
                );
              }
            )}
          </div>

          {/* Folders List */}
          <div className="flex-1 overflow-y-auto thin-scroll px-3 py-3 flex flex-col gap-1">
            {KNOWLEDGE_FOLDERS.map((folder) => (
              <button
                key={folder.id}
                type="button"
                className="w-full text-left px-2 py-2 -mx-1 rounded-xl hover:bg-[#EFECE5]/75 transition-colors flex items-start gap-2.5 cursor-pointer"
              >
                <Folder className="w-4 h-4 text-[#6E6A63] stroke-[1.65] shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-[#1E1D1B] leading-snug truncate">
                    {folder.name}
                  </div>
                  <div className="text-[11px] text-[#8C877E] mt-0.5">
                    {folder.count}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Bottom Count */}
        <div className="px-4 py-3 border-t border-[#EAE6DF] text-[11.5px] text-[#7A756C]">
          Total: 38 documentos
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
        {/* Top Breadcrumb */}
        <div className="px-7 py-3.5 border-b border-[#EAE6DF] text-[13px] shrink-0">
          <span className="text-[#7A756C]">Conhecimento</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">Base de Conhecimento</span>
        </div>

        <div className="px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
          {/* Header Row */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
                Base de Conhecimento
              </h1>
              <p className="text-[12.5px] text-[#7A756C] mt-1">
                Gerencie documentos, bases vetoriais e fontes de dados para a IA
              </p>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
              >
                <Upload className="w-3.5 h-3.5 stroke-[1.75]" />
                <span>Importar Arquivo</span>
              </button>
              <button
                type="button"
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
              >
                <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
                <span>Adicionar Fonte</span>
              </button>
            </div>
          </div>

          {/* 4 Summary Metric Cards */}
          <div className="flex flex-wrap gap-3">
            <div className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-3 min-w-[140px]">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
                <FileText className="w-3.5 h-3.5" />
                <span>Documentos</span>
              </div>
              <div className="text-[17px] font-semibold text-[#1E1D1B] mt-1">38</div>
            </div>

            <div className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-3 min-w-[160px]">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
                <Plug className="w-3.5 h-3.5" />
                <span>Fontes Conectadas</span>
              </div>
              <div className="text-[17px] font-semibold text-[#1E1D1B] mt-1">6</div>
            </div>

            <div className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-3 min-w-[180px]">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
                <Database className="w-3.5 h-3.5" />
                <span>Armazenamento</span>
              </div>
              <div className="text-[17px] font-semibold text-[#1E1D1B] mt-1">
                1.2 GB / 10 GB
              </div>
            </div>

            <div className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-3 min-w-[140px]">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Sincronizado</span>
              </div>
              <div className="text-[17px] font-semibold text-[#1E1D1B] mt-1">
                Há 5 min
              </div>
            </div>
          </div>

          {/* Table + Connected Sources */}
          <div className="flex flex-col xl:flex-row gap-4 items-start pb-6">
            {/* Documents Table */}
            <section className="flex-1 w-full rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] overflow-hidden shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
              <div className="grid grid-cols-12 bg-[#F6F3EC] border-b border-[#EAE6DF] px-5 py-2.5 text-[11.5px] font-medium text-[#7A756C]">
                <div className="col-span-5">Nome</div>
                <div className="col-span-1">Tipo</div>
                <div className="col-span-2 text-right pr-4">Tamanho</div>
                <div className="col-span-2">Última Atualização</div>
                <div className="col-span-2 text-right">Status</div>
              </div>

              <div className="divide-y divide-[#EFECE5]">
                {filteredDocs.map((doc) => (
                  <div
                    key={doc.id}
                    className="grid grid-cols-12 items-center px-5 py-3.5 hover:bg-[#FAF8F4]/70 transition-colors"
                  >
                    <div className="col-span-6 flex items-center gap-3 min-w-0 pr-3">
                      <div className="w-8 h-8 rounded-lg bg-[#EFECE5] flex items-center justify-center shrink-0">
                        {renderDocIcon(doc.icon)}
                      </div>
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[#1E1D1B] leading-snug truncate">
                          {doc.name}
                        </div>
                        <div className="text-[11px] text-[#8C877E] mt-0.5">
                          {doc.type}
                        </div>
                      </div>
                    </div>

                    <div className="col-span-2 text-[12.5px] text-[#4A4640] text-right pr-4 tabular-nums">
                      {doc.size}
                    </div>

                    <div className="col-span-2 min-w-0">
                      <div className="text-[12px] text-[#1E1D1B] leading-snug">
                        {doc.updated}
                      </div>
                      <div className="text-[11px] text-[#8C877E] mt-0.5">
                        {doc.author}
                      </div>
                    </div>

                    <div className="col-span-2 flex items-center justify-end gap-1.5 text-[12px] text-[#6E6A63]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#B4AEA2]" />
                      <span>Sincronizado</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Right Connected Sources Card */}
            <aside className="w-full xl:w-[254px] shrink-0 rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-4 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
              <h2 className="text-[13.5px] font-semibold text-[#1E1D1B] mb-3.5">
                Fontes Conectadas
              </h2>

              <div className="flex flex-col gap-3.5">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-[#EFECE5] flex items-center justify-center shrink-0 text-[12px] font-bold text-[#3B6998]">
                    ▲
                  </div>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[#1E1D1B]">
                      Google Drive
                    </div>
                    <div className="text-[11px] text-[#7A756C]">
                      Sincronizado • 18 docs
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-[#EFECE5] flex items-center justify-center shrink-0 text-[12px] font-bold text-[#1E1D1B]">
                    N
                  </div>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[#1E1D1B]">
                      Notion Workspace
                    </div>
                    <div className="text-[11px] text-[#7A756C]">
                      Sincronizado • 12 docs
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-[#EFECE5] flex items-center justify-center shrink-0">
                    <Folder className="w-4 h-4 text-[#57534E]" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[#1E1D1B]">
                      Arquivos Locais
                    </div>
                    <div className="text-[11px] text-[#7A756C]">8 docs</div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-[#EFECE5] flex items-center justify-center shrink-0">
                    <Github className="w-4 h-4 text-[#1E1D1B]" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[#1E1D1B]">
                      GitHub Wiki
                    </div>
                    <div className="text-[11px] text-[#7A756C]">
                      Sincronizado • 2 repos
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-4 pt-3.5 border-t border-[#EFECE5]">
                <div className="text-[11.5px] text-[#6E6A63]">
                  12% utilizado (1.2 GB de 10 GB)
                </div>
                <div className="mt-2 w-full h-1.5 rounded-full bg-[#EAE6DF] overflow-hidden">
                  <div className="h-full rounded-full bg-[#4A4640] w-[12%]" />
                </div>
              </div>
            </aside>
          </div>
        </div>
      </main>
    </div>
  );
}
