import { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpen, Plus, RefreshCw } from 'lucide-react';
import { fetchAgents, type AgentSummary } from '../lib/agents';
import {
  assignSkillAgents,
  deleteSkill,
  fetchPonytail,
  fetchSkills,
  normalizePonytailLevel,
  savePonytailLevel,
  toggleSkill,
  type PonytailLevel,
  type PonytailState,
  type SkillInfo,
} from '../lib/skills';
import { SkillCard } from './SkillCard';
import { SkillEditorModal } from './SkillEditorModal';
import { Alert, Badge, Button, Card, EmptyState, SelectInput, Spinner } from './ui';

const PONYTAIL_LEVELS: Array<{ value: PonytailLevel; label: string }> = [
  { value: 'off', label: 'Desativado (criação livre)' },
  { value: 'lite', label: 'Leve (evita pacotes)' },
  { value: 'senior', label: 'Sênior (YAGNI & DRY)' },
  { value: 'ultra', label: 'Ultra (minimalismo radical)' },
];

/**
 * Catálogo de habilidades dos agentes: estado, vínculos, criação/importação e
 * a política global Ponytail. Os dados vêm todos do backend /skills.
 */
export function SkillsPage() {
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [ponytail, setPonytail] = useState<PonytailState | null>(null);
  const [ponytailDraft, setPonytailDraft] = useState<PonytailLevel>('senior');
  const [savingPonytail, setSavingPonytail] = useState(false);
  const [ponytailNote, setPonytailNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [domainFilter, setDomainFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [agentFilter, setAgentFilter] = useState('all');
  const [editorOpen, setEditorOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [skillsRes, agentsRes, ponytailRes] = await Promise.allSettled([
      fetchSkills(),
      fetchAgents(),
      fetchPonytail(),
    ]);
    if (skillsRes.status === 'fulfilled') {
      setSkills(skillsRes.value);
      setError(null);
    } else {
      setError(
        skillsRes.reason instanceof Error
          ? skillsRes.reason.message
          : 'Falha ao carregar o catálogo de habilidades.'
      );
    }
    if (agentsRes.status === 'fulfilled') setAgents(agentsRes.value);
    if (ponytailRes.status === 'fulfilled') {
      setPonytail(ponytailRes.value);
      setPonytailDraft(normalizePonytailLevel(ponytailRes.value.level));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const reloadSkills = useCallback(async () => {
    setSkills(await fetchSkills());
  }, []);

  const handleToggle = async (skill: SkillInfo) => {
    setBusyId(skill.id);
    try {
      await toggleSkill(skill.id);
      await reloadSkills();
    } finally {
      setBusyId(null);
    }
  };

  const handleAssign = async (skill: SkillInfo, roles: string[]) => {
    setBusyId(skill.id);
    try {
      await assignSkillAgents(skill.id, roles);
      await reloadSkills();
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (skill: SkillInfo) => {
    setBusyId(skill.id);
    try {
      await deleteSkill(skill.id);
      await reloadSkills();
    } finally {
      setBusyId(null);
    }
  };

  const handleSavePonytail = async () => {
    setSavingPonytail(true);
    setPonytailNote(null);
    try {
      const next = await savePonytailLevel(ponytailDraft);
      setPonytail(next);
      setPonytailDraft(normalizePonytailLevel(next.level));
      setPonytailNote('Política Ponytail atualizada.');
    } catch (err) {
      setPonytailNote(err instanceof Error ? err.message : 'Falha ao salvar a política.');
    } finally {
      setSavingPonytail(false);
    }
  };

  const domains = useMemo(
    () => Array.from(new Set(skills.map((skill) => skill.domain))).sort(),
    [skills]
  );

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return skills.filter((skill) => {
      const matchSearch =
        !query ||
        skill.name.toLowerCase().includes(query) ||
        skill.description.toLowerCase().includes(query) ||
        skill.id.toLowerCase().includes(query);
      const matchDomain = domainFilter === 'all' || skill.domain === domainFilter;
      const active = skill.is_approved && !skill.is_revoked;
      const matchStatus =
        statusFilter === 'all' ||
        (statusFilter === 'active' && active) ||
        (statusFilter === 'inactive' && !active);
      const matchAgent =
        agentFilter === 'all' || (skill.assigned_agents ?? []).includes(agentFilter);
      return matchSearch && matchDomain && matchStatus && matchAgent;
    });
  }, [skills, search, domainFilter, statusFilter, agentFilter]);

  const activeCount = skills.filter((skill) => skill.is_approved && !skill.is_revoked).length;

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll">
      <div className="px-4 md:px-7 pt-5 pb-4 border-b border-[#EAE6DF]">
        <div className="max-w-[1260px] mx-auto flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Skills
            </h1>
            <div className="text-[12px] text-[#7A756C] mt-1 flex items-center gap-1.5 flex-wrap">
              <span>Inteligência</span>
              <span>/</span>
              <span className="font-medium text-[#1E1D1B]">Skills</span>
              <span className="mx-1 text-[#CFC9BD]">|</span>
              <span>
                {activeCount}/{skills.length} ativas · {agents.length} agentes
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              onClick={() => setEditorOpen(true)}
              icon={<Plus size={13} aria-hidden="true" />}
            >
              Nova habilidade
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={loading}
              onClick={() => void load()}
              aria-label="Atualizar catálogo de habilidades"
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
      </div>

      <div className="px-4 md:px-7 py-5 max-w-[1260px] mx-auto flex flex-col gap-4">
        <Card
          title="Modo Ponytail"
          description="Política global de minimalismo técnico: reaproveitar código, usar a standard library e evitar dependências redundantes."
          actions={
            <Badge tone={ponytail?.level && ponytail.level !== 'off' ? 'accent' : 'neutral'}>
              {ponytail?.level && ponytail.level !== 'off' ? 'YAGNI ativo' : 'Desativado'}
            </Badge>
          }
        >
          <div className="flex flex-wrap items-end gap-2">
            <label htmlFor="ponytail-level" className="flex flex-col gap-1 text-[12.5px] text-[#2C2A27]">
              Nível
              <SelectInput
                id="ponytail-level"
                value={ponytailDraft}
                disabled={savingPonytail || loading}
                onChange={(event) => setPonytailDraft(normalizePonytailLevel(event.target.value))}
                className="w-[260px] max-w-full"
              >
                {PONYTAIL_LEVELS.map((level) => (
                  <option key={level.value} value={level.value}>
                    {level.label}
                  </option>
                ))}
              </SelectInput>
            </label>
            <Button
              variant="secondary"
              size="sm"
              disabled={savingPonytail || loading || ponytailDraft === ponytail?.level}
              onClick={() => void handleSavePonytail()}
            >
              {savingPonytail ? 'Salvando…' : 'Salvar política'}
            </Button>
            {ponytailNote ? (
              <span className="text-[11px] text-[#8C877E]" role="status">
                {ponytailNote}
              </span>
            ) : null}
          </div>
        </Card>

        {editorOpen ? (
          <SkillEditorModal
            agents={agents}
            onCreated={reloadSkills}
            onClose={() => setEditorOpen(false)}
          />
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar por nome, ID ou descrição…"
            aria-label="Buscar habilidades"
            className="h-9 min-w-[220px] flex-1 rounded-xl bg-white border border-[#E5E0D6] px-3.5 text-[12.5px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
          />
          <div className="w-[170px] max-w-full">
            <SelectInput
              value={domainFilter}
              onChange={(event) => setDomainFilter(event.target.value)}
              aria-label="Filtrar por domínio"
            >
              <option value="all">Todos os domínios</option>
              {domains.map((domain) => (
                <option key={domain} value={domain}>
                  {domain}
                </option>
              ))}
            </SelectInput>
          </div>
          <div className="w-[160px] max-w-full">
            <SelectInput
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(event.target.value as 'all' | 'active' | 'inactive')
              }
              aria-label="Filtrar por status"
            >
              <option value="all">Todos os status</option>
              <option value="active">Apenas ativas</option>
              <option value="inactive">Apenas inativas</option>
            </SelectInput>
          </div>
          <div className="w-[190px] max-w-full">
            <SelectInput
              value={agentFilter}
              onChange={(event) => setAgentFilter(event.target.value)}
              aria-label="Filtrar por agente"
            >
              <option value="all">Todos os agentes</option>
              {agents.map((agent) => (
                <option key={agent.role} value={agent.role}>
                  {agent.proper_name || agent.name || agent.role}
                </option>
              ))}
            </SelectInput>
          </div>
        </div>

        {error ? (
          <Alert tone="danger" title="Catálogo indisponível">
            {error}
          </Alert>
        ) : loading ? (
          <div className="flex items-center gap-2 py-6 text-[12px] text-[#8C877E]" role="status">
            <Spinner label="Carregando habilidades" />
            Carregando catálogo de habilidades…
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<BookOpen size={26} aria-hidden="true" />}
            title="Nenhuma habilidade com esses filtros"
            description="Limpe a busca ou mude a categoria para ver outras habilidades."
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {filtered.map((skill) => (
              <SkillCard
                key={skill.id}
                skill={skill}
                agents={agents}
                busy={busyId === skill.id}
                onToggle={handleToggle}
                onAssign={handleAssign}
                onDelete={handleDelete}
              />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
