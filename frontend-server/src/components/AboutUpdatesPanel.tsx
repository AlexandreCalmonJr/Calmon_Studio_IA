import { useCallback, useEffect, useState } from 'react';
import { Info, RefreshCw, Rocket } from 'lucide-react';
import { fetchUpdateCheck, type UpdateCheckResponse } from '../lib/system';
import { Alert, Badge, Button, Card, Spinner } from './ui';

function platformLabel(): string {
  if (typeof navigator === 'undefined') return 'desconhecida';
  return navigator.platform || navigator.userAgent || 'desconhecida';
}

function formatCheckedAt(value: Date | null): string {
  if (!value) return '—';
  return value.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/**
 * Aba Sobre & Atualizações: versão atual, checagem de atualização do backend
 * e informações da plataforma. Read-only; nada é persistido no navegador.
 */
export function AboutUpdatesPanel() {
  const [update, setUpdate] = useState<UpdateCheckResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setUpdate(await fetchUpdateCheck());
      setCheckedAt(new Date());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao verificar atualizações.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateAvailable = Boolean(update?.update_available);

  return (
    <div className="flex flex-col gap-5">
      <Card
        title="Sobre o Calmon Studio"
        description="Plataforma de IA Local-First e Multi-Agentes."
        actions={<Info size={15} aria-hidden="true" className="text-[#8C877E]" />}
      >
        <dl className="m-0 grid grid-cols-1 gap-2.5 text-[12px] sm:grid-cols-2">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[#7A756C]">Versão atual</dt>
            <dd className="m-0">
              <Badge tone={update ? 'success' : 'neutral'}>
                {update?.current_version ?? (loading ? 'verificando…' : 'indisponível')}
              </Badge>
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[#7A756C]">Canal</dt>
            <dd className="m-0">
              <Badge tone="neutral">{update?.channel ?? 'stable'}</Badge>
            </dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[#7A756C]">Plataforma</dt>
            <dd className="m-0 text-right text-[#2C2A27]">{platformLabel()}</dd>
          </div>
          <div className="flex items-center justify-between gap-2">
            <dt className="text-[#7A756C]">Origem</dt>
            <dd className="m-0 truncate text-right text-[#2C2A27]">
              {typeof window === 'undefined' ? '—' : window.location.origin}
            </dd>
          </div>
        </dl>
      </Card>

      <Card
        title="Atualizações"
        description="Consulta ao serviço de versão do backend local."
        actions={
          updateAvailable ? (
            <Badge tone="accent">Atualização disponível</Badge>
          ) : (
            <Badge tone="neutral">{update ? 'Em dia' : 'Sem dados'}</Badge>
          )
        }
      >
        {error ? (
          <Alert tone="danger" title="Não foi possível verificar atualizações">
            {error}
          </Alert>
        ) : (
          <div
            className="flex flex-col gap-2 text-[12px]"
            role="status"
            aria-live="polite"
            aria-busy={loading}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#7A756C]">Última versão conhecida</span>
              <span className="font-medium text-[#1E1D1B]">
                {loading && !update ? (
                  <Spinner label="Consultando versão" className="h-3 w-3" />
                ) : (
                  (update?.latest_version ?? '—')
                )}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#7A756C]">Estado da checagem</span>
              <span className="text-[#2C2A27]">
                {loading ? 'consultando…' : (update?.status ?? 'desconhecido')}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#7A756C]">Última checagem</span>
              <span className="text-[#2C2A27]">{formatCheckedAt(checkedAt)}</span>
            </div>
          </div>
        )}

        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => void load()}
            icon={
              loading ? (
                <Spinner label="Verificando" className="h-3 w-3" />
              ) : (
                <RefreshCw size={13} aria-hidden="true" />
              )
            }
          >
            {loading ? 'Verificando…' : 'Verificar atualizações'}
          </Button>
          {updateAvailable ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-[#8C877E]">
              <Rocket size={12} aria-hidden="true" />
              Atualize pelo instalador da sua plataforma.
            </span>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
