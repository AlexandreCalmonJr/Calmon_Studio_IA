import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  Film,
  Folder,
  FolderPlus,
  HardDrive,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';

type RagStatus = 'Indexado' | 'Não indexável';
type FilterId = 'todos' | 'documentos' | 'imagens' | 'codigo' | 'audio-video';

interface LocalFile {
  id: string;
  name: string;
  size: string;
  modified: string;
  rag: RagStatus;
  kind: 'pdf' | 'md' | 'image' | 'csv' | 'video' | 'code' | 'doc';
  path: string;
}

const FILES: LocalFile[] = [
  { id: 'f1', name: 'Manual_Arquitetura_Software_v2.4.pdf', size: '4.2 MB', modified: 'Hoje, 10:24', rag: 'Indexado', kind: 'pdf', path: '~/CalmonStudio/documentos/' },
  { id: 'f2', name: 'Diretrizes_Segurança_Guardrails.md', size: '340 KB', modified: 'Ontem, 16:15', rag: 'Indexado', kind: 'md', path: '~/CalmonStudio/documentos/' },
  { id: 'f3', name: 'pavilhão_cinematografico_01.jpg', size: '2.8 MB', modified: '16 Dez, 14:02', rag: 'Não indexável', kind: 'image', path: '~/CalmonStudio/assets/' },
  { id: 'f4', name: 'Base_Dados_Clientes_Q4.csv', size: '12.4 MB', modified: '14 Dez, 11:20', rag: 'Indexado', kind: 'csv', path: '~/CalmonStudio/documentos/' },
  { id: 'f5', name: 'cena_amanhecer_traveling.mp4', size: '42.1 MB', modified: '12 Dez, 09:45', rag: 'Não indexável', kind: 'video', path: '~/CalmonStudio/assets/' },
  { id: 'f6', name: 'MetricsCard.tsx', size: '18 KB', modified: '10 Dez, 18:02', rag: 'Indexado', kind: 'code', path: '~/CalmonStudio/codigo_fonte/' },
  { id: 'f7', name: 'Relatorio_Atividades_Novembro.docx', size: '1.8 MB', modified: '08 Dez, 15:30', rag: 'Indexado', kind: 'doc', path: '~/CalmonStudio/documentos/' },
];

const FILTERS: Array<{ id: FilterId; label: string }> = [
  { id: 'todos', label: 'Todos' },
  { id: 'documentos', label: 'Documentos' },
  { id: 'imagens', label: 'Imagens' },
  { id: 'codigo', label: 'Código' },
  { id: 'audio-video', label: 'Áudio & Vídeo' },
];

const FILTER_KINDS: Partial<Record<FilterId, LocalFile['kind'][]>> = {
  documentos: ['pdf', 'md', 'doc', 'csv'],
  imagens: ['image'],
  codigo: ['code'],
  'audio-video': ['video'],
};

const QUICK_FOLDERS = [
  'Área de Trabalho',
  'Documentos',
  'Projetos Local-First',
  'Bases de Conhecimento',
  'Mídias Geradas',
];

const TREE = [
  { name: 'documentos/', open: true, children: ['Manuais', 'Relatórios_2026', 'Especificações'] },
  { name: 'codigo_fonte/', open: false, children: [] },
  { name: 'assets/', open: false, children: [] },
  { name: 'backups/', open: false, children: [] },
];

const KIND_ICON = {
  pdf: FileText,
  md: FileText,
  doc: FileText,
  csv: FileSpreadsheet,
  image: FileImage,
  video: Film,
  code: FileCode,
} as const;

const compactButton =
  'flex h-7 items-center gap-1 rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[11.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]';

/** Gestor de Ficheiros Locais: árvore, lista e inspetor do arquivo. */
export function LocalFilesPage() {
  const [selectedId, setSelectedId] = useState(FILES[0].id);
  const [filter, setFilter] = useState<FilterId>('todos');
  const [query, setQuery] = useState('');
  const [inspectorOpen, setInspectorOpen] = useState(true);

  const selected = FILES.find((file) => file.id === selectedId) ?? FILES[0];

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    const kinds = FILTER_KINDS[filter];
    return FILES.filter((file) => {
      if (kinds && !kinds.includes(file.kind)) return false;
      return !term || file.name.toLowerCase().includes(term);
    });
  }, [filter, query]);

  const SelectedIcon = KIND_ICON[selected.kind];

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[#F7F5F0]">
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 px-6 pb-2 pt-4">
          <div className="text-[12.5px]">
            <span className="text-[#7A756C]">Estúdio</span>
            <span className="mx-2 text-[#B8B2A6]">/</span>
            <span className="font-semibold text-[#1E1D1B]">Gestor de Ficheiros Locais</span>
          </div>
          <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
                Gestor de Ficheiros Locais
              </h1>
              <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
                Navegue, gerencie e organize arquivos locais, documentos e dados indexados no disco.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={compactButton}>
                <Plus className="h-3 w-3" /> Adicionar Arquivo
              </button>
              <button type="button" className={compactButton}>
                <Folder className="h-3 w-3" /> Nova Pasta
              </button>
              <button type="button" className={compactButton}>
                <RefreshCw className="h-3 w-3" /> Sincronizar Tudo
              </button>
            </div>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 border-t border-[#EAE6DF] lg:grid-cols-[230px_minmax(0,1fr)_310px]">
          {/* Árvore de pastas */}
          <aside className="flex min-h-0 flex-col border-r border-[#EAE6DF] bg-[#FAF8F4]">
            <div className="flex items-center justify-between px-3 pb-1 pt-3 text-[11px] font-medium text-[#6E6A63]">
              LOCAIS &amp; PASTAS
              <span className="flex items-center gap-1.5 text-[#8C877E]">
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                <FolderPlus className="h-3 w-3" aria-hidden="true" />
              </span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2 thin-scroll">
              {QUICK_FOLDERS.map((folder) => (
                <button
                  key={folder}
                  type="button"
                  className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] text-[#4A4640] hover:bg-[#EFECE5]"
                >
                  <Folder className="h-3.5 w-3.5 text-[#8C877E]" aria-hidden="true" />
                  {folder}
                </button>
              ))}

              <div className="mt-2 border-t border-[#EAE6DF] pt-2 text-[11px] font-medium text-[#6E6A63]">
                CalmonStudio/
              </div>
              {TREE.map((node) => (
                <div key={node.name}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-1 rounded-lg px-2 py-1 text-left text-[11.5px] text-[#4A4640] hover:bg-[#EFECE5]"
                  >
                    {node.open ? (
                      <ChevronDown className="h-3 w-3 text-[#8C877E]" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3 w-3 text-[#8C877E]" aria-hidden="true" />
                    )}
                    <Folder className="h-3.5 w-3.5 text-[#8C877E]" aria-hidden="true" />
                    {node.name}
                  </button>
                  {node.open
                    ? node.children.map((child) => (
                        <button
                          key={child}
                          type="button"
                          className="flex w-full items-center gap-1 rounded-lg py-1 pl-8 pr-2 text-left text-[11.5px] text-[#6E6A63] hover:bg-[#EFECE5]"
                        >
                          <ChevronRight className="h-3 w-3" aria-hidden="true" />
                          <Folder className="h-3.5 w-3.5" aria-hidden="true" />
                          {child}
                        </button>
                      ))
                    : null}
                </div>
              ))}
            </div>
            <div className="border-t border-[#EAE6DF] px-3 py-2.5">
              <p className="m-0 flex items-center gap-1.5 text-[11px] font-medium text-[#4A4640]">
                <HardDrive className="h-3.5 w-3.5 text-[#8C877E]" aria-hidden="true" />
                Disco Local (SSD)
              </p>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#EAE6DF]">
                <div className="h-full w-[53%] rounded-full bg-[#B49A86]" />
              </div>
              <p className="m-0 mt-1 text-[10.5px] text-[#8C877E]">242 GB livres de 512 GB</p>
            </div>
          </aside>

          {/* Lista de arquivos */}
          <section className="flex min-h-0 min-w-0 flex-col bg-[#FDFBF7]">
            <div className="flex flex-col gap-2 border-b border-[#EAE6DF] px-3 py-2.5">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  aria-label="Buscar arquivos locais"
                  placeholder="Buscar arquivos locais..."
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="h-8 w-full rounded-lg border border-[#E5E0D6] bg-white pl-9 pr-3 text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filtrar arquivos">
                  {FILTERS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={filter === item.id}
                      onClick={() => setFilter(item.id)}
                      className={`rounded-lg px-2 py-0.5 text-[11px] ${
                        filter === item.id
                          ? 'border border-[#CFC9BD] bg-[#EFECE5] font-medium text-[#1E1D1B]'
                          : 'border border-transparent text-[#6E6A63] hover:bg-[#EFECE5]/60'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <span className="text-[10.5px] text-[#8C877E]">Nome (A-Z) · Modificado recentemente</span>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto thin-scroll">
              <table className="w-full min-w-[560px] border-collapse text-left">
                <thead className="sticky top-0 bg-[#F6F3EC] text-[10.5px] font-medium text-[#6E6A63]">
                  <tr className="border-b border-[#EAE6DF]">
                    <th scope="col" className="px-3 py-2">Nome</th>
                    <th scope="col" className="px-3 py-2">Tamanho</th>
                    <th scope="col" className="px-3 py-2">Modificado</th>
                    <th scope="col" className="px-3 py-2">Status RAG</th>
                  </tr>
                </thead>
                <tbody className="text-[11.5px]">
                  {visible.map((file) => {
                    const Icon = KIND_ICON[file.kind];
                    const active = file.id === selectedId;
                    return (
                      <tr
                        key={file.id}
                        onClick={() => {
                          setSelectedId(file.id);
                          setInspectorOpen(true);
                        }}
                        aria-selected={active}
                        className={`cursor-pointer border-b border-[#F0ECE3] ${
                          active ? 'bg-[#F3EFE7]' : 'hover:bg-[#FAF8F4]'
                        }`}
                      >
                        <td className="flex items-center gap-2 px-3 py-2 text-[#1E1D1B]">
                          <Icon className="h-3.5 w-3.5 shrink-0 text-[#8C877E]" aria-hidden="true" />
                          <span className="truncate">{file.name}</span>
                        </td>
                        <td className="px-3 py-2 tabular-nums text-[#6E6A63]">{file.size}</td>
                        <td className="px-3 py-2 text-[#6E6A63]">{file.modified}</td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[9.5px] ${
                              file.rag === 'Indexado'
                                ? 'bg-[#EAF3EC] text-[#3A7D52]'
                                : 'bg-[#EFECE5] text-[#6E6A63]'
                            }`}
                          >
                            {file.rag}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Inspetor */}
          {inspectorOpen ? (
            <aside className="flex min-h-0 flex-col border-l border-[#EAE6DF] bg-white">
              <div className="flex items-center justify-between border-b border-[#EAE6DF] px-3 py-2">
                <span className="text-[10.5px] font-medium tracking-wide text-[#6E6A63]">
                  INSPETOR DE ARQUIVO
                </span>
                <button
                  type="button"
                  aria-label="Fechar inspetor"
                  onClick={() => setInspectorOpen(false)}
                  className="rounded-md p-1 text-[#8C877E] hover:bg-[#EFECE5]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 thin-scroll">
                <div className="flex items-start gap-2">
                  <SelectedIcon className="mt-0.5 h-6 w-6 shrink-0 text-[#8C877E]" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="m-0 truncate text-[12px] font-semibold text-[#1E1D1B]">{selected.name}</p>
                    <p className="m-0 text-[10.5px] text-[#8C877E]">
                      Documento local • {selected.size}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className={compactButton}>Abrir Arquivo</button>
                  <button type="button" className={compactButton}>Inspecionar Chunks</button>
                  <button type="button" className={compactButton}>Remover</button>
                </div>

                <dl className="m-0 flex flex-col gap-2 border-t border-[#EFECE5] pt-2.5 text-[11px]">
                  {[
                    ['Caminho local', `${selected.path}${selected.name}`],
                    ['Tamanho', selected.size],
                    ['Modificado', selected.modified],
                    ['Indexação RAG', selected.rag === 'Indexado' ? '✓ 100% Indexado localmente' : 'Não indexável'],
                    ['Permissões locais', 'Leitura e Escrita • Proprietário'],
                  ].map(([label, value]) => (
                    <div key={label} className="flex items-start justify-between gap-3">
                      <dt className="shrink-0 text-[#8C877E]">{label}</dt>
                      <dd className="m-0 min-w-0 truncate text-right text-[#4A4640]">{value}</dd>
                    </div>
                  ))}
                </dl>

                <div className="rounded-xl border border-[#E5E0D6] bg-[#FDFBF7] p-2.5">
                  <p className="m-0 text-[10.5px] font-medium text-[#6E6A63]">
                    Resumo / Pré-visualização do conteúdo:
                  </p>
                  <p className="m-0 mt-1 text-[10.5px] leading-relaxed text-[#6E6A63]">
                    Este conteúdo descreve diretrizes e bases do Calmon Studio, incluindo persistência
                    local via SQLite e indexação vetorial no ChromaDB...
                  </p>
                </div>

                <div>
                  <p className="m-0 text-[10.5px] text-[#8C877E]">Agentes com acesso:</p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {['Orion (Infraestrutura)', 'Dante (Full-Stack)', 'Sentinela'].map((agent) => (
                      <span
                        key={agent}
                        className="rounded-full border border-[#E5E0D6] bg-white px-2 py-0.5 text-[9.5px] text-[#57534E]"
                      >
                        {agent}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </aside>
          ) : null}
        </div>
      </div>
    </main>
  );
}
