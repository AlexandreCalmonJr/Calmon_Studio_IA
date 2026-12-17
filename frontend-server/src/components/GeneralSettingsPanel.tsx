import { useEffect, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Field,
  SelectInput,
  Switch,
  TextInput,
} from './ui';

type Density = 'Compacto' | 'Padrão' | 'Espaçoso';
type ExecMode = 'Automático (Agente)' | 'Interativo' | 'Assistido';

interface GeneralPrefs {
  language: string;
  density: Density;
  fontSize: string;
  storeHistory: boolean;
  execMode: ExecMode;
  assistantName: string;
}

const STORAGE_KEY = 'calmon_new_ui_general';

const DEFAULTS: GeneralPrefs = {
  language: 'Português (Brasil)',
  density: 'Padrão',
  fontSize: 'Padrão (14px)',
  storeHistory: true,
  execMode: 'Automático (Agente)',
  assistantName: 'Calmon IA',
};

function loadPrefs(): GeneralPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<GeneralPrefs>) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

/**
 * Aba Geral real: conta/sessão do backend, aparência/idioma, comportamento
 * padrão e identidade do assistente. Preferências persistem no navegador.
 */
export function GeneralSettingsPanel() {
  const [prefs, setPrefs] = useState<GeneralPrefs>(loadPrefs);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
      setSavedAt(new Date().toISOString());
    } catch {
      // storage indisponível: mantém só em memória
    }
  }, [prefs]);

  const update = <K extends keyof GeneralPrefs>(key: K, value: GeneralPrefs[K]) =>
    setPrefs((prev) => ({ ...prev, [key]: value }));

  return (
    <div className="flex flex-col gap-5">
      <Card title="Aparência & Idioma" description="Aplicado a este navegador.">
        <div className="flex flex-col gap-3.5">
          <div className="grid grid-cols-1 items-center gap-2 md:grid-cols-12">
            <label htmlFor="general-language" className="text-[12.5px] text-[#2C2A27] md:col-span-4">
              Idioma
            </label>
            <div className="md:col-span-8">
              <SelectInput
                id="general-language"
                value={prefs.language}
                onChange={(event) => update('language', event.target.value)}
              >
                <option>Português (Brasil)</option>
                <option>English (US)</option>
                <option>Español</option>
              </SelectInput>
            </div>
          </div>

          <div className="grid grid-cols-1 items-center gap-2 md:grid-cols-12">
            <span className="text-[12.5px] text-[#2C2A27] md:col-span-4">Densidade</span>
            <div className="flex flex-wrap gap-1.5 md:col-span-8">
              {(['Compacto', 'Padrão', 'Espaçoso'] as Density[]).map((item) => (
                <Button
                  key={item}
                  variant="chip"
                  size="sm"
                  active={prefs.density === item}
                  onClick={() => update('density', item)}
                >
                  {item}
                </Button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 items-center gap-2 md:grid-cols-12">
            <label htmlFor="general-font" className="text-[12.5px] text-[#2C2A27] md:col-span-4">
              Tamanho do texto
            </label>
            <div className="md:col-span-8">
              <SelectInput
                id="general-font"
                value={prefs.fontSize}
                onChange={(event) => update('fontSize', event.target.value)}
              >
                <option>Padrão (14px)</option>
                <option>Compacto (13px)</option>
                <option>Confortável (15px)</option>
              </SelectInput>
            </div>
          </div>

          <div className="grid grid-cols-1 items-center gap-2 md:grid-cols-12">
            <span className="text-[12.5px] text-[#2C2A27] md:col-span-4">Tema</span>
            <div className="flex items-center gap-2 md:col-span-8">
              <Badge tone="neutral">Claro (Alabastro)</Badge>
              <span className="text-[11px] text-[#8C877E]">tema escuro em breve</span>
            </div>
          </div>
        </div>
      </Card>

      <Card title="Comportamento padrão" description="Como o estúdio responde e guarda contexto.">
        <div className="flex flex-col gap-3.5">
          <div className="grid grid-cols-1 items-center gap-2 md:grid-cols-12">
            <span className="text-[12.5px] text-[#2C2A27] md:col-span-4">Modo de execução</span>
            <div className="flex flex-wrap gap-1.5 md:col-span-8">
              {(['Automático (Agente)', 'Interativo', 'Assistido'] as ExecMode[]).map((item) => (
                <Button
                  key={item}
                  variant="chip"
                  size="sm"
                  active={prefs.execMode === item}
                  onClick={() => update('execMode', item)}
                >
                  {item}
                </Button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 items-center gap-2 md:grid-cols-12">
            <span className="text-[12.5px] text-[#2C2A27] md:col-span-4">Histórico</span>
            <div className="flex items-center gap-2.5 md:col-span-8">
              <Switch
                checked={prefs.storeHistory}
                onChange={(next) => update('storeHistory', next)}
                label="Armazenar histórico e artefatos de projetos"
              />
              <span className="text-[12px] text-[#4A4640]">
                {prefs.storeHistory ? 'Ativado' : 'Desativado'}
              </span>
            </div>
          </div>
        </div>
      </Card>

      <Card title="Identidade do Assistente" description="Como o assistente se apresenta.">
        <Field label="Nome do assistente" htmlFor="general-assistant-name">
          <TextInput
            id="general-assistant-name"
            value={prefs.assistantName}
            maxLength={40}
            onChange={(event) => update('assistantName', event.target.value)}
          />
        </Field>
      </Card>

      <p className="m-0 text-[11px] text-[#8C877E]" role="status">
        {savedAt ? 'Preferências salvas automaticamente neste navegador.' : ''}
      </p>
    </div>
  );
}
