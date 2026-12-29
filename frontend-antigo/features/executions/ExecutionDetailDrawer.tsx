import React from 'react';
import { Alert, Badge, Button, Drawer } from '../../components/ui';
import { getRunArtifactDownloadUrl } from '../../api';
import type { AgentRunDetailResponse } from '../../api';
import styles from './ExecutionsView.module.css';

export interface ExecutionDetailDrawerProps {
  runId: string | null;
  detail: AgentRunDetailResponse | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
}

const STATUS_TONE: Record<string, 'success' | 'warning' | 'danger' | 'neutral' | 'accent'> = {
  completed: 'success',
  running: 'accent',
  queued: 'neutral',
  paused: 'warning',
  interrupted: 'warning',
  failed: 'danger',
};

const STEP_TONE: Record<string, 'success' | 'danger' | 'neutral'> = {
  completed: 'success',
  failed: 'danger',
};

/** Drawer lateral com o detalhe de uma execução durável: resumo, passos e artefatos. */
export const ExecutionDetailDrawer: React.FC<ExecutionDetailDrawerProps> = ({
  runId,
  detail,
  loading,
  error,
  onClose,
}) => (
  <Drawer
    isOpen={runId !== null}
    onClose={onClose}
    title={runId ? `Execução ${runId.slice(0, 8)}` : 'Execução'}
    width="min(560px, 92vw)"
    footer={
      <Button type="button" variant="secondary" size="sm" onClick={onClose}>
        Fechar
      </Button>
    }
  >
    {loading ? <p role="status">Carregando detalhes…</p> : null}
    {error ? (
      <Alert tone="danger" title="Falha ao carregar">
        {error}
      </Alert>
    ) : null}
    {detail ? (
      <div className={styles.detail}>
        <p className={styles.detailLine}>
          <Badge tone={STATUS_TONE[detail.run.status] ?? 'neutral'}>{detail.run.status}</Badge>
          <span>{detail.run.agent_name}</span>
          <span className={styles.mono}>{detail.run.model_used || 'auto'}</span>
        </p>
        <p className={styles.prompt}>{detail.run.prompt}</p>
        {detail.run.final_summary ? (
          <p className={styles.summary}>{detail.run.final_summary}</p>
        ) : null}
        {detail.run.error_message ? (
          <Alert tone="danger" title="Erro da execução">
            {detail.run.error_message}
          </Alert>
        ) : null}

        <h3 className={styles.detailTitle}>Passos ({detail.steps.length})</h3>
        <ol className={styles.steps}>
          {detail.steps.map((step) => (
            <li key={step.id} className={styles.step}>
              <span className={styles.mono}>#{step.step_index}</span>
              <span>{step.title}</span>
              <Badge tone={STEP_TONE[step.status] ?? 'neutral'}>{step.status}</Badge>
              <span className={styles.muted}>{step.duration_ms} ms</span>
            </li>
          ))}
        </ol>

        <h3 className={styles.detailTitle}>Artefatos ({detail.artifacts.length})</h3>
        {detail.artifacts.length === 0 ? (
          <p className={styles.muted}>Nenhum artefato produzido.</p>
        ) : (
          <ul className={styles.artifacts}>
            {detail.artifacts.map((artifact) => (
              <li key={artifact.id}>
                <a
                  className={styles.artifactLink}
                  href={getRunArtifactDownloadUrl(detail.run.id, artifact.id)}
                >
                  {artifact.title || artifact.storage_key}
                </a>
                <span className={styles.muted}>{artifact.mime_type}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    ) : null}
  </Drawer>
);
