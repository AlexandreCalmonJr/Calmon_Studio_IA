import { z } from 'zod';
import {
  ApprovalDecideSchema,
  AssistantCommandSchema,
  AssistantGovernanceSchema,
  AssistantPinSchema,
  AssistantVolumeClampSchema,
  AssistantYoutubeSearchSchema,
  AutomationOutboxAckSchema,
  ChatBranchSessionSchema,
  ChatCompareSchema,
  ChatCompletionSchema,
  ChatForkSessionSchema,
  ChatPatchSessionSchema,
  ChatRunResumeSchema,
  ChatRunSandboxSchema,
  ChatStreamSchema,
  ClientErrorSchema,
  InferenceFeedbackSchema,
  KillSwitchSchema,
  PerformanceModeSchema,
  TasksPurgeSchema,
  WebhooksConfigSchema,
} from './routeSchemas.ts';

interface NodeRouteContractEntry {
  path: string;
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  tag: string;
  summary: string;
  requestSchema?: { name: string; schema: z.ZodTypeAny };
  /** MIME da resposta 200; padrão `application/json`. */
  responseContentType?: string;
}

export const NODE_OPENAPI_ROUTES: NodeRouteContractEntry[] = [
  {
    path: '/api/v1/chat/compare',
    method: 'post',
    tag: 'chat',
    summary: 'Compare two models side by side',
    requestSchema: { name: 'ChatCompareRequest', schema: ChatCompareSchema },
  },
  {
    path: '/api/v1/chat/sessions/{id}',
    method: 'patch',
    tag: 'chat',
    summary: 'Update chat session metadata',
    requestSchema: { name: 'ChatPatchSessionRequest', schema: ChatPatchSessionSchema },
  },
  {
    path: '/api/v1/chat/sessions/{id}/fork',
    method: 'post',
    tag: 'chat',
    summary: 'Fork chat session from a message',
    requestSchema: { name: 'ChatForkSessionRequest', schema: ChatForkSessionSchema },
  },
  {
    path: '/api/v1/chat/sessions/{id}/branch',
    method: 'post',
    tag: 'chat',
    summary: 'Switch active branch in a chat session',
    requestSchema: { name: 'ChatBranchSessionRequest', schema: ChatBranchSessionSchema },
  },
  {
    path: '/api/v1/chat',
    method: 'post',
    tag: 'chat',
    summary: 'Execute synchronous chat completion',
    requestSchema: { name: 'ChatCompletionRequest', schema: ChatCompletionSchema },
  },
  {
    path: '/api/v1/chat/stream',
    method: 'post',
    tag: 'chat',
    summary: 'Execute SSE streaming chat completion',
    requestSchema: { name: 'ChatStreamRequest', schema: ChatStreamSchema },
  },
  {
    path: '/api/v1/chat/runs/{runId}/sandbox',
    method: 'post',
    tag: 'chat',
    summary: 'Execute allowlisted sandbox command for a run',
    requestSchema: { name: 'ChatRunSandboxRequest', schema: ChatRunSandboxSchema },
  },
  {
    path: '/api/v1/chat/runs/{runId}/resume',
    method: 'post',
    tag: 'chat',
    summary: 'Resume durable run from checkpoint',
    requestSchema: { name: 'ChatRunResumeRequest', schema: ChatRunResumeSchema },
  },
  {
    path: '/api/v1/tasks/purge',
    method: 'post',
    tag: 'chat',
    summary: 'Purge old task records by retention days',
    requestSchema: { name: 'TasksPurgeRequest', schema: TasksPurgeSchema },
  },
  {
    path: '/api/v1/system/inference-feedback',
    method: 'post',
    tag: 'system',
    summary: 'Record inference quality feedback',
    requestSchema: { name: 'InferenceFeedbackRequest', schema: InferenceFeedbackSchema },
  },
  {
    path: '/api/v1/system/kill-switch',
    method: 'post',
    tag: 'system',
    summary: 'Toggle global or targeted kill switch',
    requestSchema: { name: 'KillSwitchRequest', schema: KillSwitchSchema },
  },
  {
    path: '/api/v1/system/webhooks',
    method: 'post',
    tag: 'system',
    summary: 'Update webhook integrations configuration',
    requestSchema: { name: 'WebhooksConfigRequest', schema: WebhooksConfigSchema },
  },
  {
    path: '/api/v1/hardware/performance-mode',
    method: 'post',
    tag: 'system',
    summary: 'Update hardware performance mode',
    requestSchema: { name: 'PerformanceModeRequest', schema: PerformanceModeSchema },
  },
  {
    path: '/api/v1/approvals/{id}/decide',
    method: 'post',
    tag: 'system',
    summary: 'Approve or reject pending human approval item',
    requestSchema: { name: 'ApprovalDecideRequest', schema: ApprovalDecideSchema },
  },
  {
    path: '/api/v1/system/client-errors',
    method: 'post',
    tag: 'system',
    summary: 'Record sanitized client error',
    requestSchema: { name: 'ClientErrorRequest', schema: ClientErrorSchema },
  },
  {
    path: '/api/v1/assistant/command',
    method: 'post',
    tag: 'assistant',
    summary: 'Execute assistant command',
    requestSchema: { name: 'AssistantCommandRequest', schema: AssistantCommandSchema },
  },
  {
    path: '/api/v1/assistant/command/stream',
    method: 'post',
    tag: 'assistant',
    summary: 'Execute assistant command with Server-Sent Events streaming',
    requestSchema: { name: 'AssistantCommandRequest', schema: AssistantCommandSchema },
    responseContentType: 'text/event-stream',
  },
  {
    path: '/api/v1/assistant/metrics',
    method: 'get',
    tag: 'assistant',
    summary: 'Assistant command metrics for admins: counters, p50/p95 latency, rate limits and Prometheus text',
  },
  {
    path: '/api/v1/assistant/mobile/devices',
    method: 'get',
    tag: 'assistant',
    summary: 'List paired companion devices without exposing device tokens',
  },
  {
    path: '/api/v1/assistant/mobile/devices/revoke',
    method: 'post',
    tag: 'assistant',
    summary: 'Revoke a paired companion device by deviceId',
  },
  {
    path: '/api/v1/assistant/sessions',
    method: 'get',
    tag: 'assistant',
    summary: 'List assistant HUD sessions for the current user',
  },
  {
    path: '/api/v1/assistant/sessions/{sessionId}',
    method: 'get',
    tag: 'assistant',
    summary: 'Get assistant HUD session detail with messages',
  },
  {
    path: '/api/v1/assistant/sessions/{sessionId}',
    method: 'delete',
    tag: 'assistant',
    summary: 'Delete an assistant HUD session and its messages',
  },
  {
    path: '/api/v1/assistant/automations',
    method: 'get',
    tag: 'assistant',
    summary: 'List approved/rejected assistant automations for the current user',
  },
  {
    path: '/api/v1/assistant/automations/runs',
    method: 'get',
    tag: 'assistant',
    summary: 'List recent automation runs with execution status',
  },
  {
    path: '/api/v1/assistant/automations/{id}/run',
    method: 'post',
    tag: 'assistant',
    summary: 'Manually execute an approved assistant automation',
  },
  {
    path: '/api/v1/assistant/automations/outbox',
    method: 'get',
    tag: 'assistant',
    summary: 'List pending device actions queued by automations',
  },
  {
    path: '/api/v1/assistant/automations/outbox/{id}/ack',
    method: 'post',
    tag: 'assistant',
    summary: 'Acknowledge a queued device action as delivered/acked/failed',
    requestSchema: { name: 'AutomationOutboxAckRequest', schema: AutomationOutboxAckSchema },
  },
  {
    path: '/api/v1/assistant/governance',
    method: 'put',
    tag: 'assistant',
    summary: 'Update assistant autonomy and privacy governance preferences',
    requestSchema: { name: 'AssistantGovernanceRequest', schema: AssistantGovernanceSchema },
  },
  {
    path: '/api/v1/assistant/connectors/youtube-search',
    method: 'post',
    tag: 'assistant',
    summary: 'Search YouTube media via assistant connector',
    requestSchema: { name: 'AssistantYoutubeSearchRequest', schema: AssistantYoutubeSearchSchema },
  },
  {
    path: '/api/v1/assistant/system/volume-clamp',
    method: 'post',
    tag: 'assistant',
    summary: 'Clamp system volume safely',
    requestSchema: { name: 'AssistantVolumeClampRequest', schema: AssistantVolumeClampSchema },
  },
  {
    path: '/api/v1/assistant/security/pin',
    method: 'post',
    tag: 'assistant',
    summary: 'Configure assistant privacy PIN',
    requestSchema: { name: 'AssistantPinRequest', schema: AssistantPinSchema },
  },
  {
    path: '/api/v1/assistant/security/pin/verify',
    method: 'post',
    tag: 'assistant',
    summary: 'Verify assistant privacy PIN',
    requestSchema: { name: 'AssistantPinVerifyRequest', schema: AssistantPinSchema },
  },
];

function stripJsonSchemaMeta(schemaObj: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = schemaObj;
  return rest;
}

export function buildNodeOpenApiSpec() {
  const schemas: Record<string, unknown> = {
    ValidationError: {
      type: 'object',
      required: ['error'],
      properties: {
        error: {
          type: 'object',
          required: ['code', 'fields'],
          properties: {
            code: { type: 'string', enum: ['validation_error'] },
            fields: {
              type: 'object',
              additionalProperties: { type: 'string' },
            },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
  };

  const paths: Record<string, Record<string, unknown>> = {};

  for (const route of NODE_OPENAPI_ROUTES) {
    if (!paths[route.path]) paths[route.path] = {};
    const responseContentType = route.responseContentType || 'application/json';
    const operation: Record<string, unknown> = {
      tags: [route.tag],
      summary: route.summary,
      responses: {
        '200': {
          description: 'Success',
          content: {
            [responseContentType]: {
              schema: { type: 'object' },
            },
          },
        },
        '422': {
          description: 'Validation error',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ValidationError' },
            },
          },
        },
      },
    };

    if (route.requestSchema) {
      const jsonSchema = stripJsonSchemaMeta(
        z.toJSONSchema(route.requestSchema.schema) as Record<string, unknown>,
      );
      schemas[route.requestSchema.name] = jsonSchema;
      operation.requestBody = {
        required: true,
        content: {
          'application/json': {
            schema: { $ref: `#/components/schemas/${route.requestSchema.name}` },
          },
        },
      };
    }

    paths[route.path][route.method] = operation;
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'Calmon Studio Node API',
      version: '3.2.0',
      description: 'OpenAPI specification generated from Zod route schemas in server/security/routeSchemas.ts.',
    },
    paths,
    components: {
      schemas,
    },
  };
}

