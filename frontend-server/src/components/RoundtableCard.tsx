import { useEffect, useState, type FormEvent } from 'react';
import { Sparkles, Users } from 'lucide-react';
import type { AgentSummary } from '../lib/agents';
import { startRoundtable, type RoundtableSession } from '../lib/office';
import { Alert, Badge, Button, Card, Field, Spinner, Textarea } from './ui';

const PRESETS = [
  'Como combinar IA local (Ollama) e Gemini online com segurança e baixo custo?',
  'Plano de lançamento de produto em 30 dias com PDF, slides e automação',
  'Auditoria preventiva de privacidade e permissões no desktop pessoal',
];

const truncate = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

interface RoundtableCardProps {
  agents: AgentSummary[];
  active: RoundtableSession | null;
  recent: RoundtableSession[];
  onStarted: (session: RoundtableSession) => void;
}

/** Mesa Redonda: pauta, participantes e o resultado da deliberação dos agentes. */
export function RoundtableCard({ agents, active, recent, onStarted }: RoundtableCardProps) {
  const [topic, setTopic] = useState('');
  const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<RoundtableSession | null>(null);

  const candidates = agents.filter((agent) => agent.role !== 'calmon_master').slice(0, 12);

  useEffect(() => {
    setSelectedRoles((prev) =>
      prev.length > 0
        ? prev
        : agents
            .filter((agent) => agent.role !== 'calmon_master')
            .slice(0, 4)
            .map((agent) => agent.role)
    );
  }, [agents]);

  const session = viewing ?? active;

  const toggleParticipant = (role: string) => {
    setSelectedRoles((prev) => {
      if (prev.includes(role)) {
        return prev.length <= 2 ? prev : prev.filter((item) => item !== role);
      }
      return prev.length >= 6 ? prev : [...prev, role];
    });
  };

  const start = async (event?: FormEvent, preset?: string) => {
    event?.preventDefault();
    const topicToUse = (preset ?? topic).trim();
    if (!topicToUse) {
      setError('Digite uma pauta para iniciar a Mesa Redonda.');
      return;
    }
    if (preset) setTopic(preset);
    setRunning(true);
    setError(null);
    try {
      const result = await startRoundtable({
        topic: topicToUse,
        participant_roles: selectedRoles,
      });
      onStarted(result);
      setViewing(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao conduzir a Mesa Redonda.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <Card
      title="Mesa Redonda"
      description="Convoque especialistas para deliberar sobre uma pauta; o veredito fica salvo no cérebro."
      actions={
        <Badge tone="neutral">
          <Users size={11} aria-hidden="true" /> {selectedRoles.length} especialistas
        </Badge>
      }
    >
      <form onSubmit={(event) => void start(event)} className="flex flex-col gap-3">
        <Field label="Pauta da deliberação" htmlFor="roundtable-topic">
          <Textarea
            id="roundtable-topic"
            rows={2}
            value={topic}
            onChange={(event) => setTopic(event.target.value)}
            placeholder="Ex.: Definir arquitetura segura para o app com IA híbrida e slides executivos"
            className="rounded-xl border border-[#E5E0D6] bg-white px-3.5 py-2"
          />
        </Field>

        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-[#8C877E]">Sugestões rápidas</span>
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((preset) => (
              <Button
                key={preset}
                variant="chip"
                size="sm"
                disabled={running}
                onClick={() => setTopic(preset)}
                icon={<Sparkles size={11} aria-hidden="true" />}
              >
                {truncate(preset, 40)}
              </Button>
            ))}
          </div>
        </div>

        <div>
          <p className="m-0 mb-1.5 text-[12.5px] text-[#2C2A27]">Participantes (2 a 6)</p>
          <div className="flex flex-wrap gap-1.5">
            {candidates.map((agent) => (
              <Button
                key={agent.role}
                variant="chip"
                size="sm"
                active={selectedRoles.includes(agent.role)}
                disabled={running}
                onClick={() => toggleParticipant(agent.role)}
              >
                {agent.proper_name || agent.name || agent.role}
              </Button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={running}
            icon={
              running ? (
                <Spinner label="Deliberando" className="h-3 w-3" />
              ) : (
                <Users size={13} aria-hidden="true" />
              )
            }
          >
            {running ? 'Deliberando…' : 'Iniciar Mesa Redonda'}
          </Button>
          {running ? (
            <span className="text-[11px] text-[#8C877E]" role="status">
              Os especialistas estão deliberando; pode levar alguns segundos.
            </span>
          ) : null}
        </div>
      </form>

      {error ? (
        <Alert tone="danger" title="Mesa Redonda indisponível" className="mt-3">
          {error}
        </Alert>
      ) : null}

      {session ? (
        <div className="mt-3 flex max-h-[420px] flex-col gap-2.5 overflow-y-auto thin-scroll border-t border-[#EAE6DF] pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-[12.5px] text-[#1E1D1B]">{session.topic}</strong>
            <Badge tone={session.status === 'running' ? 'warning' : 'success'}>
              {session.turns.length} pareceres
            </Badge>
          </div>

          {session.turns.map((turn) => (
            <div
              key={turn.id}
              className="flex flex-col gap-1 rounded-xl border border-[#EAE6DF] bg-[#FDFBF7] px-3 py-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="text-[12px] font-semibold text-[#B5663F]">
                  {turn.agent_proper_name}
                </span>
                <span className="text-[10.5px] text-[#8C877E]">{turn.stance}</span>
              </div>
              <p className="m-0 text-[11.5px] leading-relaxed text-[#2C2A27]">{turn.key_point}</p>
              <p className="m-0 text-[11px] text-[#7A756C]">
                Recomendação: {turn.recommendation}
              </p>
            </div>
          ))}

          <div className="flex flex-col gap-1.5 rounded-xl border border-[#EAC8B4] bg-[#F7E9E1] px-3 py-2.5">
            <span className="text-[10.5px] font-semibold uppercase tracking-wide text-[#B5663F]">
              Veredito de {session.assistant_name}
            </span>
            <p className="m-0 text-[12px] leading-relaxed text-[#1E1D1B]">{session.verdict}</p>
            {session.action_items.length > 0 ? (
              <ul className="m-0 flex list-disc flex-col gap-0.5 pl-4 text-[11.5px] text-[#4A4640]">
                {session.action_items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : recent.length > 0 ? (
        <div className="mt-3 flex flex-col gap-1.5 border-t border-[#EAE6DF] pt-3">
          <span className="text-[11px] font-semibold text-[#8C877E]">Últimas deliberações</span>
          {recent.slice(0, 3).map((item) => (
            <div key={item.id} className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="min-w-0 flex-1 justify-between"
                onClick={() => setViewing(item)}
              >
                <span className="truncate">{item.topic}</span>
                <span className="shrink-0 text-[10.5px] text-[#8C877E]">
                  {item.turns.length} votos
                </span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={running}
                onClick={() => void start(undefined, item.topic)}
              >
                Reexecutar
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </Card>
  );
}
