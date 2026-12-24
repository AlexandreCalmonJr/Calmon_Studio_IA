import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import {
  auditLogsToCsv,
  fetchAuditLogs,
  formatAuditDate,
  type AuditLogEntry,
} from '../lib/audit';
import { Alert, Badge, Button, EmptyState, Spinner, Table, TableBody, TableHead, TableRow, Td, Th, TableWrap } from './ui';

const PAGE_SIZE = 25;

const SEVERITY_TONE: Record<string, 'neutral' | 'warning' | 'danger' | 'success'> = {
  info: 'neutral',
  low: 'success',
  medium: 'warning',
  warning: 'warning',
  high: 'danger',
  critical: 'danger',
};

const KPI_CARD = 'rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] px-5 py-4';

/** Logs reais de `GET /audit/logs`: busca, severidade, paginação, auto-refresh e CSV. */
export function AuditLogsPage() {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [severityFilter, setSeverityFilter] = useState('Todas');
  const [autoRefresh, setAutoRefresh] = useState(false);

  const load = useCallback(async (nextOffset: number) => {
    setLoading(true);
    try {
      const data = await fetchAuditLogs({ limit: PAGE_SIZE, offset: nextOffset });
      setLogs(Array.isArray(data.logs) ? data.logs : []);
      setTotal(Number(data.total) || 0);
      setOffset(Number(data.offset) || 0);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Falha ao carregar os logs de auditoria.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(0);
  }, [load]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => void load(offset), 15_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, load, offset]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return logs.filter((row) => {
      const haystack = [row.actor, row.operation, row.details, row.severity, row.status];
      const matchesSearch =
        !term ||
        haystack.some((value) => typeof value === 'string' && value.toLowerCase().includes(term));
      const matchesSeverity =
        severityFilter === 'Todas' ||
        String(row.severity || '').toLowerCase() === severityFilter.toLowerCase();
      return matchesSearch && matchesSeverity;
    });
  }, [logs, search, severityFilter]);

  const actors = useMemo(
    () => new Set(logs.map((row) => row.actor).filter(Boolean)).size,
    [logs]
  );
  const critical = useMemo(
    () =>
      logs.filter((row) => /high|critical/i.test(String(row.severity || ''))).length,
    [logs]
  );

  const exportCsv = () => {
    const blob = new Blob([auditLogsToCsv(filtered)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `auditoria-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + PAGE_SIZE, total);

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
      <div className="px-4 md:px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <p className="text-[12.5px] text-[#7A756C] mt-1">
              Histórico detalhado de execuções locais, chamadas de agentes, fluxos e uso de ferramentas.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              onClick={exportCsv}
              disabled={filtered.length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar CSV</span>
            </button>
            <button
              type="button"
              onClick={() => void load(offset)}
              disabled={loading}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer disabled:opacity-50"
            >
              {loading ? <Spinner label="Atualizando" className="h-3.5 w-3.5" /> : <RefreshCw className="w-3.5 h-3.5" />}
              <span>Atualizar</span>
            </button>
          </div>
        </div>

        {error ? (
          <Alert tone="danger" title="Falha ao carregar a auditoria">
            <div className="flex flex-wrap items-center gap-2">
              <span>{error}</span>
              <Button size="sm" onClick={() => void load(offset)}>
                Tentar novamente
              </Button>
            </div>
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className={KPI_CARD}>
            <div className="text-[12px] text-[#6E6A63]">Registros de Auditoria</div>
            <div className="text-[24px] font-semibold text-[#1E1D1B] mt-1 tabular-nums">{total}</div>
            <div className="text-[11.5px] text-[#8C877E] mt-1">Total no SQLite</div>
          </div>
          <div className={KPI_CARD}>
            <div className="text-[12px] text-[#6E6A63]">Nesta Página</div>
            <div className="text-[24px] font-semibold text-[#1E1D1B] mt-1 tabular-nums">{logs.length}</div>
            <div className="text-[11.5px] text-[#8C877E] mt-1">{filtered.length} após filtros</div>
          </div>
          <div className={KPI_CARD}>
            <div className="text-[12px] text-[#6E6A63]">Atores Distintos</div>
            <div className="text-[24px] font-semibold text-[#1E1D1B] mt-1 tabular-nums">{actors}</div>
            <div className="text-[11.5px] text-[#8C877E] mt-1">Agentes e usuários na página</div>
          </div>
          <div className={KPI_CARD}>
            <div className="text-[12px] text-[#6E6A63]">Severidade Alta</div>
            <div className="text-[24px] font-semibold text-[#1E1D1B] mt-1 tabular-nums">{critical}</div>
            <div className="text-[11.5px] text-[#8C877E] mt-1">Críticos/altos na página</div>
          </div>
        </div>

        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="relative flex-1 min-w-[260px]">
              <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar nos logs por agente, fluxo ou ferramenta..."
                aria-label="Buscar nos logs"
                className="w-full h-9 pl-9 pr-3 rounded-xl bg-white/90 border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
              />
            </div>

            <label className="flex items-center gap-2 text-[12px] text-[#4A4640] cursor-pointer">
              <button
                type="button"
                role="switch"
                aria-checked={autoRefresh}
                aria-label="Auto-refresh dos logs"
                onClick={() => setAutoRefresh((v) => !v)}
                className={`w-8 h-4.5 rounded-full p-0.5 transition-colors cursor-pointer ${
                  autoRefresh ? 'bg-[#3A9B5C]' : 'bg-[#D6D0C4]'
                }`}
              >
                <span
                  className={`block w-3.5 h-3.5 rounded-full bg-white transition-transform ${
                    autoRefresh ? 'translate-x-3.5' : 'translate-x-0'
                  }`}
                />
              </button>
              <span>Auto-refresh (Live)</span>
            </label>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <select
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value)}
                aria-label="Filtrar por severidade"
                className="h-8 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B]"
              >
                <option>Todas</option>
                <option>info</option>
                <option>low</option>
                <option>medium</option>
                <option>high</option>
                <option>critical</option>
              </select>
              <Badge tone="neutral">fonte: audit_logs</Badge>
            </div>
            <span className="text-[11px] text-[#8C877E]">
              {loading ? 'Sincronizando…' : `${filtered.length} de ${logs.length} nesta página`}
            </span>
          </div>
        </div>

        <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] overflow-hidden shadow-[0_1px_3px_rgba(30,29,27,0.02)]">
          {loading && logs.length === 0 ? (
            <div role="status" className="flex items-center justify-center gap-2 px-5 py-10 text-[12px] text-[#7A756C]">
              <Spinner label="Carregando auditoria" /> Carregando logs de auditoria…
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={<ShieldCheck size={26} aria-hidden="true" />}
                title={logs.length === 0 ? 'Nenhum registro de auditoria' : 'Nenhum log encontrado'}
                description={
                  logs.length === 0
                    ? 'As ações registradas pelo servidor aparecem aqui.'
                    : 'Ajuste a busca ou o filtro de severidade.'
                }
                className="border-0 bg-transparent"
              />
            </div>
          ) : (
            <TableWrap>
              <Table className="min-w-[860px]">
                <TableHead>
                  <TableRow>
                    <Th>Data</Th>
                    <Th>Ator</Th>
                    <Th>Operação</Th>
                    <Th>Status</Th>
                    <Th>Severidade</Th>
                    <Th>Detalhes</Th>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {filtered.map((row, index) => (
                    <TableRow key={row.id ?? `${row.timestamp}-${index}`}>
                      <Td className="whitespace-nowrap text-[11.5px] text-[#6E6A63]">
                        {formatAuditDate(row.timestamp)}
                      </Td>
                      <Td className="text-[11.5px] font-medium text-[#1E1D1B]">{row.actor || '—'}</Td>
                      <Td className="text-[11.5px] text-[#4A4640]">{row.operation || '—'}</Td>
                      <Td>
                        <Badge tone={row.status === 'recorded' ? 'success' : 'neutral'}>
                          {row.status || 'recorded'}
                        </Badge>
                      </Td>
                      <Td>
                        <Badge tone={SEVERITY_TONE[String(row.severity || '').toLowerCase()] ?? 'neutral'}>
                          {row.severity || 'info'}
                        </Badge>
                      </Td>
                      <Td className="max-w-[340px] truncate text-[11.5px] text-[#6E6A63]" title={row.details}>
                        {row.details || '—'}
                      </Td>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableWrap>
          )}

          <div className="px-4 py-3 border-t border-[#EFECE5] flex items-center justify-between gap-3 flex-wrap text-[11.5px] text-[#7A756C]">
            <span>
              Exibindo {pageStart}–{pageEnd} de {total} logs • armazenamento local
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void load(Math.max(0, offset - PAGE_SIZE))}
                disabled={loading || offset === 0}
                className="px-2.5 py-1 rounded-lg bg-white border border-[#E5E0D6] text-[#4A4640] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Anterior
              </button>
              <button
                type="button"
                onClick={() => void load(offset + PAGE_SIZE)}
                disabled={loading || offset + PAGE_SIZE >= total}
                className="px-2.5 py-1 rounded-lg bg-white border border-[#E5E0D6] text-[#1E1D1B] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Próximo
              </button>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
