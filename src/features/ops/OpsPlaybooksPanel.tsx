import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpen, Globe, RefreshCw, Wrench } from 'lucide-react';
import { fetchAssistantPlaybooks, type PlaybookSpec } from '../../services/api/opsCenter';
import { OpsEmpty, OpsError, OpsLoading, OpsSection } from './OpsCommon';
import { Button } from '../../components/ui';

export const OpsPlaybooksPanel: React.FC = () => {
  const [playbooks, setPlaybooks] = useState<PlaybookSpec[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [domain, setDomain] = useState('all');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAssistantPlaybooks();
      setPlaybooks(data.playbooks || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar playbooks.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const domains = useMemo(
    () => ['all', ...Array.from(new Set(playbooks.map((playbook) => playbook.domain))).sort()],
    [playbooks]
  );

  const filtered = useMemo(
    () => (domain === 'all' ? playbooks : playbooks.filter((playbook) => playbook.domain === domain)),
    [domain, playbooks]
  );

  if (loading) return <OpsLoading label="Carregando playbooks…" />;
  if (error) return <OpsError message={error} />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <OpsSection
        title={`Playbooks enriquecidos (${playbooks.length})`}
        description="Metodologia, ferramentas e critérios de validação usados pelo Maestro."
        actions={
          <Button type="button"
            variant="secondary"
            size="sm" onClick={() => void load()}>
            <RefreshCw size={13} /> Atualizar
          </Button>
        }
      >
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {domains.map((item) => (
            <Button
              key={item}
              type="button"
              variant={domain === item ? 'primary' : 'secondary'}
              size="sm"
              onClick={() => setDomain(item)}
            >
              {item === 'all' ? 'Todos' : item}
            </Button>
          ))}
        </div>
      </OpsSection>

      {filtered.length === 0 ? (
        <OpsEmpty>Nenhum playbook nesse domínio.</OpsEmpty>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '10px' }}>
          {filtered.map((playbook) => (
            <article
              key={playbook.id}
              className="glass-panel"
              style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '7px' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <BookOpen size={14} />
                <strong style={{ fontSize: '0.84rem' }}>{playbook.namePt}</strong>
                <span className="badge badge-info">{playbook.domain}</span>
                {playbook.autoWebFallback && (
                  <span className="badge" title="Aciona busca web quando não há cache">
                    <Globe size={10} /> web
                  </span>
                )}
              </div>
              <p style={{ margin: 0, fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                {playbook.methodologyPt}
              </p>
              <div style={{ fontSize: '0.72rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginBottom: '3px' }}>
                  <Wrench size={11} /> Ferramentas
                </div>
                <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                  {playbook.tools.map((tool) => (
                    <code
                      key={tool}
                      style={{
                        fontSize: '0.68rem',
                        padding: '1px 5px',
                        borderRadius: '4px',
                        background: 'var(--surface-code, rgba(0,0,0,0.22))',
                      }}
                    >
                      {tool}
                    </code>
                  ))}
                </div>
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                <strong style={{ color: 'var(--text-secondary)' }}>Validação:</strong>{' '}
                {playbook.validationCriteriaPt}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
};
