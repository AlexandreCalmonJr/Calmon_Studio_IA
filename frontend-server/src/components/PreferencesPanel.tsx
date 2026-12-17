import { useEffect, useState } from 'react';
import { Card, Switch } from './ui';

interface Preferences {
  alertApprovals: boolean;
  alertFailures: boolean;
  alertLongTasks: boolean;
  autoScroll: boolean;
  saveDrafts: boolean;
  showReasoning: boolean;
}

const STORAGE_KEY = 'calmon_new_ui_preferences';

const DEFAULTS: Preferences = {
  alertApprovals: true,
  alertFailures: true,
  alertLongTasks: true,
  autoScroll: true,
  saveDrafts: true,
  showReasoning: false,
};

function loadPreferences(): Preferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Preferences>) } : DEFAULTS;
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
 * Aba Preferências: voz/resposta, alertas e comportamento do chat.
 * Persistência local, como a aba Geral.
 */
export function PreferencesPanel() {
  const [prefs, setPrefs] = useState<Preferences>(loadPreferences);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // storage indisponível: mantém em memória
    }
  }, [prefs]);

  const update = <K extends keyof Preferences>(key: K, value: Preferences[K]) =>
    setPrefs((prev) => ({ ...prev, [key]: value }));

  return (
    <div className="flex flex-col gap-5">

      <Card title="Alertas" description="O que aparece dentro do estúdio.">
        <div className="flex flex-col gap-3.5">
          <SwitchRow
            label="Aprovações pendentes"
            hint="Avisa quando uma ação sensível espera decisão humana."
            checked={prefs.alertApprovals}
            onChange={(next) => update('alertApprovals', next)}
          />
          <SwitchRow
            label="Falhas de execução"
            hint="Erros de agentes, provedores ou ferramentas."
            checked={prefs.alertFailures}
            onChange={(next) => update('alertFailures', next)}
          />
          <SwitchRow
            label="Tarefas longas"
            hint="Conclusão de exportações, dockerização e auditorias."
            checked={prefs.alertLongTasks}
            onChange={(next) => update('alertLongTasks', next)}
          />
        </div>
      </Card>

      <Card title="Chat" description="Comportamento da conversa.">
        <div className="flex flex-col gap-3.5">
          <SwitchRow
            label="Rolagem automática"
            hint="Acompanha as novas mensagens durante o streaming."
            checked={prefs.autoScroll}
            onChange={(next) => update('autoScroll', next)}
          />
          <SwitchRow
            label="Salvar rascunhos"
            hint="Mantém o texto digitado ao trocar de aba."
            checked={prefs.saveDrafts}
            onChange={(next) => update('saveDrafts', next)}
          />
          <SwitchRow
            label="Mostrar raciocínio"
            hint="Exibe o bloco de raciocínio do modelo quando disponível."
            checked={prefs.showReasoning}
            onChange={(next) => update('showReasoning', next)}
          />
        </div>
      </Card>

      <p className="m-0 text-[11px] text-[#8C877E]" role="status">
        Preferências salvas automaticamente neste navegador.
      </p>
    </div>
  );
}
