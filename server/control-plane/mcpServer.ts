/**
 * MCP mínimo (JSON-RPC 2.0) sobre o CapabilityManifest.
 *
 * O mesmo contrato usado pelo assistente é exposto a clientes MCP externos.
 * Toda chamada passa pelo Tool Gateway (política, aprovação, auditoria e undo).
 */
import { capabilityManifest, getCapability } from './capabilities.ts';
import { invokeCapability } from './toolGateway.ts';
import type { ToolContext } from './types.ts';

export interface McpRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, any>;
}

export interface McpResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function ok(id: string | number | null, result: unknown): McpResponse {
  return { jsonrpc: '2.0', id, result };
}

function fail(id: string | number | null, code: number, message: string, data?: unknown): McpResponse {
  return { jsonrpc: '2.0', id, error: { code, message, data } };
}

export async function handleMcpRequest(payload: McpRequest, ctx: ToolContext): Promise<McpResponse> {
  const id = payload?.id ?? null;

  if (payload?.jsonrpc && payload.jsonrpc !== '2.0') {
    return fail(id, -32600, 'Invalid Request: jsonrpc deve ser "2.0".');
  }

  switch (payload?.method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'calmon-studio-control-plane', version: '1.0.0' },
      });

    case 'notifications/initialized':
    case 'ping':
      return ok(id, {});

    case 'tools/list':
      return ok(id, {
        tools: capabilityManifest().map((capability) => ({
          name: capability.id,
          description: `${capability.description} [risco: ${capability.risk}${capability.undoable ? ', undo' : ''}]`,
          inputSchema: capability.inputSchema,
          annotations: {
            readOnlyHint: capability.risk === 'read',
            destructiveHint: capability.risk === 'destructive',
            idempotentHint: capability.risk === 'read',
          },
        })),
      });

    case 'tools/call': {
      const name = String(payload.params?.name || '');
      if (!getCapability(name)) {
        return fail(id, -32602, `Ferramenta desconhecida: ${name}`);
      }
      const result = await invokeCapability({
        capabilityId: name,
        input: payload.params?.arguments ?? {},
        ctx: { ...ctx, source: 'api' },
      });
      return ok(id, {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2),
          },
        ],
        isError: !result.ok,
        _meta: {
          status: result.status,
          capabilityId: result.capabilityId,
          undoId: result.undoId,
          approval: result.approval,
        },
      });
    }

    default:
      return fail(id, -32601, `Método não suportado: ${payload?.method || 'desconhecido'}`);
  }
}
