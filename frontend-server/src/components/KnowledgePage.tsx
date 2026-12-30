import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Database,
  FileSpreadsheet,
  FileText,
  Folder,
  Plug,
  Plus,
  Presentation,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  categoryLabel,
  deleteKnowledgeDocument,
  fetchKnowledgeDocuments,
  fileTypeLabel,
  formatRelativeTime,
  indexKnowledgeFolder,
  knowledgeGroup,
  summarizeKnowledge,
  uploadKnowledgeDocument,
  type KnowledgeDocument,
  type KnowledgeGroup,
} from '../lib/knowledge';
import { formatBytes } from '../lib/storage';
import { Alert, Button, Field, Modal, TextInput } from './ui';

type KnowledgeTab = 'Todos' | KnowledgeGroup;

const KNOWLEDGE_TABS: KnowledgeTab[] = ['Todos', 'Manuais', 'Políticas', 'Arquivos'];

/** Formatos que o endpoint de upload indexa como texto (o parser JSON da API tem limite de 2 MB). */
const TEXT_ACCEPT = '.md,.txt,.json,.yaml,.yml,.csv,.log,.py,.ts,.tsx,.js,.java,.go,.cs,.sql';

const DOC_ICON_CLASS = 'w-4 h-4 text-[#57534E] stroke-[1.65]';

const plural = (count: number, singular: string, many: string): string =>
  `${count} ${count === 1 ? singular : many}`;

function renderDocIcon(fileType?: string) {
  const ext = (fileType || '').toLowerCase();
  if (['csv', 'tsv', 'xlsx', 'xls'].includes(ext)) {
    return <FileSpreadsheet className={DOC_ICON_CLASS} />;
  }
  if (['ppt', 'pptx', 'key'].includes(ext)) {
    return <Presentation className={DOC_ICON_CLASS} />;
  }
  return <FileText className={DOC_ICON_CLASS} />;
}

/**
 * Base de Conhecimento com dados reais de `/knowledge/documents` e upload por
 * `/knowledge/upload`. O layout é o mesmo do protótipo: busca, abas, coleções,
 * métricas, tabela de documentos e fontes conectadas.
 */
export function KnowledgePage() {
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<KnowledgeTab>('Todos');
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [deleteTarget, setDeleteTarget] = useState<KnowledgeDocument | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderPath, setFolderPath] = useState('');
  const [folderCategory, setFolderCategory] = useState('projeto');
  const [indexingFolder, setIndexingFolder] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setDocuments(await fetchKnowledgeDocuments());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar a base de conhecimento.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const summary = useMemo(() => summarizeKnowledge(documents), [documents]);

  const filteredDocs = useMemo(() => {
    const query = search.trim().toLowerCase();
    return documents.filter((doc) => {
      const category = doc.category || 'geral';
      const matchesSearch =
        !query ||
        [doc.name, categoryLabel(category), fileTypeLabel(doc.file_type)].some((value) =>
          value.toLowerCase().includes(query)
        );
      const matchesTab = activeTab === 'Todos' || knowledgeGroup(category) === activeTab;
      const matchesCategory = !activeCategory || category.toLowerCase() === activeCategory;
      return matchesSearch && matchesTab && matchesCategory;
    });
  }, [documents, search, activeTab, activeCategory]);

  const selectTab = (tab: KnowledgeTab) => {
    setActiveTab(tab);
    setActiveCategory(null);
  };

  const toggleCategory = (category: string) => {
    setActiveCategory((current) => (current === category ? null : category));
    setActiveTab('Todos');
  };

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    try {
      const uploaded = await uploadKnowledgeDocument(file);
      await load();
      setNotice(
        uploaded.rag_indexed
          ? `"${file.name}" importado e indexado no RAG Python.`
          : `"${file.name}" importado no índice local. O Worker Python está indisponível; a busca vetorial ficará pendente.`
      );
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Falha ao importar o arquivo.');
    } finally {
      setUploading(false);
    }
  };

  const openFilePicker = () => fileInputRef.current?.click();

  const handleDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const result = await deleteKnowledgeDocument(deleteTarget.name);
      setDeleteTarget(null);
      await load();
      setNotice(
        result.rag_deleted
          ? `Documento "${deleteTarget.name}" removido dos índices Rust e Python.`
          : `Documento "${deleteTarget.name}" removido do índice Rust. O Worker Python estava indisponível; a limpeza vetorial ficou pendente.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao remover o documento.');
    } finally {
      setDeleting(false);
    }
  };

  const handleIndexFolder = async () => {
    const folder = folderPath.trim();
    if (!folder || indexingFolder) return;
    setIndexingFolder(true);
    setFolderError(null);
    try {
      const result = await indexKnowledgeFolder(folder, folderCategory.trim() || 'projeto');
      setFolderModalOpen(false);
      setFolderPath('');
      await load();
      setNotice(
        result.rag_indexed
          ? `Pasta "${result.folder ?? folder}" indexada em Rust e Python: ${result.indexed_count ?? 0} arquivo(s).`
          : `Pasta "${result.folder ?? folder}" indexada no SQLite/Rust: ${result.indexed_count ?? 0} arquivo(s). ${result.rag_failed_count ?? 0} arquivo(s) ficaram pendentes no RAG Python.`
      );
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : 'Falha ao indexar a pasta.');
    } finally {
      setIndexingFolder(false);
    }
  };

  return (
    <div className="flex-1 min-w-0 h-full flex overflow-hidden">
      {/* Secondary Knowledge Drawer */}
      <aside className="w-[248px] shrink-0 h-full bg-[#F8F6F1] border-r border-[#EAE6DF] flex flex-col justify-between select-none">
        <input
          ref={fileInputRef}
          type="file"
          accept={TEXT_ACCEPT}
          className="hidden"
          onChange={(event) => void handleFile(event)}
        />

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
                aria-label="Buscar na base de conhecimento"
                className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
              />
            </div>
            <button
              type="button"
              title="Adicionar documento"
              aria-label="Adicionar documento"
              onClick={openFilePicker}
              disabled={uploading}
              className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4 stroke-[1.75]" />
            </button>
          </div>

          {/* Underline Filter Tabs */}
          <div className="px-3 border-b border-[#EAE6DF] flex items-center justify-between gap-1">
            {KNOWLEDGE_TABS.map((tab) => {
              const active = activeTab === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => selectTab(tab)}
                  aria-pressed={active}
                  className={`pb-2 text-[11.5px] border-b-2 transition-colors cursor-pointer ${
                    active
                      ? 'border-[#1E1D1B] text-[#1E1D1B] font-medium'
                      : 'border-transparent text-[#7A756C] hover:text-[#1E1D1B]'
                  }`}
                >
                  {tab}
                </button>
              );
            })}
          </div>

          {/* Folders List */}
          <div className="flex-1 overflow-y-auto thin-scroll px-3 py-3 flex flex-col gap-1">
            {summary.categories.length === 0 ? (
              <p className="m-0 px-2 text-[11.5px] text-[#8C877E]">
                {loading ? 'Carregando fontes…' : 'Nenhuma fonte indexada'}
              </p>
            ) : (
              summary.categories.map((folder) => {
                const active = activeCategory === folder.category;
                return (
                  <button
                    key={folder.category}
                    type="button"
                    onClick={() => toggleCategory(folder.category)}
                    aria-pressed={active}
                    className={`w-full text-left px-2 py-2 -mx-1 rounded-xl transition-colors flex items-start gap-2.5 cursor-pointer ${
                      active ? 'bg-[#EFECE5]' : 'hover:bg-[#EFECE5]/75'
                    }`}
                  >
                    <Folder className="w-4 h-4 text-[#6E6A63] stroke-[1.65] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[#1E1D1B] leading-snug truncate">
                        {folder.label}
                      </div>
                      <div className="text-[11px] text-[#8C877E] mt-0.5">
                        {plural(folder.count, 'item', 'itens')}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Bottom Count */}
        <div
          role="status"
          className="px-4 py-3 border-t border-[#EAE6DF] text-[11.5px] text-[#7A756C]"
        >
          {uploading ? (
            'Importando arquivo…'
          ) : uploadError ? (
            <span className="text-[#B4473A]">{uploadError}</span>
          ) : (
            `Total: ${plural(summary.totalDocuments, 'documento', 'documentos')}`
          )}
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
        <div className="px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
          {/* Header Row */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <p className="text-[12.5px] text-[#7A756C] mt-1">
                Gerencie documentos, bases vetoriais e fontes de dados para a IA
              </p>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={openFilePicker}
                disabled={uploading}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
              >
                <Upload className="w-3.5 h-3.5 stroke-[1.75]" />
                <span>Importar Arquivo</span>
              </button>
              <button
                type="button"
                onClick={() => setFolderModalOpen(true)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
              >
                <Plus className="w-3.5 h-3.5 stroke-[1.8]" />
                <span>Adicionar Fonte</span>
              </button>
            </div>
          </div>

          {notice ? (
            <div className="relative">
              <Alert tone="success">{notice}</Alert>
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Fechar aviso"
                className="absolute right-2 top-2 text-[#3A7D52] hover:text-[#1E1D1B] cursor-pointer"
              >
                ×
              </button>
            </div>
          ) : null}

          {/* 4 Summary Metric Cards */}
          <div className="flex flex-wrap gap-3">
            <div className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-3 min-w-[140px]">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
                <FileText className="w-3.5 h-3.5" />
                <span>Documentos</span>
              </div>
              <div className="text-[17px] font-semibold text-[#1E1D1B] mt-1">
                {summary.totalDocuments}
              </div>
            </div>

            <div className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-3 min-w-[160px]">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
                <Plug className="w-3.5 h-3.5" />
                <span>Fontes Conectadas</span>
              </div>
              <div className="text-[17px] font-semibold text-[#1E1D1B] mt-1">
                {summary.categories.length}
              </div>
            </div>

            <div className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-3 min-w-[180px]">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
                <Database className="w-3.5 h-3.5" />
                <span>Armazenamento</span>
              </div>
              <div className="text-[17px] font-semibold text-[#1E1D1B] mt-1">
                {formatBytes(summary.totalBytes)}
              </div>
            </div>

            <div className="rounded-xl bg-[#FDFBF7] border border-[#EAE6DF] px-4 py-3 min-w-[140px]">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Sincronizado</span>
              </div>
              <div className="text-[17px] font-semibold text-[#1E1D1B] mt-1">
                {summary.lastIndexedAt ? formatRelativeTime(summary.lastIndexedAt) : 'Sem registros'}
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
                {loading ? (
                  <div role="status" className="px-5 py-6 text-[12px] text-[#7A756C]">
                    Carregando documentos…
                  </div>
                ) : error ? (
                  <div
                    role="alert"
                    className="px-5 py-6 flex flex-wrap items-center justify-between gap-3 text-[12px] text-[#B4473A]"
                  >
                    <span>{error}</span>
                    <button
                      type="button"
                      onClick={() => void load()}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Tentar novamente
                    </button>
                  </div>
                ) : filteredDocs.length === 0 ? (
                  <div className="px-5 py-6 text-[12px] text-[#7A756C]">
                    {documents.length === 0
                      ? 'Nenhum documento indexado. Importe um arquivo para começar.'
                      : 'Nenhum documento corresponde à busca ou aos filtros.'}
                  </div>
                ) : (
                  filteredDocs.map((doc) => (
                    <div
                      key={doc.name}
                      className="grid grid-cols-12 items-center px-5 py-3.5 hover:bg-[#FAF8F4]/70 transition-colors"
                    >
                      <div className="col-span-6 flex items-center gap-3 min-w-0 pr-3">
                        <div className="w-8 h-8 rounded-lg bg-[#EFECE5] flex items-center justify-center shrink-0">
                          {renderDocIcon(doc.file_type)}
                        </div>
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-medium text-[#1E1D1B] leading-snug truncate">
                            {doc.name}
                          </div>
                          <div className="text-[11px] text-[#8C877E] mt-0.5">
                            {fileTypeLabel(doc.file_type)}
                          </div>
                        </div>
                      </div>

                      <div className="col-span-2 text-[12.5px] text-[#4A4640] text-right pr-4 tabular-nums">
                        {formatBytes(doc.size_bytes)}
                      </div>

                      <div className="col-span-2 min-w-0">
                        <div className="text-[12px] text-[#1E1D1B] leading-snug">
                          {doc.indexed_at
                            ? `Atualizado ${formatRelativeTime(doc.indexed_at)}`
                            : 'Data indisponível'}
                        </div>
                        <div className="text-[11px] text-[#8C877E] mt-0.5">
                          {categoryLabel(doc.category)}
                        </div>
                      </div>

                      <div className="col-span-2 flex items-center justify-end gap-1.5 text-[12px] text-[#6E6A63]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#B4AEA2]" />
                        <span>Indexado</span>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(doc)}
                          aria-label={`Excluir documento ${doc.name}`}
                          title="Excluir documento"
                          className="ml-1 rounded-md p-1 text-[#8C877E] hover:bg-[#F3F0EA] hover:text-[#B4473A] transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Right Connected Sources Card */}
            <aside className="w-full xl:w-[254px] shrink-0 rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-4 shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
              <h2 className="text-[13.5px] font-semibold text-[#1E1D1B] mb-3.5">
                Fontes Conectadas
              </h2>

              <div className="flex flex-col gap-3.5">
                {summary.categories.length === 0 ? (
                  <p className="m-0 text-[11px] text-[#7A756C]">
                    {loading ? 'Carregando fontes…' : 'Nenhuma fonte indexada.'}
                  </p>
                ) : (
                  summary.categories.map((source) => (
                    <div key={source.category} className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#EFECE5] flex items-center justify-center shrink-0">
                        <Folder className="w-4 h-4 text-[#57534E]" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[#1E1D1B] truncate">
                          {source.label}
                        </div>
                        <div className="text-[11px] text-[#7A756C]">
                          {plural(source.count, 'doc', 'docs')} ·{' '}
                          {plural(source.chunks, 'trecho', 'trechos')}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="mt-4 pt-3.5 border-t border-[#EFECE5]">
                <div className="text-[11.5px] text-[#6E6A63]">
                  {formatBytes(summary.totalBytes)} indexados em{' '}
                  {plural(summary.categories.length, 'fonte', 'fontes')}
                </div>
              </div>
            </aside>
          </div>
        </div>
      </main>

      {deleteTarget ? (
        <Modal
          title="Excluir documento?"
          description={deleteTarget.name}
          onClose={() => {
            if (!deleting) setDeleteTarget(null);
          }}
          footer={
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => setDeleteTarget(null)} disabled={deleting}>
                Cancelar
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void handleDelete()}
                disabled={deleting}
              >
                {deleting ? 'Excluindo…' : 'Excluir'}
              </Button>
            </div>
          }
        >
          <p className="m-0 text-[12px] leading-relaxed text-[#57534E]">
            O documento sai do índice de conhecimento local. O arquivo original no disco não é
            apagado.
          </p>
        </Modal>
      ) : null}

      {folderModalOpen ? (
        <Modal
          title="Adicionar fonte"
          description="Indexa os arquivos de texto de uma pasta do workspace"
          onClose={() => {
            if (!indexingFolder) setFolderModalOpen(false);
          }}
          footer={
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                onClick={() => setFolderModalOpen(false)}
                disabled={indexingFolder}
              >
                Cancelar
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void handleIndexFolder()}
                disabled={indexingFolder || !folderPath.trim()}
              >
                {indexingFolder ? 'Indexando…' : 'Indexar pasta'}
              </Button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            {folderError ? <Alert tone="danger">{folderError}</Alert> : null}
            <Field
              label="Caminho relativo da pasta"
              htmlFor="knowledge-folder-path"
              hint="Relativo ao diretório de trabalho do servidor (ex.: docs/referencia)."
            >
              <TextInput
                id="knowledge-folder-path"
                value={folderPath}
                onChange={(event) => setFolderPath(event.target.value)}
                placeholder="ex.: docs/referencia"
                disabled={indexingFolder}
              />
            </Field>
            <Field
              label="Categoria"
              htmlFor="knowledge-folder-category"
              hint="Agrupa os documentos na lista (ex.: projeto, manuais)."
            >
              <TextInput
                id="knowledge-folder-category"
                value={folderCategory}
                onChange={(event) => setFolderCategory(event.target.value)}
                disabled={indexingFolder}
              />
            </Field>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
