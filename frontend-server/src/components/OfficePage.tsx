import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bot, RefreshCw } from 'lucide-react';
import { fetchAgents, type AgentSummary } from '../lib/agents';
import {
  fetchOfficeState,
  type OfficeState,
  type RoundtableSession,
} from '../lib/office';
import { RoundtableCard } from './RoundtableCard';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Modal,
  Spinner,
  type BadgeTone,
} from './ui';

type DepartmentId = 'command' | 'dev' | 'design' | 'infra' | 'data' | 'security';

const DEPARTMENTS: Array<{ id: DepartmentId; name: string; tone: BadgeTone }> = [
  { id: 'command', name: 'Comando Central', tone: 'accent' },
  { id: 'dev', name: 'Engenharia & Código', tone: 'neutral' },
  { id: 'design', name: 'Design & Artefatos', tone: 'warning' },
  { id: 'infra', name: 'Fluxos & DevOps', tone: 'neutral' },
  { id: 'data', name: 'Dados & Pesquisa', tone: 'success' },
  { id: 'security', name: 'Segurança Shield', tone: 'danger' },
];

function departmentForRole(role: string): DepartmentId {
  const normalized = role.toLowerCase();
  if (/(master|orchestrat|orquestrat|project_manager|planner|coordinator|gerente)/.test(normalized)) return 'command';
  if (/(security|sentinel|privacy|compliance|red.?team|audit|incident|soc|seguran|privacidade)/.test(normalized)) return 'security';
  if (/(design|ux|ui|product|brand|accessibility|designer|presentation|document)/.test(normalized)) return 'design';
  if (/(devops|infra|network|cloud|sre|automation|flow_architect|release|platform|rede)/.test(normalized)) return 'infra';
  if (/(data|analytics|database|\bbi\b|machine_learning|research|rag|knowledge|finance|tutor|dados|pesquisa)/.test(normalized)) return 'data';
  return 'dev';
}

function Summary({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-xl border border-[#EAE6DF] bg-white px-3 py-2">
      <p className="m-0 text-[10.5px] uppercase tracking-wide text-[#8C877E]">{label}</p>
      <p className={`m-0 text-[18px] font-semibold ${tone ?? 'text-[#1E1D1B]'}`}>{value}</p>
    </div>
  );
}

/**
 * Escritório dos agentes: estações por departamento, status ao vivo e Mesa
 * Redonda. Substitui o canvas isométrico do app antigo por uma grade
 * funcional; nada aqui inventa dados.
 */
export function OfficePage() {
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [office, setOffice] = useState<OfficeState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [department, setDepartment] = useState<'all' | DepartmentId>('all');
  const [selectedAgent, setSelectedAgent] = useState<AgentSummary | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [agentsRes, officeRes] = await Promise.allSettled([
      fetchAgents(),
      fetchOfficeState(),
    ]);
    if (agentsRes.status === 'fulfilled') {
      setAgents(agentsRes.value);
      setError(null);
    } else {
      setError(
        agentsRes.reason instanceof Error
          ? agentsRes.reason.message
          : 'Falha ao carregar o escritório.'
      );
    }
    if (officeRes.status === 'fulfilled') setOffice(officeRes.value);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const statusMap = useMemo(
    () => new Map((office?.statuses ?? []).map((status) => [status.agent_role, status])),
    [office]
  );

  const byDepartment = useMemo(() => {
    const groups = new Map<DepartmentId, AgentSummary[]>();
    for (const agent of agents) {
      const id = departmentForRole(agent.role);
      groups.set(id, [...(groups.get(id) ?? []), agent]);
    }
    return groups;
  }, [agents]);

  const activeCount = (office?.statuses ?? []).filter(
    (status) => status.mood && status.mood !== 'idle'
  ).length;

  const handleStarted = (session: RoundtableSession) => {
    setOffice((prev) =>
      prev
        ? {
            ...prev,
            active_roundtable: session,
            recent_roundtables: [
              session,
              ...prev.recent_roundtables.filter((item) => item.id !== session.id),
            ].slice(0, 6),
          }
        : prev
    );
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll">
      <div className="px-4 md:px-7 pt-5 pb-4 border-b border-[#EAE6DF]">
        <div className="max-w-[1260px] mx-auto flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Escritório
            </h1>
            <div className="text-[12px] text-[#7A756C] mt-1 flex items-center gap-1.5 flex-wrap">
              <span>Inteligência</span>
              <span>/</span>
              <span className="font-medium text-[#1E1D1B]">Escritório</span>
              <span className="mx-1 text-[#CFC9BD]">|</span>
              <span>{agents.length} especialistas · {activeCount} em atividade</span>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            disabled={loading}
            onClick={() => void load()}
            aria-label="Atualizar escritório"
            icon={
              loading ? (
                <Spinner label="Atualizando" className="h-3 w-3" />
              ) : (
                <RefreshCw size={13} aria-hidden="true" />
              )
            }
          >
            Atualizar
          </Button>
        </div>
      </div>

      <div className="px-4 md:px-7 py-5 max-w-[1260px] mx-auto flex flex-col gap-4">
        {error ? (
          <Alert tone="danger" title="Escritório indisponível">
            {error}
          </Alert>
        ) : null}

        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          <Summary label="Especialistas" value={String(agents.length)} />
          <Summary label="Em atividade agora" value={String(activeCount)} tone="text-[#3A7D52]" />
          <Summary label="Departamentos ativos" value={String(byDepartment.size)} />
          <Summary
            label="Mesas redondas recentes"
            value={String(office?.recent_roundtables.length ?? 0)}
          />
        </div>

        <RoundtableCard
          agents={agents}
          active={office?.active_roundtable ?? null}
          recent={office?.recent_roundtables ?? []}
          onStarted={handleStarted}
        />

        <Card
          title="Estações por departamento"
          description="Cada especialista instalado no estúdio, agrupado por área."
          actions={<Badge tone="neutral">{agents.length} agentes</Badge>}
        >
          {loading && agents.length === 0 ? (
            <div className="flex items-center gap-2 text-[12px] text-[#8C877E]" role="status">
              <Spinner label="Carregando escritório" />
              Carregando especialistas…
            </div>
          ) : agents.length === 0 ? (
            <EmptyState
              icon={<Bot size={24} aria-hidden="true" />}
              title="Nenhum especialista instalado"
              description="Instale agentes em Agentes ou na Loja Unificada para vê-los aqui."
            />
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="chip"
                  size="sm"
                  active={department === 'all'}
                  onClick={() => setDepartment('all')}
                >
                  Todos ({agents.length})
                </Button>
                {DEPARTMENTS.filter((dept) => byDepartment.has(dept.id)).map((dept) => (
                  <Button
                    key={dept.id}
                    variant="chip"
                    size="sm"
                    active={department === dept.id}
                    onClick={() => setDepartment(dept.id)}
                  >
                    {dept.name} ({byDepartment.get(dept.id)?.length ?? 0})
                  </Button>
                ))}
              </div>

              {DEPARTMENTS.filter(
                (dept) => department === 'all' || department === dept.id
              ).map((dept) => {
                const list = byDepartment.get(dept.id) ?? [];
                if (list.length === 0) return null;
                return (
                  <section key={dept.id} className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2 border-b border-[#EAE6DF] pb-1.5">
                      <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#1E1D1B]">
                        <Badge tone={dept.tone}>{dept.name}</Badge>
                      </span>
                      <span className="text-[11px] text-[#8C877E]">{list.length} agentes</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
                      {list.map((agent) => {
                        const live = statusMap.get(agent.role);
                        const activeNow = Boolean(live && live.mood !== 'idle');
                        return (
                          <button
                            key={agent.role}
                            type="button"
                            onClick={() => setSelectedAgent(agent)}
                            className="relative flex cursor-pointer flex-col items-center gap-1 rounded-xl border border-[#E5E0D6] bg-white px-2 py-3 text-center transition-colors hover:border-[#CFC9BD] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D98A6C]/60"
                          >
                            <span
                              className={`absolute right-2 top-2 h-1.5 w-1.5 rounded-full ${
                                activeNow ? 'bg-[#3A9B5C]' : 'bg-[#B8B2A6]'
                              }`}
                              title={live?.activity || 'Disponível'}
                            />
                            <Bot size={18} aria-hidden="true" className="text-[#6E6A63]" />
                            <span className="w-full truncate text-[12px] font-semibold text-[#1E1D1B]">
                              {agent.proper_name || agent.name || agent.role}
                            </span>
                            <span className="w-full truncate text-[10.5px] text-[#8C877E]">
                              {live?.activity || agent.name || agent.role}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      {selectedAgent ? (
        <Modal
          title={`${selectedAgent.proper_name || selectedAgent.name || selectedAgent.role}`}
          description={`${selectedAgent.name ?? selectedAgent.role} · ${
            DEPARTMENTS.find((dept) => dept.id === departmentForRole(selectedAgent.role))?.name ??
            'Sem departamento'
          }`}
          onClose={() => setSelectedAgent(null)}
          size="sm"
          footer={
            <div className="flex justify-end">
              <Button variant="secondary" size="sm" onClick={() => setSelectedAgent(null)}>
                Fechar
              </Button>
            </div>
          }
        >
          <div className="flex flex-col gap-3 text-[12px]">
            <div>
              <p className="m-0 text-[10.5px] uppercase tracking-wide text-[#8C877E]">
                Missão operacional
              </p>
              <p className="m-0 mt-0.5 leading-relaxed text-[#4A4640]">
                {selectedAgent.mission || 'Missão não informada pelo backend.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={selectedAgent.is_read_only === false ? 'warning' : 'success'}>
                {selectedAgent.is_read_only === false ? 'Leitura e escrita' : 'Somente leitura'}
              </Badge>
              <Badge tone="neutral">
                {selectedAgent.allowed_tools?.length ?? 0} ferramentas
              </Badge>
              <Badge tone="neutral">
                modelo {selectedAgent.preferred_model || 'auto'}
              </Badge>
              {statusMap.get(selectedAgent.role) ? (
                <Badge tone="accent">
                  {statusMap.get(selectedAgent.role)?.activity || 'em atividade'}
                </Badge>
              ) : null}
            </div>
          </div>
        </Modal>
      ) : null}
    </main>
  );
}
