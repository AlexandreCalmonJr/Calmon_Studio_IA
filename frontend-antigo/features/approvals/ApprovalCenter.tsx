import React, { useEffect, useState } from 'react';
import { ApprovalRequestItem, getAgentLabel, getToolLabel } from '../../types';
import { decideApproval } from '../../api';
import { ShieldAlert, Check, X, FileDiff, RefreshCw } from 'lucide-react';
import { API_BASE } from '../../services/api/client';
import { apiFetch } from '../../services/chat/sessionTransport';
import { EmptyState, Page, PageHeader, Section } from '../../components/ui/layout';
import { Alert, Badge, Button } from '../../components/ui';
import styles from './ApprovalCenter.module.css';

interface ApprovalCenterProps {
  approvals: ApprovalRequestItem[];
  onRefresh: () => void | Promise<void>;
  loading?: boolean;
  error?: string | null;
}

export const ApprovalCenter: React.FC<ApprovalCenterProps> = ({
  approvals,
  onRefresh,
  loading = false,
  error = null,
}) => {
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [canDecide, setCanDecide] = useState(false);

  useEffect(() => {
    let cancelled = false;
    apiFetch(`${API_BASE}/auth/me`)
      .then(async (response) => (response.ok ? response.json() : null))
      .then((principal) => {
        if (!cancelled) {
          setCanDecide(
            principal?.kind === 'human' &&
            (principal?.role === 'admin' || principal?.role === 'developer')
          );
        }
      })
      .catch(() => {
        if (!cancelled) setCanDecide(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const pendingList = approvals.filter((a) => a.status === 'pending');

  const handleDecision = async (id: string, action: 'approve' | 'reject') => {
    if (!canDecide || actionLoading) return;
    setErrorMessage(null);
    setActionLoading(id);
    try {
      await decideApproval(id, action, 'Decidido pelo Approval Center Web');
      await onRefresh();
    } catch (err: any) {
      setErrorMessage(err.message || 'Erro ao processar decisão');
    } finally {
      setActionLoading(null);
    }
  };

  return (
    <Page width="wide" className={styles.page}>
      <PageHeader
        icon={<ShieldAlert size={18} aria-hidden="true" />}
        title="Centro de Aprovações"
        subtitle="Autorização humana obrigatória. Agentes de IA são estritamente impedidos de autoaprovar ações."
        meta={[
          'Human-in-the-Loop',
          <span
            key="pending-count"
            className={styles.pendingCount}
            data-tone={pendingList.length > 0 ? 'warning' : 'success'}
          >
            {pendingList.length} pendente{pendingList.length === 1 ? '' : 's'}
          </span>,
        ]}
        actions={
          <Button
            type="button"
            onClick={() => void onRefresh()}
            disabled={loading}
            variant="ghost"
            size="sm"
            aria-label="Atualizar pedidos de aprovação"
          >
            <RefreshCw size={14} className={loading ? 'spin' : ''} aria-hidden="true" />
            <span>Atualizar</span>
          </Button>
        }
      />

      <Alert tone="info">
        A decisão será registada com a identidade da sessão autenticada. A identidade não pode ser
        escolhida nem alterada pelo navegador.
      </Alert>

      {errorMessage && <Alert tone="danger">{errorMessage}</Alert>}

      {error ? (
        <Alert
          tone="danger"
          title="Não foi possível consultar as aprovações"
          actions={
            <Button type="button" onClick={() => void onRefresh()} variant="ghost" size="sm">
              Tentar novamente
            </Button>
          }
        >
          {error}
        </Alert>
      ) : loading ? (
        <Alert tone="info">A carregar pedidos de aprovação…</Alert>
      ) : pendingList.length === 0 ? (
        <EmptyState
          icon={<ShieldAlert size={24} aria-hidden="true" />}
          title="Nenhum pedido pendente"
          description="Todas as operações foram avaliadas ou não há pedidos de escrita aguardando autorização no momento."
        />
      ) : (
        <div className={styles.list}>
          {pendingList.map((appr) => (
            <Section
              key={appr.id}
              panel
              headingLevel={3}
              className={styles.card}
              title={
                <span className={styles.cardTitle}>
                  <span className={styles.cardMeta}>
                    <Badge tone="warning">Pendente de Aprovação</Badge>
                    <span className={styles.requestId}>#{appr.id.slice(0, 8)}</span>
                  </span>
                  <span className={styles.impact}>{appr.impact_summary}</span>
                </span>
              }
              subtitle={
                <>
                  Agente:{' '}
                  <strong className={styles.agentName}>{getAgentLabel(appr.agent_role)}</strong> ·
                  Ação: <strong className={styles.toolName}>{getToolLabel(appr.operation)}</strong>
                </>
              }
              actions={
                canDecide ? (
                  <div className={styles.decisionActions}>
                    <Button
                      type="button"
                      onClick={() => void handleDecision(appr.id, 'reject')}
                      disabled={Boolean(actionLoading)}
                      variant="danger"
                      size="sm"
                    >
                      <X size={14} aria-hidden="true" />
                      <span>Recusar</span>
                    </Button>
                    <Button
                      type="button"
                      onClick={() => void handleDecision(appr.id, 'approve')}
                      disabled={actionLoading === appr.id}
                      variant="primary"
                      size="sm"
                    >
                      <Check size={14} aria-hidden="true" />
                      <span>
                        {actionLoading === appr.id ? 'A processar…' : 'Aprovar Operação'}
                      </span>
                    </Button>
                  </div>
                ) : (
                  <span className={styles.readOnlyNote}>
                    Perfil de consulta — decisão reservada a utilizadores autorizados
                  </span>
                )
              }
            >
              {Array.isArray(appr.affected_resources) && appr.affected_resources.length > 0 && (
                <div className={styles.resources}>
                  <span className={styles.fieldLabel}>Recursos afetados</span>
                  <div className={styles.resourceList}>
                    {appr.affected_resources.map((res, i) => (
                      <code key={i} className={styles.resourceChip}>
                        {res}
                      </code>
                    ))}
                  </div>
                </div>
              )}

              {appr.proposed_diff && (
                <div className={styles.diffBlock}>
                  <div className={styles.diffHead}>
                    <FileDiff size={14} aria-hidden="true" className={styles.diffIcon} />
                    <span className={styles.fieldLabel}>Diff unificado proposto</span>
                  </div>
                  <pre className={styles.diffPre} aria-label="Diff unificado proposto">
                    {appr.proposed_diff}
                  </pre>
                </div>
              )}
            </Section>
          ))}
        </div>
      )}
    </Page>
  );
};
