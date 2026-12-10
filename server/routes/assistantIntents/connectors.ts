import type { IntentContext, IntentHandler, IntentResult } from './types.ts';
import { card, ok } from './types.ts';
import { extractQuoted, normalizeIntentText } from './parsing.ts';
import { listCommands } from '../../control-plane/commandRegistry.ts';
import { STUDIO_MODULES } from '../../control-plane/studioModules.ts';
import { createMcpRuntimeSupervisor } from '../../infra/mcpSupervisor.ts';
import type { McpServerModel } from '../../brain/models.ts';

/**
 * Ponte do assistente com os dois lados da plataforma:
 *
 * 1. Servidores MCP cadastrados (Calmon como cliente JSON-RPC 2.0): status,
 *    descoberta de ferramentas, invocação explícita e cadastro.
 * 2. Calmon Studio (Calmon como aplicação): módulos e comandos reais do
 *    Control Plane que o assistente executa via Tool Gateway.
 *
 * Nada aqui finge conexão: servidor não aprovado não executa, ferramenta
 * desconhecida devolve a lista real e falhas de rede são reportadas.
 */

function parseJsonArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw || !raw.trim().startsWith('{')) return {};
  try {
    const parsed = JSON.parse(raw.trim());
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function toolCallFromPrompt(prompt: string): {
  toolRef: string;
  args: Record<string, unknown>;
  serverHint: string;
} {
  const direct = /^\/mcp\s+([\w.:/-]+)(?:\s+([\s\S]+))?$/i.exec(prompt.trim());
  if (direct) {
    return {
      toolRef: direct[1],
      args: parseJsonArgs(direct[2]),
      serverHint: '',
    };
  }
  const toolRef =
    extractQuoted(prompt) ||
    /(?:ferramenta|tool)\s+(?:mcp\s+)?["']?([\w.:/-]+)["']?/i.exec(prompt)?.[1] ||
    /(?:usar?|us[ae]|chamar?|chame|executar?|execute|invocar?|invoke)\s+(?:a\s+)?(?:ferramenta\s+)?(?:mcp\s+)?["']?([\w.:/-]+)["']?/i.exec(
      prompt
    )?.[1] ||
    '';
  const jsonBlock = /\{[\s\S]*\}/.exec(prompt)?.[0];
  const serverHint =
    /(?:servidor|server)\s+(?:mcp\s+)?["']?([^"',.]{2,60}?)["']?(?=\s+(?:com|usando|para|e)\b|[,.]|$)/i.exec(
      prompt
    )?.[1]?.trim() || '';
  return {
    toolRef: toolRef.trim(),
    args: parseJsonArgs(jsonBlock),
    serverHint,
  };
}

function serverLabel(server: McpServerModel): string {
  const kind = server.is_builtin ? 'nativo' : server.transport.toUpperCase();
  const approval = server.is_approved ? '' : ' · não aprovado';
  return `${server.name} (${kind}${approval} · ${server.tools.length} ferramenta(s))`;
}

export const mcpStatus: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const servers = ctx.store.listMcpServers();
  if (servers.length === 0) {
    return ok('Nenhum servidor MCP cadastrado. Diga “adiciona o servidor MCP Nome em https://...” para registrar.');
  }
  const supervisor = createMcpRuntimeSupervisor(ctx.store);
  const lines: string[] = [];
  for (const server of servers) {
    const probe = server.is_approved
      ? await supervisor.probeServer(server).catch(() => null)
      : null;
    const state = probe?.runtime_state || server.status || 'standby';
    const problem = probe?.last_error ? ` · ${probe.last_error.slice(0, 120)}` : '';
    lines.push(`${serverLabel(server)} → ${state}${problem}`);
  }
  const approved = servers.filter((server) => server.is_approved).length;
  const reply =
    `Conexão MCP: ${servers.length} servidor(es), ${approved} aprovado(s). ` +
    `${lines.join('; ')}. ` +
    'Este mesmo catálogo é exposto a apps externos em /control-plane/mcp (JSON-RPC 2.0).';
  return ok(reply, {
    card: card('sistema', 'Conexão MCP', 'MCP', lines.join('\n'), 'McpRuntimeSupervisor', {
      healthMetrics: [
        { label: 'Servidores', value: String(servers.length) },
        { label: 'Aprovados', value: String(approved) },
      ],
    }),
  });
};

export const mcpListTools: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const servers = ctx.store.listMcpServers();
  if (servers.length === 0) return ok('Nenhum servidor MCP cadastrado ainda.');
  const supervisor = createMcpRuntimeSupervisor(ctx.store);
  const sections: string[] = [];
  for (const server of servers) {
    let tools = server.tools;
    let note = '';
    if (server.is_approved && !server.is_builtin && tools.length === 0) {
      const discovery = await supervisor.discoverTools(server).catch(() => null);
      if (discovery) {
        tools = discovery.tools;
        note = ` · ${discovery.status}: ${discovery.detail}`;
      }
    }
    sections.push(
      `${server.name}${server.is_approved ? '' : ' (não aprovado)'}${note}: ` +
        (tools.length
          ? tools
              .map(
                (tool) =>
                  `${tool.name}${tool.requires_approval ? ' [exige aprovação]' : ''} — ${tool.description}`
              )
              .join(' | ')
          : 'nenhuma ferramenta descoberta')
    );
  }
  const reply = `Ferramentas MCP disponíveis — ${sections.join('; ')}.`;
  return ok(reply, {
    card: card('sistema', 'Ferramentas MCP', 'MCP', sections.join('\n'), 'Catálogo MCP'),
  });
};

async function invokeBuiltinTool(
  ctx: IntentContext,
  toolRef: string,
  args: Record<string, unknown>
): Promise<IntentResult | null> {
  const workspace = ctx.store.getActiveWorkspaceStore();
  if (toolRef === 'memory.list_facts') {
    const scope =
      args.scope === 'user' ? 'user' : args.scope === 'memory' ? 'memory' : undefined;
    const entries = workspace.listMemoryEntries(scope);
    const reply = `${entries.length} fato(s) no perfil "${workspace.slug}": ` +
      (entries.slice(0, 8).map((entry) => String((entry as { content?: string }).content || '').slice(0, 120)).join(' · ') || 'nenhum');
    return ok(reply, {
      card: card('observacoes', 'Memória MCP', 'MCP nativo', reply, 'calmon Memory MCP'),
      data: { count: entries.length },
    });
  }
  if (toolRef === 'memory.search_hybrid') {
    const query = String(args.query || '').trim();
    if (!query) return ok('Diga o termo de busca. Exemplo: “usa memory.search_hybrid com {"query": "sqlite wal"}”.');
    const tokens = normalizeIntentText(query).split(' ').filter((token) => token.length > 2);
    const entries = workspace.listMemoryEntries().filter((entry) => {
      const text = normalizeIntentText(
        `${(entry as { key?: string }).key || ''} ${(entry as { content?: string }).content || ''}`
      );
      return tokens.every((token) => text.includes(token));
    });
    const reply = tokens.length
      ? `${entries.length} fato(s) encontrados para "${query}" (busca local por termos; o índice híbrido vetorial roda no worker Python).`
      : `Busca local por "${query}": ${entries.length} resultado(s).`;
    return ok(reply, {
      card: card('observacoes', `Busca MCP: ${query}`, 'MCP nativo', reply, 'calmon Memory MCP'),
      data: { count: entries.length },
    });
  }
  if (toolRef === 'workspace.health_report') {
    const health = ctx.store.getDatabaseHealth();
    const stats = workspace.getIndexStats();
    const reply =
      `SQLite: ${health.integrity} · journal ${health.journalMode} · ` +
      `${stats.chunks} chunk(s) indexados no perfil "${workspace.slug}".`;
    return ok(reply, {
      card: card('sistema', 'Saúde do workspace', 'MCP nativo', reply, 'calmon Workspace Ops MCP'),
    });
  }
  if (toolRef === 'workspace.snapshot_backup') {
    return ok(
      'O snapshot do SQLite é uma ação sensível e exige aprovação explícita em Integrações > MCP. ' +
        'Peça ao administrador para aprovar a ferramenta workspace.snapshot_backup.'
    );
  }
  return null;
}

export const mcpCallTool: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const { toolRef, args, serverHint } = toolCallFromPrompt(ctx.prompt);
  if (!toolRef) {
    return ok(
      'Diga qual ferramenta MCP usar. Exemplo: “usa a ferramenta memory.list_facts no servidor calmon Memory MCP” ' +
        'ou “/mcp workspace.health_report”.'
    );
  }
  const serializedArgs = JSON.stringify(args);
  if (/(^|[\s/"'])\.\.(?:[\\/]|$)/.test(serializedArgs) || /(^|[\\/])\.git([\\/]|$)/i.test(serializedArgs)) {
    return ok('Bloqueei os argumentos por conter caminho relativo proibido (.. ou .git).');
  }

  const servers = ctx.store.listMcpServers();
  const approved = servers.filter((server) => server.is_approved);
  const hint = normalizeIntentText(serverHint);
  const matchedServer =
    (hint ? approved.find((server) => normalizeIntentText(server.name).includes(hint)) : null) ||
    approved.find((server) => server.tools.some((tool) => tool.name === toolRef)) ||
    approved.find((server) => server.tools.some((tool) => tool.name.endsWith(`.${toolRef}`)));

  if (!matchedServer) {
    const knownTools = approved.flatMap((server) =>
      server.tools.map((tool) => `${tool.name} (${server.name})`)
    );
    return ok(
      knownTools.length
        ? `Não encontrei a ferramenta "${toolRef}". Disponíveis: ${knownTools.slice(0, 12).join(', ')}.`
        : 'Nenhum servidor MCP aprovado tem ferramentas. Peça “lista as ferramentas MCP” para descobrir.'
    );
  }

  const tool =
    matchedServer.tools.find((item) => item.name === toolRef) ||
    matchedServer.tools.find((item) => item.name.endsWith(`.${toolRef}`)) ||
    matchedServer.tools[0];
  if (!tool) return ok(`O servidor ${matchedServer.name} não expõe ferramentas.`);

  const startedMs = Date.now();
  try {
    const builtin = matchedServer.is_builtin
      ? await invokeBuiltinTool(ctx, tool.name, args)
      : null;
    if (builtin) return builtin;
    if (matchedServer.is_builtin) {
      return ok(`A ferramenta nativa "${tool.name}" ainda não tem executor direto no assistente.`);
    }

    const supervisor = createMcpRuntimeSupervisor(ctx.store);
    const result = await supervisor.invokeTool(matchedServer, tool.name, args);
    try {
      ctx.store.recordMcpToolLog({
        server_id: matchedServer.id,
        server_name: matchedServer.name,
        tool_name: tool.name,
        arguments_json: serializedArgs,
        status: 'success',
        output_summary: result.summary.slice(0, 400),
        duration_ms: Math.max(1, Date.now() - startedMs),
        actor: ctx.userId,
      });
    } catch {
      // log é auditoria; não bloqueia a resposta ao usuário
    }
    return ok(result.summary, {
      card: card('sistema', `MCP: ${tool.name}`, 'MCP', result.summary, matchedServer.name),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'falha desconhecida';
    try {
      ctx.store.recordMcpToolLog({
        server_id: matchedServer.id,
        server_name: matchedServer.name,
        tool_name: tool.name,
        arguments_json: serializedArgs,
        status: 'error',
        output_summary: message.slice(0, 400),
        duration_ms: Math.max(1, Date.now() - startedMs),
        actor: ctx.userId,
      });
    } catch {
      // log é auditoria; não bloqueia a resposta ao usuário
    }
    return ok(`Não consegui executar ${tool.name} em ${matchedServer.name}: ${message}`);
  }
};

export const mcpAddServer: IntentHandler = (ctx: IntentContext): IntentResult => {
  const url = /(https?:\/\/[^\s]+)/i.exec(ctx.prompt)?.[1];
  const quotedCommand = extractQuoted(ctx.prompt);
  const transport = url ? 'http' : 'stdio';
  const endpoint = url || quotedCommand || '';
  if (!endpoint) {
    return ok(
      'Informe o endpoint do servidor MCP. Exemplo: “adiciona o servidor MCP Clima em https://mcp.exemplo.com/mcp”. ' +
        'Para stdio, envie o comando entre aspas: “adiciona o servidor MCP Local com comando \\"node mcp.mjs\\"”.'
    );
  }
  const name =
    extractQuoted(ctx.prompt) && !extractQuoted(ctx.prompt)?.startsWith('http')
      ? ''
      : /(?:servidor\s+mcp|mcp)\s+([^,]{2,60}?)\s+(?:em|no|na|com\s+endpoint|via)\b/i.exec(
          ctx.prompt
        )?.[1]?.trim() || '';
  const finalName = name || `MCP ${new Date().toISOString().slice(11, 16)}`;
  try {
    const server = ctx.store.addMcpServer({
      name: finalName,
      transport,
      endpoint,
      description: 'Servidor MCP registrado pelo assistente pessoal.',
    });
    try {
      ctx.store.appendAuditLog({
        action: 'mcp.server_registered_by_assistant',
        actor: ctx.userId,
        resource: `mcp:${server.id}`,
        detail: `${finalName} (${transport}) ${endpoint.slice(0, 160)}`,
      });
    } catch {
      // auditoria é best-effort
    }
    return ok(
      `Servidor MCP "${server.name}" cadastrado (${transport.toUpperCase()}: ${endpoint}). ` +
        'Ele está aguardando aprovação; só executa ferramentas depois que você disser “aprova o servidor MCP ' +
        `${server.name}”.`,
      {
        card: card('sistema', 'Servidor MCP cadastrado', 'MCP', `${server.name} · ${endpoint}`, 'Integrações'),
        data: server,
      }
    );
  } catch (error) {
    return ok(`Não consegui cadastrar o servidor MCP: ${error instanceof Error ? error.message : 'falha'}`);
  }
};

export const mcpApprove: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  if (!/\b(aprova|aprovar|autoriza|autorizar|libera|liberar)\b/.test(normalized)) return ok('Nada alterado.');
  const servers = ctx.store.listMcpServers();
  const quoted = extractQuoted(ctx.prompt);
  const targetText = normalizeIntentText(
    quoted ||
      /(?:servidor\s+mcp|mcp)\s+(.+)$/i.exec(ctx.prompt)?.[1]?.replace(/[.!?]+$/, '') ||
      ''
  );
  if (!targetText) return ok('Diga o nome do servidor MCP que devo aprovar.');
  const target = servers.find(
    (server) =>
      normalizeIntentText(server.name) === targetText ||
      normalizeIntentText(server.name).includes(targetText) ||
      server.id === quoted
  );
  if (!target) {
    return ok(`Não encontrei o servidor MCP "${quoted || targetText}". Diga “status dos servidores MCP” para ver os nomes.`);
  }
  const revoke = /\b(revoga|revogar|bloqueia|bloquear|desativa|desativar)\b/.test(normalized);
  if (revoke) {
    const updated = ctx.store.toggleMcpServerApproval(target.id, false);
    return ok(`Aprovação do servidor MCP "${updated.name}" revogada.`);
  }
  const updated = ctx.store.toggleMcpServerApproval(target.id, true);
  try {
    ctx.store.appendAuditLog({
      action: 'mcp.server_approved_by_assistant',
      actor: ctx.userId,
      resource: `mcp:${updated.id}`,
      detail: updated.name,
    });
  } catch {
    // auditoria é best-effort
  }
  return ok(
    `Servidor MCP "${updated.name}" aprovado. Agora posso listar e executar as ferramentas dele; ` +
      'diga “lista as ferramentas MCP”.',
    { card: card('sistema', 'MCP aprovado', 'MCP', updated.name, 'Integrações') }
  );
};

export const studioStatus: IntentHandler = (): IntentResult => {
  const commands = listCommands();
  const modules = STUDIO_MODULES;
  const groups = new Set(modules.map((module) => module.groupId));
  const studioCommands = commands.filter((command) => command.capabilityId.startsWith('studio.'));
  const reply =
    `Calmon Studio conectado: ${modules.length} módulos em ${groups.size} grupos, ` +
    `${commands.length} comandos executáveis (${studioCommands.length} do Studio) via Control Plane. ` +
    'Posso abrir módulos (“abre o Design Studio”), criar agentes/fluxos, gerar mídia e aplicar design — ' +
    'e apps MCP externos usam o mesmo contrato em /control-plane/mcp.';
  return ok(reply, {
    card: card('sistema', 'Calmon Studio', 'Studio', reply, 'Control Plane', {
      healthMetrics: [
        { label: 'Módulos', value: String(modules.length) },
        { label: 'Comandos', value: String(commands.length) },
        { label: 'Studio', value: String(studioCommands.length) },
      ],
    }),
  });
};

export const CONNECTORS_HANDLERS: Record<string, IntentHandler> = {
  mcp_status: mcpStatus,
  mcp_list_tools: mcpListTools,
  mcp_call_tool: mcpCallTool,
  mcp_add_server: mcpAddServer,
  mcp_approve: mcpApprove,
  studio_status: studioStatus,
};
