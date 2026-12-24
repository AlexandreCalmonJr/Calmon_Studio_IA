import { useEffect, useState } from 'react';
import { Button, Card, SelectInput, Switch } from './ui';
import { getWakeWordEnabledPref, setWakeWordEnabledPref } from '../hooks/useWakeWordListener';
import {
  loadAssistantLivePrefs,
  resolveTtsVoice,
  saveAssistantLivePrefs,
  type AssistantLivePrefs,
  type AudioLanguage,
  type HudDensity,
  type ResponseStyle,
  type VoiceTransport,
} from '../lib/livePrefs';
import { fetchVoiceEngines, type VoiceEnginesResponse } from '../lib/voice';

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
  const [prefs, setPrefs] = useState<AssistantLivePrefs>(loadAssistantLivePrefs);
  const [wakeWord, setWakeWord] = useState(getWakeWordEnabledPref);
  const [voiceInfo, setVoiceInfo] = useState<VoiceEnginesResponse | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchVoiceEngines()
      .then((data) => {
        if (!cancelled) setVoiceInfo(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setVoiceError(err instanceof Error ? err.message : 'Falha ao carregar motores de voz.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    saveAssistantLivePrefs(prefs);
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
            label="Palavra de ativação"
            hint='Escuta "Ei Calmon" para abrir o Modo Live (Web Speech, Chromium).'
            checked={wakeWord}
            onChange={(next) => {
              setWakeWordEnabledPref(next);
              setWakeWord(next);
            }}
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
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12.5px] text-[#2C2A27]">Idioma do áudio</span>
            <SelectInput
              aria-label="Idioma do áudio"
              value={prefs.audioLanguage}
              onChange={(event) =>
                update('audioLanguage', event.target.value as AudioLanguage)
              }
              className="max-w-[140px]"
            >
              <option value="pt">Português</option>
              <option value="en">Inglês</option>
              <option value="es">Espanhol</option>
            </SelectInput>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12.5px] text-[#2C2A27]">Voz do assistente</span>
            <SelectInput
              aria-label="Voz do assistente"
              value={prefs.voiceId}
              onChange={(event) => update('voiceId', event.target.value)}
              className="max-w-[260px]"
            >
              <option value="">Automática pelo idioma ({resolveTtsVoice({ ...prefs, voiceId: '' })})</option>
              {(voiceInfo?.voices ?? [])
                .filter((voice) => voice.engine === 'kokoro_local')
                .map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {voice.label}
                  </option>
                ))}
            </SelectInput>
            <span className="text-[11px] text-[#8C877E]">Voz efetiva: {resolveTtsVoice(prefs)}</span>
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

      <Card
        title="Motores de voz e modelos locais"
        description="O que o servidor consegue sintetizar agora, incluindo modelos ONNX locais."
      >
        {voiceError ? (
          <p className="m-0 text-[12px] text-[#B4473A]">{voiceError}</p>
        ) : !voiceInfo ? (
          <p className="m-0 text-[12px] text-[#8C877E]" role="status">
            Carregando motores…
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(voiceInfo.localStatus).map(([key, value]) => (
                <span
                  key={key}
                  className="rounded-full border border-[#E5E0D6] bg-[#FDFBF7] px-2 py-0.5 text-[10.5px] text-[#57534E]"
                >
                  {key}: {String(value)}
                </span>
              ))}
            </div>
            <div>
              <p className="m-0 text-[12px] font-medium text-[#1E1D1B]">Modelos locais</p>
              <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
                {voiceInfo.manifest.map((item) => (
                  <li key={item.id} className="text-[11.5px] text-[#57534E]">
                    <span className="font-medium text-[#1E1D1B]">{item.labelPt}</span> ·{' '}
                    {item.filename} · ~{item.sizeHintMb} MB
                  </li>
                ))}
              </ul>
            </div>
            <p className="m-0 text-[11px] text-[#8C877E]">
              Motores: {Object.values(voiceInfo.engines).join(' · ')}
            </p>
          </div>
        )}
      </Card>

      <p className="m-0 text-[11px] text-[#8C877E]" role="status">
        Preferências salvas automaticamente neste navegador.
      </p>
    </div>
  );
}
