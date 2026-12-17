import React from 'react';
import type { ToolCallMessagePartComponent, ToolCallMessagePartProps } from '@assistant-ui/react';
import { Approval, ToolCard } from '../../../components/ui/ai';
import type { ToolCardStatus } from '../../../components/ui/ai';
import { readApprovalArtifact } from '../../../services/assistantUi';
import type { CalmonApprovalArtifact } from '../../../services/assistantUi';
import { useApprovalDecision } from './useApprovalDecision';

function toolStatus(part: ToolCallMessagePartProps): ToolCardStatus {
  if (part.isError) return 'error';
  const status = part.status?.type;
  if (status === 'running') return 'running';
  if (status === 'incomplete' || status === 'requires-action') return 'incomplete';
  return 'complete';
}

const ApprovalGate: React.FC<{ approval: CalmonApprovalArtifact; title: string }> = ({
  approval,
  title,
}) => {
  const { status, message, decide } = useApprovalDecision(approval.approvalId);
  return (
    <Approval
      approvalId={approval.approvalId}
      title={title}
      {...(approval.risk ? { risk: approval.risk } : {})}
      status={status}
      {...(message ? { message } : {})}
      onApprove={() => void decide('approve')}
      onReject={() => void decide('reject')}
    />
  );
};

/**
 * Renderer de tool-call da thread: o cartão do passo e, quando o backend
 * pediu aprovação humana, o cartão de decisão ligado ao endpoint existente.
 */
export const AssistantToolPart: ToolCallMessagePartComponent = (part) => {
  const approval = readApprovalArtifact(part.artifact);
  return (
    <div className="flex flex-col gap-1">
      <ToolCard
        toolName={part.toolName}
        argsText={part.argsText}
        result={part.result}
        status={toolStatus(part)}
      />
      {approval ? <ApprovalGate approval={approval} title={part.toolName} /> : null}
    </div>
  );
};
