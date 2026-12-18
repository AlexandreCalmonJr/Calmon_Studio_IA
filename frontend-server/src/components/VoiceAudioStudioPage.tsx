import { useState } from 'react';
import {
  Headphones,
  Mic,
  Play,
  Plus,
  Settings,
  Speaker,
  Volume2,
} from 'lucide-react';

const WAVEFORM = [30, 55, 42, 68, 38, 74, 52, 63, 44, 70, 36, 58, 48, 66, 40, 72, 50, 61, 34, 56];

interface VoiceProfile {
  id: string;
  name: string;
  traits: string;
  model: string;
}

const VOICES: VoiceProfile[] = [
  { id: 'v1', name: 'André', traits: 'Masculino, Natural, Amigável', model: 'Local-TTS v2.1' },
  { id: 'v2', name: 'Clara', traits: 'Feminino, Expressivo, Fluente', model: 'Local-TTS v2.1' },
  { id: 'v3', name: 'Beatriz', traits: 'Feminino, Institucional, Claro', model: 'Local-TTS v2.1' },
  { id: 'v4', name: 'Gabriel', traits: 'Masculino, Grave, Técnico', model: 'Local-TTS v2.1' },
];

const TRANSCRIPTS = [
  { id: 't1', when: 'Hoje, 10:24', title: 'Conversa Live • Mãos Livres', duration: '03:24', summary: 'Análise de arquitetura local e hardware.' },
  { id: 't2', when: 'Hoje, 08:45', title: 'Briefing Diário', duration: '01:50', summary: 'Definição de tarefas da sprint de marketing.' },
  { id: 't3', when: 'Ontem, 16:12', title: 'Reunião de Alinhamento', duration: '12:40', summary: 'Revisão de código com o agente Dante.' },
  { id: 't4', when: 'Ontem, 11:15', title: 'Comando de Voz Rápido', duration: '00:32', summary: 'Solicitação de resumo do relatório de segurança.' },
  { id: 't5', when: '16 Dez, 14:02', title: 'Treinamento Conversacional', duration: '04:15', summary: 'Prática de inglês com a agente Clara.' },
];

const WAVE_BARS = ({ values }: { values: number[] }) => (
  <span className="flex h-4 items-end gap-[2px] overflow-hidden" aria-hidden="true">
    {values.map((height, index) => (
      <span
        key={index}
        className="w-[2px] rounded-sm bg-[#C9B8A4]"
        style={{ height: `${height}%` }}
      />
    ))}
  </span>
);

/** Estúdio de Voz e Áudio: dispositivos, perfis TTS, STT e transcrições. */
export function VoiceAudioStudioPage() {
  const [activeVoice, setActiveVoice] = useState('v1');
  const [wakeWord, setWakeWord] = useState(true);
  const [wakePhrase, setWakePhrase] = useState('Ei, Calmon');
  const [sensitivity, setSensitivity] = useState(65);
  const [mic, setMic] = useState('Shure MV7 (USB Audio)');

  const currentVoice = VOICES.find((voice) => voice.id === activeVoice) ?? VOICES[0];

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="text-[12.5px]">
          <span className="text-[#7A756C]">Estúdio</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">Estúdio de Voz e Áudio</span>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
              Estúdio de Voz e Áudio
            </h1>
            <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
              Gerencie perfis de voz offline (TTS/STT), transcrições, microfones e palavra de
              ativação.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
              <Play className="h-3.5 w-3.5" /> Testar Áudio
            </button>
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
              <Plus className="h-3.5 w-3.5" /> Adicionar Voz
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <Mic className="h-3 w-3" aria-hidden="true" /> Microfone Principal
            </p>
            <p className="m-0 mt-1 flex items-center gap-1.5 text-[13.5px] font-semibold text-[#1E1D1B]">
              {mic}
              <span className="rounded-full bg-[#EAF3EC] px-1.5 py-0.5 text-[9px] font-normal text-[#3A7D52]">Conectado</span>
            </p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">Ganho: 68% • Nível de entrada ativo</p>
            <div className="mt-2"><WAVE_BARS values={WAVEFORM} /></div>
          </div>

          <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <Volume2 className="h-3 w-3" aria-hidden="true" /> Palavra de Ativação (Wake Word)
            </p>
            <p className="m-0 mt-1 text-[13.5px] font-semibold text-[#1E1D1B]">Ativa • “{wakePhrase}”</p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">Reconhecimento local offline • Sensibilidade: Média</p>
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={wakeWord}
                aria-label="Ativar palavra de ativação"
                onClick={() => setWakeWord((prev) => !prev)}
                className={`h-5 w-9 rounded-full p-0.5 transition-colors ${wakeWord ? 'bg-[#D6B8A5]' : 'bg-[#D6D0C4]'}`}
              >
                <span className={`block h-4 w-4 rounded-full bg-white transition-transform ${wakeWord ? 'translate-x-4' : ''}`} />
              </button>
              <span className="text-[10.5px] text-[#6E6A63]">{wakeWord ? 'Ativado' : 'Desativado'}</span>
            </div>
          </div>

          <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <Speaker className="h-3 w-3" aria-hidden="true" /> Voz de Resposta Ativa
            </p>
            <p className="m-0 mt-1 text-[13.5px] font-semibold text-[#1E1D1B]">Voz: {currentVoice.name} (Natural)</p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">Modelo local offline • 24kHz • Expressivo</p>
            <button type="button" className="mt-2 flex h-6 items-center gap-1 rounded-lg border border-[#E5E0D6] bg-white px-2 text-[10.5px] text-[#4A4640] hover:border-[#CFC9BD]">
              <Play className="h-2.5 w-2.5" /> Ouvir teste
            </button>
          </div>

          <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <Headphones className="h-3 w-3" aria-hidden="true" /> Motor de Transcrição
            </p>
            <p className="m-0 mt-1 text-[13.5px] font-semibold text-[#1E1D1B]">Whisper Local (Turbo)</p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">Precisão: 98.4% • Latência: ~240ms</p>
            <p className="m-0 mt-2 flex items-center gap-1 text-[10.5px] text-[#6E6A63]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#B8B2A6]" aria-hidden="true" /> Pronto offline
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_380px]">
          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">Perfis de Voz (TTS &amp; STT)</h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">Vozes sintéticas executadas localmente</p>

            <h3 className="m-0 mt-3 text-[11.5px] font-semibold text-[#4A4640]">Perfis de Voz Offline (TTS)</h3>
            <ul className="m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0">
              {VOICES.map((voice) => {
                const active = voice.id === activeVoice;
                return (
                  <li key={voice.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-2">
                    <div className="min-w-0">
                      <p className="m-0 text-[11.5px] font-medium text-[#1E1D1B]">{voice.name}</p>
                      <p className="m-0 text-[10px] text-[#8C877E]">{voice.traits}</p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[9.5px] text-[#8C877E]">Modelo: {voice.model}</span>
                      {active ? (
                        <span className="rounded-full bg-[#F7E9E1] px-1.5 py-0.5 text-[9px] text-[#8C5B3E]">Em uso</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setActiveVoice(voice.id)}
                          className="rounded-lg border border-[#E5E0D6] bg-white px-2 py-0.5 text-[10px] text-[#1E1D1B] hover:border-[#CFC9BD]"
                        >
                          Selecionar
                        </button>
                      )}
                      <button type="button" aria-label={`Ouvir ${voice.name}`} className="rounded-md p-1 text-[#6E6A63] hover:bg-[#EFECE5]">
                        <Play className="h-3 w-3" />
                      </button>
                      {active ? (
                        <button type="button" aria-label={`Configurar ${voice.name}`} className="rounded-md p-1 text-[#6E6A63] hover:bg-[#EFECE5]">
                          <Settings className="h-3 w-3" />
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>

            <h3 className="m-0 mt-3 text-[11.5px] font-semibold text-[#4A4640]">Entrada &amp; Reconhecimento (STT)</h3>
            <div className="mt-1.5 flex flex-col gap-2.5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_140px] sm:items-end">
                <label className="flex flex-col gap-1 text-[10.5px] text-[#6E6A63]">
                  Microfone
                  <select
                    value={mic}
                    onChange={(event) => setMic(event.target.value)}
                    className="h-8 rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                  >
                    <option>Shure MV7 (USB Audio)</option>
                    <option>Microfone interno do notebook</option>
                    <option>Headset Bluetooth</option>
                  </select>
                </label>
                <div className="pb-1"><WAVE_BARS values={WAVEFORM.slice(0, 14)} /></div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={wakeWord}
                    aria-label="Ativar palavra de ativação (STT)"
                    onClick={() => setWakeWord((prev) => !prev)}
                    className={`h-5 w-9 rounded-full p-0.5 transition-colors ${wakeWord ? 'bg-[#D6B8A5]' : 'bg-[#D6D0C4]'}`}
                  >
                    <span className={`block h-4 w-4 rounded-full bg-white transition-transform ${wakeWord ? 'translate-x-4' : ''}`} />
                  </button>
                  <span className="text-[10.5px] text-[#6E6A63]">{wakeWord ? 'Ativado' : 'Desativado'}</span>
                </div>
                <label className="flex flex-col gap-1 text-[10.5px] text-[#6E6A63]">
                  Frase de Ativação
                  <input
                    type="text"
                    value={wakePhrase}
                    onChange={(event) => setWakePhrase(event.target.value)}
                    maxLength={40}
                    className="h-8 w-[160px] rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                  />
                </label>
                <label className="flex flex-1 flex-col gap-1 text-[10.5px] text-[#6E6A63]">
                  <span className="flex items-center justify-between">
                    Sensibilidade <span className="text-[#8C877E]">Médio ({sensitivity}%)</span>
                  </span>
                  <input
                    type="range"
                    aria-label="Sensibilidade da palavra de ativação"
                    min={0}
                    max={100}
                    value={sensitivity}
                    onChange={(event) => setSensitivity(Number(event.target.value))}
                    className="accent-[#B49A86]"
                  />
                </label>
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">Transcrições Recentes e Notas de Voz</h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">Últimas interações de voz e reuniões locais</p>
            <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
              {TRANSCRIPTS.map((item) => (
                <li key={item.id} className="rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-2">
                  <div className="flex flex-wrap items-start justify-between gap-1.5">
                    <div className="min-w-0">
                      <p className="m-0 text-[11.5px] font-medium text-[#1E1D1B]">
                        <span className="text-[#8C877E]">{item.when}</span> · {item.title}
                      </p>
                      <p className="m-0 text-[10px] text-[#8C877E]">Duração: {item.duration}</p>
                      <p className="m-0 mt-0.5 text-[10px] text-[#6E6A63]">Resumo: {item.summary}</p>
                    </div>
                    <button type="button" className="shrink-0 rounded-lg border border-[#E5E0D6] bg-white px-2 py-0.5 text-[10px] text-[#1E1D1B] hover:border-[#CFC9BD]">
                      Ver transcrição
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </main>
  );
}
