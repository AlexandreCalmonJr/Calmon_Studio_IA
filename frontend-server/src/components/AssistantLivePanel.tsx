import { useEffect, useState } from 'react';
import { Button, Card, SelectInput, Switch } from './ui';

type ResponseStyle = 'Conciso' | 'Equilibrado' | 'Detalhado';
type HudDensity = 'Foco' | 'Completo';
type VoiceTransport = 'Auto' | 'Live' | 'Navegador';

interface AssistantLivePrefs {
  continuousListening: boolean;
  speakReplies: boolean;
  responseStyle: ResponseStyle;
  vadPauseMs: string;
  bargeIn: boolean;
  hudDensity: HudDensity;
  showTelemetry: boolean;
  voiceTransport: VoiceTransport;
  greeting: string;
}

const STORAGE_KEY = 'calmon_new_ui_assistant_live';

const DEFAULTS: AssistantLivePrefs = {
  continuousListening: false,
  speakReplies: true,
  responseStyle: 'Equilibrado',
  vadPauseMs: '1200',
  bargeIn: true,
  hudDensity: 'Foco',
  showTelemetry: false,
  voiceTransport: 'Auto',
  greeting: '',
};

function loadPrefs(): AssistantLivePrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<AssistantLivePrefs>) } : DEFAULTS;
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
 * Aba Assistente & Live: um assunto só para HUD, voz e modo Live.
 * Preferências locais; os campos que o backend guarda seguem em Perfil & Conta.
 */
export function AssistantLivePanel() {
  const [prefs, setPrefs] = useState<AssistantLivePrefs>(loadPrefs);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // storage indisponível
    }
  }, [prefs]);

  const update = <K extends keyof AssistantLivePrefs>(key: K, value: AssistantLivePrefs[K]) =>
    setPrefs((prev) => ({ ...prev, [key]: value }));

  return (
    <div className="flex flex-col gap-5">
      <Card title="Voz & Captura" description="Como o assistente ouve e responde.">
        <div className="flex flex-col gap-3.5">
          <SwitchRow
            label="Escuta contínua"
            hint="Mantém o microfone ativo para comandos por voz."
            checked={prefs.continuousListening}
            onChange={(next) => update('continuousListening', next)}
          />
          <SwitchRow
            label="Ler respostas em voz alta"
            hint="Voz sintetizada acompanha a resposta do assistente."
            checked={prefs.speakReplies}
            onChange={(next) => update('speakReplies', next)}
          />
          <SwitchRow
            label="Barge-in"
            hint="Interrompe a fala do assistente quando você começa a falar."
            checked={prefs.bargeIn}
            onChange={(next) => update('bargeIn', next)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12.5px] text-[#2C2A27]">Estilo de resposta</span>
            {(['Conciso', 'Equilibrado', 'Detalhado'] as ResponseStyle[]).map((style) => (
              <Button
                key={style}
                variant="chip"
                size="sm"
                active={prefs.responseStyle === style}
                onClick={() => update('responseStyle', style)}
              >
                {style}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12.5px] text-[#2C2A27]">Pausa para fim de fala (VAD)</span>
            <SelectInput
              aria-label="Pausa para fim de fala"
              value={prefs.vadPauseMs}
              onChange={(event) => update('vadPauseMs', event.target.value)}
              className="max-w-[140px]"
            >
              <option value="800">0,8 s</option>
              <option value="1200">1,2 s</option>
              <option value="2000">2,0 s</option>
            </SelectInput>
          </div>
        </div>
      </Card>

      <Card title="HUD" description="Aparência da superfície do assistente.">
        <div className="flex flex-col gap-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12.5px] text-[#2C2A27]">Densidade</span>
            {(['Foco', 'Completo'] as HudDensity[]).map((density) => (
              <Button
                key={density}
                variant="chip"
                size="sm"
                active={prefs.hudDensity === density}
                onClick={() => update('hudDensity', density)}
              >
                {density}
              </Button>
            ))}
          </div>
          <SwitchRow
            label="Mostrar telemetria"
            hint="Componentes, latência e recursos no HUD."
            checked={prefs.showTelemetry}
            onChange={(next) => update('showTelemetry', next)}
          />
        </div>
      </Card>

      <Card title="Modo Live" description="Transporte de voz e saudação do assistente.">
        <div className="flex flex-col gap-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12.5px] text-[#2C2A27]">Transporte de voz</span>
            {(['Auto', 'Live', 'Navegador'] as VoiceTransport[]).map((transport) => (
              <Button
                key={transport}
                variant="chip"
                size="sm"
                active={prefs.voiceTransport === transport}
                onClick={() => update('voiceTransport', transport)}
              >
                {transport}
              </Button>
            ))}
          </div>
          <label htmlFor="assistant-greeting" className="text-[12.5px] text-[#2C2A27]">
            Saudação do assistente
          </label>
          <input
            id="assistant-greeting"
            type="text"
            maxLength={120}
            placeholder="Ex.: Olá! Como posso ajudar hoje?"
            value={prefs.greeting}
            onChange={(event) => update('greeting', event.target.value)}
            className="h-9 w-full rounded-xl border border-[#E5E0D6] bg-white px-3.5 text-[12.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
          />
        </div>
      </Card>

      <p className="m-0 text-[11px] text-[#8C877E]" role="status">
        Preferências salvas automaticamente neste navegador.
      </p>
    </div>
  );
}
