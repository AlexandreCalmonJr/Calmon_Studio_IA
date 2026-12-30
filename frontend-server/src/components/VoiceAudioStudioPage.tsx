import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Headphones,
  Mic,
  Play,
  Plus,
  Settings,
  Speaker,
  Square,
  Volume2,
} from 'lucide-react';
import { Alert, Badge, Modal, Spinner } from './ui';
import {
  createVoiceProfile,
  createVoiceTranscript,
  deleteVoiceTranscript,
  fetchLocalVoiceModels,
  fetchVoiceEngines,
  fetchVoiceProfiles,
  fetchVoiceTranscripts,
  isVoiceRouteUnavailable,
  synthesizeSpeech,
  transcribeAudio,
  updateVoiceProfile,
  type LocalVoiceModelsResponse,
  type VoiceEnginesResponse,
  type VoiceOption,
  type VoiceProfile,
} from '../lib/voice';

interface WakeSettings {
  enabled: boolean;
  phrase: string;
  sensitivity: number;
}

interface TranscriptEntry {
  id: string;
  text: string;
  engine?: string;
  createdAt: string;
  /** true quando salva em localStorage (backend indisponível). */
  local: boolean;
}

const WAKE_KEY = 'calmon.voice.wake';
const TRANSCRIPTS_KEY = 'calmon.voice.transcripts';

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function storeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota cheia ou modo privado: mantém só em memória.
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Falha ao ler o áudio gravado.'));
    reader.readAsDataURL(blob);
  });
}

function formatVoiceDate(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleString('pt-BR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Barras do microfone: silêncio fixo ou nível real do analisador Web Audio. */
function MicWave({ active }: { active: boolean }) {
  const [levels, setLevels] = useState<number[]>(() => Array.from({ length: 20 }, () => 8));

  useEffect(() => {
    if (!active) {
      setLevels(Array.from({ length: 20 }, () => 8));
      return;
    }
    let cancelled = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let frame = 0;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const draw = () => {
          if (cancelled) return;
          analyser.getByteFrequencyData(data);
          setLevels(
            Array.from(
              { length: 20 },
              (_, index) => 6 + (data[index % data.length] / 255) * 94
            )
          );
          frame = requestAnimationFrame(draw);
        };
        draw();
      } catch {
        // Permissão negada: mantém as barras em silêncio.
      }
    })();
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      if (ctx) void ctx.close();
    };
  }, [active]);

  return (
    <span className="flex h-4 items-end gap-[2px] overflow-hidden" aria-hidden="true">
      {levels.map((height, index) => (
        <span
          key={index}
          className="w-[2px] rounded-sm bg-[#C9B8A4]"
          style={{ height: `${height}%` }}
        />
      ))}
    </span>
  );
}

/** Estúdio de Voz e Áudio ligado ao catálogo TTS/STT do backend (`/voice/*`). */
export function VoiceAudioStudioPage() {
  const [engines, setEngines] = useState<VoiceEnginesResponse | null>(null);
  const [localModels, setLocalModels] = useState<LocalVoiceModelsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeVoiceId, setActiveVoiceId] = useState<string | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [mic, setMic] = useState('');
  const [micMonitoring, setMicMonitoring] = useState(false);
  const [wake, setWake] = useState<WakeSettings>(() =>
    readStored<WakeSettings>(WAKE_KEY, {
      enabled: true,
      phrase: 'Ei, Calmon',
      sensitivity: 65,
    })
  );
  const [testText, setTestText] = useState(
    'Olá! Esta é uma amostra da voz selecionada no Calmon Studio.'
  );
  const [recording, setRecording] = useState(false);
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>(() =>
    readStored<TranscriptEntry[]>(TRANSCRIPTS_KEY, []).map((item) => ({
      ...item,
      local: item.local ?? true,
    }))
  );
  const [profiles, setProfiles] = useState<VoiceProfile[]>([]);
  const [profilesOnServer, setProfilesOnServer] = useState(false);
  const [transcriptsOnServer, setTranscriptsOnServer] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState<TranscriptEntry | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const load = useCallback(async () => {
    const [enginesRes, localRes] = await Promise.allSettled([
      fetchVoiceEngines(),
      fetchLocalVoiceModels(),
    ]);
    if (enginesRes.status === 'fulfilled') {
      setEngines(enginesRes.value);
      setActiveVoiceId((prev) => prev ?? enginesRes.value.voices[0]?.id ?? null);
      setError(null);
    } else {
      setError(errorMessage(enginesRes.reason, 'Falha ao carregar o catálogo de voz.'));
    }
    if (localRes.status === 'fulfilled') setLocalModels(localRes.value);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Perfis e transcrições do backend Rust; se a rota não existir neste runtime,
  // a página continua com o catálogo e o histórico local.
  useEffect(() => {
    let active = true;
    Promise.allSettled([fetchVoiceProfiles(), fetchVoiceTranscripts()]).then(
      ([profilesRes, transcriptsRes]) => {
        if (!active) return;
        if (profilesRes.status === 'fulfilled') {
          const list = profilesRes.value.profiles ?? [];
          setProfiles(list);
          setProfilesOnServer(true);
          const preferred = list.find((item) => item.is_default) ?? list[0];
          if (preferred) setActiveVoiceId(preferred.voice_id);
        } else if (!isVoiceRouteUnavailable(profilesRes.reason)) {
          setError(errorMessage(profilesRes.reason, 'Falha ao carregar os perfis de voz.'));
        }
        if (transcriptsRes.status === 'fulfilled') {
          setTranscriptsOnServer(true);
          setTranscripts(
            (transcriptsRes.value.transcripts ?? []).map((item) => ({
              id: item.id,
              text: item.text,
              engine: item.engine,
              createdAt: item.created_at,
              local: false,
            }))
          );
        } else if (!isVoiceRouteUnavailable(transcriptsRes.reason)) {
          setError(
            errorMessage(transcriptsRes.reason, 'Falha ao carregar as transcrições.')
          );
        }
      }
    );
    return () => {
      active = false;
    };
  }, []);

  const loadMics = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((device) => device.kind === 'audioinput');
      setMicDevices(inputs);
      setMic((prev) => prev || inputs[0]?.label || 'Microfone padrão');
    } catch {
      // Navegador sem suporte a mediaDevices.
    }
  }, []);

  useEffect(() => {
    void loadMics();
  }, [loadMics]);

  useEffect(() => {
    storeJson(WAKE_KEY, wake);
  }, [wake]);

  const voices = engines?.voices ?? [];
  const activeVoice =
    voices.find((voice) => voice.id === activeVoiceId) ?? voices[0] ?? null;
  const localStatus = engines?.localStatus ?? {};

  const groupedVoices = useMemo(() => {
    const groups = new Map<string, VoiceOption[]>();
    for (const voice of voices) {
      const engine = voice.engine || 'outros';
      groups.set(engine, [...(groups.get(engine) ?? []), voice]);
    }
    return Array.from(groups.entries());
  }, [voices]);

  const playVoice = async (voice: VoiceOption) => {
    setBusy(`tts:${voice.id}`);
    setError(null);
    setNotice(null);
    try {
      const result = await synthesizeSpeech({
        text: testText.trim() || 'Teste de voz do Calmon Studio.',
        voice: voice.id,
        model: voice.engine,
      });
      if (!result.audioBase64) throw new Error('O motor não retornou áudio para esta voz.');
      const audio = new Audio(`data:${result.mimeType};base64,${result.audioBase64}`);
      await audio.play();
      setActiveVoiceId(voice.id);
      setNotice(`Reproduzindo: ${voice.label}`);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível sintetizar a voz selecionada.'));
    } finally {
      setBusy(null);
    }
  };

  /** Persiste a voz ativa como perfil do backend, quando ele estiver disponível. */
  const rememberVoice = async (voice: VoiceOption) => {
    setActiveVoiceId(voice.id);
    if (!profilesOnServer) return;
    try {
      const existing = profiles.find((item) => item.voice_id === voice.id);
      if (existing) {
        const { profile } = await updateVoiceProfile(existing.id, { is_default: true });
        setProfiles((prev) =>
          prev.map((item) =>
            item.id === profile.id ? profile : { ...item, is_default: false }
          )
        );
      } else {
        const { profile } = await createVoiceProfile({
          name: voice.label,
          engine: voice.engine,
          voice_id: voice.id,
          is_default: true,
        });
        setProfiles((prev) => [
          profile,
          ...prev.map((item) => ({ ...item, is_default: false })),
        ]);
      }
    } catch {
      // Backend indisponível: a seleção continua local.
    }
  };

  const startRecording = async () => {
    setError(null);
    setNotice(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      await loadMics();
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        void (async () => {
          const blob = new Blob(chunksRef.current, {
            type: recorder.mimeType || 'audio/webm',
          });
          if (blob.size === 0) {
            setError('Nenhum áudio capturado.');
            return;
          }
          setBusy('stt');
          try {
            const base64 = await blobToBase64(blob);
            const result = await transcribeAudio({
              audio_base64: base64,
              mime_type: blob.type || 'audio/webm',
              language: 'pt',
            });
            const text = (result.text || result.transcript || '').trim();
            if (!text) throw new Error('A transcrição veio vazia.');
            if (transcriptsOnServer) {
              const { transcript } = await createVoiceTranscript({
                text,
                engine: result.engine,
                language: result.language ?? 'pt',
                source: 'stt',
              });
              setTranscripts((prev) =>
                [
                  {
                    id: transcript.id,
                    text: transcript.text,
                    engine: transcript.engine,
                    createdAt: transcript.created_at,
                    local: false,
                  },
                  ...prev,
                ].slice(0, 30)
              );
            } else {
              const entry: TranscriptEntry = {
                id: `tr_${Date.now()}`,
                text,
                engine: result.engine,
                createdAt: new Date().toISOString(),
                local: true,
              };
              setTranscripts((prev) => {
                const next = [entry, ...prev].slice(0, 30);
                storeJson(
                  TRANSCRIPTS_KEY,
                  next.filter((item) => item.local)
                );
                return next;
              });
            }
            setNotice('Transcrição concluída e salva nas notas de voz.');
          } catch (reason) {
            setError(errorMessage(reason, 'Não foi possível transcrever o áudio.'));
          } finally {
            setBusy(null);
          }
        })();
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      setError('Microfone indisponível ou permissão negada pelo navegador.');
    }
  };

  const stopRecording = () => {
    recorderRef.current?.stop();
    recorderRef.current = null;
    setRecording(false);
  };

  const removeTranscript = (id: string) => {
    const entry = transcripts.find((item) => item.id === id);
    if (entry && !entry.local) {
      setBusy('transcript-delete');
      deleteVoiceTranscript(id)
        .then(() => setTranscripts((prev) => prev.filter((item) => item.id !== id)))
        .catch((reason: unknown) =>
          setError(errorMessage(reason, 'Não foi possível excluir a transcrição.'))
        )
        .finally(() => setBusy(null));
    } else {
      setTranscripts((prev) => {
        const next = prev.filter((item) => item.id !== id);
        storeJson(
          TRANSCRIPTS_KEY,
          next.filter((item) => item.local)
        );
        return next;
      });
    }
    setTranscriptOpen(null);
  };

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
            <button
              type="button"
              onClick={() => (activeVoice ? void playVoice(activeVoice) : undefined)}
              disabled={!activeVoice || busy !== null}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy?.startsWith('tts:') ? (
                <Spinner label="Sintetizando" className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              Testar Áudio
            </button>
            <button
              type="button"
              onClick={() => setCatalogOpen(true)}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]"
            >
              <Plus className="h-3.5 w-3.5" /> Adicionar Voz
            </button>
          </div>
        </div>

        {error ? <Alert tone="danger">{error}</Alert> : null}
        {notice ? <Alert tone="info">{notice}</Alert> : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <Mic className="h-3 w-3" aria-hidden="true" /> Microfone Principal
            </p>
            <p className="m-0 mt-1 flex items-center gap-1.5 text-[13.5px] font-semibold text-[#1E1D1B]">
              {mic || 'Microfone padrão'}
              <span className="rounded-full bg-[#EAF3EC] px-1.5 py-0.5 text-[9px] font-normal text-[#3A7D52]">
                {micDevices.length > 0 ? 'Detectado' : 'Permissão pendente'}
              </span>
            </p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
              {micDevices.length} entrada(s) de áudio • nível {micMonitoring ? 'ao vivo' : 'parado'}
            </p>
            <div className="mt-2 flex items-center justify-between gap-2">
              <MicWave active={micMonitoring} />
              <button
                type="button"
                onClick={() => setMicMonitoring((prev) => !prev)}
                className="rounded-lg border border-[#E5E0D6] bg-white px-2 py-0.5 text-[10.5px] text-[#1E1D1B] hover:border-[#CFC9BD]"
              >
                {micMonitoring ? 'Parar nível' : 'Monitorar'}
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <Volume2 className="h-3 w-3" aria-hidden="true" /> Palavra de Ativação (Wake Word)
            </p>
            <p className="m-0 mt-1 text-[13.5px] font-semibold text-[#1E1D1B]">
              {wake.enabled ? 'Ativa' : 'Desativada'} • “{wake.phrase}”
            </p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
              Reconhecimento local no navegador • Sensibilidade: {wake.sensitivity}%
            </p>
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={wake.enabled}
                aria-label="Ativar palavra de ativação"
                onClick={() => setWake((prev) => ({ ...prev, enabled: !prev.enabled }))}
                className={`h-5 w-9 rounded-full p-0.5 transition-colors ${
                  wake.enabled ? 'bg-[#D6B8A5]' : 'bg-[#D6D0C4]'
                }`}
              >
                <span
                  className={`block h-4 w-4 rounded-full bg-white transition-transform ${
                    wake.enabled ? 'translate-x-4' : ''
                  }`}
                />
              </button>
              <span className="text-[10.5px] text-[#6E6A63]">
                {wake.enabled ? 'Ativado' : 'Desativado'}
              </span>
            </div>
          </div>

          <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <Speaker className="h-3 w-3" aria-hidden="true" /> Voz de Resposta Ativa
            </p>
            <p className="m-0 mt-1 text-[13.5px] font-semibold text-[#1E1D1B]">
              {activeVoice ? activeVoice.label : 'Nenhuma voz carregada'}
            </p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
              {activeVoice
                ? `${engines?.engines[activeVoice.engine] ?? activeVoice.engine} • ${activeVoice.locale ?? 'pt-BR'}`
                : 'Catálogo do backend indisponível'}
            </p>
            <button
              type="button"
              onClick={() => (activeVoice ? void playVoice(activeVoice) : undefined)}
              disabled={!activeVoice || busy !== null}
              className="mt-2 flex h-6 items-center gap-1 rounded-lg border border-[#E5E0D6] bg-white px-2 text-[10.5px] text-[#4A4640] hover:border-[#CFC9BD] disabled:opacity-50"
            >
              <Play className="h-2.5 w-2.5" /> Ouvir teste
            </button>
          </div>

          <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <Headphones className="h-3 w-3" aria-hidden="true" /> Motor de Transcrição
            </p>
            <p className="m-0 mt-1 text-[13.5px] font-semibold text-[#1E1D1B]">
              {loading
                ? 'Consultando…'
                : localStatus.stt_faster_whisper === 'modelo_carregado'
                  ? 'Faster-Whisper carregado'
                  : localStatus.stt_faster_whisper === 'instalado_nao_validado'
                    ? 'Faster-Whisper instalado · modelo não validado'
                    : localStatus.stt_faster_whisper === 'nao_instalado'
                      ? 'Faster-Whisper não instalado'
                      : localStatus.stt_faster_whisper === 'status_desconhecido'
                        ? 'Status do Whisper desconhecido'
                        : 'Worker Python indisponível'}
            </p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
              Whisper: {localStatus.stt_model ?? 'base'} • Kokoro: {localStatus.kokoro_local ?? 'n/d'} • Piper: {localStatus.piper_local ?? 'n/d'}
            </p>
            <p className="m-0 mt-2 flex items-center gap-1 text-[10.5px] text-[#6E6A63]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#B8B2A6]" aria-hidden="true" />
              {localStatus.stt_faster_whisper === 'modelo_carregado'
                ? 'STT local pronto'
                : localStatus.stt_faster_whisper === 'instalado_nao_validado'
                  ? 'A primeira transcrição validará os pesos locais'
                  : localModels?.piperConfigured
                    ? 'Piper configurado para síntese'
                    : 'Fallback do navegador, se disponível'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_380px]">
          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">Perfis de Voz (TTS &amp; STT)</h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Vozes do catálogo do servidor, sintetizadas sob demanda
            </p>

            <label className="mt-3 flex flex-col gap-1 text-[10.5px] text-[#6E6A63]">
              Texto de teste do TTS
              <input
                type="text"
                value={testText}
                onChange={(event) => setTestText(event.target.value)}
                maxLength={280}
                className="h-8 rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
              />
            </label>

            <h3 className="m-0 mt-3 text-[11.5px] font-semibold text-[#4A4640]">
              Perfis de Voz ({voices.length})
            </h3>
            {loading ? (
              <div className="mt-2 flex items-center gap-2 text-[11px] text-[#8C877E]">
                <Spinner label="Carregando vozes" /> Carregando vozes…
              </div>
            ) : voices.length === 0 ? (
              <p className="m-0 mt-2 text-[11px] text-[#8C877E]">
                Nenhuma voz disponível no catálogo do servidor.
              </p>
            ) : (
              <ul className="m-0 mt-1.5 flex max-h-[260px] list-none flex-col gap-1.5 overflow-y-auto p-0 thin-scroll">
                {voices.map((voice) => {
                  const active = voice.id === activeVoice?.id;
                  return (
                    <li
                      key={voice.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <p className="m-0 text-[11.5px] font-medium text-[#1E1D1B]">
                          {voice.label}
                        </p>
                        <p className="m-0 text-[10px] text-[#8C877E]">
                          {voice.engine} • {voice.locale ?? 'pt-BR'} • {voice.gender ?? 'neutra'}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {voice.offlineCapable ? (
                          <Badge tone="success">offline</Badge>
                        ) : (
                          <Badge tone="neutral">online</Badge>
                        )}
                        {active ? (
                          <span className="rounded-full bg-[#F7E9E1] px-1.5 py-0.5 text-[9px] text-[#8C5B3E]">
                            Em uso
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void rememberVoice(voice)}
                            className="rounded-lg border border-[#E5E0D6] bg-white px-2 py-0.5 text-[10px] text-[#1E1D1B] hover:border-[#CFC9BD]"
                          >
                            Selecionar
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`Ouvir ${voice.label}`}
                          disabled={busy !== null}
                          onClick={() => void playVoice(voice)}
                          className="rounded-md p-1 text-[#6E6A63] hover:bg-[#EFECE5] disabled:opacity-50"
                        >
                          {busy === `tts:${voice.id}` ? (
                            <Spinner label="Sintetizando" className="h-3 w-3" />
                          ) : (
                            <Play className="h-3 w-3" />
                          )}
                        </button>
                        {active ? (
                          <button
                            type="button"
                            aria-label={`Configurar ${voice.label}`}
                            onClick={() => setCatalogOpen(true)}
                            className="rounded-md p-1 text-[#6E6A63] hover:bg-[#EFECE5]"
                          >
                            <Settings className="h-3 w-3" />
                          </button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <h3 className="m-0 mt-3 text-[11.5px] font-semibold text-[#4A4640]">
              Entrada &amp; Reconhecimento (STT)
            </h3>
            <div className="mt-1.5 flex flex-col gap-2.5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_140px] sm:items-end">
                <label className="flex flex-col gap-1 text-[10.5px] text-[#6E6A63]">
                  Microfone
                  <select
                    value={mic}
                    onChange={(event) => setMic(event.target.value)}
                    className="h-8 rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                  >
                    {micDevices.length === 0 ? (
                      <option value="">Microfone padrão</option>
                    ) : (
                      micDevices.map((device, index) => (
                        <option key={device.deviceId || index} value={device.label || `Entrada ${index + 1}`}>
                          {device.label || `Entrada de áudio ${index + 1}`}
                        </option>
                      ))
                    )}
                  </select>
                </label>
                <div className="pb-1">
                  <MicWave active={micMonitoring} />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={wake.enabled}
                    aria-label="Ativar palavra de ativação (STT)"
                    onClick={() => setWake((prev) => ({ ...prev, enabled: !prev.enabled }))}
                    className={`h-5 w-9 rounded-full p-0.5 transition-colors ${
                      wake.enabled ? 'bg-[#D6B8A5]' : 'bg-[#D6D0C4]'
                    }`}
                  >
                    <span
                      className={`block h-4 w-4 rounded-full bg-white transition-transform ${
                        wake.enabled ? 'translate-x-4' : ''
                      }`}
                    />
                  </button>
                  <span className="text-[10.5px] text-[#6E6A63]">
                    {wake.enabled ? 'Ativado' : 'Desativado'}
                  </span>
                </div>
                <label className="flex flex-col gap-1 text-[10.5px] text-[#6E6A63]">
                  Frase de Ativação
                  <input
                    type="text"
                    value={wake.phrase}
                    onChange={(event) =>
                      setWake((prev) => ({ ...prev, phrase: event.target.value }))
                    }
                    maxLength={40}
                    className="h-8 w-[160px] rounded-lg border border-[#E5E0D6] bg-white px-2 text-[11.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                  />
                </label>
                <label className="flex flex-1 flex-col gap-1 text-[10.5px] text-[#6E6A63]">
                  <span className="flex items-center justify-between">
                    Sensibilidade{' '}
                    <span className="text-[#8C877E]">Médio ({wake.sensitivity}%)</span>
                  </span>
                  <input
                    type="range"
                    aria-label="Sensibilidade da palavra de ativação"
                    min={0}
                    max={100}
                    value={wake.sensitivity}
                    onChange={(event) =>
                      setWake((prev) => ({ ...prev, sensitivity: Number(event.target.value) }))
                    }
                    className="accent-[#B49A86]"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {recording ? (
                  <button
                    type="button"
                    onClick={stopRecording}
                    className="flex h-7 items-center gap-1.5 rounded-lg border border-[#E8C3BE] bg-[#F9E7E5] px-2.5 text-[11px] font-medium text-[#B4473A]"
                  >
                    <Square className="h-3 w-3" /> Parar e transcrever
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void startRecording()}
                    disabled={busy === 'stt'}
                    className="flex h-7 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[11px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:opacity-50"
                  >
                    <Mic className="h-3 w-3" /> Gravar comando de voz
                  </button>
                )}
                {busy === 'stt' ? (
                  <span className="flex items-center gap-1.5 text-[10.5px] text-[#8C877E]">
                    <Spinner label="Transcrevendo" className="h-3 w-3" /> Transcrevendo…
                  </span>
                ) : null}
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
              Transcrições Recentes e Notas de Voz
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              {transcriptsOnServer
                ? 'Persistidas no backend (SQLite)'
                : 'Salvas neste dispositivo'}
            </p>
            {transcripts.length === 0 ? (
              <p className="m-0 mt-3 text-[11px] text-[#8C877E]">
                Nenhuma transcrição ainda. Use “Gravar comando de voz” para criar a primeira.
              </p>
            ) : (
              <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
                {transcripts.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-2"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-1.5">
                      <div className="min-w-0">
                        <p className="m-0 text-[11.5px] font-medium text-[#1E1D1B]">
                          <span className="text-[#8C877E]">
                            {formatVoiceDate(item.createdAt)}
                          </span>{' '}
                          · {item.engine ?? 'transcrição'}
                          <span
                            className={`ml-1 rounded-full px-1.5 py-0.5 text-[9px] font-normal ${
                              item.local
                                ? 'bg-[#F3F0EA] text-[#57534E]'
                                : 'bg-[#EAF3EC] text-[#3A7D52]'
                            }`}
                          >
                            {item.local ? 'Local' : 'Servidor'}
                          </span>
                        </p>
                        <p className="m-0 mt-0.5 line-clamp-2 text-[10px] text-[#6E6A63]">
                          {item.text}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setTranscriptOpen(item)}
                          className="rounded-lg border border-[#E5E0D6] bg-white px-2 py-0.5 text-[10px] text-[#1E1D1B] hover:border-[#CFC9BD]"
                        >
                          Ver transcrição
                        </button>
                        <button
                          type="button"
                          aria-label="Excluir transcrição"
                          onClick={() => removeTranscript(item.id)}
                          className="rounded-md p-1 text-[#8C877E] hover:bg-[#F9E7E5] hover:text-[#B4473A]"
                        >
                          <Square className="h-2.5 w-2.5" />
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      {catalogOpen ? (
        <Modal
          title="Catálogo de vozes"
          description="Escolha uma voz do catálogo do servidor para usar como voz ativa."
          onClose={() => setCatalogOpen(false)}
          size="md"
        >
          <div className="flex flex-col gap-3">
            {groupedVoices.map(([engine, list]) => (
              <div key={engine}>
                <p className="m-0 text-[10.5px] font-medium uppercase tracking-wide text-[#8C877E]">
                  {engines?.engines[engine] ?? engine}
                </p>
                <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
                  {list.map((voice) => (
                    <li
                      key={voice.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <p className="m-0 truncate text-[11.5px] text-[#1E1D1B]">{voice.label}</p>
                        <p className="m-0 text-[10px] text-[#8C877E]">
                          {voice.id} • {voice.locale ?? 'pt-BR'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void rememberVoice(voice);
                          setCatalogOpen(false);
                        }}
                        className="shrink-0 rounded-lg border border-[#E5E0D6] bg-white px-2 py-0.5 text-[10px] text-[#1E1D1B] hover:border-[#CFC9BD]"
                      >
                        Usar esta voz
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {voices.length === 0 ? (
              <p className="m-0 text-[11.5px] text-[#8C877E]">
                Catálogo indisponível no momento.
              </p>
            ) : null}
          </div>
        </Modal>
      ) : null}

      {transcriptOpen ? (
        <Modal
          title="Transcrição"
          description={`${formatVoiceDate(transcriptOpen.createdAt)} · ${transcriptOpen.engine ?? 'stt'}`}
          onClose={() => setTranscriptOpen(null)}
          size="md"
        >
          <p className="m-0 whitespace-pre-wrap text-[12px] leading-relaxed text-[#2C2A27]">
            {transcriptOpen.text}
          </p>
        </Modal>
      ) : null}
    </main>
  );
}
