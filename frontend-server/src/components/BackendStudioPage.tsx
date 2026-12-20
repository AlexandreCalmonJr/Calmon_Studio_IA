import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Database,
  FileCode2,
  Play,
  Plus,
  RefreshCw,
  Server,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  Field,
  Modal,
  SelectInput,
  Spinner,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
} from './ui';
import {
  applySqlDraft,
  auditBackendSql,
  createMockEndpoint,
  deleteMockEndpoint,
  fetchBackendDatabases,
  fetchBackendRoutes,
  fetchMockEndpoints,
  formatSqlCell,
  inspectBackendDatabase,
  runBackendSql,
  type BackendRouteContract,
  type DatabaseFile,
  type MockEndpoint,
  type SqlAuditResult,
  type SqlInspectResult,
  type SqlQueryResult,
} from '../lib/backendStudio';
import {
  execSandboxCommand,
  fetchSandboxSessions,
  type SandboxDiagnostics,
  type SandboxExecResult,
} from '../lib/files';
import {
  fetchSidecarStatus,
  fetchSystemHealth,
  fetchSystemMetrics,
  type HealthResponse,
  type SidecarStatus,
  type SystemMetrics,
} from '../lib/system';

type BackendSection = 'entidades' | 'rotas' | 'runtime';

const SECTIONS: Array<{ id: BackendSection; label: string }> = [
  { id: 'entidades', label: 'Entidades' },
  { id: 'rotas', label: 'Rotas' },
  { id: 'runtime', label: 'Runtime' },
];

const METHOD_TONE: Record<string, 'success' | 'accent' | 'warning' | 'danger' | 'neutral'> = {
  GET: 'success',
  POST: 'accent',
  PUT: 'warning',
  PATCH: 'warning',
  DELETE: 'danger',
};

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

const inputClass =
  'h-8 w-full rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none';

/** Backend Studio ligado ao cérebro SQLite real, mock server e runtime. */
export function BackendStudioPage() {
  const [section, setSection] = useState<BackendSection>('entidades');
  const [databases, setDatabases] = useState<DatabaseFile[]>([]);
  const [dbPath, setDbPath] = useState('');
  const [schema, setSchema] = useState<SqlInspectResult | null>(null);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [routes, setRoutes] = useState<BackendRouteContract[]>([]);
  const [mockEndpoints, setMockEndpoints] = useState<MockEndpoint[]>([]);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [sidecar, setSidecar] = useState<SidecarStatus | null>(null);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [sqlQuery, setSqlQuery] = useState('SELECT name, type FROM sqlite_master LIMIT 20;');
  const [sqlResult, setSqlResult] = useState<SqlQueryResult | null>(null);
  const [sqlAudit, setSqlAudit] = useState<SqlAuditResult | null>(null);
  const [runningSql, setRunningSql] = useState(false);

  const [schemaModalOpen, setSchemaModalOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [draftOpen, setDraftOpen] = useState(false);
  const [mockFormOpen, setMockFormOpen] = useState(false);

  const [terminalCommand, setTerminalCommand] = useState('node');
  const [terminalArgs, setTerminalArgs] = useState('--version');
  const [terminalRunning, setTerminalRunning] = useState(false);
  const [terminalResult, setTerminalResult] = useState<SandboxExecResult | null>(null);
  const [sandboxDiagnostics, setSandboxDiagnostics] = useState<SandboxDiagnostics | null>(null);

  const [draftName, setDraftName] = useState('minha_entidade');
  const [draftColumns, setDraftColumns] = useState(
    'id TEXT PRIMARY KEY,\ncreated_at TEXT NOT NULL,\nupdated_at TEXT'
  );
  const [applyingDraft, setApplyingDraft] = useState(false);

  const [mockName, setMockName] = useState('Endpoint de teste');
  const [mockMethod, setMockMethod] = useState('GET');
  const [mockPath, setMockPath] = useState('/api/teste');
  const [mockStatus, setMockStatus] = useState('200');
  const [mockLatency, setMockLatency] = useState('0');
  const [mockBody, setMockBody] = useState('{ "status": "ok" }');
  const [savingMock, setSavingMock] = useState(false);
  const [deletingMockId, setDeletingMockId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [dbs, routesRes, mockRes, healthRes, sidecarRes, metricsRes] = await Promise.allSettled([
      fetchBackendDatabases(),
      fetchBackendRoutes(),
      fetchMockEndpoints(),
      fetchSystemHealth(),
      fetchSidecarStatus(),
      fetchSystemMetrics(),
    ]);
    const failures: string[] = [];
    if (dbs.status === 'fulfilled') {
      setDatabases(dbs.value);
      setDbPath((prev) => prev || dbs.value[0]?.relative_path || '');
    } else {
      failures.push('bancos');
    }
    if (routesRes.status === 'fulfilled') setRoutes(routesRes.value.routes);
    else failures.push('rotas');
    if (mockRes.status === 'fulfilled') setMockEndpoints(mockRes.value);
    else failures.push('mock server');
    if (healthRes.status === 'fulfilled') setHealth(healthRes.value);
    else failures.push('saúde');
    if (sidecarRes.status === 'fulfilled') setSidecar(sidecarRes.value);
    if (metricsRes.status === 'fulfilled') setMetrics(metricsRes.value);
    setError(
      failures.length > 0 ? `Não foi possível carregar: ${failures.join(', ')}.` : null
    );
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!dbPath) return;
    let active = true;
    setSchema(null);
    inspectBackendDatabase(dbPath)
      .then((data) => {
        if (!active) return;
        setSchema(data);
        setSelectedTable((prev) =>
          prev && data.tables.includes(prev) ? prev : data.tables[0] ?? null
        );
      })
      .catch((reason: unknown) => {
        if (active) setError(errorMessage(reason, 'Falha ao inspecionar o banco local.'));
      });
    return () => {
      active = false;
    };
  }, [dbPath]);

  const selectedSchema =
    schema?.table_schemas.find((table) => table.name === selectedTable) ?? null;

  const runtimeRows = useMemo(
    () => [
      {
        name: 'API Node / Express',
        detail: health
          ? `status ${health.status} · fila ${health.components.inference_queue?.active ?? 0} ativa`
          : 'sem resposta do /system/health',
        ok: Boolean(health) && health?.status !== 'degraded',
      },
      {
        name: 'SQLite (WAL)',
        detail: schema
          ? `${schema.tables_count} tabelas · journal ${schema.journal_mode}`
          : 'banco ainda não inspecionado',
        ok: Boolean(schema),
      },
      {
        name: 'Python sidecar',
        detail: sidecar
          ? `${sidecar.state}${sidecar.url ? ` · ${sidecar.url}` : ''}`
          : 'sem resposta do /system/sidecar',
        ok: sidecar?.state === 'running' || sidecar?.state === 'online',
      },
      {
        name: 'Métricas de rotas',
        detail: metrics
          ? `${metrics.route_metrics?.length ?? 0} rotas medidas · uptime ${Math.round(metrics.uptime_seconds / 60)} min`
          : 'sem resposta do /system/metrics',
        ok: Boolean(metrics),
      },
    ],
    [health, schema, sidecar, metrics]
  );

  const draftSql = useMemo(() => {
    const columns = draftColumns
      .split('\n')
      .map((line) => line.trim().replace(/,$/, ''))
      .filter(Boolean);
    const name = draftName.trim() || 'minha_entidade';
    return `CREATE TABLE ${name} (\n${
      columns.length > 0 ? columns.map((line) => `  ${line}`).join(',\n') : '  id TEXT PRIMARY KEY'
    }\n);`;
  }, [draftName, draftColumns]);

  const fullSchemaSql = useMemo(() => {
    if (!schema) return '';
    return schema.table_schemas.map((table) => table.sql).join('\n\n');
  }, [schema]);

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label} copiado para a área de transferência.`);
    } catch {
      setError('Não foi possível copiar para a área de transferência.');
    }
  };

  const applyDraft = async () => {
    if (!dbPath) {
      setError('Selecione um banco de origem antes de aplicar o rascunho.');
      return;
    }
    setApplyingDraft(true);
    setError(null);
    try {
      const { draft } = await applySqlDraft(dbPath, draftSql, draftName.trim() || 'Rascunho');
      setDatabases(await fetchBackendDatabases());
      setDbPath(draft.relative_path);
      setDraftOpen(false);
      setNotice(
        `DDL aplicado na cópia "${draft.name}" (${draft.tables.length} tabelas). O banco original não foi alterado.`
      );
    } catch (reason) {
      const status = (reason as { status?: number } | null)?.status;
      if (status === 404 || status === 405 || status === 503) {
        setNotice(
          'Aplicação de DDL indisponível neste runtime; copie o SQL e aplique via migração.'
        );
      } else {
        setError(errorMessage(reason, 'Não foi possível aplicar o DDL na cópia.'));
      }
    } finally {
      setApplyingDraft(false);
    }
  };

  const runSql = async () => {
    if (!dbPath) return;
    setRunningSql(true);
    setSqlResult(null);
    setSqlAudit(null);
    setError(null);
    try {
      const result = await runBackendSql(dbPath, sqlQuery);
      setSqlResult(result);
      if (result.success) {
        setSqlAudit(
          await auditBackendSql(dbPath, sqlQuery).catch(() => null)
        );
      }
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao executar a consulta SQL.'));
    } finally {
      setRunningSql(false);
    }
  };

  const openTerminal = () => {
    setTerminalOpen(true);
    setTerminalResult(null);
    fetchSandboxSessions()
      .then((data) => setSandboxDiagnostics(data.diagnostics ?? null))
      .catch(() => undefined);
  };

  const runTerminal = async () => {
    const command = terminalCommand.trim();
    if (!command) return;
    setTerminalRunning(true);
    setTerminalResult(null);
    try {
      const args = terminalArgs.trim() ? terminalArgs.trim().split(/\s+/) : [];
      setTerminalResult(await execSandboxCommand(command, args, 20_000));
    } catch (reason) {
      setError(errorMessage(reason, 'Falha ao executar o comando no sandbox.'));
    } finally {
      setTerminalRunning(false);
    }
  };

  const submitMock = async () => {
    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(mockBody);
    } catch {
      setError('Resposta do mock deve ser um JSON válido.');
      return;
    }
    setSavingMock(true);
    setError(null);
    try {
      const created = await createMockEndpoint({
        name: mockName.trim() || 'Endpoint de teste',
        method: mockMethod,
        path: mockPath.trim() || '/api/teste',
        status_code: Number(mockStatus) || 200,
        latency_ms: Number(mockLatency) || 0,
        response_body: parsedBody,
      });
      setMockEndpoints((prev) => [
        created,
        ...prev.filter((item) => item.id !== created.id),
      ]);
      setMockFormOpen(false);
      setNotice(`Endpoint simulado ${created.method} ${created.path} criado.`);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível criar o endpoint simulado.'));
    } finally {
      setSavingMock(false);
    }
  };

  const removeMock = async (endpoint: MockEndpoint) => {
    setDeletingMockId(endpoint.id);
    setError(null);
    try {
      await deleteMockEndpoint(endpoint.id);
      setMockEndpoints((prev) => prev.filter((item) => item.id !== endpoint.id));
      setNotice(`Endpoint ${endpoint.method} ${endpoint.path} removido.`);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível remover o endpoint simulado.'));
    } finally {
      setDeletingMockId(null);
    }
  };

  const openCreateAction = () => {
    if (section === 'entidades') setDraftOpen(true);
    else if (section === 'rotas') setMockFormOpen(true);
    else void load();
  };

  return (
    <div className="flex h-full min-w-0 flex-1 overflow-hidden">
      <aside className="flex h-full w-[248px] shrink-0 select-none flex-col border-r border-[#EAE6DF] bg-[#F8F6F1]">
        <div className="px-3.5 pb-2.5 pt-4 text-[14px] font-semibold text-[#1E1D1B]">
          Backend Studio
        </div>

        <div className="flex items-center gap-2 px-3 pb-2.5">
          <span className="flex-1 text-[11.5px] text-[#7A756C]">Modelagem do servidor local</span>
          <button
            type="button"
            title={
              section === 'entidades'
                ? 'Nova entidade (rascunho SQL)'
                : section === 'rotas'
                  ? 'Novo endpoint simulado'
                  : 'Atualizar runtime'
            }
            onClick={openCreateAction}
            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#E5E0D6] bg-white text-[#57534E] transition-colors hover:border-[#CFC9BD] hover:text-[#1E1D1B]"
          >
            {section === 'runtime' ? (
              <RefreshCw className="h-4 w-4 stroke-[1.75]" />
            ) : (
              <Plus className="h-4 w-4 stroke-[1.75]" />
            )}
          </button>
        </div>

        <div className="flex items-center justify-between gap-1 border-b border-[#EAE6DF] px-3">
          {SECTIONS.map((item) => {
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`cursor-pointer border-b-2 pb-2 text-[11.5px] transition-colors ${
                  active
                    ? 'border-[#1E1D1B] font-medium text-[#1E1D1B]'
                    : 'border-transparent text-[#7A756C] hover:text-[#1E1D1B]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-1 flex-col gap-1 overflow-y-auto px-2.5 py-2.5 thin-scroll">
          {section === 'entidades' ? (
            schema && schema.tables.length > 0 ? (
              schema.table_schemas.map((table) => (
                <button
                  key={table.name}
                  type="button"
                  onClick={() => setSelectedTable(table.name)}
                  className={`flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                    table.name === selectedTable
                      ? 'bg-[#EFECE5] font-medium text-[#1E1D1B]'
                      : 'text-[#4A4640] hover:bg-[#EFECE5]/60'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Database className="h-3.5 w-3.5 shrink-0 text-[#6E6A63]" aria-hidden="true" />
                    <span className="truncate">{table.name}</span>
                  </span>
                  <span className="shrink-0 text-[10px] text-[#8C877E]">
                    {table.columns.length}
                  </span>
                </button>
              ))
            ) : (
              <p className="m-0 px-2 text-[11px] text-[#8C877E]">
                {loading ? 'Carregando schema…' : 'Nenhuma tabela encontrada.'}
              </p>
            )
          ) : section === 'rotas' ? (
            routes.length > 0 ? (
              routes.map((route) => (
                <div
                  key={`${route.method}-${route.path}`}
                  className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-[11.5px] text-[#4A4640]"
                >
                  <Badge tone={METHOD_TONE[route.method] ?? 'neutral'}>{route.method}</Badge>
                  <span className="truncate font-mono text-[10.5px]">{route.path}</span>
                </div>
              ))
            ) : (
              <p className="m-0 px-2 text-[11px] text-[#8C877E]">Nenhuma rota documentada.</p>
            )
          ) : (
            runtimeRows.map((item) => (
              <div
                key={item.name}
                className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-[11.5px]"
              >
                <span className="truncate text-[#4A4640]">{item.name}</span>
                <Badge tone={item.ok ? 'success' : 'warning'}>
                  {item.ok ? 'online' : 'offline'}
                </Badge>
              </div>
            ))
          )}
        </div>

        <div className="m-3 rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-2.5 text-[10.5px] text-[#6E6A63]">
          <p className="m-0 font-medium text-[#4A4640]">Dica</p>
          <p className="m-0 mt-0.5">
            As rotas seguem o contrato /api/v1 do backend Node e o SQL roda somente leitura.
          </p>
        </div>
      </aside>

      <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#EAE6DF] bg-[#F7F5F0] px-6 pb-3 pt-4">
          <div>
            <h1 className="m-0 text-[20px] font-semibold leading-tight tracking-[-0.02em] text-[#1E1D1B]">
              {section === 'entidades'
                ? 'Entidades do Projeto'
                : section === 'rotas'
                  ? 'Rotas do Backend'
                  : 'Runtime Local'}
            </h1>
            <p className="m-0 mt-0.5 text-[12px] text-[#7A756C]">
              Modelagem, contratos e processos do servidor local.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={openTerminal}
              icon={<Terminal size={12} aria-hidden="true" />}
            >
              Abrir terminal
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setSchemaModalOpen(true)}
              disabled={!schema}
              icon={<FileCode2 size={12} aria-hidden="true" />}
            >
              Ver schema SQL
            </Button>
          </div>
        </header>

        <div className="flex w-full max-w-[1100px] flex-col gap-3 px-6 py-5">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          {notice ? <Alert tone="info">{notice}</Alert> : null}

          {section === 'entidades' ? (
            <>
              <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] px-3 py-2">
                <span className="text-[11.5px] text-[#7A756C]">Banco:</span>
                <select
                  aria-label="Banco de dados"
                  value={dbPath}
                  onChange={(event) => setDbPath(event.target.value)}
                  className={inputClass + ' max-w-[280px]'}
                >
                  {databases.length === 0 ? (
                    <option value="">Nenhum banco encontrado</option>
                  ) : (
                    databases.map((db) => (
                      <option key={db.relative_path} value={db.relative_path}>
                        {db.name} ({db.size_kb} KB)
                      </option>
                    ))
                  )}
                </select>
                {schema ? (
                  <span className="text-[11px] text-[#8C877E]">
                    {schema.tables_count} tabelas · {schema.journal_mode}
                  </span>
                ) : null}
                <button
                  type="button"
                  aria-label="Recarregar banco"
                  onClick={() => {
                    if (dbPath) {
                      inspectBackendDatabase(dbPath)
                        .then(setSchema)
                        .catch((reason: unknown) =>
                          setError(errorMessage(reason, 'Falha ao inspecionar o banco.'))
                        );
                    }
                  }}
                  className="ml-auto rounded-lg border border-[#E5E0D6] bg-white p-1 text-[#6E6A63] hover:border-[#CFC9BD]"
                >
                  <RefreshCw className="h-3 w-3" />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">
                      {selectedSchema ? selectedSchema.name : 'Schema da entidade'}
                    </h2>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!selectedSchema}
                      onClick={() =>
                        selectedSchema
                          ? void copyText(selectedSchema.sql, 'Schema SQL')
                          : undefined
                      }
                    >
                      Copiar
                    </Button>
                  </div>
                  {selectedSchema ? (
                    <>
                      <pre className="m-0 mt-2 overflow-x-auto rounded-xl border border-[#EAE6DF] bg-white p-3 text-[11px] leading-relaxed text-[#4A4640]">
                        {selectedSchema.sql}
                      </pre>
                      <p className="m-0 mt-1.5 text-[10.5px] text-[#8C877E]">
                        {selectedSchema.columns.length} colunas · leitura direta do SQLite local
                      </p>
                    </>
                  ) : (
                    <EmptyState
                      className="mt-2 py-6"
                      icon={<Database size={20} aria-hidden="true" />}
                      title="Selecione uma tabela"
                      description="As tabelas reais do cérebro aparecem na lista à esquerda."
                    />
                  )}
                </section>

                <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
                  <h2 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">Console SQL</h2>
                  <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
                    Somente leitura: SELECT, WITH e EXPLAIN.
                  </p>
                  <textarea
                    aria-label="Consulta SQL"
                    rows={4}
                    value={sqlQuery}
                    onChange={(event) => setSqlQuery(event.target.value)}
                    className="mt-2 w-full resize-y rounded-xl border border-[#E5E0D6] bg-white px-3 py-2 font-mono text-[11.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                  />
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => void runSql()}
                      disabled={runningSql || !dbPath || !sqlQuery.trim()}
                      icon={
                        runningSql ? (
                          <Spinner className="h-3.5 w-3.5" />
                        ) : (
                          <Play size={12} aria-hidden="true" />
                        )
                      }
                    >
                      {runningSql ? 'Executando…' : 'Executar'}
                    </Button>
                    {sqlResult ? (
                      <span className="text-[10.5px] text-[#8C877E]">
                        {sqlResult.success
                          ? `${sqlResult.row_count ?? 0} linhas · ${sqlResult.duration_ms} ms`
                          : `${sqlResult.duration_ms} ms`}
                      </span>
                    ) : null}
                  </div>

                  {sqlResult && !sqlResult.success ? (
                    <Alert tone="danger" className="mt-2">
                      {sqlResult.error}
                    </Alert>
                  ) : null}

                  {sqlResult?.success ? (
                    <div className="mt-2 max-h-[220px] overflow-auto rounded-xl border border-[#EAE6DF] bg-white thin-scroll">
                      <table className="w-full border-collapse text-left text-[10.5px]">
                        <thead className="bg-[#F6F3EC] text-[#6E6A63]">
                          <tr>
                            {(sqlResult.columns ?? []).map((column) => (
                              <th key={column} className="px-2 py-1.5 font-medium">
                                {column}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {(sqlResult.rows ?? []).map((row, index) => (
                            <tr key={index} className="border-t border-[#EFECE5]">
                              {(sqlResult.columns ?? []).map((column) => (
                                <td key={column} className="max-w-[220px] truncate px-2 py-1 text-[#4A4640]">
                                  {formatSqlCell(row[column])}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}

                  {sqlAudit ? (
                    <div className="mt-2 rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-2 text-[10.5px] text-[#6E6A63]">
                      <p className="m-0 flex items-center gap-1.5 font-medium text-[#4A4640]">
                        <Badge tone={sqlAudit.is_table_scan ? 'warning' : 'success'}>
                          score {sqlAudit.score}
                        </Badge>
                        {sqlAudit.verdict}
                      </p>
                      {sqlAudit.suggestions.length > 0 ? (
                        <ul className="m-0 mt-1 list-disc pl-4">
                          {sqlAudit.suggestions.map((suggestion) => (
                            <li key={suggestion.recommendation}>{suggestion.recommendation}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              </div>
            </>
          ) : null}

          {section === 'rotas' ? (
            <>
              <section className="overflow-hidden rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7]">
                <div className="flex items-center justify-between gap-2 border-b border-[#EAE6DF] px-4 py-2.5">
                  <h2 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">
                    Contrato do backend
                  </h2>
                  <Badge tone="neutral">{routes.length} rotas documentadas</Badge>
                </div>
                {loading ? (
                  <div className="flex items-center gap-2 px-4 py-4 text-[12px] text-[#8C877E]">
                    <Spinner label="Carregando rotas" /> Carregando rotas…
                  </div>
                ) : (
                  <Table>
                    <TableHead>
                      <tr>
                        <Th>Método</Th>
                        <Th>Rota</Th>
                        <Th>Grupo</Th>
                        <Th>Resumo</Th>
                      </tr>
                    </TableHead>
                    <TableBody>
                      {routes.map((route) => (
                        <TableRow key={`${route.method}-${route.path}`}>
                          <Td>
                            <Badge tone={METHOD_TONE[route.method] ?? 'neutral'}>
                              {route.method}
                            </Badge>
                          </Td>
                          <Td className="font-mono text-[11px] text-[#1E1D1B]">{route.path}</Td>
                          <Td>{route.tag}</Td>
                          <Td className="text-[11.5px] text-[#6E6A63]">{route.summary}</Td>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </section>

              <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">
                      Servidor simulado
                    </h2>
                    <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
                      Endpoints persistidos pelo backend em /mock-server/endpoints.
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setMockFormOpen(true)}
                    icon={<Plus size={12} aria-hidden="true" />}
                  >
                    Novo endpoint
                  </Button>
                </div>

                {mockEndpoints.length === 0 ? (
                  <EmptyState
                    className="mt-3 py-6"
                    icon={<Server size={20} aria-hidden="true" />}
                    title="Nenhum endpoint simulado"
                    description="Crie um endpoint para responder chamadas de teste do backend."
                  />
                ) : (
                  <ul className="m-0 mt-3 flex list-none flex-col divide-y divide-[#EFECE5] p-0">
                    {mockEndpoints.map((endpoint) => (
                      <li key={endpoint.id} className="flex flex-wrap items-center gap-2 py-2">
                        <Badge tone={METHOD_TONE[endpoint.method] ?? 'neutral'}>
                          {endpoint.method}
                        </Badge>
                        <span className="font-mono text-[11px] text-[#1E1D1B]">
                          {endpoint.path}
                        </span>
                        <span className="text-[10.5px] text-[#8C877E]">
                          {endpoint.name} · HTTP {endpoint.status_code} · {endpoint.latency_ms} ms
                        </span>
                        <button
                          type="button"
                          aria-label={`Excluir ${endpoint.method} ${endpoint.path}`}
                          disabled={deletingMockId === endpoint.id}
                          onClick={() => void removeMock(endpoint)}
                          className="ml-auto rounded-md p-1 text-[#8C877E] hover:bg-[#F9E7E5] hover:text-[#B4473A] disabled:opacity-50"
                        >
                          {deletingMockId === endpoint.id ? (
                            <Spinner label="Excluindo" className="h-3 w-3" />
                          ) : (
                            <Trash2 className="h-3 w-3" />
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          ) : null}

          {section === 'runtime' ? (
            <>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {runtimeRows.map((item) => (
                  <div
                    key={item.name}
                    className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-4"
                  >
                    <div className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-[#1E1D1B]">
                      <span className="flex items-center gap-1.5">
                        <Server className="h-3.5 w-3.5 text-[#8C877E]" aria-hidden="true" />
                        {item.name}
                      </span>
                      <Badge tone={item.ok ? 'success' : 'warning'}>
                        {item.ok ? 'online' : 'offline'}
                      </Badge>
                    </div>
                    <p className="m-0 mt-1 text-[11px] text-[#8C877E]">{item.detail}</p>
                  </div>
                ))}
              </div>

              <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
                <h2 className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">
                  Detalhes do runtime
                </h2>
                <dl className="m-0 mt-2 divide-y divide-[#EFECE5] text-[11.5px]">
                  <div className="flex items-center justify-between gap-2 py-1.5">
                    <dt className="text-[#8C877E]">Uptime</dt>
                    <dd className="m-0 font-medium text-[#1E1D1B]">
                      {metrics ? `${Math.floor(metrics.uptime_seconds / 60)} min` : '—'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-1.5">
                    <dt className="text-[#8C877E]">Latência P95 de leitura SQLite</dt>
                    <dd className="m-0 font-medium text-[#1E1D1B]">
                      {metrics?.sqlite_read_latency
                        ? `${metrics.sqlite_read_latency.overallP95Ms} ms`
                        : '—'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-1.5">
                    <dt className="text-[#8C877E]">Fila do worker Python</dt>
                    <dd className="m-0 font-medium text-[#1E1D1B]">
                      {metrics?.python_worker_queue
                        ? `${metrics.python_worker_queue.running ?? 0} em execução · ${metrics.python_worker_queue.queued ?? 0} na fila`
                        : '—'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2 py-1.5">
                    <dt className="text-[#8C877E]">Kill switch</dt>
                    <dd className="m-0 font-medium text-[#1E1D1B]">
                      {health?.components.kill_switch?.global_killed ? 'acionado' : 'inativo'}
                    </dd>
                  </div>
                </dl>
              </section>
            </>
          ) : null}
        </div>
      </main>

      {schemaModalOpen ? (
        <Modal
          title="Schema SQL do cérebro"
          description={schema ? `${schema.tables_count} tabelas · ${schema.db_path}` : undefined}
          onClose={() => setSchemaModalOpen(false)}
          size="lg"
          footer={
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                onClick={() => void copyText(fullSchemaSql, 'Schema completo')}
                disabled={!fullSchemaSql}
              >
                Copiar tudo
              </Button>
              <Button size="sm" variant="primary" onClick={() => setSchemaModalOpen(false)}>
                Fechar
              </Button>
            </div>
          }
        >
          <pre className="m-0 overflow-x-auto rounded-xl border border-[#EAE6DF] bg-white p-3 text-[11px] leading-relaxed text-[#4A4640]">
            {fullSchemaSql || 'Schema ainda não carregado.'}
          </pre>
        </Modal>
      ) : null}

      {terminalOpen ? (
        <Modal
          title="Terminal do sandbox"
          description="Executa comandos permitidos pelo backend, confinados ao workspace."
          onClose={() => setTerminalOpen(false)}
          size="md"
          footer={
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => setTerminalOpen(false)}>
                Fechar
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void runTerminal()}
                disabled={terminalRunning || !terminalCommand.trim()}
              >
                {terminalRunning ? 'Executando…' : 'Executar'}
              </Button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-2">
              <Field label="Comando" htmlFor="sandbox-command">
                <TextInput
                  id="sandbox-command"
                  value={terminalCommand}
                  onChange={(event) => setTerminalCommand(event.target.value)}
                  placeholder="node"
                />
              </Field>
              <Field label="Argumentos" htmlFor="sandbox-args">
                <TextInput
                  id="sandbox-args"
                  value={terminalArgs}
                  onChange={(event) => setTerminalArgs(event.target.value)}
                  placeholder="--version"
                />
              </Field>
            </div>
            {sandboxDiagnostics ? (
              <p className="m-0 text-[10.5px] text-[#8C877E]">
                Driver: {sandboxDiagnostics.driver_label ?? 'sandbox'} · Binários permitidos:{' '}
                {(sandboxDiagnostics.allowlisted_binaries ?? []).join(', ') || 'não informados'}
              </p>
            ) : null}
            {terminalResult ? (
              terminalResult.allowed && terminalResult.session ? (
                <div className="rounded-xl border border-[#EAE6DF] bg-white p-3 text-[11px]">
                  <p className="m-0 flex items-center gap-2">
                    <Badge
                      tone={
                        terminalResult.session.status === 'completed' ? 'success' : 'danger'
                      }
                    >
                      {terminalResult.session.status}
                    </Badge>
                    <span className="text-[#8C877E]">
                      exit {terminalResult.session.exit_code ?? '—'} ·{' '}
                      {terminalResult.session.duration_ms ?? 0} ms
                    </span>
                  </p>
                  {terminalResult.session.stdout_excerpt ? (
                    <pre className="m-0 mt-2 whitespace-pre-wrap rounded-lg bg-[#F7F5F0] p-2 text-[10.5px] text-[#2C2A27]">
                      {terminalResult.session.stdout_excerpt}
                    </pre>
                  ) : null}
                  {terminalResult.session.stderr_excerpt ? (
                    <pre className="m-0 mt-1 whitespace-pre-wrap rounded-lg bg-[#F9E7E5] p-2 text-[10.5px] text-[#B4473A]">
                      {terminalResult.session.stderr_excerpt}
                    </pre>
                  ) : null}
                </div>
              ) : (
                <Alert tone="warning">
                  {terminalResult.reason || 'Comando bloqueado pela allowlist do sandbox.'}
                </Alert>
              )
            ) : null}
          </div>
        </Modal>
      ) : null}

      {draftOpen ? (
        <Modal
          title="Nova entidade (rascunho)"
          description="O banco do cérebro é somente leitura neste estúdio: o rascunho gera o SQL para aplicar via migração."
          onClose={() => setDraftOpen(false)}
          size="md"
          footer={
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => setDraftOpen(false)}>
                Fechar
              </Button>
              <Button
                size="sm"
                onClick={() => void applyDraft()}
                disabled={applyingDraft}
              >
                {applyingDraft ? 'Aplicando…' : 'Aplicar em cópia de teste'}
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void copyText(draftSql, 'SQL da entidade')}
              >
                Copiar SQL
              </Button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <Field label="Nome da tabela" htmlFor="draft-entity-name">
              <TextInput
                id="draft-entity-name"
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                placeholder="minha_entidade"
              />
            </Field>
            <Field
              label="Colunas (uma por linha)"
              htmlFor="draft-entity-columns"
              hint="Ex.: id TEXT PRIMARY KEY"
            >
              <textarea
                id="draft-entity-columns"
                rows={5}
                value={draftColumns}
                onChange={(event) => setDraftColumns(event.target.value)}
                className="w-full resize-y rounded-xl border border-[#E5E0D6] bg-white px-3 py-2 font-mono text-[11.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
              />
            </Field>
            <pre className="m-0 overflow-x-auto rounded-xl border border-[#EAE6DF] bg-white p-3 text-[11px] leading-relaxed text-[#4A4640]">
              {draftSql}
            </pre>
          </div>
        </Modal>
      ) : null}

      {mockFormOpen ? (
        <Modal
          title="Novo endpoint simulado"
          description="Responde em /api/v1/mock/<caminho> com o status e o corpo definidos."
          onClose={() => setMockFormOpen(false)}
          size="md"
          footer={
            <div className="flex justify-end gap-2">
              <Button size="sm" onClick={() => setMockFormOpen(false)} disabled={savingMock}>
                Cancelar
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void submitMock()}
                disabled={savingMock}
              >
                {savingMock ? 'Criando…' : 'Criar endpoint'}
              </Button>
            </div>
          }
        >
          <div className="flex flex-col gap-3">
            <Field label="Nome" htmlFor="mock-name">
              <TextInput
                id="mock-name"
                value={mockName}
                onChange={(event) => setMockName(event.target.value)}
              />
            </Field>
            <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-2">
              <Field label="Método" htmlFor="mock-method">
                <SelectInput
                  id="mock-method"
                  value={mockMethod}
                  onChange={(event) => setMockMethod(event.target.value)}
                >
                  {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((method) => (
                    <option key={method} value={method}>
                      {method}
                    </option>
                  ))}
                </SelectInput>
              </Field>
              <Field label="Caminho" htmlFor="mock-path">
                <TextInput
                  id="mock-path"
                  value={mockPath}
                  onChange={(event) => setMockPath(event.target.value)}
                  placeholder="/api/teste"
                />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Status HTTP" htmlFor="mock-status">
                <TextInput
                  id="mock-status"
                  type="number"
                  min={100}
                  max={599}
                  value={mockStatus}
                  onChange={(event) => setMockStatus(event.target.value)}
                />
              </Field>
              <Field label="Latência (ms)" htmlFor="mock-latency">
                <TextInput
                  id="mock-latency"
                  type="number"
                  min={0}
                  max={5000}
                  value={mockLatency}
                  onChange={(event) => setMockLatency(event.target.value)}
                />
              </Field>
            </div>
            <Field label="Resposta (JSON)" htmlFor="mock-body">
              <textarea
                id="mock-body"
                rows={4}
                value={mockBody}
                onChange={(event) => setMockBody(event.target.value)}
                className="w-full resize-y rounded-xl border border-[#E5E0D6] bg-white px-3 py-2 font-mono text-[11.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
              />
            </Field>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
