import { useState } from 'react';
import { ChevronDown, ChevronUp, Trash2, Users } from 'lucide-react';
import type { AgentSummary } from '../lib/agents';
import type { SkillInfo } from '../lib/skills';
import { Alert, Badge, Button, Switch } from './ui';

interface SkillCardProps {
  skill: SkillInfo;
  agents: AgentSummary[];
  busy: boolean;
  onToggle: (skill: SkillInfo) => Promise<void>;
  onAssign: (skill: SkillInfo, roles: string[]) => Promise<void>;
  onDelete: (skill: SkillInfo) => Promise<void>;
}

const agentLabel = (agents: AgentSummary[], role: string): string => {
  const agent = agents.find((item) => item.role === role);
  return agent?.proper_name || agent?.name || role;
};

/** Cartão de uma habilidade: estado, vínculos com agentes, detalhes e exclusão. */
export function SkillCard({ skill, agents, busy, onToggle, onAssign, onDelete }: SkillCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const active = skill.is_approved && !skill.is_revoked;
  const assigned = skill.assigned_agents ?? [];

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na operação.');
    }
  };

  const openAssign = () => {
    setSelectedRoles(assigned);
    setAssigning(true);
  };

  const toggleRole = (role: string) => {
    setSelectedRoles((prev) =>
      prev.includes(role) ? prev.filter((item) => item !== role) : [...prev, role]
    );
  };

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-[#E5E0D6] bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="m-0 text-[13.5px] font-semibold text-[#1E1D1B]">{skill.name}</p>
          <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
            v{skill.version ?? '1.0.0'} · {skill.license ?? 'Custom'} · {skill.origin ?? 'nativa'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="neutral">{skill.domain}</Badge>
          <Badge tone={active ? 'success' : 'warning'}>{active ? 'ativa' : 'inativa'}</Badge>
        </div>
      </div>

      <p className="m-0 text-[12px] leading-relaxed text-[#7A756C]">
        {skill.description || 'Sem descrição.'}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-[#8C877E]">
          <Users size={12} aria-hidden="true" className="shrink-0" />
          {assigned.length > 0 ? (
            assigned.map((role) => (
              <span
                key={role}
                className="rounded-full border border-[#E5E0D6] bg-[#F3F0EA] px-2 py-0.5 text-[#57534E]"
              >
                {agentLabel(agents, role)}
              </span>
            ))
          ) : (
            <span>Sem agentes vinculados</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-[#8C877E]">{active ? 'Ativa' : 'Inativa'}</span>
          <Switch
            checked={active}
            disabled={busy}
            onChange={() => void run(() => onToggle(skill))}
            label={`Habilidade ${skill.name} ativa`}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          onClick={openAssign}
          icon={<Users size={13} aria-hidden="true" />}
        >
          Agentes
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setExpanded((value) => !value)}
          icon={
            expanded ? (
              <ChevronUp size={13} aria-hidden="true" />
            ) : (
              <ChevronDown size={13} aria-hidden="true" />
            )
          }
        >
          {expanded ? 'Ocultar detalhes' : 'Detalhes'}
        </Button>
        {confirmingDelete ? (
          <>
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await onDelete(skill);
                  setConfirmingDelete(false);
                })
              }
            >
              Confirmar exclusão
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmingDelete(false)}>
              Cancelar
            </Button>
          </>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setConfirmingDelete(true)}
            icon={<Trash2 size={13} aria-hidden="true" />}
          >
            Excluir
          </Button>
        )}
      </div>

      {assigning ? (
        <div className="flex flex-col gap-2 rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-3">
          <p className="m-0 text-[12px] font-medium text-[#2C2A27]">Vincular a agentes</p>
          <div className="flex flex-wrap gap-1.5">
            {agents.map((agent) => (
              <Button
                key={agent.role}
                variant="chip"
                size="sm"
                active={selectedRoles.includes(agent.role)}
                onClick={() => toggleRole(agent.role)}
              >
                {agent.proper_name || agent.name || agent.role}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await onAssign(skill, selectedRoles);
                  setAssigning(false);
                })
              }
            >
              Salvar vínculos
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setAssigning(false)}>
              Cancelar
            </Button>
          </div>
        </div>
      ) : null}

      {expanded ? (
        <div className="flex flex-col gap-2 border-t border-[#EAE6DF] pt-3 text-[12px] text-[#4A4640]">
          <div>
            <span className="text-[#8C877E]">Ferramentas permitidas: </span>
            {skill.allowed_tools?.join(', ') || '—'}
          </div>
          <div>
            <span className="text-[#8C877E]">Permissões exigidas: </span>
            {skill.required_permissions?.join(', ') || '—'}
          </div>
          <div className="break-all">
            <span className="text-[#8C877E]">Hash: </span>
            <code className="text-[11px]">{skill.content_hash ?? '—'}</code>
          </div>
          {skill.instructions ? (
            <pre className="m-0 max-h-64 overflow-auto thin-scroll whitespace-pre-wrap rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] p-3 text-[11.5px] leading-relaxed">
              {skill.instructions}
            </pre>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <Alert tone="danger" title="Falha na habilidade">
          {error}
        </Alert>
      ) : null}
    </div>
  );
}
