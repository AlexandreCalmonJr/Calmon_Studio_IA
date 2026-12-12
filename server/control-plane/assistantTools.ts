/**
 * Ferramentas nativas do assistente para o Control Plane.
 *
 * O catálogo declarativo de capacidades vira `FunctionDeclaration` do provedor
 * (Gemini/OpenAI-compatible). O modelo apenas *propõe* a chamada; a execução
 * continua obrigatoriamente no `toolGateway`, que valida schema, aplica política,
 * pede aprovação, registra undo, audita e mede.
 *
 * Capacidades de autoelevação ou de contenção global ficam fora do catálogo do
 * modelo: o LLM nunca liga o kill switch nem altera a própria autonomia.
 */
import { Type, type FunctionDeclaration, type Schema } from '@google/genai';
import { z } from 'zod';
import { getCapability, listCapabilities } from './capabilities.ts';
import { invokeCapability } from './toolGateway.ts';
import { describeOutput } from './assistantBridge.ts';
import type { CapabilityDefinition, ToolContext } from './types.ts';

/** Capacidades que só um humano pode acionar (nunca por decisão do modelo). */
export const MODEL_EXCLUDED_CAPABILITIES = new Set<string>([
  'studio.system.kill_switch',
  'studio.governance.set_autonomy',
  'studio.agents.update_tools',
]);

const MAX_TOOL_NAME = 64;

function sanitizeToolName(capabilityId: string): string {
  return capabilityId
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MAX_TOOL_NAME);
}

/**
 * Nomes de função precisam ser estáveis e únicos. Colisões (raro) recebem um
 * sufixo curto derivado do id original.
 */
export function buildToolNameMap(capabilityIds: string[]): Map<string, string> {
  const used = new Map<string, string>();
  const result = new Map<string, string>();
  for (const id of capabilityIds) {
    if (result.has(id)) continue;
    let name = sanitizeToolName(id) || 'tool';
    if (used.has(name)) {
      const suffix = `_${Buffer.from(id).toString('hex').slice(0, 6)}`;
      name = `${name.slice(0, MAX_TOOL_NAME - suffix.length)}${suffix}`;
    }
    used.set(name, id);
    result.set(id, name);
  }
  return result;
}

function invertToolMap(toolByCapability: Map<string, string>): Map<string, string> {
  return new Map(Array.from(toolByCapability.entries()).map(([capabilityId, toolName]) => [toolName, capabilityId]));
}

const JSON_SCHEMA_TYPES: Record<string, Type> = {
  object: Type.OBJECT,
  string: Type.STRING,
  number: Type.NUMBER,
  integer: Type.INTEGER,
  boolean: Type.BOOLEAN,
  array: Type.ARRAY,
};

/**
 * Converte JSON Schema (Zod v4) para o dialeto `Schema` aceito pelo Gemini.
 * Mantém apenas o subconjunto suportado: type, description, properties,
 * required, items e enum. `$ref`/`$defs` caem para string.
 */
export function jsonSchemaToGeminiSchema(node: unknown): Schema {
  if (!node || typeof node !== 'object') return { type: Type.STRING };
  const source = node as Record<string, any>;

  if (Array.isArray(source.anyOf) || Array.isArray(source.oneOf)) {
    const branches = (source.anyOf || source.oneOf) as unknown[];
    const nonNull = branches.filter((branch) => {
      const type = (branch as Record<string, unknown> | null)?.type;
      return type !== 'null';
    });
    if (nonNull.length === 1) {
      const converted = jsonSchemaToGeminiSchema(nonNull[0]);
      if (source.description && !converted.description) converted.description = source.description;
      return converted;
    }
  }

  if (Array.isArray(source.type)) {
    const nonNull = (source.type as string[]).filter((type) => type !== 'null');
    if (nonNull.length === 1) return jsonSchemaToGeminiSchema({ ...source, type: nonNull[0] });
  }

  const type = JSON_SCHEMA_TYPES[String(source.type)] || (source.properties ? Type.OBJECT : Type.STRING);
  const out: Schema = { type };
  if (typeof source.description === 'string' && source.description) out.description = source.description;
  if (Array.isArray(source.enum)) out.enum = source.enum.map((value: unknown) => String(value));

  if (type === Type.OBJECT) {
    const properties = source.properties && typeof source.properties === 'object' ? source.properties : {};
    out.properties = Object.fromEntries(
      Object.entries(properties).map(([key, value]) => [key, jsonSchemaToGeminiSchema(value)])
    );
    if (Array.isArray(source.required) && source.required.length > 0) {
      out.required = source.required.map((key: unknown) => String(key));
    }
  }

  if (type === Type.ARRAY) {
    out.items = jsonSchemaToGeminiSchema(source.items || { type: 'string' });
  }

  return out;
}

function riskHint(capability: CapabilityDefinition): string {
  switch (capability.risk) {
    case 'read':
      return 'Somente leitura.';
    case 'write':
      return capability.undoable
        ? 'Escrita reversível; o sistema registra undo.'
        : 'Escrita sem undo; exige aprovação humana.';
    case 'destructive':
      return 'Ação destrutiva; exige aprovação humana e não deve ser anunciada como concluída antes da aprovação.';
    case 'external':
      return 'Ação externa; exige aprovação humana e não deve ser anunciada como concluída antes da aprovação.';
    default:
      return '';
  }
}

function capabilityToDeclaration(capability: CapabilityDefinition, toolName: string): FunctionDeclaration {
  let parameters: Schema;
  try {
    parameters = jsonSchemaToGeminiSchema(z.toJSONSchema(capability.inputSchema));
  } catch {
    parameters = { type: Type.OBJECT, properties: {} };
  }
  return {
    name: toolName,
    description: `${capability.title}. ${capability.description} ${riskHint(capability)}`.trim().slice(0, 1_024),
    parameters,
  };
}

/**
 * Declaração neutra usada pelos provedores externos (JSON Schema puro).
 * O nome da ferramenta é o mesmo do catálogo Gemini, para que o executor e a
 * política de aprovação sejam idênticos nos dois caminhos.
 */
export interface NeutralToolDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

function capabilityToNeutralDeclaration(
  capability: CapabilityDefinition,
  toolName: string
): NeutralToolDeclaration {
  let parameters: Record<string, unknown>;
  try {
    parameters = z.toJSONSchema(capability.inputSchema) as Record<string, unknown>;
  } catch {
    parameters = { type: 'object', properties: {} };
  }
  return {
    name: toolName,
    description: `${capability.title}. ${capability.description} ${riskHint(capability)}`.trim().slice(0, 1_024),
    parameters,
  };
}

export interface AssistantToolPack {
  declarations: FunctionDeclaration[];
  /** Mesmas ferramentas em JSON Schema, para OpenAI-compatible e Anthropic. */
  neutralDeclarations: NeutralToolDeclaration[];
  capabilityByTool: Map<string, string>;
  toolByCapability: Map<string, string>;
  execute: (toolName: string, args: Record<string, unknown>) => Promise<{
    summary: string;
    data: Record<string, unknown>;
  }>;
}

function selectCapabilities(options: {
  exclude?: Iterable<string>;
  maxTools?: number;
}): CapabilityDefinition[] {
  const exclude = new Set([...MODEL_EXCLUDED_CAPABILITIES, ...(options.exclude || [])]);
  const maxTools = Number(options.maxTools) > 0 ? Number(options.maxTools) : 128;
  return listCapabilities()
    .filter((capability) => !exclude.has(capability.id))
    .slice(0, maxTools);
}

function resultData(input: {
  status: string;
  capabilityId: string;
  output?: unknown;
  undoId?: string;
  approvalId?: string;
  error?: string;
}): Record<string, unknown> {
  const data: Record<string, unknown> = {
    status: input.status,
    capabilityId: input.capabilityId,
  };
  if (input.undoId) data.undoId = input.undoId;
  if (input.approvalId) data.approvalId = input.approvalId;
  if (input.error) data.error = input.error;
  if (input.output !== undefined) data.output = input.output;
  return data;
}

/**
 * Executa uma chamada vinda do modelo pelo mesmo caminho de qualquer outra
 * origem: `invokeCapability` → schema → política → aprovação → undo → auditoria.
 */
export async function executeAssistantTool(
  toolName: string,
  rawArgs: Record<string, unknown> | undefined,
  ctx: ToolContext,
  capabilityByTool?: Map<string, string>
): Promise<{ summary: string; data: Record<string, unknown> }> {
  const map =
    capabilityByTool ||
    invertToolMap(buildToolNameMap(listCapabilities().map((capability) => capability.id)));
  const capabilityId = map.get(toolName);
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  if (!capabilityId) {
    return {
      summary: `Ferramenta desconhecida: ${toolName}.`,
      data: { status: 'failed', error: 'unknown_tool', tool: toolName },
    };
  }

  const capability = getCapability(capabilityId);
  if (!capability) {
    return {
      summary: `Capacidade indisponível: ${capabilityId}.`,
      data: resultData({ status: 'failed', capabilityId, error: 'capability_unavailable' }),
    };
  }

  let result;
  try {
    result = await invokeCapability({ capabilityId, input: args, ctx });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'erro inesperado');
    return {
      summary: `Falha ao executar ${capability.title}: ${message}.`,
      data: resultData({ status: 'failed', capabilityId, error: message }),
    };
  }

  if (result.status === 'pending_approval') {
    return {
      summary: `Aprovação necessária para ${capability.title}. Nada foi executado ainda.`,
      data: resultData({
        status: result.status,
        capabilityId,
        approvalId: result.approval?.id,
        error: result.error,
      }),
    };
  }

  if (result.status === 'denied') {
    return {
      summary: `Ação negada pela política: ${result.error || 'sem permissão'}.`,
      data: resultData({ status: result.status, capabilityId, error: result.error }),
    };
  }

  if (result.status === 'failed' || !result.ok) {
    return {
      summary: `Não foi possível concluir ${capability.title}: ${result.error || 'erro inesperado'}.`,
      data: resultData({ status: result.status, capabilityId, error: result.error }),
    };
  }

  return {
    summary: describeOutput(capabilityId, result.output),
    data: resultData({
      status: result.status,
      capabilityId,
      output: result.output,
      undoId: result.undoId,
    }),
  };
}

/** Monta declarações + executor já vinculados ao contexto do turno. */
export function buildAssistantToolPack(
  ctx: ToolContext,
  options: { exclude?: Iterable<string>; maxTools?: number } = {}
): AssistantToolPack {
  const capabilities = selectCapabilities(options);
  const toolByCapability = buildToolNameMap(capabilities.map((capability) => capability.id));
  const capabilityByTool = new Map<string, string>();
  const declarations = capabilities.map((capability) => {
    const toolName = toolByCapability.get(capability.id) as string;
    capabilityByTool.set(toolName, capability.id);
    return capabilityToDeclaration(capability, toolName);
  });
  const neutralDeclarations = capabilities.map((capability) =>
    capabilityToNeutralDeclaration(capability, toolByCapability.get(capability.id) as string)
  );

  return {
    declarations,
    neutralDeclarations,
    capabilityByTool,
    toolByCapability,
    execute: (toolName, args) => executeAssistantTool(toolName, args, ctx, capabilityByTool),
  };
}
