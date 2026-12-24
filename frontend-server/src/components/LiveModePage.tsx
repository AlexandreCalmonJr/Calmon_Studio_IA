import { useEffect, useRef, useState } from 'react';
import {
  CalendarClock,
  CloudSun,
  ExternalLink,
  Mail,
  MapPin,
  Mic,
  MicOff,
  Monitor,
  Music,
  Newspaper,
  PhoneOff,
  Radio,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  StickyNote,
  Timer,
  Video,
} from 'lucide-react';
import { useLiveMode } from '../hooks/useLiveMode';
import { decideApproval, decideControlPlaneApproval } from '../lib/approvals';
import { apiJson } from '../lib/api';
import type { LiveCard } from '../lib/live';
import {
  getPreferredMicId,
  listMicDevices,
  setPreferredMicId,
  type MicDevice,
} from '../lib/micDevices';
import { captureFrame, type CaptureSource } from '../lib/visionCapture';
import {
  loadAssistantLivePrefs,
  saveAssistantLivePrefs,
  type AssistantLivePrefs,
} from '../lib/livePrefs';
import { fetchSystemResources, type SystemResourcesResponse } from '../lib/monitoring';
import { fetchLiveWeather, type LiveWeather } from '../lib/weather';

interface LiveModePageProps {
  onExit: () => void;
  /** Atalho para as preferências de voz (Configurações › Assistente & Live). */
  onOpenSettings?: () => void;
  /** Navegação pedida pelo assistente durante a conversa. */
  onNavigate?: (tab: string) => void;
  /** Comando capturado pelo wake word ("Ei Calmon, ..."), enviado ao abrir. */
  initialCommand?: string | null;
  onInitialCommandConsumed?: () => void;
}

/** Campo de texto do Modo Live: linha compacta antes da conversa, dentro do painel depois. */
function ComposerForm({
  draft,
  onDraftChange,
  onSend,
  className = '',
}: {
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: (text: string) => void;
  className?: string;
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const text = draft.trim();
        if (!text) return;
        onSend(text);
      }}
      className={`flex items-center gap-2 ${className}`}
    >
      <input
        value={draft}
        onChange={(event) => onDraftChange(event.target.value)}
        aria-label="Escreva um comando para o assistente"
        placeholder="Escreva um comando para o assistente"
        className="h-8 min-w-0 flex-1 rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[12px] text-[#1E1D1B] placeholder:text-[#B8B2A6] focus:border-[#C9C2B6] focus:outline-none"
      />
      <button
        type="submit"
        disabled={!draft.trim()}
        aria-label="Enviar comando"
        className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E0D6] bg-white text-[#4A4640] transition-colors hover:border-[#CFC9BD] hover:text-[#1E1D1B] disabled:cursor-default disabled:opacity-45 cursor-pointer"
      >
        <Send className="h-3.5 w-3.5" />
      </button>
    </form>
  );
}

interface WeatherCardData {
  location: string;
  temperature: number;
  condition: string;
  humidity: number;
  wind: number;
}

/** Ícone e rótulo por tipo de card do backend (widget de resposta). */
const CARD_META: Record<string, { icon: typeof Sparkles; label: string }> = {
  clima: { icon: CloudSun, label: 'Clima' },
  noticias: { icon: Newspaper, label: 'Notícias' },
  agenda: { icon: CalendarClock, label: 'Agenda' },
  emails: { icon: Mail, label: 'Comunicação' },
  sistema: { icon: Monitor, label: 'Sistema' },
  observacoes: { icon: StickyNote, label: 'Anotação' },
  pomodoro: { icon: Timer, label: 'Bem-estar' },
};

/** Lê o widget de clima do card estruturado; null quando não há dados. */
function readWeatherCard(card?: LiveCard | null): WeatherCardData | null {
  if (!card || card.kind !== 'clima' || !card.data) return null;
  const temperature = Number(card.data.temperature);
  if (!Number.isFinite(temperature)) return null;
  return {
    location: typeof card.data.location === 'string' ? card.data.location : 'Serpins, Portugal',
    temperature: Math.round(temperature),
    condition: typeof card.data.condition === 'string' ? card.data.condition : '',
    humidity: Math.round(Number(card.data.humidity ?? 0)),
    wind: Math.round(Number(card.data.wind ?? 0)),
  };
}

/**
 * Aprovação pendente: decide direto do HUD quando vem do control plane;
 * nos demais casos encaminha para a central de aprovações.
 */
function ApprovalCard({
  card,
  time,
  onNavigate,
}: {
  card: LiveCard;
  time: string;
  onNavigate?: (tab: string) => void;
}) {
  const data = card.data || {};
  const id = typeof data.id === 'string' ? data.id : '';
  const title = typeof data.title === 'string' ? data.title : 'ação sensível';
  const isControlPlane = data.source === 'control_plane' && Boolean(id);
  const [decision, setDecision] = useState<'pending' | 'working' | 'approved' | 'rejected' | 'error'>(
    'pending'
  );

  const decide = async (action: 'approve' | 'reject') => {
    if (!id) return;
    setDecision('working');
    try {
      if (isControlPlane) {
        await decideControlPlaneApproval(id, action);
      } else {
        await decideApproval(id, action);
      }
      setDecision(action === 'approve' ? 'approved' : 'rejected');
    } catch {
      setDecision('error');
    }
  };

  const actionClass =
    'rounded-lg border border-[#E5E0D6] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1E1D1B] transition-colors hover:border-[#CFC9BD] disabled:cursor-default disabled:opacity-45 cursor-pointer';

  return (
    <article className="rounded-2xl bg-[#FDFBF7]/95 border border-[#E8E3D9] p-4 shadow-[0_6px_22px_rgba(30,29,27,0.05)]">
      <div className="flex items-center gap-1.5 text-[11.5px] text-[#6E6A63]">
        <ShieldCheck className="w-3.5 h-3.5 text-[#D98A6C]" />
        <span>Calmon</span>
        <span className="ml-auto tabular-nums">{time}</span>
      </div>
      <p className="mt-2 text-[12.5px] leading-snug text-[#1E1D1B]">
        ⏳ Aguardando aprovação: {title}
      </p>
      <div className="mt-2.5 flex items-center gap-1.5">
        {isControlPlane ? (
          decision === 'approved' ? (
            <span className="text-[11px] font-medium text-[#3A7D52]">Aprovado ✓</span>
          ) : decision === 'rejected' ? (
            <span className="text-[11px] font-medium text-[#B4473A]">Rejeitado</span>
          ) : (
            <>
              <button
                type="button"
                className={actionClass}
                disabled={decision === 'working'}
                onClick={() => void decide('approve')}
              >
                Aprovar
              </button>
              <button
                type="button"
                className={actionClass}
                disabled={decision === 'working'}
                onClick={() => void decide('reject')}
              >
                Rejeitar
              </button>
            </>
          )
        ) : (
          <button
            type="button"
            className={actionClass}
            onClick={() => onNavigate?.('approvals')}
          >
            Abrir Aprovações
          </button>
        )}
        {decision === 'error' && (
          <span className="text-[11px] text-[#B4473A]">Falha ao decidir</span>
        )}
      </div>
    </article>
  );
}

interface MusicPreview {
  title: string;
  artist: string;
  cover?: string;
  url: string;
}

/**
 * Player embutido do card de mídia: resolve a prévia de 30 s (Deezer) pela rota
 * de mídia do backend e toca no HUD, com o link externo como alternativa.
 */
function MediaCardPlayer({ card }: { card: LiveCard }) {
  const [preview, setPreview] = useState<MusicPreview | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'empty'>('loading');

  const query = (() => {
    const fromSummary = /"([^"]+)"/.exec(String(card.summary || ''))?.[1];
    if (fromSummary) return fromSummary.trim();
    const title = String(card.title || '');
    return (title.includes(':') ? title.split(':').slice(1).join(':') : title).trim();
  })();

  useEffect(() => {
    if (!query) {
      setState('empty');
      return;
    }
    let active = true;
    setState('loading');
    apiJson<{
      previews?: Array<{
        previewUrl?: string;
        title?: string;
        artist?: string;
        coverUrl?: string;
      }>;
    }>(`/media/youtube/search?q=${encodeURIComponent(query)}`)
      .then((data) => {
        if (!active) return;
        const first = (data.previews ?? []).find((item) => item.previewUrl);
        if (first?.previewUrl) {
          setPreview({
            title: first.title || query,
            artist: first.artist || '',
            cover: first.coverUrl,
            url: first.previewUrl,
          });
          setState('ready');
        } else {
          setState('empty');
        }
      })
      .catch(() => {
        if (active) setState('empty');
      });
    return () => {
      active = false;
    };
  }, [query]);

  if (state === 'empty') return null;

  return (
    <div className="mt-2 rounded-xl border border-[#EAE6DF] bg-white px-2.5 py-2">
      {state === 'loading' ? (
        <p className="m-0 flex items-center gap-1.5 text-[10.5px] text-[#8C877E]">
          <Music className="h-3 w-3" aria-hidden="true" /> Buscando prévia da música…
        </p>
      ) : preview ? (
        <>
          <div className="flex items-center gap-2">
            {preview.cover ? (
              <img src={preview.cover} alt="" className="h-8 w-8 rounded-md object-cover" />
            ) : (
              <Music className="h-4 w-4 text-[#8C877E]" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <p className="m-0 truncate text-[11px] font-medium text-[#1E1D1B]">
                {preview.title}
              </p>
              <p className="m-0 truncate text-[10px] text-[#8C877E]">
                {preview.artist || 'Prévia de 30s'}
              </p>
            </div>
          </div>
          <audio
            controls
            autoPlay
            src={preview.url}
            aria-label={`Prévia de ${preview.title}`}
            className="mt-1.5 w-full"
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * Resposta do assistente: o widget da intenção quando o backend manda dados
 * estruturados (ex.: clima) e texto simples quando não.
 */
function ResponseCard({
  text,
  at,
  card,
  onNavigate,
}: {
  text: string;
  at: number;
  card?: LiveCard | null;
  onNavigate?: (tab: string) => void;
}) {
  const time = new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const weather = readWeatherCard(card);

  if (card?.kind === 'approval') {
    return <ApprovalCard card={card} time={time} onNavigate={onNavigate} />;
  }

  if (weather) {
    return (
      <article className="rounded-2xl bg-[#FDFBF7]/95 border border-[#E8E3D9] p-4 shadow-[0_6px_22px_rgba(30,29,27,0.05)]">
        <div className="flex items-center gap-1.5 text-[11.5px] text-[#6E6A63]">
          <MapPin className="w-3.5 h-3.5 text-[#7A756C]" />
          <span>{weather.location}</span>
          <span className="ml-auto tabular-nums text-[#8C877E]">{time}</span>
        </div>
        <div className="mt-2 flex items-center gap-2.5">
          <span className="text-[28px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-none">
            {weather.temperature}°C
          </span>
          <CloudSun className="w-6 h-6 text-[#4A4640] stroke-[1.6]" />
        </div>
        <div className="mt-2 text-[12px] text-[#4A4640]">{weather.condition || 'Clima atual'}</div>
        <div className="mt-1 text-[11px] text-[#8C877E]">
          Umidade: {weather.humidity}% • Vento: {weather.wind} km/h
        </div>
      </article>
    );
  }

  const meta = CARD_META[card?.kind ?? ''] ?? { icon: Sparkles, label: 'Calmon' };
  const Icon = meta.icon;
  const lines = (card?.summary || text)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  return (
    <article className="rounded-2xl bg-[#FDFBF7]/95 border border-[#E8E3D9] p-4 shadow-[0_6px_22px_rgba(30,29,27,0.05)]">
      <div className="flex items-center gap-1.5 text-[11.5px] text-[#6E6A63]">
        <Icon className="w-3.5 h-3.5 text-[#D98A6C]" />
        <span className="truncate">{card?.title || meta.label}</span>
        <span className="ml-auto shrink-0 tabular-nums">{time}</span>
      </div>
      <div className="mt-2 flex max-h-[150px] flex-col gap-0.5 overflow-y-auto thin-scroll">
        {lines.slice(0, 8).map((line, index) => (
          <p key={`${index}-${line}`} className="m-0 text-[12.5px] leading-snug text-[#1E1D1B]">
            {line}
          </p>
        ))}
      </div>
      {(card?.linkUrl || card?.sourceLabel) && (
        <div className="mt-2 flex items-center gap-2 border-t border-[#EAE6DF] pt-2">
          {card?.sourceLabel && (
            <span className="truncate text-[10.5px] text-[#8C877E]">{card.sourceLabel}</span>
          )}
          {card?.linkUrl && (
            <a
              href={card.linkUrl}
              target="_blank"
              rel="noreferrer"
              className="ml-auto inline-flex shrink-0 items-center gap-1 text-[10.5px] font-medium text-[#B4765A] hover:underline"
            >
              Abrir <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      )}
      {card?.kind === 'midia' ? <MediaCardPlayer card={card} /> : null}
    </article>
  );
}

export function LiveModePage({
  onExit,
  onOpenSettings,
  onNavigate,
  initialCommand = null,
  onInitialCommandConsumed,
}: LiveModePageProps) {
  const {
    phase,
    muted,
    mode,
    sessionId,
    turns,
    partialTranscript,
    logs,
    queueSize,
    level,
    startedAt,
    error,
    start,
    stop,
    toggleMute,
    finishTurn,
    bargeIn,
    cycleMode,
    sendText,
    sendImage,
  } = useLiveMode({ onNavigate });
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [capturing, setCapturing] = useState<CaptureSource | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [showLogs, setShowLogs] = useState(false);
  const [showVoiceSettings, setShowVoiceSettings] = useState(false);
  const [voicePrefs, setVoicePrefs] = useState<AssistantLivePrefs>(loadAssistantLivePrefs);
  const [micId, setMicId] = useState(getPreferredMicId);
  const [micDevices, setMicDevices] = useState<MicDevice[]>([]);

  // Lista de microfones quando a linha de ajustes rápidos abre (rótulos exigem permissão).
  useEffect(() => {
    if (!showVoiceSettings) return;
    let cancelled = false;
    listMicDevices()
      .then((devices) => {
        if (!cancelled) setMicDevices(devices);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [showVoiceSettings]);

  /** Ajustes rápidos: gravam na mesma preferência lida pelo painel e pelo hook. */
  const updateVoicePref = (patch: Partial<AssistantLivePrefs>) => {
    setVoicePrefs((prev) => {
      const next = { ...prev, ...patch };
      saveAssistantLivePrefs(next);
      return next;
    });
  };
  const [resources, setResources] = useState<SystemResourcesResponse | null>(null);
  const [weather, setWeather] = useState<LiveWeather | null>(null);

  // Widgets reais: recursos do backend (5 s) e clima (10 min, alinhado ao card
  // do assistente que consulta a mesma fonte ao vivo).
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetchSystemResources()
        .then((data) => {
          if (!cancelled) setResources(data);
        })
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetchLiveWeather()
        .then((data) => {
          if (!cancelled) setWeather(data);
        })
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, 10 * 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const cpuPercent = Math.round(resources?.cpu_percent ?? 0);
  const ramPercent = Math.round(resources?.ram_percent ?? 0);
  const diskPercent = Math.round(resources?.disk_percent ?? 0);

  // Comando vindo do wake word: envia uma única vez, quando a escuta está ativa.
  const initialCommandSentRef = useRef(false);
  useEffect(() => {
    if (!initialCommand || initialCommandSentRef.current || phase !== 'listening') return;
    initialCommandSentRef.current = true;
    onInitialCommandConsumed?.();
    void sendText(initialCommand);
  }, [initialCommand, onInitialCommandConsumed, phase, sendText]);

  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  /** Encerra a sessão Live no backend e devolve ao AI Studio. */
  const handleExit = () => {
    void stop();
    onExit();
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleExit();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // handleExit depende de stop/onExit, ambos estáveis
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onExit, stop]);

  const seconds = startedAt ? Math.max(0, Math.floor((nowTick - startedAt) / 1000)) : 0;
  const mins = String(Math.floor(seconds / 60)).padStart(2, '0');
  const secs = String(seconds % 60).padStart(2, '0');
  /** Em erro/encerrado o orbe vira o botão de tentar de novo. */
  const canStart = phase === 'error' || phase === 'closed' || phase === 'idle';
  /** Durante processamento/fala o botão do dock interrompe em vez de encerrar. */
  const turnBusy = phase === 'processing' || phase === 'speaking';
  const modeLabel =
    mode === 'live' ? 'Mãos Livres' : mode === 'discreet' ? 'Discrição' : 'Foco';
  const phaseLabel =
    phase === 'listening'
      ? 'Ouvindo'
      : phase === 'processing'
        ? 'Processando'
        : phase === 'speaking'
          ? 'Falando'
          : phase === 'muted'
            ? 'Em silêncio'
            : phase === 'connecting'
              ? 'Conectando'
              : phase === 'error'
                ? 'Erro'
                : phase === 'closed'
                  ? 'Encerrada'
                  : 'Pronta';
  const hasConversation = turns.some((turn) => turn.role === 'user') || Boolean(partialTranscript);
  /** Respostas do assistente viram cards de contexto, não linhas de chat. */
  const assistantCards = turns.filter((turn) => turn.role === 'assistant').slice(-3);
  const statusDot =
    phase === 'error'
      ? 'bg-[#D95B48]'
      : phase === 'connecting'
        ? 'bg-[#D9A35B]'
        : 'bg-[#3A9B5C]';
  const heading = muted
    ? 'Microfone silenciado'
    : phase === 'connecting'
      ? 'Conectando ao Modo Live…'
      : phase === 'processing'
        ? 'Processando sua fala…'
        : phase === 'speaking'
          ? 'Respondendo…'
          : phase === 'idle'
            ? 'Pronto para ouvir'
            : phase === 'error'
              ? 'Modo Live indisponível'
              : 'Ouvindo em tempo real';
  const subtitle = error
    ? error
    : captureError
      ? captureError
      : muted
      ? 'Clique em Mutar novamente para voltar a falar'
      : phase === 'processing'
        ? 'Transcrevendo e consultando o assistente'
        : phase === 'speaking'
          ? 'Fale para interromper a resposta'
          : phase === 'connecting'
            ? 'Abrindo a sessão de voz com o backend'
            : phase === 'idle'
              ? 'Toque no orbe para falar de novo'
              : 'Pode falar naturalmente a qualquer momento';

  /** O orbe alterna falar/parar quando há sessão (push-to-talk sem botão extra). */
  const orbInteractive = canStart || phase === 'listening';
  const orbTitle =
    phase === 'listening' ? 'Encerrar turno' : canStart ? 'Iniciar o Modo Live' : undefined;
  const handleOrb = () => {
    if (phase === 'listening') finishTurn();
    else if (canStart) void start();
  };

  /** Captura um frame da câmera/tela e envia ao assistente multimodal. */
  const handleCapture = async (source: CaptureSource) => {
    if (capturing) return;
    setCaptureError(null);
    setCapturing(source);
    try {
      const frame = await captureFrame(source);
      await sendImage(
        frame,
        source === 'camera'
          ? 'Descreva o que você vê nesta foto da câmera.'
          : 'Descreva o que você vê nesta captura de tela.'
      );
    } catch (err) {
      setCaptureError(err instanceof Error ? err.message : 'Falha na captura de imagem.');
    } finally {
      setCapturing(null);
    }
  };

  return (
    <div className="h-screen w-screen bg-[#F7F5F0] text-[#1E1D1B] flex flex-col overflow-hidden select-none">
      {/* Top Bar */}
      <header className="px-6 py-3 border-b border-[#EAE6DF] flex items-center justify-between shrink-0 bg-[#F7F5F0]">
        <button
          type="button"
          onClick={handleExit}
          title="Voltar ao AI Studio (Esc)"
          className="flex items-center gap-2.5 hover:opacity-75 transition-opacity cursor-pointer"
        >
          {/* Dotted Starburst Brand Icon */}
          <svg width="20" height="20" viewBox="0 0 24 24" className="text-[#1E1D1B]">
            <circle cx="12" cy="12" r="2" fill="currentColor" />
            <circle cx="12" cy="5" r="1.4" fill="currentColor" />
            <circle cx="12" cy="19" r="1.4" fill="currentColor" />
            <circle cx="5" cy="12" r="1.4" fill="currentColor" />
            <circle cx="19" cy="12" r="1.4" fill="currentColor" />
            <circle cx="7.2" cy="7.2" r="1.1" fill="currentColor" />
            <circle cx="16.8" cy="7.2" r="1.1" fill="currentColor" />
            <circle cx="7.2" cy="16.8" r="1.1" fill="currentColor" />
            <circle cx="16.8" cy="16.8" r="1.1" fill="currentColor" />
          </svg>
          <span className="text-[14px] font-semibold tracking-[-0.01em] text-[#1E1D1B]">
            Calmon Studio
          </span>
        </button>

        <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] shadow-[0_1px_2px_rgba(0,0,0,0.02)] tabular-nums">
          <span className={`w-2 h-2 rounded-full ${statusDot}`} />
          <span>Live • {mins}:{secs}</span>
        </div>
      </header>

      {/* Center Stage */}
      <main className="flex-1 relative flex flex-col items-center justify-center px-6 overflow-hidden">
        {/* Floating Context Cards (Top-Left, Bottom-Left, Top-Right) */}
        {/* Weather Card */}
            <div className="hidden md:block absolute left-[8%] top-[16%] w-[235px] rounded-2xl bg-[#FDFBF7]/95 border border-[#E8E3D9] p-4 shadow-[0_6px_22px_rgba(30,29,27,0.05)]">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#6E6A63]">
                <MapPin className="w-3.5 h-3.5 text-[#7A756C]" />
                <span>Serpins, Portugal</span>
              </div>
              <div className="mt-2 flex items-center gap-2.5">
                <span className="text-[28px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-none">
                  {weather ? `${weather.temperature}°C` : '--°C'}
                </span>
                <CloudSun className="w-6 h-6 text-[#4A4640] stroke-[1.6]" />
              </div>
              <div className="mt-2 text-[12px] text-[#4A4640]">
                {weather?.description ?? 'Clima indisponível'}
              </div>
              <div className="mt-1 text-[11px] text-[#8C877E]">
                Umidade: {weather?.humidity ?? '--'}% • Vento: {weather?.wind ?? '--'} km/h
              </div>
            </div>

            {/* Session Card */}
            <div className="hidden md:block absolute left-[6%] bottom-[21%] w-[235px] rounded-2xl bg-[#FDFBF7]/95 border border-[#E8E3D9] p-4 shadow-[0_6px_22px_rgba(30,29,27,0.05)]">
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#6E6A63]">
                <Radio className="w-3.5 h-3.5 text-[#7A756C]" />
                <span>Sessão Live</span>
              </div>
              <div className="mt-2 text-[13.5px] font-semibold text-[#1E1D1B]">
                Modo {modeLabel}
              </div>
              <div className="mt-0.5 text-[12px] text-[#4A4640]">
                {phaseLabel} • {turns.length} turno(s)
              </div>
              <div className="mt-2 truncate text-[11px] text-[#8C877E]" title={sessionId ?? undefined}>
                {sessionId ?? 'Sessão ainda não aberta'}
              </div>
            </div>

            {/* System Status Card */}
            <div className="hidden md:block absolute right-[8%] top-[16%] w-[235px] rounded-2xl bg-[#FDFBF7]/95 border border-[#E8E3D9] p-4 shadow-[0_6px_22px_rgba(30,29,27,0.05)]">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#1E1D1B] mb-3">
                <Monitor className="w-3.5 h-3.5 text-[#57534E]" />
                <span>Status do Sistema</span>
              </div>

              <div className="flex flex-col gap-2.5">
                <div>
                  <div className="flex items-center justify-between text-[11.5px] mb-1">
                    <span className="text-[#4A4640]">CPU</span>
                    <span className="font-medium text-[#1E1D1B] tabular-nums">{cpuPercent}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#ECE8E0] overflow-hidden">
                    <div className="h-full rounded-full bg-[#B4AEA2]" style={{ width: `${cpuPercent}%` }} />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11.5px] mb-1">
                    <span className="text-[#4A4640]">Memória RAM</span>
                    <span className="font-medium text-[#1E1D1B] tabular-nums">{ramPercent}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#ECE8E0] overflow-hidden">
                    <div className="h-full rounded-full bg-[#B4AEA2]" style={{ width: `${ramPercent}%` }} />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11.5px] mb-1">
                    <span className="text-[#4A4640]">Disco</span>
                    <span className="font-medium text-[#1E1D1B] tabular-nums">{diskPercent}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[#ECE8E0] overflow-hidden">
                    <div className="h-full rounded-full bg-[#B4AEA2]" style={{ width: `${diskPercent}%` }} />
                  </div>
                </div>
              </div>
            </div>

        {/* Respostas do assistente como cards de contexto (desktop) */}
        {assistantCards.length > 0 && (
          <div className="pointer-events-none absolute right-[8%] top-[42%] hidden w-[235px] flex-col gap-2.5 md:flex">
            {assistantCards.map((turn) => (
              <ResponseCard
                key={turn.id}
                text={turn.text}
                at={turn.at}
                card={turn.card}
                onNavigate={onNavigate}
              />
            ))}
          </div>
        )}

        {/* Glowing Live Orb */}
        <div
          className={`relative flex items-center justify-center mb-6 ${orbInteractive ? 'cursor-pointer' : ''}`}
          role={orbInteractive ? 'button' : undefined}
          tabIndex={orbInteractive ? 0 : undefined}
          title={orbTitle}
          onClick={handleOrb}
          onKeyDown={(e) => {
            if (orbInteractive && (e.key === 'Enter' || e.key === ' ')) handleOrb();
          }}
        >
          <div
            className="absolute w-[270px] h-[270px] rounded-full blur-2xl opacity-75 pointer-events-none"
            style={{
              background:
                'radial-gradient(circle, rgba(238,166,134,0.45) 0%, rgba(238,184,158,0.18) 55%, transparent 75%)',
            }}
          />
          <div
            className="relative w-[184px] h-[184px] rounded-full"
            style={{
              background:
                'radial-gradient(circle at 30% 28%, rgba(255,252,248,0.98) 0%, rgba(252,231,216,0.92) 32%, rgba(242,193,167,0.88) 68%, rgba(235,179,152,0.92) 100%)',
              boxShadow:
                'inset -10px -14px 28px rgba(214,142,110,0.32), inset 8px 8px 20px rgba(255,255,255,0.9), 0 18px 45px -10px rgba(217,138,108,0.35)',
              transform: `scale(${1 + Math.min(0.08, level * 0.12)})`,
              transition: 'transform 120ms linear',
            }}
          />
        </div>

        {/* Waveform SVG */}
        <svg
          width="340"
          height="36"
          viewBox="0 0 340 36"
          className={`mb-5 overflow-visible ${phase === 'speaking' ? 'animate-pulse' : ''}`}
          style={{
            transform: `scaleY(${0.55 + level * 1.1})`,
            transformOrigin: 'center',
            transition: 'transform 120ms linear',
          }}
        >
          <path
            d="M 0 18 C 35 18, 55 18, 80 18 C 102 18, 114 8, 130 8 C 146 8, 158 28, 174 28 C 190 28, 202 6, 218 6 C 234 6, 246 24, 264 24 C 282 24, 298 18, 340 18"
            fill="none"
            stroke="#B49F92"
            strokeWidth="1.5"
            strokeLinecap="round"
            opacity={muted ? 0.35 : 0.85}
          />
          <path
            d="M 0 18 C 40 18, 60 22, 85 22 C 105 22, 118 28, 136 28 C 152 28, 162 10, 178 10 C 194 10, 204 26, 222 26 C 238 26, 250 14, 268 14 C 286 14, 302 18, 340 18"
            fill="none"
            stroke="#C9B7AA"
            strokeWidth="1.2"
            strokeLinecap="round"
            opacity={muted ? 0.25 : 0.7}
          />
        </svg>

        {/* Status Pill: alterna Live → Discrição → Foco */}
        <button
          type="button"
          onClick={() => void cycleMode()}
          title="Alternar modo (Live → Discrição → Foco)"
          className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-[#FDFBF7] border border-[#E5E0D6] text-[12px] text-[#4A4640] shadow-[0_1px_2px_rgba(0,0,0,0.02)] hover:border-[#CFC9BD] transition-colors cursor-pointer"
        >
          <span className="w-2 h-2 rounded-full bg-[#D98A6C]" />
          <span>Modo Live • {modeLabel}</span>
        </button>

        {/* Heading & Subtitle */}
        <h1 className="mt-4 text-[26px] font-semibold tracking-[-0.02em] text-[#1E1D1B] text-center">
          {heading}
        </h1>
        <p className="mt-1.5 text-[13px] text-[#7A756C] text-center">{subtitle}</p>

        {/* No mobile não há cards flutuantes: as respostas seguem no fluxo */}
        {assistantCards.length > 0 && (
          <div className="mt-3 flex w-full max-w-[520px] flex-col gap-2 md:hidden">
            {assistantCards.slice(-2).map((turn) => (
              <ResponseCard
                key={turn.id}
                text={turn.text}
                at={turn.at}
                card={turn.card}
                onNavigate={onNavigate}
              />
            ))}
          </div>
        )}

        {/* Painel discreto de conversa; sem conversa, só a linha de comando */}
        {hasConversation ? (
          <section className="mt-5 w-full max-w-[520px] overflow-hidden rounded-2xl border border-[#E8E3D9] bg-[#FDFBF7]/95 shadow-[0_6px_22px_rgba(30,29,27,0.05)]">
            <header className="flex items-center justify-between border-b border-[#EAE6DF] px-4 py-1.5">
              <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#8C877E]">
                Conversa
              </span>
              <div className="flex items-center gap-2">
                {queueSize > 0 && (
                  <span className="text-[10.5px] font-medium text-[#B4765A]">
                    {queueSize} na fila offline
                  </span>
                )}
                <div className="flex items-center gap-1">
                  {onOpenSettings && (
                    <button
                      type="button"
                      onClick={() => setShowVoiceSettings((value) => !value)}
                      aria-expanded={showVoiceSettings}
                      className="rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-[#8C877E] hover:bg-[#EFECE5] hover:text-[#1E1D1B] transition-colors cursor-pointer"
                    >
                      Voz
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowLogs((value) => !value)}
                    aria-expanded={showLogs}
                    className="rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-[#8C877E] hover:bg-[#EFECE5] hover:text-[#1E1D1B] transition-colors cursor-pointer"
                  >
                    {showLogs ? 'Ocultar logs' : 'Logs'}
                  </button>
                </div>
              </div>
            </header>

            {showVoiceSettings && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-[#EAE6DF] px-4 py-2 text-[11px] text-[#4A4640]">
                <select
                  aria-label="Microfone"
                  value={micId}
                  onChange={(event) => {
                    setMicId(event.target.value);
                    setPreferredMicId(event.target.value);
                  }}
                  className="h-6 max-w-[150px] rounded-md border border-[#E5E0D6] bg-white px-1 text-[10.5px] text-[#1E1D1B] focus:border-[#C9C2B6] focus:outline-none"
                >
                  <option value="">Microfone padrão</option>
                  {micDevices.map((device) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label}
                    </option>
                  ))}
                </select>
                {/* Medidor de nível do microfone para calibração rápida */}
                <span className="flex h-3 items-end gap-[2px]" aria-hidden="true" title="Nível do microfone">
                  {[0, 1, 2, 3, 4].map((index) => (
                    <span
                      key={index}
                      className="w-[2px] rounded-sm bg-[#C9B8A4]"
                      style={{
                        height: `${Math.max(15, Math.min(100, level * 100 * (1 + index * 0.3)))}%`,
                      }}
                    />
                  ))}
                </span>
                {(
                  [
                    ['speakReplies', 'Ler respostas'],
                    ['bargeIn', 'Barge-in'],
                    ['continuousListening', 'Escuta contínua'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="switch"
                    aria-checked={voicePrefs[key]}
                    onClick={() => updateVoicePref({ [key]: !voicePrefs[key] } as Partial<AssistantLivePrefs>)}
                    className={`rounded-full border px-2.5 py-1 transition-colors cursor-pointer ${
                      voicePrefs[key]
                        ? 'border-[#CFC9BD] bg-[#EFECE5] text-[#1E1D1B]'
                        : 'border-[#E5E0D6] bg-white text-[#8C877E]'
                    }`}
                  >
                    {label} {voicePrefs[key] ? 'on' : 'off'}
                  </button>
                ))}
                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="ml-auto text-[#8C877E] underline-offset-2 hover:text-[#1E1D1B] hover:underline cursor-pointer"
                  >
                    Mais ajustes
                  </button>
                )}
              </div>
            )}

            <div aria-live="polite" className="max-h-[110px] overflow-y-auto thin-scroll px-4 py-2">
              {showLogs ? (
                <div className="flex flex-col gap-0.5 font-mono text-[10.5px] leading-relaxed text-[#8C877E]">
                  {logs.length === 0 ? (
                    <span>Sem eventos ainda.</span>
                  ) : (
                    logs.slice(-12).map((line, index) => <span key={`${index}-${line}`}>{line}</span>)
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {turns
                    .filter((turn) => turn.role === 'user')
                    .slice(-4)
                    .map((turn) => (
                      <p key={turn.id} className="m-0 text-[12px] leading-snug text-[#4A4640]">
                        <span className="mr-1.5 font-semibold text-[#1E1D1B]">Você:</span>
                        {turn.text}
                      </p>
                    ))}
                  {partialTranscript && (
                    <p className="m-0 text-[12px] italic leading-snug text-[#8C877E]">
                      você: {partialTranscript}…
                    </p>
                  )}
                </div>
              )}
            </div>

            <ComposerForm
              draft={draft}
              onDraftChange={setDraft}
              onSend={(text) => {
                setDraft('');
                void sendText(text);
              }}
              className="border-t border-[#EAE6DF] px-3 py-2"
            />
          </section>
        ) : (
          <ComposerForm
            draft={draft}
            onDraftChange={setDraft}
            onSend={(text) => {
              setDraft('');
              void sendText(text);
            }}
            className="mt-4 w-full max-w-[420px]"
          />
        )}

        {/* Bottom Floating Control Dock */}
        <div className="mt-10 rounded-2xl bg-[#FDFBF7] border border-[#E5E0D6] shadow-[0_8px_28px_rgba(30,29,27,0.08)] p-1.5 flex items-center gap-1.5 flex-wrap justify-center">
          <button
            type="button"
            onClick={() => void toggleMute()}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl border text-[12.5px] font-medium transition-colors cursor-pointer ${
              muted
                ? 'bg-[#EFECE5] border-[#CFC9BD] text-[#1E1D1B]'
                : 'bg-[#FDFBF7] border-[#E8D5C9] text-[#1E1D1B] hover:bg-[#F7F3EE]'
            }`}
          >
            {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            <span>Mutar</span>
          </button>

          <button
            type="button"
            onClick={() => (turnBusy ? void bargeIn() : void finishTurn())}
            disabled={!turnBusy && phase !== 'listening'}
            title={turnBusy ? 'Interromper a resposta' : 'Encerrar o turno de escuta'}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl border text-[12.5px] font-medium transition-colors cursor-pointer disabled:cursor-default disabled:opacity-45 ${
              turnBusy
                ? 'bg-[#FDFBF7] border-[#E8D5C9] text-[#1E1D1B] hover:bg-[#F7F3EE]'
                : 'bg-white border-[#E5E0D6] text-[#1E1D1B] hover:bg-[#F7F5F0]'
            }`}
          >
            <Square className="w-4 h-4" />
            <span>{turnBusy ? 'Interromper' : 'Encerrar turno'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleCapture('camera')}
            disabled={capturing !== null}
            title="Enviar uma foto da câmera para o assistente"
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl border border-[#E5E0D6] bg-white text-[12.5px] font-medium text-[#1E1D1B] transition-colors hover:bg-[#F7F5F0] cursor-pointer disabled:cursor-default disabled:opacity-45"
          >
            <Video className="w-4 h-4" />
            <span>{capturing === 'camera' ? 'Capturando…' : 'Vídeo'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleCapture('screen')}
            disabled={capturing !== null}
            title="Enviar uma captura de tela para o assistente"
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl border border-[#E5E0D6] bg-white text-[12.5px] font-medium text-[#1E1D1B] transition-colors hover:bg-[#F7F5F0] cursor-pointer disabled:cursor-default disabled:opacity-45"
          >
            <Monitor className="w-4 h-4" />
            <span>{capturing === 'screen' ? 'Capturando…' : 'Compartilhar'}</span>
          </button>

          <button
            type="button"
            onClick={handleExit}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#D95B48] hover:bg-[#C64D3B] text-white text-[12.5px] font-medium transition-colors cursor-pointer"
          >
            <PhoneOff className="w-4 h-4" />
            <span>Encerrar</span>
          </button>
        </div>
      </main>
    </div>
  );
}
