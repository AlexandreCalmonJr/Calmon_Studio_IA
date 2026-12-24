import { useCallback, useEffect, useState } from 'react';
import { Check, FileDiff, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { fetchMe } from '../lib/api';
import {
  approvalAgent,
  approvalIsIrreversible,
  approvalOperation,
  approvalResources,
  approvalSummary,
  decideApproval,
  executeApprovedSystemAction,
  fetchApprovals,
  type ApprovalRequestItem,
} from '../lib/approvals';
import { Alert, Badge, Button, Card, EmptyState, Spinner } from './ui';

function humanize(value: string): string {
  return (value || '')
    .replace(/[_.-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .trim();
}

function ResourceChips({ resources }: { resources: string[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[11px] font-medium uppercase tracking-wide text-[#8C877E]">
        Recursos afetados
      </span>
      <div className="flex flex-wrap gap-1.5">
        {resources.map((resource, index) => (
          <code
            key={`${resource}-${index}`}
            className="max-w-full truncate rounded-lg border border-[#E5E0D6] bg-[#FDFBF7] px-2 py-0.5 text-[11px] text-[#4A4640]"
          >
            {resource}
          </code>
        ))}
      </div>
    </div>
  );
}

/**
 * Central de aprovações: lista os pedidos pendentes do backend e permite a
 * um administrador aprovar/recusar. A identidade da decisão vem da sessão,
 * nunca do navegador.
 */
/** Ações de sistema que podem ser reexecutadas com segurança após aprovação. */
const SAFE_POST_APPROVAL_ACTIONS = new Set(['winget_list']);

export function ApprovalsPage() {
  const [approvals, setApprovals] = useState<ApprovalRequestItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [canDecide, setCanDecide] = useState(false);
  const [executable, setExecutable] = useState<{ id: string; action: string } | null>(null);
  const [executing, setExecuting] = useState(false);
  const [executionNotice, setExecutionNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setActionError(null);
    setActionNotice(null);
    try {
      setApprovals(await fetchApprovals());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao listar as aprovações.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    void fetchMe()
      .then((principal) => setCanDecide(principal.role === 'admin'))
      .catch(() => setCanDecide(false));
  }, [load]);

  const pending = approvals.filter((item) => item.status === 'pending');

  const handleDecision = async (id: string, action: 'approve' | 'reject') => {
    if (!canDecide || busyId) return;
    setActionError(null);
    setActionNotice(null);
    setExecutionNotice(null);
    setExecutable(null);
    setBusyId(id);
    try {
      const target = approvals.find((item) => item.id === id);
      await decideApproval(id, action);
      setApprovals((current) => current.filter((item) => item.id !== id));
      setActionNotice(
        action === 'approve'
          ? 'Operação aprovada e registrada na sessão autenticada.'
          : 'Operação recusada e registrada na sessão autenticada.'
      );
      const actionType = String(target?.action_type || '');
      if (action === 'approve' && SAFE_POST_APPROVAL_ACTIONS.has(actionType)) {
        // A aprovação é a autorização: a execução é um segundo passo explícito.
        setExecutable({ id, action: actionType });
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Falha ao registrar a decisão.');
    } finally {
      setBusyId(null);
    }
  };

  const handleExecuteApproved = async () => {
    if (!executable || executing) return;
    setExecuting(true);
    setActionError(null);
    try {
      const result = await executeApprovedSystemAction(executable.action, executable.id);
      setExecutionNotice(
        `Ação "${executable.action}" executada: ${JSON.stringify(result).slice(0, 200)}`
      );
      setExecutable(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Falha ao executar a ação aprovada.');
    } finally {
      setExecuting(false);
    }
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll">
      <div className="px-4 md:px-7 pt-5 pb-4 border-b border-[#EAE6DF]">
        <div className="max-w-[1260px] mx-auto flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Aprovações
            </h1>
            <div className="text-[12px] text-[#7A756C] mt-1 flex items-center gap-1.5 flex-wrap">
              <span>Governança</span>
              <span>/</span>
              <span className="font-medium text-[#1E1D1B]">Aprovações</span>
              <span className="mx-1 text-[#CFC9BD]">|</span>
              <span>
                {pending.length} pendente{pending.length === 1 ? '' : 's'}
              </span>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={() => void load()}
            aria-label="Atualizar pedidos de aprovação"
            icon={
              loading ? (
                <Spinner label="Atualizando" className="h-3 w-3" />
              ) : (
                <RefreshCw size={13} aria-hidden="true" />
              )
            }
          >
            Atualizar
          </Button>
        </div>
      </div>

      <div className="px-4 md:px-7 py-5 max-w-[1260px] mx-auto flex flex-col gap-4">
        <Alert tone="info">
          A decisão fica registrada com a identidade da sessão autenticada; agentes de IA não
          podem aprovar as próprias ações.
        </Alert>

        {actionNotice ? (
          <Alert tone="success" title="Decisão registrada">
            {actionNotice}
          </Alert>
        ) : null}

        {actionError ? (
          <Alert tone="danger" title="Falha na decisão">
            {actionError}
          </Alert>
        ) : null}

        {executable ? (
          <Alert tone="info" title="Ação aprovada">
            <div className="flex flex-wrap items-center gap-2">
              <span>
                Aprovação registrada para <code>{executable.action}</code>.
              </span>
              <Button
                size="sm"
                variant="secondary"
                disabled={executing}
                onClick={() => void handleExecuteApproved()}
              >
                {executing ? 'Executando…' : `Executar ${executable.action}`}
              </Button>
            </div>
          </Alert>
        ) : null}

        {executionNotice ? <Alert tone="success">{executionNotice}</Alert> : null}

        {error ? (
          <Alert tone="danger" title="Não foi possível consultar as aprovações">
            {error}
          </Alert>
        ) : loading ? (
          <div className="flex items-center gap-2 py-6 text-[12px] text-[#8C877E]" role="status">
            <Spinner label="Carregando aprovações" />
            Carregando pedidos de aprovação…
          </div>
        ) : pending.length === 0 ? (
          <EmptyState
            icon={<ShieldAlert size={24} aria-hidden="true" />}
            title="Nenhum pedido pendente"
            description="Todas as operações foram avaliadas ou não há pedidos aguardando autorização."
          />
        ) : (
          pending.map((approval) => {
            const busy = busyId === approval.id;
            const agent = humanize(approvalAgent(approval));
            const operation = humanize(approvalOperation(approval));
            const resources = approvalResources(approval);
            return (
              <Card key={approval.id} tone="surface" padding="lg">
                <div className="flex flex-col gap-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="warning">Pendente de aprovação</Badge>
                        <span className="font-mono text-[11px] text-[#8C877E]">
                          #{approval.id.slice(0, 8)}
                        </span>
                        {approvalIsIrreversible(approval) ? (
                          <Badge tone="danger">Irreversível</Badge>
                        ) : null}
                      </div>
                      <p className="m-0 mt-1.5 text-[13.5px] font-medium text-[#1E1D1B]">
                        {approvalSummary(approval)}
                      </p>
                      <p className="m-0 mt-0.5 text-[12px] text-[#7A756C]">
                        Agente: <strong className="text-[#4A4640]">{agent || 'Sistema'}</strong> ·
                        Ação: <strong className="text-[#4A4640]">{operation || 'Operação'}</strong>
                      </p>
                    </div>

                    {canDecide ? (
                      <div className="flex items-center gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={Boolean(busyId)}
                          onClick={() => void handleDecision(approval.id, 'reject')}
                          icon={<X size={13} aria-hidden="true" />}
                        >
                          Recusar
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={Boolean(busyId)}
                          onClick={() => void handleDecision(approval.id, 'approve')}
                          icon={<Check size={13} aria-hidden="true" />}
                        >
                          {busy ? 'Processando…' : 'Aprovar operação'}
                        </Button>
                      </div>
                    ) : (
                      <span className="text-[11px] text-[#8C877E]">
                        Somente administrador decide aprovações.
                      </span>
                    )}
                  </div>

                  {resources.length > 0 ? <ResourceChips resources={resources} /> : null}

                  {approval.proposed_diff ? (
                    <div>
                      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-[#8C877E]">
                        <FileDiff size={13} aria-hidden="true" />
                        Diff unificado proposto
                      </div>
                      <pre
                        aria-label="Diff unificado proposto"
                        className="m-0 max-h-64 overflow-auto thin-scroll rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-3 font-mono text-[11.5px] leading-relaxed text-[#2C2A27]"
                      >
                        {approval.proposed_diff}
                      </pre>
                    </div>
                  ) : null}
                </div>
              </Card>
            );
          })
        )}
      </div>
    </main>
  );
}
