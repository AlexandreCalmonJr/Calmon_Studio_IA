import { useState } from 'react';
import {
  Activity,
  Database,
  FileText,
  Gauge,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Wand2,
} from 'lucide-react';

interface CollectionItem {
  id: string;
  name: string;
  active?: boolean;
  files: number;
  chunks: number;
  embedding: string;
  percent: number;
  pending?: number;
}

const COLLECTIONS: CollectionItem[] = [
  { id: 'c1', name: 'Documentação Técnica Alpha', active: true, files: 640, chunks: 18_240, embedding: 'Local-v2', percent: 100 },
  { id: 'c2', name: 'Políticas & Compliance Corporativo', files: 120, chunks: 4_150, embedding: 'Local-v2', percent: 100 },
  { id: 'c3', name: 'Manuais de Engenharia & Arquitetura', files: 380, chunks: 12_800, embedding: 'Local-v2', percent: 100 },
  { id: 'c4', name: 'Pesquisas de Mercado & Relatórios', files: 210, chunks: 5_460, embedding: 'Local-v2', percent: 100 },
  { id: 'c5', name: 'Notas de Reunião & Transcrições', files: 70, chunks: 2_200, embedding: 'Local-v2', percent: 94, pending: 12 },
];

const RETRIEVAL_RESULTS = [
  {
    id: 'r1',
    source: 'Documentação Técnica Alpha / arquitetura_replicacao.md',
    chunk: 42,
    score: 0.942,
    text: '...A arquitetura de replicação offline do Calmon Studio opera através de um banco de dados SQLite local acoplado a uma base vetorial ChromaDB armazenada estritamente em ~/.calmon-studio/vectors. Todos os dados são sincronizados localmente via hashing SHA-256 e replicação de logs sem necessidade de conexão externa...',
    meta: 'Tamanho: 384 tokens • Tipo: Markdown • Indexado: 14 Nov 2026',
  },
  {
    id: 'r2',
    source: 'Documentação Técnica Alpha / arquitetura_replicacao.md',
    chunk: 43,
    score: 0.891,
    text: '...Os agentes consultam o índice local usando embeddings vetoriais locais (Local-Embeddings-v2). Quando uma consulta é feita, o recuperador RAG busca os top K chunks mais próximos, calcula o cosseno de similaridade e injeta o contexto diretamente no prompt de sistema do agente local...',
    meta: 'Tamanho: 412 tokens • Tipo: Markdown • Indexado: 14 Nov 2026',
  },
  {
    id: 'r3',
    source: 'Manuais de Engenharia / guias_offline_first.pdf',
    chunk: 112,
    score: 0.814,
    text: '...A persistência do estado do banco de dados e dos embeddings locais é garantida pelo sistema de arquivos local-first. Arquivos anexados são divididos semanticamente (chunking recursivo por parágrafos com sobreposição de 10%) antes de serem vetorizados e inseridos no ChromaDB...',
    meta: 'Tamanho: 350 tokens • Tipo: PDF • Indexado: 22 Nov 2026',
  },
];

const statCard = 'rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5';

function StatBlock({
  label,
  value,
  detail,
  icon,
  extra,
}: {
  label: string;
  value: React.ReactNode;
  detail: string;
  icon: React.ReactNode;
  extra?: React.ReactNode;
}) {
  return (
    <div className={statCard}>
      <div className="flex items-center gap-1.5 text-[11px] text-[#8C877E]">
        {icon}
        {label}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[15px] font-semibold leading-tight text-[#1E1D1B]">
        {value}
        {extra}
      </div>
      <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">{detail}</p>
    </div>
  );
}

const smallAction =
  'rounded-lg border border-[#E5E0D6] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]';

/** Explorador de Memória e RAG Local. */
export function MemoryRagPage() {
  const [collectionQuery, setCollectionQuery] = useState('');
  const [ragQuery, setRagQuery] = useState('');
  const [paused, setPaused] = useState<Record<string, boolean>>({});

  const term = collectionQuery.trim().toLowerCase();
  const collections = COLLECTIONS.filter((item) => !term || item.name.toLowerCase().includes(term));

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="text-[12.5px]">
          <span className="text-[#7A756C]">Estúdio</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">Memória &amp; RAG Local</span>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
              Explorador de Memória e RAG Local
            </h1>
            <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
              Gerenciamento de base vetorial local, inspeção de chunks semânticos e indexação de
              conhecimento offline.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
              <RefreshCw className="h-3.5 w-3.5" /> Reindexar Tudo
            </button>
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
              <Wand2 className="h-3.5 w-3.5" /> Otimizar Base Vetorial
            </button>
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
              <Plus className="h-3.5 w-3.5" /> Nova Coleção
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatBlock
            label="Motor Vetorial Local"
            value="ChromaDB (Local)"
            detail="Dimensões: 1536 • Modelo: Local-Embeddings-v2"
            icon={<Database className="h-3 w-3" aria-hidden="true" />}
            extra={<span className="rounded-full bg-[#EAF3EC] px-1.5 py-0.5 text-[9.5px] font-normal text-[#3A7D52]">Ativo</span>}
          />
          <StatBlock
            label="Documentos & Chunks"
            value="1.420 docs • 42.850 chunks"
            detail="Tamanho total: 1.84 GB em disco"
            icon={<FileText className="h-3 w-3" aria-hidden="true" />}
          />
          <StatBlock
            label="Indexação & Latência"
            value="24 ms avg • 100% offline"
            detail="Hardware: Aceleração GPU Ativa"
            icon={<Gauge className="h-3 w-3" aria-hidden="true" />}
          />
          <StatBlock
            label="Sincronização de Conhecimento"
            value="Atualizado • Há 12 min"
            detail="0 pendentes • 12 coleções locais"
            icon={<Activity className="h-3 w-3" aria-hidden="true" />}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">Coleções Locais Indexadas</h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Bases de conhecimento estruturadas na base vetorial
            </p>

            <div className="relative mt-2.5">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]" aria-hidden="true" />
              <input
                type="text"
                aria-label="Buscar coleções"
                placeholder="Buscar coleções..."
                value={collectionQuery}
                onChange={(event) => setCollectionQuery(event.target.value)}
                className="h-8 w-full rounded-lg border border-[#E5E0D6] bg-white pl-9 pr-3 text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none"
              />
            </div>

            <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
              {collections.map((collection) => {
                const isPaused = Boolean(paused[collection.id]);
                return (
                  <li key={collection.id} className="rounded-xl border border-[#EAE6DF] bg-white p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="m-0 flex items-center gap-1.5 text-[11.5px] font-medium text-[#1E1D1B]">
                        {collection.name}
                        {collection.active ? (
                          <span className="rounded-full bg-[#F7E9E1] px-1.5 py-0.5 text-[9px] font-normal text-[#8C5B3E]">Ativo</span>
                        ) : null}
                      </p>
                      <div className="flex gap-1.5">
                        <button type="button" className={smallAction}>Inspecionar</button>
                        <button
                          type="button"
                          className={smallAction}
                          onClick={() =>
                            collection.pending
                              ? setPaused((prev) => ({ ...prev, [collection.id]: !prev[collection.id] }))
                              : undefined
                          }
                        >
                          {collection.pending ? (isPaused ? 'Retomar' : 'Pausar') : 'Reindexar'}
                        </button>
                      </div>
                    </div>
                    <p className="m-0 mt-0.5 text-[10px] text-[#8C877E]">
                      {collection.files} arquivos • {collection.chunks.toLocaleString('pt-BR')} chunks • Embedding: {collection.embedding}
                      {collection.pending ? ` • Pendente: ${collection.pending}` : ''}
                    </p>
                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#EAE6DF]">
                        <div className="h-full rounded-full bg-[#D9CBB8]" style={{ width: `${collection.percent}%` }} />
                      </div>
                      <span className="shrink-0 text-[9.5px] text-[#8C877E]">
                        {isPaused ? 'Pausado' : `${collection.percent}% Indexado`}
                        {collection.pending && !isPaused ? ` (${collection.pending} pendentes)` : ''}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">Inspetor Semântico de Chunks (RAG)</h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Visualização e teste de recuperação semântica em tempo real
            </p>

            <p className="m-0 mt-2.5 text-[11px] text-[#4A4640]">Teste de busca semântica (Consulta RAG):</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <input
                type="text"
                aria-label="Consulta RAG"
                placeholder="Como funciona a arquitetura de replicação offline no Calmon Studio?"
                value={ragQuery}
                onChange={(event) => setRagQuery(event.target.value)}
                className="h-8 min-w-[200px] flex-1 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[11.5px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none"
              />
              <button type="button" className={smallAction}>Testar Busca Semântica</button>
            </div>

            <p className="m-0 mt-3 text-[10.5px] text-[#6E6A63]">
              Resultados de Recuperação (Top 3 Chunks Semânticos • Similaridade de Cosseno):
            </p>
            <ul className="m-0 mt-1.5 flex list-none flex-col gap-2 p-0">
              {RETRIEVAL_RESULTS.map((result) => (
                <li key={result.id} className="rounded-xl border border-[#EAE6DF] bg-white p-2.5">
                  <p className="m-0 flex flex-wrap items-center justify-between gap-1 text-[10.5px] font-medium text-[#4A4640]">
                    <span className="min-w-0 truncate">
                      {result.source} • Chunk #{result.chunk}
                    </span>
                    <span className="shrink-0 rounded-full bg-[#EFECE5] px-1.5 py-0.5 font-normal text-[9.5px] text-[#57534E]">
                      Score: {result.score.toFixed(3)}
                    </span>
                  </p>
                  <p className="m-0 mt-1 text-[10.5px] leading-relaxed text-[#6E6A63]">{result.text}</p>
                  <p className="m-0 mt-1 text-[9.5px] text-[#8C877E]">{result.meta}</p>
                </li>
              ))}
            </ul>
            <p className="m-0 mt-2 flex items-center gap-1 text-[9.5px] text-[#8C877E]">
              <Sparkles className="h-2.5 w-2.5" aria-hidden="true" /> Recuperação local via ChromaDB ·
              nenhuma consulta sai da máquina
            </p>
          </section>
        </div>
      </div>
    </main>
  );
}
