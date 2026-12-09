import React, { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, Package, RefreshCw, TriangleAlert } from 'lucide-react';
import { fetchPackRegistry, type PackRegistryPayload } from '../../services/api/packs';
import { Button } from '../../components/ui';

const SOURCE_LABELS: Record<string, string> = {
  remote_github: 'GitHub Releases',
  offline_cache: 'cache offline',
  local_catalog: 'catálogo local',
};

function describeSource(source?: string): string {
  if (!source) return 'desconhecida';
  return SOURCE_LABELS[source] || source;
}

export const PackRegistryPanel: React.FC = () => {
  const [data, setData] = useState<PackRegistryPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchPackRegistry());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar o registry de pacotes.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section
      className="glass-panel"
      aria-labelledby="pack-registry-title"
      style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <Package size={16} />
          <div style={{ minWidth: 0 }}>
            <strong id="pack-registry-title" style={{ fontSize: '0.85rem' }}>
              Registry de Pacotes
            </strong>
            <div
              style={{
                fontSize: '0.72rem',
                color: 'var(--text-muted)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {data
                ? `${data.packs.length} pacote(s) · fonte ${describeSource(data.source)}${
                    data.registry_url ? ` · ${data.registry_url}` : ''
                  }`
                : 'Consultando catálogo...'}
            </div>
          </div>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => void load()}
          disabled={loading}
        >
          {loading ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
          <span>Atualizar registry</span>
        </Button>
      </header>

      {data?.warning && (
        <div className="calmon-inline-alert is-warning" role="status">
          <TriangleAlert size={14} />
          <span>{data.warning}</span>
        </div>
      )}

      {error && (
        <div className="calmon-inline-alert is-error" role="alert">
          <span>{error}</span>
        </div>
      )}

      {!loading && data && data.packs.length === 0 && (
        <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
          Nenhum pacote publicado no registry. Configure <code>PACK_REGISTRY_URL</code> para apontar
          para um catálogo remoto.
        </div>
      )}

      {data && data.packs.length > 0 && (
        <ul
          style={{
            listStyle: 'none',
            margin: 0,
            padding: 0,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
            gap: '6px',
          }}
        >
          {data.packs.map((pack) => (
            <li
              key={pack.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                padding: '6px 8px',
                border: '1px solid var(--border-subtle)',
                borderRadius: '8px',
                minWidth: 0,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: '0.8rem',
                    fontWeight: 600,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {pack.name || pack.id}
                </div>
                <div
                  style={{
                    fontSize: '0.7rem',
                    color: 'var(--text-muted)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {[pack.version, pack.category, pack.tagline].filter(Boolean).join(' · ') ||
                    pack.id}
                </div>
              </div>
              {pack.installed ? (
                <span className="badge badge-success" style={{ flexShrink: 0 }}>
                  <Check size={11} /> Instalado
                </span>
              ) : (
                <span className="badge" style={{ flexShrink: 0 }}>
                  {pack.source === 'remote_github' ? 'remoto' : pack.source || 'registry'}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
