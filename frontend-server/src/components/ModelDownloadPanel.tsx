import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Button, SearchField, Spinner } from './ui';
import {
  fetchCuratedModels,
  installModel,
  searchModels,
  type HfModel,
} from '../lib/models';

interface ModelDownloadPanelProps {
  huggingFaceConnected: boolean;
  /** Chamado ao fim de uma instalação para o pai recarregar o inventário. */
  onInstalled?: () => void;
}

const modelTag = (item: HfModel): string =>
  item.model_tag || item.modelId || item.id || item.name || '';

const modelName = (item: HfModel): string => item.display_name || item.name || modelTag(item);

/** Catálogo/busca do Hugging Face com instalação acompanhada por SSE. */
export function ModelDownloadPanel({ huggingFaceConnected, onInstalled }: ModelDownloadPanelProps) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<HfModel[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [installing, setInstalling] = useState<string | null>(null);

  const loadCurated = useCallback(async () => {
    if (!huggingFaceConnected) return;
    setLoading(true);
    setError(null);
    try {
      setItems(await fetchCuratedModels());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar o catálogo.');
    } finally {
      setLoading(false);
    }
  }, [huggingFaceConnected]);

  useEffect(() => {
    void loadCurated();
  }, [loadCurated]);

  const handleSearch = async (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError(null);
    try {
      setItems(await searchModels(query.trim()));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na busca.');
    } finally {
      setLoading(false);
    }
  };

  const handleInstall = async (item: HfModel) => {
    const tag = modelTag(item);
    if (!tag || installing) return;
    setInstalling(tag);
    setLog([`Preparando ${modelName(item)}…`]);
    try {
      await installModel(tag, modelName(item), (event) => {
        if (event.message) setLog((prev) => [...prev, event.message as string]);
      });
      setLog((prev) => [...prev, 'Instalação concluída.']);
      onInstalled?.();
    } catch (err) {
      setLog((prev) => [
        ...prev,
        `Erro: ${err instanceof Error ? err.message : 'falha na instalação'}`,
      ]);
    } finally {
      setInstalling(null);
    }
  };

  if (!huggingFaceConnected) {
    return (
      <div className="p-4">
        <Alert tone="info" title="Hugging Face não conectado">
          Configure a integração em Configurações › Integrações para baixar modelos.
        </Alert>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 p-4">
      <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2">
        <SearchField
          aria-label="Buscar modelos no Hugging Face"
          placeholder="Buscar modelos no Hugging Face…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Button type="submit" variant="secondary" size="sm" disabled={loading}>
          Buscar
        </Button>
      </form>

      {error ? <Alert tone="danger">{error}</Alert> : null}
      {loading ? <Spinner label="Carregando modelos" /> : null}

      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {items.map((item) => {
          const tag = modelTag(item);
          return (
            <li
              key={tag}
              className="flex items-center justify-between gap-3 border-b border-[#EFECE5] pb-2 text-[12px]"
            >
              <div className="min-w-0">
                <p className="m-0 truncate font-medium text-[#1E1D1B]">{modelName(item)}</p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleInstall(item)}
                disabled={Boolean(installing)}
              >
                {installing === tag ? 'Baixando…' : 'Baixar'}
              </Button>
            </li>
          );
        })}
      </ul>

      {log.length > 0 ? (
        <pre className="m-0 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-3 text-[11px] text-[#4A4640]">
          {log.join('\n')}
        </pre>
      ) : null}
    </div>
  );
}
