import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { FileText, Network, RefreshCw, Sparkles, Upload, X } from 'lucide-react';
import { KnowledgePage } from './KnowledgePage';
import { MemoryRagPage } from './MemoryRagPage';
import { Alert, Badge, Button, Card, EmptyState, Spinner, Tabs, Textarea } from './ui';
import {
  ONTOLOGY_MAX_DECODED_BYTES,
  extractOntology,
  fetchOntologyStatus,
  fileToOntologyPayload,
  textToOntologyPayload,
  type OntologyExtractPayload,
  type OntologyExtractResult,
  type OntologyStatus,
} from '../lib/ontology';

type KnowledgeMode = 'docs' | 'rag' | 'ontology';

const LIST_LIMIT = 100;
const LIMIT_LABEL = `${Math.round(ONTOLOGY_MAX_DECODED_BYTES / (1024 * 1024))} MB`;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const textValue = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';

/** Nome legível de uma entidade sem presumir o formato do sidecar. */
function entityLabel(entity: unknown, index: number): string {
  const record = asRecord(entity);
  if (!record) return textValue(entity) || `Entidade ${index + 1}`;
  return (
    textValue(record.name) ||
    textValue(record.label) ||
    textValue(record.id) ||
    textValue(record.type) ||
    `Entidade ${index + 1}`
  );
}

/** "origem → tipo → destino" quando os campos existem; senão, um fallback. */
function relationLabel(relation: unknown, index: number): string {
  const record = asRecord(relation);
  if (!record) return textValue(relation) || `Relação ${index + 1}`;
  const source = textValue(record.source) || textValue(record.from) || textValue(record.subject);
  const target = textValue(record.target) || textValue(record.to) || textValue(record.object);
  const type = textValue(record.type) || textValue(record.relation) || textValue(record.predicate);
  const parts = [source, type, target].filter(Boolean);
  return parts.length > 0 ? parts.join(' → ') : textValue(record.id) || `Relação ${index + 1}`;
}

function ResultList({
  title,
  items,
  renderItem,
}: {
  title: string;
  items: unknown[];
  renderItem: (item: unknown, index: number) => string;
}) {
  const visible = items.slice(0, LIST_LIMIT);
  return (
    <section>
      <h3 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">
        {title} ({items.length})
      </h3>
      <ul className="m-0 mt-1.5 flex list-disc flex-col gap-1 pl-5 text-[12px] text-[#4A4640]">
        {visible.map((item, index) => (
          <li key={index} className="break-words">
            {renderItem(item, index)}
          </li>
        ))}
      </ul>
      {items.length > LIST_LIMIT ? (
        <p className="m-0 mt-1 text-[11.5px] text-[#8C877E]">
          … e mais {items.length - LIST_LIMIT} item(ns) no JSON bruto.
        </p>
      ) : null}
    </section>
  );
}

/**
 * Painel do Ontology Anything: status do sidecar (online/offline + URL), entrada
 * por texto ou arquivo e resultado renderizado defensivamente com JSON bruto.
 */
function OntologyPanel() {
  const [status, setStatus] = useState<OntologyStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [result, setResult] = useState<OntologyExtractResult | null>(null);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(null);
    try {
      setStatus(await fetchOntologyStatus());
    } catch (err) {
      setStatus(null);
      setStatusError(err instanceof Error ? err.message : 'Falha ao consultar o sidecar.');
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const online = status?.available === true;
  const entities = result && Array.isArray(result.entities) ? result.entities : [];
  const relations = result && Array.isArray(result.relations) ? result.relations : [];

  const handleFile = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    event.target.value = '';
    if (!chosen) return;
    setFileError(null);
    setExtractError(null);
    if (chosen.size > ONTOLOGY_MAX_DECODED_BYTES) {
      setFile(null);
      setFileError(`Arquivo acima do limite de ${LIMIT_LABEL} decodificado.`);
      return;
    }
    setFile(chosen);
  };

  const handleExtract = async () => {
    if (extracting || !online || (!file && !text.trim())) return;
    setExtracting(true);
    setExtractError(null);
    try {
      const payload: OntologyExtractPayload = file
        ? await fileToOntologyPayload(file)
        : textToOntologyPayload(text);
      setResult(await extractOntology(payload));
    } catch (err) {
      setResult(null);
      setExtractError(err instanceof Error ? err.message : 'Falha ao extrair a ontologia.');
    } finally {
      setExtracting(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto thin-scroll bg-[#F7F5F0]">
      <div className="mx-auto flex w-full max-w-[900px] flex-col gap-4 px-6 py-5 pb-8">
        <Card
          title="Ontologia"
          description="Extraia entidades e relações de documentos com o Ontology Anything (sidecar local opcional)."
          actions={
            <Button
              size="sm"
              onClick={() => void loadStatus()}
              disabled={statusLoading}
              icon={
                <RefreshCw className={`h-3.5 w-3.5 ${statusLoading ? 'animate-spin' : ''}`} />
              }
            >
              Atualizar
            </Button>
          }
        >
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              {statusLoading ? (
                <Badge tone="neutral">
                  <Spinner label="Consultando o sidecar" className="h-3 w-3" /> Verificando…
                </Badge>
              ) : statusError ? (
                <Badge tone="danger">Status indisponível</Badge>
              ) : online ? (
                <Badge tone="success">Online</Badge>
              ) : (
                <Badge tone="danger">Offline</Badge>
              )}
              <code className="rounded-lg border border-[#E5E0D6] bg-[#F8F6F1] px-2 py-0.5 text-[11.5px] text-[#4A4640]">
                {status?.url ?? 'ONTOLOGY_ANYTHING_URL'}
              </code>
              {status?.detail ? (
                <span className="text-[11.5px] text-[#7A756C]">{status.detail}</span>
              ) : null}
            </div>

            {statusError ? <Alert tone="danger">{statusError}</Alert> : null}

            {!statusLoading && !statusError && !online ? (
              <Alert tone="warning" title="Sidecar offline">
                Inicie o microserviço do Ontology Anything em{' '}
                <code>{status?.url ?? 'ONTOLOGY_ANYTHING_URL'}</code> (binário do repositório
                gogoymh/ontology-anything, licença Apache-2.0) ou ajuste{' '}
                <code>ONTOLOGY_ANYTHING_URL</code> no servidor. A extração fica desabilitada até o
                sidecar responder.
              </Alert>
            ) : null}
          </div>
        </Card>

        <Card
          title="Entrada"
          description={`Cole um texto ou envie um arquivo (até ${LIMIT_LABEL} decodificado).`}
        >
          <div className="flex flex-col gap-3">
            <input ref={fileInputRef} type="file" className="hidden" onChange={handleFile} />

            <div className="rounded-xl border border-[#E5E0D6] bg-white px-3 py-2.5">
              <Textarea
                rows={6}
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="Cole aqui o texto, trechos de código ou conteúdo que queira converter em ontologia…"
                disabled={extracting || Boolean(file)}
                aria-label="Texto para extrair ontologia"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={extracting}
                icon={<Upload className="h-3.5 w-3.5" />}
              >
                Escolher arquivo
              </Button>

              {file ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E0D6] bg-[#F3F0EA] px-2.5 py-1 text-[11.5px] text-[#4A4640]">
                  <FileText className="h-3.5 w-3.5" />
                  {file.name}
                  <button
                    type="button"
                    aria-label="Remover arquivo"
                    onClick={() => setFile(null)}
                    className="cursor-pointer text-[#8C877E] hover:text-[#B4473A]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ) : (
                <span className="text-[11.5px] text-[#8C877E]">Texto e arquivo são alternativos.</span>
              )}

              <div className="ml-auto">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void handleExtract()}
                  disabled={!online || extracting || (!file && !text.trim())}
                  icon={
                    extracting ? (
                      <Spinner label="Extraindo ontologia" className="h-3.5 w-3.5" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )
                  }
                >
                  {extracting ? 'Extraindo…' : 'Extrair ontologia'}
                </Button>
              </div>
            </div>

            {fileError ? <Alert tone="danger">{fileError}</Alert> : null}
            {extractError ? <Alert tone="danger">{extractError}</Alert> : null}
          </div>
        </Card>

        {result ? (
          <Card
            title="Resultado"
            description="Resumo defensivo do JSON do sidecar; o bruto está logo abaixo."
          >
            <div className="flex flex-col gap-4">
              {entities.length === 0 && relations.length === 0 ? (
                <Alert tone="info">
                  O sidecar respondeu sem listas <code>entities</code>/<code>relations</code>;
                  consulte o JSON bruto.
                </Alert>
              ) : null}

              {entities.length > 0 ? (
                <ResultList title="Entidades" items={entities} renderItem={entityLabel} />
              ) : null}
              {relations.length > 0 ? (
                <ResultList title="Relações" items={relations} renderItem={relationLabel} />
              ) : null}

              <div>
                <h3 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">JSON bruto</h3>
                <pre className="m-0 mt-1.5 max-h-[420px] overflow-auto thin-scroll rounded-xl border border-[#E5E0D6] bg-[#F8F6F1] p-3 text-[11.5px] leading-relaxed text-[#2A2825]">
                  {JSON.stringify(result, null, 2)}
                </pre>
              </div>
            </div>
          </Card>
        ) : (
          <EmptyState
            icon={<Network className="h-5 w-5" />}
            title="Nenhuma ontologia extraída ainda"
            description="O resultado aparece aqui com contagens de entidades/relações e o JSON bruto."
          />
        )}
      </div>
    </div>
  );
}

/** Entrada única de Conhecimento: documentos indexados, memória/RAG e ontologia. */
export function KnowledgeStudioPage() {
  const [mode, setMode] = useState<KnowledgeMode>('docs');

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-[#EAE6DF] bg-[#F7F5F0] px-6 pt-2">
        <Tabs<KnowledgeMode>
          label="Modo de conhecimento"
          value={mode}
          onChange={setMode}
          items={[
            { id: 'docs', label: 'Documentos' },
            { id: 'rag', label: 'Memória & RAG' },
            { id: 'ontology', label: 'Ontologia' },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1">
        {mode === 'docs' ? <KnowledgePage /> : mode === 'rag' ? <MemoryRagPage /> : <OntologyPanel />}
      </div>
    </div>
  );
}
