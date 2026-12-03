import crypto from 'node:crypto';
import type { Request } from 'express';
import {
  serverState,
  nowIso,
  type UserAccount,
} from '../state/serverState.ts';
import type { AgentRouteEntry } from '../agents/agentRuntime.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { serverRateLimit, RATE_LIMITS } from '../security/rateLimiter.ts';
import { redactSecrets } from '../security/redaction.ts';
import type { ProjectCitation } from '../studios/chatStudioLogic.ts';

export function getRequestOwner(req: Request): string {
  const user = (req as Request & { jarvisUser?: UserAccount }).jarvisUser;
  return user?.username || 'admin';
}

export function getRequestUser(req: Request): UserAccount | undefined {
  return (req as Request & { jarvisUser?: UserAccount }).jarvisUser;
}

export function findAgentRoute(role: string): AgentRouteEntry | null {
  return (
    (serverState.agentRoutes.find((r) => String(r.agent_role || '') === role) as AgentRouteEntry | undefined) || null
  );
}

export function findWorkspaceProject(projectId?: string) {
  if (!projectId) return null;
  return serverState.workspaceProjects.find((p) => p.id === projectId) || null;
}

export interface RateAndQuotaCheckResult {
  allowed: boolean;
  status?: 429;
  body?: { detail: string; quota_exceeded?: boolean };
}

/**
 * Enforces per-user chat rate limit and studio quota uniformly across chat endpoints.
 */
export function checkChatRateAndQuota(
  store: LocalSqliteBrainStore,
  ownerUserId: string,
  rateLimitMessage?: string,
): RateAndQuotaCheckResult {
  const rl = serverRateLimit('chat', ownerUserId, RATE_LIMITS.chat.limit, RATE_LIMITS.chat.windowMs);
  if (!rl.allowed) {
    return {
      allowed: false,
      status: 429,
      body: {
        detail:
          rateLimitMessage ||
          `Limite de mensagens atingido (${RATE_LIMITS.chat.limit}/min). Aguarde ${Math.ceil(rl.retryAfterMs / 1000)}s.`,
      },
    };
  }
  const quota = store.studioExtRepo.checkUserQuota(ownerUserId);
  if (!quota.evaluation.allowed) {
    return {
      allowed: false,
      status: 429,
      body: {
        detail: quota.evaluation.reason || 'Cota de uso excedida.',
        quota_exceeded: true,
      },
    };
  }
  return { allowed: true };
}

export function persistChatTurnRelational(
  store: LocalSqliteBrainStore,
  ownerUserId: string,
  session: {
    session_id: string;
    title: string;
    first_intent?: string;
    last_activity: string;
    studio_project_id?: string | null;
    settings?: Record<string, unknown>;
  },
  userContent: string,
  assistantContent: string,
  options: {
    agentRole?: string;
    parentMessageId?: string | null;
    attachmentsMeta?: Array<{ name: string; mimeType: string; kind: string; sizeBytes: number }>;
    telemetry?: Record<string, unknown> | null;
    citations?: ProjectCitation[];
  } = {},
): { userMessageId: string; assistantMessageId: string } {
  store.upsertChatSessionRecord({
    id: session.session_id,
    user_id: ownerUserId,
    title: session.title,
    mode: session.first_intent || 'standard',
    project_id: session.studio_project_id !== undefined ? session.studio_project_id : undefined,
    settings: session.settings,
    updated_at: session.last_activity,
  });
  const ts = Date.now().toString(36);
  const userMessageId = `${session.session_id}_u_${ts}_${crypto.randomBytes(2).toString('hex')}`;
  const assistantMessageId = `${session.session_id}_a_${ts}_${crypto.randomBytes(2).toString('hex')}`;
  store.appendChatMessageRecord({
    id: userMessageId,
    session_id: session.session_id,
    user_id: ownerUserId,
    role: 'user',
    content: redactSecrets(userContent),
    parent_message_id: options.parentMessageId || null,
    attachments: options.attachmentsMeta || [],
    created_at: session.last_activity,
  });
  store.appendChatMessageRecord({
    id: assistantMessageId,
    session_id: session.session_id,
    user_id: ownerUserId,
    role: 'assistant',
    content: redactSecrets(assistantContent),
    agent_role: options.agentRole || null,
    parent_message_id: userMessageId,
    telemetry: options.telemetry || null,
    citations: options.citations || [],
    created_at: nowIso(),
  });
  return { userMessageId, assistantMessageId };
}

