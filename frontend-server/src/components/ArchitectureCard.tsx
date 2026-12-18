import { useState } from 'react';
import { Boxes, Play } from 'lucide-react';
import {
  fetchArchitectureReport,
  type ProjectArchitectureReport,
} from '../lib/architecture';
import { Alert, Badge, Button, Card, Spinner } from './ui';

const SEVERITY_TONE = { alta: 'danger', media: 'warning', baixa: 'neutral' } as const;

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] px-3 py-2">
      <p className="m-0 text-[11px] text-[#8C877E]">{label}</p>
      <p className="m-0 text-[15px] font-semibold text-[#1E1D1B]">{value}</p>
    </div>
  );
}

/**
 * Aba Arquitetura: dispara a análise estrutural do projeto somente por clique
 * (endpoint pesado) e mostra o relatório real com estados de progresso/erro.
 */
export function ArchitectureCard() {
  const [report, setReport] = useState<ProjectArchitectureReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await fetchArchitectureReport());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao analisar a arquitetura do projeto.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card
      title="Arquitetura do projeto"
      description="Análise estrutural sob demanda: camadas, padrões e sugestões."
      actions={<Boxes size={15} aria-hidden="true" className="text-[#8C877E]" />}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={loading}
            onClick={() => void run()}
            icon={
              loading ? (
                <Spinner label="Analisando" className="h-3 w-3" />
              ) : (
                <Play size={13} aria-hidden="true" />
              )
            }
          >
            {loading ? 'Analisando…' : report ? 'Reanalisar arquitetura' : 'Analisar arquitetura'}
          </Button>
          {loading ? (
            <span className="text-[11px] text-[#8C877E]" role="status">
              Varrendo o projeto no servidor; pode levar alguns segundos.
            </span>
          ) : null}
        </div>

        {error ? (
          <Alert tone="danger" title="Análise indisponível">
            {error}
          </Alert>
        ) : null}

        {!report && !loading && !error ? (
          <p className="m-0 text-[12px] text-[#7A756C]">
            A análise percorre o repositório inteiro no servidor e só roda quando você pedir.
          </p>
        ) : null}

        {report ? (
          <div className="flex flex-col gap-4" role="status" aria-live="polite">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat label="Raiz" value={report.rootName} />
              <Stat label="Arquivos" value={String(report.totalFiles)} />
              <Stat label="Código" value={String(report.totalCodeFiles)} />
              <Stat label="Linhas" value={report.totalLines.toLocaleString('pt-BR')} />
            </div>
            <p className="m-0 text-[11px] text-[#8C877E]">
              Analisado em {new Date(report.analyzedAt).toLocaleString('pt-BR')} ·{' '}
              {report.totalTestFiles} arquivos de teste
            </p>

            <div>
              <h3 className="m-0 mb-2 text-[12.5px] font-semibold text-[#1E1D1B]">Camadas</h3>
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {report.layers.slice(0, 8).map((layer) => (
                  <li
                    key={layer.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[#EAE6DF] px-3 py-1.5 text-[12px]"
                  >
                    <span className="min-w-0 truncate text-[#2C2A27]">{layer.label}</span>
                    <span className="shrink-0 text-[11px] text-[#8C877E]">
                      {layer.fileCount} arq. · {layer.sharePct}%
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            {report.patterns.length > 0 ? (
              <div>
                <h3 className="m-0 mb-2 text-[12.5px] font-semibold text-[#1E1D1B]">Padrões detectados</h3>
                <div className="flex flex-wrap gap-1.5">
                  {report.patterns.map((pattern) => (
                    <Badge key={pattern.id} tone={pattern.confidence === 'alta' ? 'success' : 'neutral'}>
                      {pattern.name}
                    </Badge>
                  ))}
                </div>
              </div>
            ) : null}

            {report.suggestions.length > 0 ? (
              <div>
                <h3 className="m-0 mb-2 text-[12.5px] font-semibold text-[#1E1D1B]">
                  Sugestões ({report.suggestions.length})
                </h3>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {report.suggestions.slice(0, 6).map((suggestion) => (
                    <li
                      key={suggestion.id}
                      className="rounded-xl border border-[#EAE6DF] bg-white px-3 py-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="m-0 text-[12.5px] font-medium text-[#1E1D1B]">
                          {suggestion.title}
                        </p>
                        <Badge tone={SEVERITY_TONE[suggestion.severity]}>
                          {suggestion.severity}
                        </Badge>
                      </div>
                      <p className="m-0 mt-0.5 text-[11.5px] leading-relaxed text-[#7A756C]">
                        {suggestion.rationale}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
