import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import {
  artifactDownloadUrl,
  fetchAgentRunDetail,
  type AgentRunDetailResponse,
} from '../lib/executions';
import { Alert, Badge, Button, Modal, Spinner } from './ui';

const STATUS_TONE: Record<string, 'success' | 'warning' | 'danger' | 'neutral' | 'accent'> = {
  completed: 'success',
  running: 'accent',
  queued: 'neutral',
  paused: 'warning',
  interrupted: 'warning',
  failed: 'danger',
};

const STEP_TONE: Record<string, 'success' | 'danger' | 'warning' | 'neutral'> = {
  completed: 'success',
  failed: 'danger',
  running: 'warning',
};

/** Detalhe de uma execução durável: resumo, passos e artefatos para download. */
export function RunDetailModal({ runId, onClose }: { runId: string; onClose: () => void }) {
  const [detail, setDetail] = useState<AgentRunDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const result = await fetchAgentRunDetail(runId);
        if (!cancelled) setDetail(result);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Falha ao carregar a execução.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [runId]);

  return (
    <Modal
      title={`Execução ${runId.slice(0, 8)}`}
      description={
        detail ? `${detail.run.agent_name} · ${detail.run.model_used || 'auto'}` : undefined
      }
      onClose={onClose}
      size="lg"
      footer={
        <div className="flex justify-end">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Fechar
          </Button>
        </div>
      }
    >
      {loading ? (
        <div className="flex items-center gap-2 text-[12px] text-[#8C877E]" role="status">
          <Spinner label="Carregando execução" />
          Carregando detalhes…
        </div>
      ) : null}

      {error ? (
        <Alert tone="danger" title="Falha ao carregar">
          {error}
        </Alert>
      ) : null}

      {detail ? (
        <div className="flex flex-col gap-4 text-[12px] text-[#4A4640]">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={STATUS_TONE[detail.run.status] ?? 'neutral'}>
              {detail.run.status}
            </Badge>
            <span className="font-mono text-[11px] text-[#8C877E]">
              {detail.run.execution_mode || 'run'}
            </span>
            <span className="text-[11px] text-[#8C877E]">
              {detail.run.started_at} → {detail.run.finished_at ?? 'em andamento'}
            </span>
          </div>

          <p className="m-0 whitespace-pre-wrap rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-3 leading-relaxed">
            {detail.run.prompt}
          </p>

          {detail.run.final_summary ? (
            <div>
              <h3 className="m-0 mb-1 text-[12.5px] font-semibold text-[#1E1D1B]">Resumo final</h3>
              <p className="m-0 whitespace-pre-wrap leading-relaxed">{detail.run.final_summary}</p>
            </div>
          ) : null}

          {detail.run.error_message ? (
            <Alert tone="danger" title="Erro da execução">
              {detail.run.error_message}
            </Alert>
          ) : null}

          <div>
            <h3 className="m-0 mb-1.5 text-[12.5px] font-semibold text-[#1E1D1B]">
              Passos ({detail.steps.length})
            </h3>
            {detail.steps.length === 0 ? (
              <p className="m-0 text-[#8C877E]">Nenhum passo registrado.</p>
            ) : (
              <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
                {detail.steps.map((step) => (
                  <li
                    key={step.id}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-[#EAE6DF] bg-white px-3 py-1.5"
                  >
                    <span className="font-mono text-[11px] text-[#8C877E]">
                      #{step.step_index}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{step.title}</span>
                    <Badge tone={STEP_TONE[step.status] ?? 'neutral'}>{step.status}</Badge>
                    <span className="text-[11px] text-[#8C877E]">{step.duration_ms} ms</span>
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div>
            <h3 className="m-0 mb-1.5 text-[12.5px] font-semibold text-[#1E1D1B]">
              Artefatos ({detail.artifacts.length})
            </h3>
            {detail.artifacts.length === 0 ? (
              <p className="m-0 text-[#8C877E]">Nenhum artefato produzido.</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {detail.artifacts.map((artifact) => (
                  <li key={artifact.id} className="flex flex-wrap items-center gap-2">
                    <a
                      className="inline-flex items-center gap-1 text-[#B5663F] hover:underline"
                      href={artifactDownloadUrl(detail.run.id, artifact.id)}
                    >
                      <Download size={12} aria-hidden="true" />
                      {artifact.title || artifact.storage_key}
                    </a>
                    <span className="text-[11px] text-[#8C877E]">{artifact.mime_type}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
