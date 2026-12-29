import React, { useCallback, useEffect, useState } from 'react';
import { Cloud, Database, Globe2, HardDriveDownload, RefreshCw, Search, Send } from 'lucide-react';
import { notify } from '../../shared/common/Toast';
import {
  cacheOfflineBrain,
  enqueueOfflineAction,
  fetchHealthProduct,
  fetchOfflineBrainQueue,
  fetchSelicSnapshot,
  queryOfflineBrain,
  routeMaestroCommand,
  searchScience,
  syncOfflineBrain,
  type DomainCard,
  type OfflineQueueItem,
} from '../../services/api/opsCenter';
import { formatDateTime, JsonBlock, OpsEmpty, OpsError, OpsLoading, OpsSection } from './OpsCommon';
import { Button } from '../../components/ui';

const DomainCardView: React.FC<{ card: DomainCard | null }> = ({ card }) => {
  if (!card) return null;
  return (
    <div
      style={{
        border: '1px solid var(--border-subtle)',
        borderRadius: '8px',
        padding: '9px 11px',
        display: 'flex',
        flexDirection: 'column',
        gap: '5px',
      }}
    >
      <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
        {card.source} · {formatDateTime(card.timestamp)}
      </div>
      <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{card.summary}</div>
      {card.items.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.75rem' }}>
          {card.items.map((item) => (
            <li key={`${item.label}-${item.value}`}>
              {item.label}: <strong>{item.value}</strong>
              {item.delta ? ` (${item.delta})` : ''}
              {item.url && (
                <>
                  {' '}
                  <a href={item.url} target="_blank" rel="noreferrer">
                    fonte
                  </a>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {card.disclaimer && <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{card.disclaimer}</div>}
    </div>
  );
};

export const OpsOfflineDomainsPanel: React.FC = () => {
  const [queue, setQueue] = useState<OfflineQueueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [entityType, setEntityType] = useState('nota');
  const [payloadText, setPayloadText] = useState('{\n  "titulo": "Exemplo"\n}');
  const [question, setQuestion] = useState('');
  const [cacheQuestion, setCacheQuestion] = useState('');
  const [cacheAnswer, setCacheAnswer] = useState('');
  const [cacheSource, setCacheSource] = useState('Cérebro Local');
  const [queryHit, setQueryHit] = useState<unknown>(null);
  const [cacheResult, setCacheResult] = useState<unknown>(null);

  const [selic, setSelic] = useState<DomainCard | null>(null);
  const [scienceQuery, setScienceQuery] = useState('');
  const [scienceCard, setScienceCard] = useState<DomainCard | null>(null);
  const [barcode, setBarcode] = useState('');
  const [productCard, setProductCard] = useState<DomainCard | null>(null);
  const [maestroPrompt, setMaestroPrompt] = useState('');
  const [maestroResult, setMaestroResult] = useState<unknown>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchOfflineBrainQueue();
      setQueue(data.items || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar fila offline.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleEnqueue = async () => {
    setBusy('enqueue');
    try {
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(payloadText || '{}');
      } catch {
        notify('Payload precisa ser um JSON válido.', 'warning');
        setBusy(null);
        return;
      }
      await enqueueOfflineAction(entityType.trim() || 'nota', payload);
      notify('Ação enfileirada.', 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao enfileirar.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleSyncAll = async () => {
    if (queue.length === 0) return;
    setBusy('sync');
    try {
      const ids = queue.map((item) => item.id);
      const result = await syncOfflineBrain(ids);
      notify(`${result.syncedCount} item(ns) sincronizado(s).`, 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Falha ao sincronizar.', 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <OpsSection
        title={`Fila offline (${queue.length})`}
        description="Ações gravadas no Cérebro Offline aguardando sincronização."
        actions={
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <Button type="button"
              variant="secondary"
              size="sm" onClick={() => void load()}>
              <RefreshCw size={13} /> Atualizar
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={busy === 'sync' || queue.length === 0}
              onClick={() => void handleSyncAll()}
            >
              <Cloud size={13} /> Sincronizar todos
            </Button>
          </div>
        }
      >
        {loading ? (
          <OpsLoading label="Carregando fila…" />
        ) : error ? (
          <OpsError message={error} />
        ) : queue.length === 0 ? (
          <OpsEmpty>Fila vazia — tudo sincronizado.</OpsEmpty>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '5px' }}>
            {queue.map((item) => (
              <li
                key={item.id}
                style={{
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '7px',
                  padding: '6px 9px',
                  fontSize: '0.75rem',
                }}
              >
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <Database size={12} />
                  <code style={{ fontSize: '0.7rem' }}>{item.id}</code>
                  <span className="badge badge-info">{item.entity_type}</span>
                  <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                    {formatDateTime(item.created_at)}
                  </span>
                </div>
                {item.payload_json && (
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                    {item.payload_json.slice(0, 160)}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </OpsSection>

      <OpsSection title="Enfileirar ação offline" description="Grava uma mutação local para sincronizar depois.">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem' }}>
            Tipo
            <input
              className="calmon-input"
              value={entityType}
              onChange={(e) => setEntityType(e.target.value)}
              placeholder="nota, tarefa, memória…"
              style={{ width: '160px' }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '0.72rem', flex: '1 1 320px' }}>
            Payload JSON
            <textarea
              className="calmon-input"
              value={payloadText}
              onChange={(e) => setPayloadText(e.target.value)}
              rows={3}
              style={{ fontFamily: 'var(--font-mono)', fontSize: '0.72rem' }}
            />
          </label>
          <Button type="button"
            variant="primary"
            size="sm" disabled={busy === 'enqueue'} onClick={() => void handleEnqueue()}>
            <HardDriveDownload size={13} /> Enfileirar
          </Button>
        </div>
      </OpsSection>

      <OpsSection title="Cache semântico offline" description="Grave e consulte respostas locais por pergunta.">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <input
              className="calmon-input"
              value={cacheQuestion}
              onChange={(e) => setCacheQuestion(e.target.value)}
              placeholder="Pergunta a cachear"
            />
            <textarea
              className="calmon-input"
              value={cacheAnswer}
              onChange={(e) => setCacheAnswer(e.target.value)}
              rows={3}
              placeholder="Resposta"
            />
            <input
              className="calmon-input"
              value={cacheSource}
              onChange={(e) => setCacheSource(e.target.value)}
              placeholder="Fonte"
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy === 'cache' || !cacheQuestion.trim() || !cacheAnswer.trim()}
              onClick={async () => {
                setBusy('cache');
                try {
                  setCacheResult(
                    await cacheOfflineBrain({
                      question: cacheQuestion.trim(),
                      answer: cacheAnswer.trim(),
                      sourceLabel: cacheSource.trim() || undefined,
                    })
                  );
                  notify('Resposta cacheada.', 'success');
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Falha ao cachear.', 'error');
                } finally {
                  setBusy(null);
                }
              }}
            >
              Gravar cache
            </Button>
            {cacheResult !== null && <JsonBlock value={cacheResult} />}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <input
              className="calmon-input"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Pergunta para consultar o cache"
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busy === 'query' || !question.trim()}
              onClick={async () => {
                setBusy('query');
                try {
                  setQueryHit(await queryOfflineBrain(question.trim()));
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Falha ao consultar cache.', 'error');
                } finally {
                  setBusy(null);
                }
              }}
            >
              <Search size={13} /> Consultar
            </Button>
            {queryHit !== null && <JsonBlock value={queryHit} />}
          </div>
        </div>
      </OpsSection>

      <OpsSection title="Domínios" description="Economia (BCB), ciência (OpenAlex) e saúde (Open Food Facts).">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'selic'}
            onClick={async () => {
              setBusy('selic');
              try {
                setSelic(await fetchSelicSnapshot());
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha na Selic.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Globe2 size={13} /> Selic agora
          </Button>
          <input
            className="calmon-input"
            value={scienceQuery}
            onChange={(e) => setScienceQuery(e.target.value)}
            placeholder="Buscar artigos (OpenAlex)"
            style={{ flex: '1 1 220px' }}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'science' || !scienceQuery.trim()}
            onClick={async () => {
              setBusy('science');
              try {
                setScienceCard(await searchScience(scienceQuery.trim()));
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha na busca científica.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Search size={13} /> Ciência
          </Button>
          <input
            className="calmon-input"
            value={barcode}
            onChange={(e) => setBarcode(e.target.value)}
            placeholder="Código de barras"
            style={{ width: '150px' }}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy === 'product' || !barcode.trim()}
            onClick={async () => {
              setBusy('product');
              try {
                setProductCard(await fetchHealthProduct(barcode.trim()));
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao consultar produto.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            Produto
          </Button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <DomainCardView card={selic} />
          <DomainCardView card={scienceCard} />
          <DomainCardView card={productCard} />
        </div>
      </OpsSection>

      <OpsSection title="Roteador Maestro" description="Veja como o Maestro classificaria um comando e qual especialista acionaria.">
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <input
            className="calmon-input"
            value={maestroPrompt}
            onChange={(e) => setMaestroPrompt(e.target.value)}
            placeholder="Ex.: qual a Selic hoje?"
            style={{ flex: '1 1 280px' }}
          />
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy === 'maestro' || !maestroPrompt.trim()}
            onClick={async () => {
              setBusy('maestro');
              try {
                setMaestroResult(await routeMaestroCommand(maestroPrompt.trim()));
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Falha ao rotear.', 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <Send size={13} /> Rotear
          </Button>
        </div>
        {maestroResult !== null && <JsonBlock value={maestroResult} />}
      </OpsSection>
    </div>
  );
};
