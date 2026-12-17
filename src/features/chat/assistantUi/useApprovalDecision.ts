import { useCallback, useState } from 'react';
import { decideApproval } from '../../../api';
import type { ApprovalStatus } from '../../../components/ui/ai';

export interface ApprovalDecision {
  status: ApprovalStatus;
  message?: string;
  decide: (action: 'approve' | 'reject') => Promise<void>;
}

const DECISION_MESSAGE = {
  approved: 'Ação aprovada e liberada para execução.',
  rejected: 'Ação recusada; nada foi executado.',
} as const;

/**
 * Decide uma aprovação pendente pelo endpoint existente do backend.
 * O estado vive aqui; o `Approval` só apresenta.
 */
export function useApprovalDecision(approvalId: string): ApprovalDecision {
  const [status, setStatus] = useState<ApprovalStatus>('pending');
  const [message, setMessage] = useState<string>();

  const decide = useCallback(
    async (action: 'approve' | 'reject') => {
      setStatus('submitting');
      setMessage(undefined);
      try {
        const result = await decideApproval(approvalId, action, 'Decidido na thread AI-native');
        const decided = result.status === 'approved' ? 'approved' : 'rejected';
        setStatus(decided);
        setMessage(DECISION_MESSAGE[decided]);
      } catch (error) {
        setStatus('error');
        setMessage(error instanceof Error ? error.message : 'Erro ao decidir a aprovação.');
      }
    },
    [approvalId]
  );

  return { status, message, decide };
}
