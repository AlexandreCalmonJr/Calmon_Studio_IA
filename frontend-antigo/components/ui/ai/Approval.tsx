import React from 'react';

export type ApprovalStatus = 'pending' | 'submitting' | 'approved' | 'rejected' | 'error';

export interface ApprovalProps {
  /** Id da solicitação no backend (`/approvals/:id/decide`). */
  approvalId: string;
  /** O que será executado, em linguagem humana. */
  title?: string;
  /** Risco classificado pelo gateway (`read`…`destructive`). */
  risk?: string;
  status?: ApprovalStatus;
  /** Motivo da decisão ou detalhe do erro. */
  message?: string;
  onApprove?: () => void;
  onReject?: () => void;
  className?: string;
}

const STATUS_LABEL: Record<ApprovalStatus, string> = {
  pending: 'aguardando decisão',
  submitting: 'enviando decisão…',
  approved: 'aprovada',
  rejected: 'recusada',
  error: 'falha ao decidir',
};

const RISK_LABEL: Record<string, string> = {
  read: 'leitura',
  write: 'escrita',
  exec: 'execução',
  destructive: 'destrutiva',
};

const TONE: Record<ApprovalStatus, string> = {
  pending: 'border-warn bg-app-secondary',
  submitting: 'border-line bg-app-secondary',
  approved: 'border-ok bg-app-secondary',
  rejected: 'border-line bg-app-secondary',
  error: 'border-danger bg-app-secondary',
};

const STATUS_TONE: Record<ApprovalStatus, string> = {
  pending: 'text-warn-text',
  submitting: 'text-ink-muted',
  approved: 'text-ok-text',
  rejected: 'text-ink-muted',
  error: 'text-danger-text',
};

const buttonClass =
  'rounded-md border border-line px-2 py-1 text-xs transition-colors hover:bg-app focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50';

/**
 * Cartão de aprovação humana: mostra a ação pendente e as duas decisões.
 * Apresentacional: o estado da decisão e as chamadas vêm da feature.
 */
export const Approval: React.FC<ApprovalProps> = ({
  approvalId,
  title,
  risk,
  status = 'pending',
  message,
  onApprove,
  onReject,
  className,
}) => {
  const busy = status === 'submitting';
  const decidable = (status === 'pending' || busy) && (onApprove || onReject);

  return (
    <section
      aria-label="Aprovação necessária"
      className={`flex flex-col gap-1 rounded-md border px-2 py-1 text-xs ${TONE[status]} ${className ?? ''}`}
    >
      <p className="m-0 flex flex-wrap items-center gap-2 text-ink">
        <strong className="font-semibold">Aprovação necessária</strong>
        {title ? <span className="text-ink-muted">{title}</span> : null}
        {risk ? (
          <span className="rounded-sm border border-line px-1 font-mono text-ink-subtle">
            risco: {RISK_LABEL[risk] ?? risk}
          </span>
        ) : null}
        <span className={`font-mono ${STATUS_TONE[status]}`}>{STATUS_LABEL[status]}</span>
      </p>
      <p className="m-0 font-mono text-ink-subtle">{approvalId}</p>
      {message ? (
        <p className="m-0 text-ink-muted" role="status" aria-live="polite">
          {message}
        </p>
      ) : null}
      {decidable ? (
        <div className="flex gap-2">
          {onApprove ? (
            <button type="button" className={buttonClass} onClick={onApprove} disabled={busy}>
              Aprovar
            </button>
          ) : null}
          {onReject ? (
            <button type="button" className={buttonClass} onClick={onReject} disabled={busy}>
              Recusar
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
};
