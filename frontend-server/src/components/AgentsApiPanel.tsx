import { useEffect, useState } from 'react';
import { fetchMe, type Principal } from '../lib/api';
import { fetchAgents, type AgentSummary } from '../lib/agents';
import { Badge, Button, Card, Field, SelectInput, Switch } from './ui';

type Autonomy = 'Manual' | 'Perguntar antes' | 'Autônomo';

interface ApiPrefs {
  defaultAgent: string;
  autonomy: Autonomy;
  requireApprovalForDestructive: boolean;
  showTechnicalIds: boolean;
  logNetwork: boolean;
}

const STORAGE_KEY = 'calmon_new_ui_agents_api';

const DEFAULTS: ApiPrefs = {
  defaultAgent: '',
  autonomy: 'Perguntar antes',
  requireApprovalForDestructive: true,
  showTechnicalIds: false,
  logNetwork: false,
};

function loadPrefs(): ApiPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<ApiPrefs>) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

function SwitchRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="m-0 text-[12.5px] text-[#2C2A27]">{label}</p>
        <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">{hint}</p>
      </div>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

/**
 * Aba Agentes & API: especialistas reais do backend, autonomia padrão e
 * informações de acesso da sessão atual.
 */
export function AgentsApiPanel() {
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [principal, setPrincipal] = useState<Principal | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<ApiPrefs>(loadPrefs);

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([fetchAgents(), fetchMe()]).then(([agentsRes, meRes]) => {
      if (cancelled) return;
      if (agentsRes.status === 'fulfilled') setAgents(agentsRes.value);
      else setLoadError('Não foi possível carregar os agentes.');
      if (meRes.status === 'fulfilled') setPrincipal(meRes.value);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // storage indisponível
    }
  }, [prefs]);

  const update = <K extends keyof ApiPrefs>(key: K, value: ApiPrefs[K]) =>
    setPrefs((prev) => ({ ...prev, [key]: value }));

  return (
    <div className="flex flex-col gap-5">
      <Card
        title="Especialistas instalados"
        description="Agentes disponíveis no backend. A gestão completa fica na página Agentes."
        actions={<Badge tone="neutral">{agents.length} agente(s)</Badge>}
      >
        {loadError ? <p className="m-0 text-[12px] text-[#B4473A]">{loadError}</p> : null}
        <div className="mb-3.5 flex flex-wrap gap-1.5">
          {agents.slice(0, 12).map((agent) => (
            <Badge key={agent.role} tone={agent.status === 'active' ? 'success' : 'neutral'}>
              {agent.proper_name || agent.name || agent.role}
            </Badge>
          ))}
          {agents.length === 0 && !loadError ? (
            <span className="text-[12px] text-[#7A756C]">
              {loading ? 'Carregando agentes…' : 'Nenhum agente instalado.'}
            </span>
          ) : null}
        </div>
        <Field label="Agente padrão" htmlFor="agents-default">
          <SelectInput
            id="agents-default"
            value={prefs.defaultAgent}
            onChange={(event) => update('defaultAgent', event.target.value)}
          >
            <option value="">Automático (Maestro)</option>
            {agents.map((agent) => (
              <option key={agent.role} value={agent.role}>
                {agent.proper_name || agent.name || agent.role}
              </option>
            ))}
          </SelectInput>
        </Field>
      </Card>

      <Card title="Autonomia & Aprovações" description="Comportamento padrão das execuções.">
        <div className="flex flex-col gap-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12.5px] text-[#2C2A27]">Nível de autonomia</span>
            {(['Manual', 'Perguntar antes', 'Autônomo'] as Autonomy[]).map((level) => (
              <Button
                key={level}
                variant="chip"
                size="sm"
                active={prefs.autonomy === level}
                onClick={() => update('autonomy', level)}
              >
                {level}
              </Button>
            ))}
          </div>
          <SwitchRow
            label="Exigir aprovação para ações destrutivas"
            hint="Escritas fora do sandbox e ferramentas MCP de risco alto."
            checked={prefs.requireApprovalForDestructive}
            onChange={(next) => update('requireApprovalForDestructive', next)}
          />
        </div>
      </Card>

      <Card
        title="Acesso à API"
        description="Como clientes externos autenticam neste backend."
        actions={
          principal ? <Badge tone="success">{principal.role}</Badge> : null
        }
      >
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-[12px] text-[#4A4640]">
          <li>
            • Sessão do navegador: cookie <code>calmon_session</code> (HttpOnly) +{' '}
            <code>x-csrf-token</code> nas escritas.
          </li>
          <li>
            • Clientes externos: header <code>X-calmon-Session</code> (ou Authorization) com o token
            da sessão.
          </li>
          <li>
            • Permissões da conta: {(principal?.permissions ?? []).join(', ') || '—'}
          </li>
        </ul>
      </Card>

      <Card title="Desenvolvedor" description="Apenas para depuração neste navegador.">
        <div className="flex flex-col gap-3.5">
          <SwitchRow
            label="Mostrar IDs técnicos"
            hint="Exibe role, session_id e ids de run na interface."
            checked={prefs.showTechnicalIds}
            onChange={(next) => update('showTechnicalIds', next)}
          />
          <SwitchRow
            label="Log de rede no console"
            hint="Registra cada chamada /api/v1 no console do navegador."
            checked={prefs.logNetwork}
            onChange={(next) => update('logNetwork', next)}
          />
        </div>
      </Card>

      <p className="m-0 text-[11px] text-[#8C877E]" role="status">
        Preferências salvas automaticamente neste navegador.
      </p>
    </div>
  );
}
