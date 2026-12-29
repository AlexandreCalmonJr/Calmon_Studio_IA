import { z } from 'zod';
import {
  ASSISTANT_MAX_COMMAND_ROWS,
  ASSISTANT_PIN_LEGACY_MAX,
  ASSISTANT_PIN_MAX,
  ASSISTANT_PIN_MESSAGE,
  ASSISTANT_PIN_MIN,
  ASSISTANT_PIN_PATTERN,
} from '../../frontend-antigo/shared/assistant/limits.ts';

// --- Chat Router Schemas ---

export const ChatCompareSchema = z
  .object({
    prompt: z.string().trim().min(1).max(32_000),
    left_model: z.string().trim().min(1).max(128).optional(),
    right_model: z.string().trim().min(1).max(128).optional(),
    system_prompt: z.string().max(6_000).optional(),
  })
  .strict();

export const ChatPatchSessionSchema = z
  .object({
    title: z.string().max(200).optional(),
    pinned: z.boolean().optional(),
    folder_id: z.string().max(128).nullable().optional(),
    studio_project_id: z.string().max(128).nullable().optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const ChatForkSessionSchema = z
  .object({
    up_to_message_id: z.string().max(128).nullable().optional(),
    title: z.string().max(200).optional(),
  })
  .strict();

export const ChatBranchSessionSchema = z
  .object({
    message_id: z.string().trim().min(1).max(128),
  })
  .strict();

export const ChatCompletionSchema = z
  .object({
    prompt: z.string().trim().min(1).max(32_000),
    session_id: z.string().max(128).optional(),
    project_id: z.string().max(128).nullable().optional(),
    model: z.string().max(128).optional(),
    enable_web_search: z.boolean().optional(),
    assistant_name: z.string().max(80).optional(),
  })
  .strict();

export const ChatStreamSchema = z
  .object({
    prompt: z.string().trim().min(1).max(32_000),
    session_id: z.string().max(128).optional(),
    project_id: z.string().max(128).nullable().optional(),
    studio_project_id: z.string().max(128).nullable().optional(),
    parent_message_id: z.string().max(128).nullable().optional(),
    session_settings: z.record(z.string(), z.unknown()).optional(),
    model: z.string().max(128).optional(),
    enable_web_search: z.boolean().optional(),
    enable_tools: z.boolean().optional(),
    attachments: z.array(z.unknown()).max(10).optional(),
    assistant_name: z.string().max(80).optional(),
  })
  .strict();

export const ChatRunSandboxSchema = z
  .object({
    command: z.string().trim().min(1).max(128),
    args: z.array(z.string().max(512)).max(32).optional(),
  })
  .strict();

export const ChatRunResumeSchema = z
  .object({
    from_step_index: z.number().int().min(0).max(500).optional(),
  })
  .strict();

export const TasksPurgeSchema = z
  .object({
    days_retention: z.number().min(0).max(3650).optional(),
  })
  .strict();

// --- System Router Schemas ---

export const InferenceFeedbackSchema = z
  .object({
    inference_id: z.string().trim().min(1).max(128),
    rating: z.number().int().min(1).max(5),
  })
  .strict();

export const KillSwitchSchema = z
  .object({
    target: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export const WebhooksConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    discord_url: z.string().max(1024).optional(),
    slack_url: z.string().max(1024).optional(),
    custom_url: z.string().max(1024).optional(),
    webhook_url: z.string().max(1024).optional(),
    telegram_bot_token: z.string().max(256).optional(),
    telegram_chat_id: z.string().max(128).optional(),
    events: z.array(z.string().max(64)).max(32).optional(),
    // Campos devolvidos por GET /system/webhooks e reenviados pela Loja.
    notify_on_approval: z.boolean().optional(),
    notify_on_failure: z.boolean().optional(),
  })
  .strict();

export const PerformanceModeSchema = z
  .object({
    mode: z.enum(['eco', 'balanced', 'turbo', 'ultra']).optional(),
    max_concurrent_runs: z.number().int().min(1).max(32).optional(),
    gpu_offload: z.boolean().optional(),
  })
  .strict();

export const ApprovalDecideSchema = z
  .object({
    action: z.enum(['approve', 'reject']),
  })
  .strict();

export const ClientErrorSchema = z
  .object({
    source: z.string().max(64).optional(),
    message: z.string().trim().min(1).max(500),
    stack: z.string().max(2000).optional(),
  })
  .strict();

// --- Assistant Router Schemas ---

export const AssistantCommandSchema = z
  .object({
    prompt: z.string().trim().min(1).max(32_000),
    rows: z
      .array(z.record(z.string(), z.union([z.string(), z.number()])))
      .max(ASSISTANT_MAX_COMMAND_ROWS)
      .optional(),
    spotifyToken: z.string().max(512).optional(),
    history: z.array(z.unknown()).max(50).optional(),
    sessionId: z.string().max(128).optional(),
    assistantName: z.string().max(80).optional(),
  })
  .strict();

export const AssistantGovernanceSchema = z
  .object({
    autonomyLevel: z.enum(['assisted', 'semi_autonomous', 'policy_autonomous']).optional(),
    privacyMode: z.enum(['air_gapped', 'hybrid_redacted', 'cloud_full']).optional(),
  })
  .strict();

export const AutomationOutboxAckSchema = z
  .object({
    status: z.enum(['delivered', 'acked', 'failed']),
  })
  .strict();

export const AssistantPinSchema = z
  .object({
    pin: z.string().trim().regex(ASSISTANT_PIN_PATTERN, ASSISTANT_PIN_MESSAGE),
  })
  .strict();

/** Verificação aceita PIN legado (mais longo que o limite atual do cadastro). */
export const AssistantPinVerifySchema = z
  .object({
    pin: z.string().trim().min(ASSISTANT_PIN_MIN).max(ASSISTANT_PIN_LEGACY_MAX),
  })
  .strict();

export const AssistantYoutubeSearchSchema = z
  .object({
    query: z.string().trim().min(1).max(200),
    apiKey: z.string().max(256).optional(),
  })
  .strict();

export const AssistantVolumeClampSchema = z
  .object({
    volume: z.number().min(0).max(100),
  })
  .strict();

