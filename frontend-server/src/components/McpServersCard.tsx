import { useEffect, useState } from 'react';
import { Network } from 'lucide-react';
import {
  fetchMcpRuntime,
  fetchMcpServers,
  type McpRuntimeEntry,
  type McpServerSummary,
} from '../lib/system';
import { Alert, Badge, Card, EmptyState, Spinner } from './ui';

interface McpState {
  servers: McpServerSummary[];
  runtime: Map<string, McpRuntimeEntry>;
}

function runtimeTone(state: string | undefined): 'success' | 'warning' | 'danger' | 'neutral' {
  if (state === 'online') return 'success';
  if (state === 'backoff') return 'warning';
  if (state === 'blocked') return 'danger';
  return 'neutral';
}

/** Lista read-only dos servidores MCP registrados e do estado do supervisor. */
export function McpServersCard() {
  const [data, setData] = useState<McpState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [serversRes, runtimeRes] = await Promise.allSettled([
        fetchMcpServers(),
        fetchMcpRuntime(),
      ]);
      if (!alive) return;
      const servers = serversRes.status === 'fulfilled' ? serversRes.value.servers : [];
      const runtime = new Map<string, McpRuntimeEntry>();
      if (runtimeRes.status === 'fulfilled') {
        for (const entry of runtimeRes.value.runtime ?? []) runtime.set(entry.server_id, entry);
      }
      setData({ servers, runtime });
      setError(
        serversRes.status === 'rejected'
          ? serversRes.reason instanceof Error
            ? serversRes.reason.message
            : 'Falha ao listar os servidores MCP.'
          : null
      );
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  return (
    <Card
      title="MCP & cérebro"
      description="Servidores MCP registrados e estado do supervisor (somente leitura)."
      actions={<Network size={15} aria-hidden="true" className="text-[#8C877E]" />}
    >
      {error ? (
        <Alert tone="danger" title="MCP indisponível">
          {error}
        </Alert>
      ) : loading ? (
        <Spinner label="Carregando servidores MCP" />
      ) : !data || data.servers.length === 0 ? (
        <EmptyState
          title="Nenhum servidor MCP registrado"
          description="Registre servidores pelo assistente ou pela API do cérebro."
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {data.servers.map((server) => {
            const runtime = data.runtime.get(server.id);
            const state = runtime?.runtime_state ?? server.status ?? 'standby';
            return (
              <li
                key={server.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="m-0 truncate text-[12.5px] font-medium text-[#1E1D1B]">
                    {server.name}
                    {server.is_builtin ? (
                      <span className="ml-1.5 text-[11px] font-normal text-[#8C877E]">
                        (nativo)
                      </span>
                    ) : null}
                  </p>
                  <p className="m-0 truncate text-[11px] text-[#8C877E]">
                    {server.transport ?? 'stdio'}
                    {server.endpoint ? ` · ${server.endpoint}` : ''}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Badge tone={runtimeTone(state)}>{state}</Badge>
                  <Badge tone={server.is_approved ? 'success' : 'warning'}>
                    {server.is_approved ? 'aprovado' : 'pendente'}
                  </Badge>
                  <Badge tone="neutral">
                    {runtime?.tools_count ?? server.tools?.length ?? 0} tools
                  </Badge>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
