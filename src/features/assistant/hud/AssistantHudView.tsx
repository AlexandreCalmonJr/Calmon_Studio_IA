import React, { Suspense, lazy, useState, useEffect, useRef, useCallback } from 'react';
import {
  Mic,
  MicOff,
  Send,
  Paperclip,
  Volume2,
  VolumeX,
  LayoutGrid,
  Sparkles,
  CheckCircle2,
  Clock,
  Cpu,
  Wifi,
  WifiOff,
  FolderPlus,
  X,
  Square,
  ExternalLink,
  ShieldAlert,
  GraduationCap,
  Lock,
  Music2,
  Newspaper,
  History,
  Plus,
  Trash2,
  Undo2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { detectWakeWord } from '../../../services/voice/voiceCompanion';
import { useFocusTrap } from '../../../shared/common/useFocusTrap';
import { usePollingWhileVisible } from '../../../hooks/usePollingWhileVisible';
import { HolographicOrb } from '../mascot/HolographicOrb';
import type { CalmonCoreVisualState } from '../../../services/assistant/core/calmonStateMachine';
import {
  extractWeatherCityFromPrompt,
  fetchCurrentWeatherForAssistant,
} from '../../../services/assistant/hud/assistantWeather';

function mapHudStateToSlimeState(state: AssistantCoreState): CalmonCoreVisualState {
  switch (state) {
    case 'LISTENING':
      return 'LISTENING';
    case 'THINKING':
    case 'PLANNING':
      return 'THINKING';
    case 'EXECUTING':
    case 'WAITING_APPROVAL':
      return 'WORKING';
    case 'SPEAKING':
      return 'SPEAKING';
    case 'ERROR':
      return 'ERROR';
    case 'OFFLINE':
      return 'SLEEPING';
    case 'IDLE':
    default:
      return 'IDLE';
  }
}
import {
  DEFAULT_BRIEFING_STEPS,
  LED_RING_STYLE_OPTIONS,
  advanceBriefingStep,
  detectModeSwitchIntent,
  dockCenterCardToGrid,
  formatPomodoroClock,
  getAssistantStateLabelPt,
  getStoredLedRingStyle,
  isAssistantOnboardingDone,
  markAssistantOnboardingDone,
  saveStoredLedRingStyle,
  stageCardToCenter,
  type AssistantCoreState,
  type AssistantHudCardStage,
  type BriefingStepItem,
  type LedRingStyle,
  type MultimodalHudCard,
} from '../../../services/assistant/hud/assistantHudEngine';
import {
  ASSISTANT_PIN_MAX,
  ASSISTANT_PIN_MESSAGE,
  ASSISTANT_PIN_MIN,
} from '../../../shared/assistant/limits';
import { fetchNotebookFolders, type NotebookFolder } from '../../../services/api/notebooks';
import { fetchAgents, runAgentPlayground } from '../../../services/api/agents';
import { findIntent } from '../../../services/assistant/intents/intentCatalog';
import { useAssistantIdentity } from '../../../context/AssistantIdentityContext';
import type { SystemResourceUsage } from '../../../services/api/system';
import { apiFetch } from '../../../services/chat/sessionTransport';
import { API_BASE } from '../../../services/api/client';
import { subscribecalmonRealtime } from '../../../services/api/brain';
import { getAccountStorageKey } from '../../../services/security/accountScope';
import {
  cancelBrowserSpeech,
  extractTtsAudio,
  isBrowserSpeechAvailable,
  playAudioBase64,
  primeAudioPlayback,
  speakWithBrowserSynthesis,
  stopAudioPlayback,
} from '../../../services/voice/browserSpeech';
import {
  describeMicrophoneError,
  getMicrophoneSupport,
} from '../../../services/voice/microphoneAccess';
import { blobToBase64, pickRecorderMimeType } from '../../../services/assistant/voice/liveAudioStream';
import { transcribeVoiceAudio } from '../../../services/api/companionPhase6';
import { MusicPlayerCard } from '../cards/MusicPlayerCard';
import { extractMusicQuery, isMusicStopCommand } from '../../../services/assistant/music/musicIntent';
import { resolveMusicTrack, type MusicPreview, type MusicTrack } from '../../../services/api/creativeStudio';
import {
  deleteAssistantSession,
  generateAssistantSessionId,
  getAssistantSession,
  getOrCreateAssistantSessionId,
  isValidAssistantSessionId,
  listAssistantSessions,
  storeAssistantSessionId,
  type AssistantSessionSummary,
} from '../../../services/assistant/sessions/assistantSessions';
import { LiveSessionClient } from '../../../services/assistant/voice/liveSessionClient';
import { LocalVoiceCapture } from '../../../services/assistant/voice/localVoiceCapture';
import { detectLiveVoiceCapability } from '../../../services/assistant/voice/liveCapability';
import {
  startLiveVoiceFlow,
  type LiveVoiceCaptureLike,
} from '../../../services/assistant/voice/liveVoiceFlow';
import {
  createBargeInController,
  type BargeInController,
} from '../../../services/assistant/voice/bargeInController';
import {
  DESKTOP_ONLY_MESSAGE,
  DESKTOP_PENDING_MESSAGE,
  drainAutomationOutbox,
  getCalmonDesktopBridge,
} from '../../../services/assistant/automation/automationOutbox';
import { getDesktopBridge } from '../../../services/desktop/desktopBridge';
import type { UacUpdateAction } from '../../../services/desktop/types';
import { Button } from '../../../components/ui';

/** F6-A: aviso quando o provedor ativo não executa ferramentas do Studio. */
const TOOLS_UNAVAILABLE_MESSAGE =
  'Este provedor não executa ferramentas do Studio. Nada foi executado.';
import {
  enqueueOfflinePrompt,
  flushOfflineQueue as flushOfflineQueueService,
  OFFLINE_QUEUE_STORAGE_KEY,
} from '../../../services/assistant/offline/offlineQueue';

// Chunks sob demanda: recharts só é baixado quando o dashboard/lição aparece.
const ExcelGenUiCard = lazy(() =>
  import('../cards/ExcelGenUiCard').then((m) => ({ default: m.ExcelGenUiCard }))
);
const ProfessorLessonChart = lazy(() =>
  import('./ProfessorLessonChart').then((m) => ({ default: m.ProfessorLessonChart }))
);

/** Fallback leve (sem recharts) que preserva as dimensões do cartão real. */
const HudCardFallback: React.FC<{ minHeight?: number }> = ({ minHeight = 120 }) => (
  <div
    className="calmon-hud-spotlight-card"
    aria-busy="true"
    aria-hidden="true"
    style={{ marginBottom: '10px', width: '100%', maxWidth: '540px', minHeight }}
  />
);

export interface MaestroHudResponse {
  reply: string;
  route?: {
    specialistLabelPt?: string;
    reversible?: boolean;
    actionKind?: string;
  };
  card?: MultimodalHudCard;
  disambiguation?: {
    questionPt: string;
    options: string[];
  };
  genUiDashboard?: {
    title: string;
    rowCount: number;
    kpis: Array<{ label: string; value: string }>;
    chartSeries: Array<{ label: string; value: number }>;
    rows?: Array<{ label: string; value: number }>;
  };
  professorLesson?: {
    topic: string;
    subjectPt: string;
    scaffoldingSteps: string[];
    chartTitle: string;
    chartSeries: Array<{ label: string; value: number }>;
    diagramSvg?: string;
    youtubeSearchUrl: string;
    youtubeEmbedUrl?: string;
    youtubeTitle: string;
    quiz: {
      questionPt: string;
      options: string[];
      correctIndex: number;
      explanationPt: string;
      reinforcementHintPt?: string;
    };
  };
  pendingApproval?: {
    id: string;
    titlePt: string;
    dryRunPreviewPt: string;
    actionKind: string;
    status: 'pending' | 'approved' | 'rejected';
    /** Origem da aprovação: automação local ou Control Plane. */
    source?: 'automation' | 'control_plane';
    rule?: { triggerType: string; actionPt: string };
  };
  control?: {
    status: string;
    commandId?: string;
    confidence?: number;
    capabilityId?: string;
    undoId?: string;
  };
  /** F6-A: diz se o provedor ativo executou ferramentas neste turno. */
  llm?: {
    provider?: string;
    model?: string;
    latencyMs?: number;
    toolsUnavailable?: boolean;
    toolsUnavailableReason?: 'provider_not_tool_capable' | 'tools_disabled_by_flag';
  };
  timerSeconds?: number;
  routineTargetTab?: string;
  electronAction?: {
    type: 'openApp' | 'volume' | 'lockWorkstation' | 'mediaKey' | 'wingetInstall' | 'uacRepair';
    target?: string;
    direction?: 'up' | 'down' | 'mute';
    key?: 'next' | 'prev' | 'play_pause';
  };
}

export interface AssistantHudViewProps {
  systemResources: SystemResourceUsage | null;
  pendingApprovalsCount: number;
  onSwitchToStudio: (targetTab?: string) => void;
  onSendToMaestro?: (
    prompt: string,
    onProgress?: (accumulatedText: string) => void,
    context?: { sessionId?: string }
  ) => Promise<string | MaestroHudResponse | void>;
}

function describeCardForSpeech(card: MultimodalHudCard): string {
  const parts: string[] = [];
  if (card.title) parts.push(card.title);
  if (card.summary) parts.push(card.summary);
  if (card.healthMetrics?.length) {
    parts.push(
      `Indicadores: ${card.healthMetrics.map((m) => `${m.label} ${m.value}`).join(', ')}.`
    );
  }
  if (card.deltaText) parts.push(`Variação: ${card.deltaText}.`);
  if (card.sourceLabel) parts.push(`Fonte: ${card.sourceLabel}.`);
  return parts.filter(Boolean).join('. ');
}

function playHudChime(kind: 'activation' | 'step' | 'done', muted: boolean): void {
  if (muted || typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const now = ctx.currentTime;
    const freq = kind === 'activation' ? 660 : kind === 'step' ? 520 : 780;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.035, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.15);
    setTimeout(() => void ctx.close().catch(() => {}), 220);
  } catch {
    // áudio sutil opcional
  }
}

export const AssistantHudView: React.FC<AssistantHudViewProps> = ({
  systemResources,
  pendingApprovalsCount,
  onSwitchToStudio,
  onSendToMaestro,
}) => {
  const { assistantName, setAssistantName } = useAssistantIdentity();
  const [coreState, setCoreState] = useState<AssistantCoreState>(
    typeof navigator !== 'undefined' && !navigator.onLine ? 'OFFLINE' : 'IDLE'
  );
  const [ledStyle, setLedStyle] = useState<LedRingStyle>(() => getStoredLedRingStyle());
  const [hudDensity, setHudDensity] = useState<'focus' | 'full'>(() => {
    try {
      return localStorage.getItem(getAccountStorageKey('calmon_hud_density')) === 'full'
        ? 'full'
        : 'focus';
    } catch {
      return 'focus';
    }
  });
  const isFocusMode = hudDensity === 'focus';

  useEffect(() => {
    const syncPrefs = () => {
      try {
        setHudDensity(localStorage.getItem(getAccountStorageKey('calmon_hud_density')) === 'full' ? 'full' : 'focus');
      } catch {}
      setLedStyle(getStoredLedRingStyle());
      try {
        setMuted(localStorage.getItem(getAccountStorageKey('calmon_hud_muted')) === '1');
      } catch {}
      try {
        setMicPrivacyLocked(localStorage.getItem(getAccountStorageKey('calmon_mic_privacy_locked')) === '1');
      } catch {}
      try {
        setContinuousWakeWord(localStorage.getItem(getAccountStorageKey('calmon_continuous_wake_word')) === '1');
      } catch {}
    };
    syncPrefs();
    window.addEventListener('calmon_hud_prefs_changed', syncPrefs);
    window.addEventListener('storage', syncPrefs);
    return () => {
      window.removeEventListener('calmon_hud_prefs_changed', syncPrefs);
      window.removeEventListener('storage', syncPrefs);
    };
  }, []);

  const toggleHudDensity = () => {
    setHudDensity((prev) => {
      const next = prev === 'focus' ? 'full' : 'focus';
      try {
        localStorage.setItem(getAccountStorageKey('calmon_hud_density'), next);
        window.dispatchEvent(new Event('calmon_hud_prefs_changed'));
      } catch {
        // preferência é só conforto visual; falha de storage não bloqueia o HUD
      }
      return next;
    });
  };
  const [audioLevel, setAudioLevel] = useState(0);
  const [micActive, setMicActive] = useState(false);
  const [muted, setMuted] = useState(() => {
    try {
      return localStorage.getItem(getAccountStorageKey('calmon_hud_muted')) === '1';
    } catch {
      return false;
    }
  });
  const [voiceState, setVoiceState] = useState<'ready' | 'speaking' | 'fallback' | 'error'>('ready');
  const [isSpeakingAudio, setIsSpeakingAudio] = useState(false);
  const [musicTrack, setMusicTrack] = useState<MusicTrack | null>(null);
  const [musicPreviews, setMusicPreviews] = useState<MusicPreview[]>([]);
  const [musicStatus, setMusicStatus] = useState<'idle' | 'loading' | 'playing' | 'error'>('idle');
  const [musicError, setMusicError] = useState<string | null>(null);
  const [identityConfirmed, setIdentityConfirmed] = useState(false);
  const [inputText, setInputText] = useState('');
  const [liveUserTranscript, setLiveUserTranscript] = useState('');
  const [liveAssistantCaption, setLiveAssistantCaption] = useState(
    `Olá! Sou o ${assistantName}. Diga "Bom dia" para seu resumo ou peça qualquer tarefa.`
  );
  // A3 — sessão/histórico do HUD.
  const [activeSessionId, setActiveSessionId] = useState<string>(() =>
    getOrCreateAssistantSessionId()
  );
  const seenNotificationIdsRef = useRef(new Set<string>());
  const [sessions, setSessions] = useState<AssistantSessionSummary[]>([]);
  const [showSessionPanel, setShowSessionPanel] = useState(false);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [briefingSteps, setBriefingSteps] = useState<BriefingStepItem[]>(DEFAULT_BRIEFING_STEPS);
  const [showBriefingSteps, setShowBriefingSteps] = useState(false);
  const [cardStage, setCardStage] = useState<AssistantHudCardStage>({
    spotlightCard: null,
    dockedCards: [],
  });
  const [nowClock, setNowClock] = useState(() => new Date());
  const [showOnboarding, setShowOnboarding] = useState(() => !isAssistantOnboardingDone());
  const [onboardingStep, setOnboardingStep] = useState<1 | 2 | 3>(1);
  const [onboardingNameDraft, setOnboardingNameDraft] = useState(assistantName);
  const [testingVoice, setTestingVoice] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [activeSpecialist, setActiveSpecialist] = useState<{
    label: string;
    reversible: boolean;
  } | null>(null);
  const [agentInteractionLog, setAgentInteractionLog] = useState<
    { role: 'assistant' | 'agent' | 'user'; text: string }[]
  >([]);
  const cancelAgentRef = useRef(false);
  const [disambiguation, setDisambiguation] = useState<MaestroHudResponse['disambiguation'] | null>(
    null
  );
  const [genUiDashboard, setGenUiDashboard] = useState<MaestroHudResponse['genUiDashboard'] | null>(
    null
  );
  const [professorLesson, setProfessorLesson] = useState<MaestroHudResponse['professorLesson'] | null>(
    null
  );
  const [quizSelectedIdx, setQuizSelectedIdx] = useState<number | null>(null);
  const [pendingApproval, setPendingApproval] = useState<MaestroHudResponse['pendingApproval'] | null>(
    null
  );
  const [pendingElectronAction, setPendingElectronAction] = useState<
    MaestroHudResponse['electronAction'] | null
  >(null);
  const [controlAction, setControlAction] = useState<MaestroHudResponse['control'] | null>(null);
  const [pairingCodeBox, setPairingCodeBox] = useState<{ code: string; url: string } | null>(null);
  const [pairingQrDataUrl, setPairingQrDataUrl] = useState('');
  const [folders, setFolders] = useState<NotebookFolder[]>([]);
  const [activeFolder, setActiveFolder] = useState<NotebookFolder | null>(null);
  const [pomodoroSeconds, setPomodoroSeconds] = useState(25 * 60);
  const [pomodoroRunning, setPomodoroRunning] = useState(false);
  const [micPrivacyLocked, setMicPrivacyLocked] = useState(() => {
    try {
      return localStorage.getItem(getAccountStorageKey('calmon_mic_privacy_locked')) === '1';
    } catch {
      return false;
    }
  });
  const [continuousWakeWord, setContinuousWakeWord] = useState(() => {
    try {
      return localStorage.getItem(getAccountStorageKey('calmon_continuous_wake_word')) === '1';
    } catch {
      return false;
    }
  });
  const [pinVaultLocked, setPinVaultLocked] = useState(false);
  const [showPinSetup, setShowPinSetup] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinStatusMsg, setPinStatusMsg] = useState<string | null>(null);
  const pinDialogRef = useRef<HTMLFormElement>(null);
  const onboardingDialogRef = useRef<HTMLDivElement>(null);
  // Evita repetir o aviso “aguardando app desktop” a cada ciclo de drain.
  const desktopPendingNotified = useRef(false);

  useFocusTrap({
    isOpen: showPinSetup || pinVaultLocked,
    containerRef: pinDialogRef,
    onClose: pinVaultLocked ? undefined : () => setShowPinSetup(false),
  });

  useFocusTrap({
    isOpen: showOnboarding,
    containerRef: onboardingDialogRef,
    onClose: () => {
      markAssistantOnboardingDone();
      setShowOnboarding(false);
    },
  });

  useEffect(() => {
    void fetchNotebookFolders()
      .then((list: NotebookFolder[]) => {
        setFolders(list);
        if (list.length > 0 && !activeFolder) {
          setActiveFolder(list[0]);
        }
      })
      .catch(() => {
        // modo sem autenticação / offline
      });
  }, []);

  useEffect(() => {
    if (!pomodoroRunning) return;
    const t = setInterval(() => {
      setPomodoroSeconds((prev) => {
        if (prev <= 1) {
          setPomodoroRunning(false);
          playHudChime('done', muted);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [muted, pomodoroRunning]);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioRafRef = useRef<number>(0);
  // Fallback sem SpeechRecognition (WebView2): MediaRecorder → /voice/transcribe.
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const playbackAudioRef = useRef<HTMLAudioElement | null>(null);
  const speechSessionRef = useRef<number>(0);
  const recognitionRef = useRef<{ stop?: () => void } | null>(null);
  // F3 — transporte de voz ativo e recursos do modo Live.
  const [voiceTransport, setVoiceTransport] = useState<'live' | 'webspeech'>('webspeech');
  const liveClientRef = useRef<LiveSessionClient | null>(null);
  const liveCaptureRef = useRef<LiveVoiceCaptureLike | null>(null);
  // F3/PR10 — barge-in: monitora a fala do usuário enquanto o TTS toca.
  const bargeInControllerRef = useRef<BargeInController | null>(null);
  const resumeListeningRef = useRef<(() => void) | null>(null);
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const offlineFlushRef = useRef(false);

  // Reenvia a fila offline respeitando a conta atual. Itens que falharem
  // continuam salvos para a próxima tentativa (não descartamos dados).
  const flushOfflineQueue = useCallback(async () => {
    if (offlineFlushRef.current) return;
    offlineFlushRef.current = true;
    try {
      const storageKey = getAccountStorageKey(OFFLINE_QUEUE_STORAGE_KEY);
      const result = await flushOfflineQueueService({
        storage: localStorage,
        storageKey,
        enqueue: async (entry) => {
          const qRes = await apiFetch(`${API_BASE}/assistant/offline/queue`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ entityType: 'nota', payload: entry }),
          });
          if (!qRes.ok) return null;
          const qData = (await qRes.json()) as { item?: { id?: string } };
          return qData.item?.id ?? null;
        },
        markSynced: async (ids) => {
          await apiFetch(`${API_BASE}/assistant/offline/sync`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids }),
          });
        },
      });
      if (result.synced > 0) {
        setLiveAssistantCaption(
          `Conexão restabelecida. ${result.synced} item(ns) sincronizado(s) com o Cérebro.`
        );
      }
    } catch {
      // storage inválido ou indisponível: mantém a fila para depois
    } finally {
      offlineFlushRef.current = false;
    }
  }, []);

  // Relógio do topo: poll de 30 s pausado com a página oculta.
  usePollingWhileVisible(() => setNowClock(new Date()), 30_000);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      setCoreState((prev) => (prev === 'OFFLINE' ? 'IDLE' : prev));
      void flushOfflineQueue();
    };
    const handleOffline = () => {
      setIsOnline(false);
      setCoreState('OFFLINE');
    };
    // Se o app abrir já online (ex.: recarregou depois de ficar offline),
    // tenta escoar a fila pendente uma vez.
    if (typeof navigator === 'undefined' || navigator.onLine) {
      void flushOfflineQueue();
    }
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [flushOfflineQueue]);

  const refreshAssistantSessions = useCallback(async () => {
    const list = await listAssistantSessions(30);
    setSessions(list);
  }, []);

  useEffect(() => {
    void refreshAssistantSessions();
  }, [refreshAssistantSessions]);

  // A5 — processa ações de dispositivo disparadas por automações aprovadas.
  // Sem bridge desktop (navegador puro) as ações continuam pendentes.
  const drainOutbox = useCallback(async () => {
    const result = await drainAutomationOutbox();
    if (result.executed > 0) {
      desktopPendingNotified.current = false;
      setLiveAssistantCaption(
        `Automação executada no dispositivo (${result.executed} ação(ões)).`
      );
      return;
    }
    if (result.desktopUnavailable && !desktopPendingNotified.current) {
      desktopPendingNotified.current = true;
      console.info(
        JSON.stringify({ event: 'assistant.desktop_unavailable', reason: 'outbox_pending' })
      );
      setLiveAssistantCaption(
        'Há ações aguardando o app desktop para serem executadas.'
      );
    }
  }, []);

  // Drain imediato ao montar + poll de 60 s pausado com a página oculta.
  usePollingWhileVisible(() => void drainOutbox(), 60_000, { immediate: true });

  const startNewAssistantSession = useCallback(() => {
    const id = generateAssistantSessionId();
    storeAssistantSessionId(id);
    setActiveSessionId(id);
    setLiveUserTranscript('');
    setLiveAssistantCaption('Nova conversa iniciada. Pode falar ou digitar seu pedido.');
    setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
    setShowSessionPanel(false);
  }, [isOnline]);

  const openAssistantSession = useCallback(async (sessionId: string) => {
    if (!isValidAssistantSessionId(sessionId)) return;
    setActiveSessionId(sessionId);
    storeAssistantSessionId(sessionId);
    setShowSessionPanel(false);
    setSessionBusy(true);
    const detail = await getAssistantSession(sessionId, 200);
    setSessionBusy(false);
    if (!detail) return;
    const lastUser = [...detail.messages].reverse().find((m) => m.role === 'user');
    const lastAssistant = [...detail.messages].reverse().find((m) => m.role === 'assistant');
    setLiveUserTranscript(lastUser?.content.slice(0, 240) || '');
    if (lastAssistant?.content) {
      setLiveAssistantCaption(lastAssistant.content);
      setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
    }
  }, [isOnline]);

  const removeAssistantSession = useCallback(
    async (sessionId: string, event?: React.MouseEvent) => {
      event?.stopPropagation();
      setSessionBusy(true);
      const deleted = await deleteAssistantSession(sessionId);
      if (deleted) {
        setSessions((prev) => prev.filter((item) => item.id !== sessionId));
        if (sessionId === activeSessionId) startNewAssistantSession();
      }
      setSessionBusy(false);
    },
    [activeSessionId, startNewAssistantSession]
  );

  const applyAudioDucking = useCallback((active: boolean) => {
    try {
      const enabled = localStorage.getItem(getAccountStorageKey('calmon_audio_ducking')) !== '0';
      if (!enabled) return;
      const bridge = getDesktopBridge();
      if (!bridge.isDesktop) return;
      void bridge.setAudioDucking(active).catch(() => {
        // fallback silencioso
      });
    } catch {
      // fallback silencioso
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    speechSessionRef.current += 1;
    if (bargeInControllerRef.current) {
      bargeInControllerRef.current.stop();
      bargeInControllerRef.current = null;
    }
    if (playbackAudioRef.current) {
      playbackAudioRef.current.pause();
      playbackAudioRef.current.src = '';
      playbackAudioRef.current = null;
    }
    stopAudioPlayback();
    cancelBrowserSpeech();
    applyAudioDucking(false);
    setIsSpeakingAudio(false);
    setVoiceState((prev) => (prev === 'speaking' ? 'ready' : prev));
  }, [applyAudioDucking]);

  // F3/PR10 — liga o monitor de barge-in somente durante a fala do assistente.
  const startBargeInMonitor = useCallback(() => {
    if (!detectLiveVoiceCapability().available) return;
    if (bargeInControllerRef.current?.isActive) return;
    const controller = createBargeInController({
      stopAudio: () => stopSpeaking(),
      notifyLive: () => {
        const client = liveClientRef.current;
        if (client?.connected) void client.bargeIn();
      },
      resumeListening: () => resumeListeningRef.current?.(),
    });
    bargeInControllerRef.current = controller;
    void controller.start().then((started) => {
      if (!started && bargeInControllerRef.current === controller) {
        bargeInControllerRef.current = null;
      }
    });
  }, [stopSpeaking]);

  const speakHudText = useCallback(
    async (text: string) => {
      if (muted || !text.trim()) {
        // Sem fala: evita o núcleo travado em "Falando".
        setCoreState((prev) => (prev === 'SPEAKING' ? (isOnline ? 'IDLE' : 'OFFLINE') : prev));
        return;
      }
      stopSpeaking();
      const sessionId = speechSessionRef.current;
      let usedFallback = false;
      try {
        const engine =
          localStorage.getItem(getAccountStorageKey('calmon_unified_tts_engine')) ||
          'google_chirp3';
        const voice =
          localStorage.getItem(getAccountStorageKey('calmon_unified_tts_voice')) ||
          'pt-BR-Chirp3-HD-Aoede';
        const speedVal = Number(
          localStorage.getItem(getAccountStorageKey('calmon_unified_tts_speed')) || '1'
        );
        const speed = Number.isFinite(speedVal) && speedVal >= 0.75 && speedVal <= 1.35 ? speedVal : 1;

        const sentences = text
          .slice(0, 1200)
          .split(/(?<=[.!?])\s+/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (sentences.length === 0) return;

        applyAudioDucking(true);
        setIsSpeakingAudio(true);
        setVoiceState('speaking');
        setCoreState('SPEAKING');
        startBargeInMonitor();

        for (const sentence of sentences) {
          if (speechSessionRef.current !== sessionId) return;
          let handled = false;
          try {
            const res = await apiFetch(`${API_BASE}/voice/tts`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ model: engine, voice, text: sentence }),
            });
            if (res.ok) {
              const { audioBase64, mimeType } = extractTtsAudio(await res.json());
              if (audioBase64) {
                // WebAudio desbloqueado por gesto reproduz sem esbarrar na
                // política de autoplay; o elemento <audio> fica como reserva.
                handled = await playAudioBase64(audioBase64, mimeType, speed);
                if (!handled) {
                  handled = await new Promise<boolean>((resolve) => {
                    const audio = new Audio(`data:${mimeType};base64,${audioBase64}`);
                    audio.playbackRate = speed;
                    playbackAudioRef.current = audio;
                    audio.onended = () => resolve(true);
                    audio.onerror = () => resolve(false);
                    void audio.play().catch(() => resolve(false));
                  });
                }
              }
            }
          } catch {
            handled = false;
          }
          if (speechSessionRef.current !== sessionId) return;
          if (!handled) {
            // Servidor sem áudio, erro HTTP ou bloqueio de autoplay:
            // garante a fala com a voz nativa do sistema.
            usedFallback = true;
            setVoiceState('fallback');
            await speakWithBrowserSynthesis(sentence, { rate: speed });
          }
        }

        if (speechSessionRef.current === sessionId) {
          applyAudioDucking(false);
          setIsSpeakingAudio(false);
          if (bargeInControllerRef.current) {
            bargeInControllerRef.current.stop();
            bargeInControllerRef.current = null;
          }
          setVoiceState(isBrowserSpeechAvailable() ? (usedFallback ? 'fallback' : 'ready') : 'error');
          setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        }
      } catch {
        applyAudioDucking(false);
        setIsSpeakingAudio(false);
        if (bargeInControllerRef.current) {
          bargeInControllerRef.current.stop();
          bargeInControllerRef.current = null;
        }
        if (speechSessionRef.current === sessionId) {
          await speakWithBrowserSynthesis(text.slice(0, 800), { rate: 1 });
          setVoiceState(isBrowserSpeechAvailable() ? 'fallback' : 'error');
          setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        }
      }
    },
    [applyAudioDucking, isOnline, muted, startBargeInMonitor, stopSpeaking]
  );

  const deliverHudNotification = useCallback(
    (notification: { id?: string; title?: string; body?: string }) => {
      const id = String(notification.id || '');
      if (!id || seenNotificationIdsRef.current.has(id)) return;
      seenNotificationIdsRef.current.add(id);
      const title = String(notification.title || 'Calmon');
      const body = String(notification.body || '').trim();
      if (body) {
        setLiveAssistantCaption(`${title}: ${body}`);
        void speakHudText(`${title}. ${body}`);
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          new Notification(title, { body });
        }
      }
      void apiFetch(`${API_BASE}/assistant/notifications/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      }).catch(() => undefined);
    },
    [speakHudText]
  );

  const refreshHudNotifications = useCallback(async () => {
    try {
      const response = await apiFetch(`${API_BASE}/assistant/notifications?status=unread&limit=50`);
      if (!response.ok) return;
      const result = (await response.json()) as { notifications?: Array<{ id: string; title: string; body: string }> };
      result.notifications?.forEach(deliverHudNotification);
    } catch {
      // A conexão pode estar offline; a próxima consulta recupera notificações persistidas.
    }
  }, [deliverHudNotification]);

  useEffect(() => {
    const unsubscribe = subscribecalmonRealtime((event) => {
      if (event.type === 'assistant_notification') deliverHudNotification(event.payload || {});
    });
    void refreshHudNotifications();
    return unsubscribe;
  }, [deliverHudNotification, refreshHudNotifications]);

  // Poll de 30 s pausado com a página oculta; o WebSocket em tempo real segue ativo.
  usePollingWhileVisible(() => void refreshHudNotifications(), 30_000);

  useEffect(() => {
    const today = new Date().toDateString();
    const last = localStorage.getItem(getAccountStorageKey('calmon_last_briefing_day'));
    if (last === today) return;
    const timer = window.setTimeout(async () => {
      localStorage.setItem(getAccountStorageKey('calmon_last_briefing_day'), today);
      const greeting = `Bom dia. Sou o ${assistantName}. Em que posso te ajudar hoje?`;
      setLiveAssistantCaption(greeting);
      void speakHudText(greeting);
      if (isOnline) {
        try {
          const snapshot = await fetchCurrentWeatherForAssistant();
          if (snapshot) {
            const weather = `Agora em ${snapshot.locationLabel} estão ${snapshot.temperature} graus.`;
            setLiveAssistantCaption(weather);
            void speakHudText(weather);
          }
        } catch {
          // ignore
        }
      }
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [assistantName, isOnline, speakHudText]);

  const stopMusic = useCallback(
    (announce = true) => {
      setMusicTrack(null);
      setMusicPreviews([]);
      setMusicStatus('idle');
      setMusicError(null);
      if (announce) {
        const message = 'Música pausada.';
        setLiveAssistantCaption(message);
        void speakHudText(message);
      }
      // Garante que o núcleo volte ao repouso mesmo com o assistente mudo
      // (sem áudio, `speakHudText` retorna sem atualizar o estado).
      setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
    },
    [isOnline, speakHudText]
  );

  const playMusic = useCallback(
    async (query: string) => {
      setMusicStatus('loading');
      setMusicError(null);
      setMusicTrack(null);
      setMusicPreviews([]);
      setCoreState('EXECUTING');
      setLiveAssistantCaption(`Procurando "${query}" no YouTube...`);
      try {
        const resolved = await resolveMusicTrack(query);
        const track = resolved.track;
        setMusicTrack(track);
        setMusicPreviews(resolved.previews);
        setMusicStatus('playing');
        setCoreState('SPEAKING');
        const caption =
          track.playbackBlocked && resolved.previews.length > 0
            ? `O YouTube pediu login nesta rede. Tocando uma prévia de ${track.title}, de ${track.author}, pelo Deezer.`
            : `Tocando ${track.title}, de ${track.author}.`;
        setLiveAssistantCaption(caption);
        void speakHudText(caption);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Não consegui tocar essa música agora.';
        setMusicStatus('error');
        setMusicError(message);
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        setLiveAssistantCaption(message);
        void speakHudText(message);
      }
    },
    [isOnline, speakHudText]
  );

  const readCard = useCallback(
    (card: MultimodalHudCard) => {
      const text = describeCardForSpeech(card);
      if (!text) return;
      setLiveAssistantCaption(text);
      void speakHudText(text);
    },
    [speakHudText]
  );

  const readAllCards = useCallback(() => {
    const all = [cardStage.spotlightCard, ...cardStage.dockedCards].filter(
      Boolean
    ) as MultimodalHudCard[];
    if (all.length === 0) {
      const message = 'Nenhum cartão na tela agora.';
      setLiveAssistantCaption(message);
      void speakHudText(message);
      return;
    }
    const text = all.map(describeCardForSpeech).join(' ... ');
    setLiveAssistantCaption(text);
    void speakHudText(text);
  }, [cardStage, speakHudText]);

  const stopAudioMonitor = useCallback(() => {
    // Gravação do fallback (WebView2): descarta o turno. O caminho de envio
    // anula a ref antes de chamar stopAudioMonitor para transcrever.
    if (mediaRecorderRef.current) {
      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      recorder.onstop = null;
      try {
        recorder.stop();
      } catch {
        // já parado
      }
    }
    if (liveCaptureRef.current) {
      try {
        liveCaptureRef.current.cancel();
      } catch {}
      liveCaptureRef.current = null;
    }
    if (audioRafRef.current) {
      cancelAnimationFrame(audioRafRef.current);
      audioRafRef.current = 0;
    }
    if (recognitionRef.current?.stop) {
      try {
        recognitionRef.current.stop();
      } catch {}
      recognitionRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setAudioLevel(0);
    setVoiceTransport('webspeech');
    setMicActive(false);
  }, []);

  useEffect(() => {
    if (micPrivacyLocked && micActive) {
      stopAudioMonitor();
      setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
    }
  }, [micPrivacyLocked, micActive, isOnline, stopAudioMonitor]);

  useEffect(() => {
    return () => {
      stopAudioMonitor();
      stopSpeaking();
      liveClientRef.current?.dispose();
      liveClientRef.current = null;
      bargeInControllerRef.current?.stop();
      bargeInControllerRef.current = null;
    };
  }, [stopAudioMonitor, stopSpeaking]);

  const runDemoOrLivePrompt = useCallback(
    async (rawPrompt: string) => {
      const text = rawPrompt.trim();
      if (!text) return;

      stopSpeaking();
      const normalized = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (/\bestudio (de )?(imagem|video|musica|criativo)\b/.test(normalized) || /\bcreative studio\b/.test(normalized)) {
        onSwitchToStudio('creative_studio');
        return;
      }
      if (/\bestudio (de )?apps?\b/.test(normalized) || /\bapp builder\b/.test(normalized)) {
        onSwitchToStudio('app_builder');
        return;
      }
      if (/\bhub (de )?estudios\b/.test(normalized)) {
        onSwitchToStudio('studios_hub');
        return;
      }

      const switchIntent = detectModeSwitchIntent(text, assistantName);
      if (switchIntent === 'studio') {
        onSwitchToStudio('chat');
        return;
      }

      setLiveUserTranscript(text);
      setInputText('');
      setCoreState('THINKING');

      // Gestos do usuário (enviar/clicar) liberam a reprodução de áudio no
      // navegador, permitindo manter a voz neural em vez da voz nativa.
      primeAudioPlayback();

      if (isMusicStopCommand(text)) {
        stopMusic();
        return;
      }

      const musicQuery = extractMusicQuery(text);
      if (musicQuery) {
        await playMusic(musicQuery);
        return;
      }

      const lower = text.toLowerCase();

      // Onda 1: respostas rápidas locais para o assistente pessoal.
      if (/\b(que horas|hora agora|horário)\b/.test(lower)) {
        const spoken = `Agora são ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.`;
        setCoreState('SPEAKING');
        setLiveAssistantCaption(spoken);
        void speakHudText(spoken);
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        return;
      }

      if (/\b(que dia|data de hoje|dia de hoje)\b/.test(lower)) {
        const spoken = `Hoje é ${new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })}.`;
        setCoreState('SPEAKING');
        setLiveAssistantCaption(spoken);
        void speakHudText(spoken);
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        return;
      }

      if (/\b(notícias|ultimas notícias|manchetes)\b/.test(lower)) {
        setCoreState('EXECUTING');
        setLiveAssistantCaption('Buscando notícias...');
        try {
          const res = await apiFetch(`${API_BASE}/assistant/command`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: 'quais as notícias de hoje' }),
          });
          if (res.ok) {
            const json = (await res.json()) as { reply?: string };
            const spoken = json.reply?.trim() || 'Não consegui obter notícias agora.';
            setCoreState('SPEAKING');
            setLiveAssistantCaption(spoken);
            void speakHudText(spoken);
          } else {
            throw new Error('news failed');
          }
        } catch {
          const spoken = 'Não consegui buscar notícias agora.';
          setCoreState('ERROR');
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
        }
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        return;
      }

      if (/\b(onde estou|minha localização|localização atual)\b/.test(lower)) {
        setCoreState('EXECUTING');
        setLiveAssistantCaption('Obtendo sua localização...');
        if (!navigator.geolocation) {
          const spoken = 'Geolocalização não disponível neste dispositivo.';
          setCoreState('ERROR');
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
          setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
          return;
        }
        navigator.geolocation.getCurrentPosition(
          async (position) => {
            const { latitude, longitude } = position.coords;
            try {
              const wRes = await fetch(
                `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current_weather=true`,
                { signal: AbortSignal.timeout(4000) }
              );
              if (wRes.ok) {
                const wJson = (await wRes.json()) as { current_weather?: { temperature?: number; windspeed?: number } };
                const temp = wJson.current_weather?.temperature;
                const spoken = `Você está em latitude ${latitude.toFixed(2)}, longitude ${longitude.toFixed(2)}. ${temp !== undefined ? `Agora estão ${temp} graus.` : ''}`;
                setCoreState('SPEAKING');
                setLiveAssistantCaption(spoken);
                void speakHudText(spoken);
              }
            } catch {
              const spoken = `Você está em latitude ${latitude.toFixed(2)}, longitude ${longitude.toFixed(2)}.`;
              setCoreState('SPEAKING');
              setLiveAssistantCaption(spoken);
              void speakHudText(spoken);
            }
            setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
          },
          () => {
            const spoken = 'Não consegui acessar sua localização. Verifique as permissões.';
            setCoreState('ERROR');
            setLiveAssistantCaption(spoken);
            void speakHudText(spoken);
            setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
          }
        );
        return;
      }

      if (/\b(clima|previsão do tempo|tempo agora)\b/.test(lower)) {
        setCoreState('EXECUTING');
        setLiveAssistantCaption('Consultando o clima agora...');
        try {
          const explicitCity = extractWeatherCityFromPrompt(text);
          const snapshot = await fetchCurrentWeatherForAssistant(explicitCity);
          if (snapshot) {
            const spoken = `Agora em ${snapshot.locationLabel} estão ${snapshot.temperature} graus, com vento de ${snapshot.windspeed ?? '--'} quilômetros por hora.`;
            setCoreState('SPEAKING');
            setLiveAssistantCaption(spoken);
            void speakHudText(spoken);
          } else {
            throw new Error('weather failed');
          }
        } catch {
          const spoken = 'Não consegui consultar o clima agora.';
          setCoreState('ERROR');
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
        }
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        return;
      }

      if (/\b(lembrete|lembrar)\b/.test(lower)) {
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
          void Notification.requestPermission();
        }
        if (!isOnline) {
          enqueueOfflinePrompt(localStorage, getAccountStorageKey(OFFLINE_QUEUE_STORAGE_KEY), text);
          const spoken = 'Estou offline. Salvei seu pedido e vou sincronizar assim que a conexão voltar.';
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
          setCoreState('OFFLINE');
          return;
        }
        try {
          const response = await apiFetch(`${API_BASE}/assistant/command`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt: text }),
          });
          const result = (await response.json().catch(() => ({}))) as { reply?: string; handled?: boolean };
          if (!response.ok) throw new Error('request failed');
          const spoken = result.reply?.trim() || 'Pedido de lembrete processado.';
          setCoreState('SPEAKING');
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
        } catch {
          const spoken = 'Não consegui salvar o lembrete agora. O pedido foi mantido na fila offline.';
          enqueueOfflinePrompt(localStorage, getAccountStorageKey(OFFLINE_QUEUE_STORAGE_KEY), text);
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
          setCoreState('ERROR');
        }
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        return;
      }

      // Onda 2: acesso rápido aos agentes criados.
      if (/\b(abrir agente|abrir especialista)\b/.test(lower)) {
        const roleMatch = lower.match(/\b(?:agente|especialista)\s+([a-z0-9_-]+)/);
        const spoken = roleMatch
          ? `Abrindo o agente ${roleMatch[1]}.`
          : 'Abrindo a central de agentes.';
        setCoreState('SPEAKING');
        setLiveAssistantCaption(spoken);
        void speakHudText(spoken);
        onSwitchToStudio('agents');
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        return;
      }

      if (/\b(listar agentes|meus agentes|agentes criados)\b/.test(lower)) {
        setCoreState('EXECUTING');
        try {
          const agents = await fetchAgents();
          const names = agents.map((agent) => agent.name || agent.role).filter(Boolean);
          const spoken =
            names.length > 0
              ? `Você tem ${names.length} agente(s): ${names.join(', ')}.`
              : 'Nenhum agente criado ainda.';
          setCoreState('SPEAKING');
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
        } catch {
          const spoken = 'Não consegui carregar seus agentes agora.';
          setCoreState('ERROR');
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
        }
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        return;
      }

      const agentMatch = lower.match(/\b(?:agente|especialista)\s+([a-z0-9_-]+)/);
      if (agentMatch) {
        const originalRole = agentMatch[1];
        let role = originalRole;
        try {
          const availableAgents = await fetchAgents();
          const matched = availableAgents.find(
            (agent) =>
              agent.role.toLowerCase() === role.toLowerCase() ||
              (agent.name || '').toLowerCase() === role.toLowerCase() ||
              (agent.handle || '').toLowerCase() === role.toLowerCase() ||
              (agent.proper_name || '').toLowerCase() === role.toLowerCase()
          );
          if (!matched) {
            const names = availableAgents.map((agent) => agent.proper_name || agent.name || agent.role).filter(Boolean);
            const spoken =
              names.length > 0
                ? `Agente ${role} não encontrado. Agentes disponíveis: ${names.join(', ')}.`
                : 'Nenhum agente disponível no momento.';
            setCoreState('SPEAKING');
            setLiveAssistantCaption(spoken);
            void speakHudText(spoken);
            setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
            return;
          }
          role = matched.role;
        } catch {
          const spoken = 'Não consegui carregar seus agentes agora.';
          setCoreState('ERROR');
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
          setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
          return;
        }
        const task = text.replace(new RegExp(`(?:agente|especialista)\\s+${originalRole}`, 'i'), '').trim();
        if (!task) {
          const spoken = `Qual tarefa você quer executar com o agente ${role}?`;
          setCoreState('SPEAKING');
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
          setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
          return;
        }
        const sensitive = /\b(delete|remover|apagar|deploy|push|commit)\b/i.test(task);
        if (sensitive && !window.confirm(`O agente ${role} vai executar uma ação sensível. Continuar?`)) {
          const spoken = 'Ação cancelada pelo usuário.';
          setCoreState('SPEAKING');
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
          setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
          return;
        }

        cancelAgentRef.current = false;
        setAgentInteractionLog((prev) => [...prev.slice(-19), { role: 'user', text: `${role}: ${task}` }]);
        const recentMemory = agentInteractionLog
          .slice(-4)
          .map((entry) => `${entry.role}: ${entry.text}`)
          .join(' | ');
        const taskWithMemory = recentMemory ? `${task}\nContexto recente: ${recentMemory}` : task;

        setActiveSpecialist({ label: role, reversible: true });
        setCoreState('EXECUTING');
        setLiveAssistantCaption(`Maestro delegando para ${role}... (status: executando)`);
        try {
          if (onSendToMaestro) {
            const result = await onSendToMaestro(
              `Use o agente ${role} para: ${taskWithMemory}`,
              (accumulated) => {
                if (!accumulated) return;
                setCoreState('SPEAKING');
                setLiveAssistantCaption(`${role}: ${accumulated}`);
              },
              { sessionId: activeSessionId }
            );
            if (cancelAgentRef.current) {
              setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
              return;
            }
            void refreshAssistantSessions();
            if (result && typeof result === 'object' && result.pendingApproval) {
              setPendingApproval(result.pendingApproval);
              setCoreState('WAITING_APPROVAL');
              return;
            }
            const baseReply =
              (typeof result === 'string' && result.trim()) ||
              (result && typeof result === 'object' && result.reply?.trim()) ||
              `${role} concluiu a tarefa.`;
            const spoken = `${role}: ${baseReply}. Resumo concluído.`;
            setAgentInteractionLog((prev) => [...prev.slice(-19), { role: 'agent', text: `${role}: ${baseReply}` }]);
            setCoreState('SPEAKING');
            setLiveAssistantCaption(spoken);
            void speakHudText(spoken);

            const delegationMatch = baseReply.match(/(?:chamar|usar)\s+agente\s+([a-z0-9_-]+)\s*[:\-]\s*(.+)/i);
            if (delegationMatch && onSendToMaestro) {
              const nextRole = delegationMatch[1];
              const nextTask = delegationMatch[2].trim();
              setAgentInteractionLog((prev) => [...prev.slice(-19), { role: 'assistant', text: `Delegando para ${nextRole}: ${nextTask}` }]);
              const delegated = await onSendToMaestro(`Use o agente ${nextRole} para: ${nextTask}`, (accumulated) => {
                if (!accumulated) return;
                setCoreState('SPEAKING');
                setLiveAssistantCaption(`${nextRole}: ${accumulated}`);
              }, { sessionId: activeSessionId });
              const delegatedReply =
                (typeof delegated === 'string' && delegated.trim()) ||
                (delegated && typeof delegated === 'object' && delegated.reply?.trim()) ||
                `${nextRole} concluiu a tarefa.`;
              const delegatedSpoken = `${nextRole}: ${delegatedReply}`;
              setAgentInteractionLog((prev) => [...prev.slice(-19), { role: 'agent', text: `${nextRole}: ${delegatedReply}` }]);
              setCoreState('SPEAKING');
              setLiveAssistantCaption(delegatedSpoken);
              void speakHudText(delegatedSpoken);
            }
          } else {
            const result = await runAgentPlayground(role, taskWithMemory);
            if (cancelAgentRef.current) {
              setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
              return;
            }
            const baseReply = result.response?.trim() || `${role} concluiu a tarefa.`;
            const spoken = `${role}: ${baseReply}. Resumo concluído.`;
            setAgentInteractionLog((prev) => [...prev.slice(-19), { role: 'agent', text: `${role}: ${baseReply}` }]);
            setCoreState('SPEAKING');
            setLiveAssistantCaption(spoken);
            void speakHudText(spoken);
          }
        } catch {
          const spoken = `Não consegui executar o agente ${role} agora.`;
          setCoreState('ERROR');
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
        }
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        return;
      }

      if (/\b(programar|criar código|refatorar|debug|corrigir código|escrever função)\b/.test(lower)) {
        if (onSendToMaestro) {
          setCoreState('EXECUTING');
          setLiveAssistantCaption('Preparando modo de programação com prévia e aprovação...');
          const result = await onSendToMaestro(text, (accumulated) => {
            if (!accumulated) return;
            setCoreState('SPEAKING');
            setLiveAssistantCaption(accumulated);
          }, { sessionId: activeSessionId });
          void refreshAssistantSessions();
          if (result && typeof result === 'object' && result.pendingApproval) {
            setPendingApproval(result.pendingApproval);
            setCoreState('WAITING_APPROVAL');
            return;
          }
          const spoken =
            (typeof result === 'string' && result.trim()) ||
            (result && typeof result === 'object' && result.reply?.trim()) ||
            'Modo de programação concluído.';
          setCoreState('SPEAKING');
          setLiveAssistantCaption(spoken);
          void speakHudText(spoken);
          setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
          return;
        }
      }

      if (/\b(o que consegues fazer|capacidades|o que você pode fazer|ajuda)\b/.test(lower)) {
        // O catálogo de intents tem executor real no backend; aqui consultamos
        // também o registro do Control Plane para somar comandos de Studio.
        let spoken =
          'Posso executar comandos reais de mídia, planilhas, notícias, navegação, agentes e fluxos. Diga "ajuda" para ver a lista.';
        try {
          const helpRes = await apiFetch(`${API_BASE}/control-plane/commands/help`);
          if (helpRes.ok) {
            const help = (await helpRes.json()) as {
              groups?: Array<{ group: string; commands: Array<{ examples?: string[] }> }>;
            };
            const groups = Array.isArray(help?.groups) ? help.groups : [];
            const total = groups.reduce((sum, group) => sum + (group.commands?.length || 0), 0);
            const examples = groups
              .flatMap((group) => (group.commands || []).flatMap((command) => command.examples || []))
              .slice(0, 4);
            if (total > 0) {
              spoken = `Tenho ${total} comandos executáveis${
                examples.length ? `, por exemplo: ${examples.join(' · ')}` : ''
              }. Diga "ajuda" para ver a lista completa.`;
            }
          }
        } catch {
          // mantém a mensagem genérica sem derrubar o HUD
        }
        setCoreState('SPEAKING');
        setLiveAssistantCaption(spoken);
        void speakHudText(spoken);
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        return;
      }

      const detectedIntent = findIntent(text);
      if (detectedIntent) {
        setLiveAssistantCaption(`Executando: ${detectedIntent.category}.`);
      }

      if (lower.includes('bom dia') || lower.includes('briefing') || lower.includes('resumo do dia')) {
        setIdentityConfirmed(true);
        playHudChime('activation', muted);
        setShowBriefingSteps(true);
        setCoreState('PLANNING');

        let weatherSummary = 'Condições climáticas sincronizadas para a sua região.';
        let newsSummary = 'Principais destaques de tecnologia, ciência e economia prontos para leitura.';
        let agendaLiveSummary = activeFolder
          ? `Pasta ativa: ${activeFolder.name}. Nenhum conflito crítico identificado.`
          : 'Nenhum conflito crítico identificado no momento.';
        let emailLiveSummary = 'Caixa organizada e telemetria do computador dentro do esperado.';
        if (isOnline) {
          try {
            const [snapshot, nRes, bRes] = await Promise.all([
              fetchCurrentWeatherForAssistant().catch(() => null),
              apiFetch(`${API_BASE}/assistant/command`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ prompt: 'quais as notícias de hoje' }),
              }).catch(() => null),
              apiFetch(`${API_BASE}/assistant/briefing/live`).catch(() => null),
            ]);
            if (snapshot) {
              weatherSummary = `${snapshot.locationLabel}: ${snapshot.temperature}°C • Vento ${snapshot.windspeed ?? '--'} km/h.`;
            }
            if (nRes && nRes.ok) {
              const nJson = (await nRes.json()) as { reply?: string };
              if (nJson.reply) newsSummary = nJson.reply;
            }
            if (bRes && bRes.ok) {
              const bJson = (await bRes.json()) as { agendaSummary?: string; emailSummary?: string };
              if (bJson.agendaSummary) agendaLiveSummary = bJson.agendaSummary;
              if (bJson.emailSummary) emailLiveSummary = bJson.emailSummary;
            }
          } catch {
            // mantém fallback amigável
          }
        }

        const cpuStr =
          systemResources?.cpu_percent !== undefined ? `${Math.round(systemResources.cpu_percent)}%` : 'Estável';
        const ramStr =
          systemResources?.ram_percent !== undefined ? `${Math.round(systemResources.ram_percent)}%` : 'Normal';

        const sequence: Array<{ step: BriefingStepItem['id']; card: MultimodalHudCard; caption: string }> = [
          {
            step: 'agenda',
            card: {
              id: 'briefing-agenda',
              kind: 'agenda',
              title: 'Agenda de Hoje',
              badge: 'Agenda',
              summary: agendaLiveSummary,
              sourceLabel: 'Agenda',
              timestampLabel: 'Agora',
            },
            caption: 'Revisando sua agenda e compromissos de hoje...',
          },
          {
            step: 'emails',
            card: {
              id: 'briefing-emails',
              kind: 'sistema',
              title: 'Mensagens & Saúde do PC',
              badge: 'Sistema',
              summary: emailLiveSummary,
              healthMetrics: [
                { label: 'CPU', value: cpuStr },
                { label: 'Memória', value: ramStr },
              ],
              sourceLabel: 'Monitor Calmon',
              timestampLabel: 'Agora',
            },
            caption: 'Filtrando mensagens importantes e checando saúde do PC...',
          },
          {
            step: 'noticias',
            card: {
              id: 'briefing-noticias',
              kind: 'noticias',
              title: 'Radar de Notícias',
              badge: 'Notícias',
              summary: newsSummary,
              sourceLabel: 'RSS G1 Tecnologia',
              timestampLabel: 'Hoje',
            },
            caption: 'Atualizando o radar de notícias...',
          },
          {
            step: 'clima',
            card: {
              id: 'briefing-clima',
              kind: 'clima',
              title: 'Previsão do Tempo',
              badge: 'Clima',
              summary: weatherSummary,
              sourceLabel: 'Open-Meteo',
              timestampLabel: 'Agora',
            },
            caption: 'Consultando a previsão do tempo ao vivo...',
          },
          {
            step: 'proatividade',
            card: {
              id: 'briefing-proatividade',
              kind: 'observacoes',
              title: 'Observações Disponíveis',
              badge: 'Proatividade',
              summary: 'Tenho 1 observação disponível sobre suas metas de hoje. Quer ouvi-la?',
              sourceLabel: 'Cérebro Calmon',
              timestampLabel: 'Agora',
            },
            caption: 'Tenho 1 observação disponível. Quer ouvi-la? Hoje, mantenha o foco no essencial.',
          },
          // Novo passo: metas e progresso
          {
            step: 'metas',
            card: {
              id: 'briefing-metas',
              kind: 'observacoes',
              title: 'Metas e Progresso',
              badge: 'Metas',
              summary: 'Progresso em 3 metas principais: 70% concluídas esta semana.',
              sourceLabel: 'Cérebro Calmon',
              timestampLabel: 'Semana',
            },
            caption: 'Revisando suas metas semanais e progresso atual.',
          },
          // Novo passo: aprendizado do dia
          {
            step: 'aprendizado',
            card: {
              id: 'briefing-aprendizado',
              kind: 'observacoes',
              title: 'Aprendizado do Dia',
              badge: 'Aprendizado',
              summary: '1 conceito novo dominado: teoria das grafos básicos.',
              sourceLabel: 'Cérebro Calmon',
              timestampLabel: 'Hoje',
            },
            caption: 'Atualizando seu conhecimento com um novo conceito.',
          },
        ];

        for (const item of sequence) {
          setBriefingSteps((prev) => advanceBriefingStep(prev, item.step));
          setCoreState('SPEAKING');
          setLiveAssistantCaption(item.caption);
          setCardStage((prev) => stageCardToCenter(prev, item.card));
          playHudChime('step', muted);
          // Narra o conteúdo real do cartão (não só a etapa), para o usuário
          // ouvir exatamente o que está na tela.
          await speakHudText(describeCardForSpeech(item.card) || item.caption);
        }
        setBriefingSteps((prev) => advanceBriefingStep(prev, null));
        setCardStage((prev) => dockCenterCardToGrid(prev));
        playHudChime('done', muted);
        await speakHudText('Seu resumo do dia está pronto. Quer detalhar algum item?');
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        return;
      }

      if (!isOnline) {
        try {
          enqueueOfflinePrompt(
            localStorage,
            getAccountStorageKey(OFFLINE_QUEUE_STORAGE_KEY),
            text
          );
        } catch {
          // fallback silencioso
        }
        setCoreState('OFFLINE');
        const offlineMsg = 'Modo offline: registro salvo na fila local para sincronização automática ao reconectar.';
        setLiveAssistantCaption(offlineMsg);
        void speakHudText(offlineMsg);
        return;
      }

      if (onSendToMaestro) {
        setCoreState('EXECUTING');
        setDisambiguation(null);
        setGenUiDashboard(null);
        setProfessorLesson(null);
        setQuizSelectedIdx(null);
        setPendingApproval(null);
        setControlAction(null);
        try {
          const result = await onSendToMaestro(
            text,
            (accumulated) => {
              if (!accumulated) return;
              setCoreState('SPEAKING');
              setLiveAssistantCaption(accumulated);
            },
            { sessionId: activeSessionId }
          );
          // O backend já persistiu o turno quando a promise resolve.
          void refreshAssistantSessions();
          if (typeof result === 'string' && result.trim()) {
            setCoreState('SPEAKING');
            setLiveAssistantCaption(result);
            void speakHudText(result);
            return;
          }
          if (result && typeof result === 'object') {
            if (result.route?.specialistLabelPt) {
              setActiveSpecialist({
                label: result.route.specialistLabelPt,
                reversible: result.route.reversible !== false,
              });
            }
            if (result.card) {
              setCardStage((prev) => stageCardToCenter(prev, result.card!));
            }
            if (result.disambiguation) setDisambiguation(result.disambiguation);
            if (result.genUiDashboard) setGenUiDashboard(result.genUiDashboard);
            if (result.professorLesson) setProfessorLesson(result.professorLesson);
            if (result.timerSeconds && result.timerSeconds > 0) {
              setPomodoroSeconds(result.timerSeconds);
              setPomodoroRunning(true);
            }
            if (result.routineTargetTab) {
              setTimeout(() => onSwitchToStudio(result.routineTargetTab), 900);
            }
            if (result.control) setControlAction(result.control);
            if (result.pendingApproval) {
              setPendingApproval(result.pendingApproval);
              setPendingElectronAction(result.electronAction || null);
              setCoreState('WAITING_APPROVAL');
            } else {
              if (result.electronAction) {
                const bridge = getCalmonDesktopBridge();
                if (!bridge) {
                  // Navegador puro: não finge execução; avisa e marca o cartão.
                  console.info(
                    JSON.stringify({
                      event: 'assistant.desktop_unavailable',
                      reason: 'direct_action',
                      action: result.electronAction.type,
                    })
                  );
                  setLiveAssistantCaption(DESKTOP_ONLY_MESSAGE);
                  void speakHudText(DESKTOP_ONLY_MESSAGE);
                  if (result.card) {
                    setCardStage((prev) =>
                      stageCardToCenter(prev, {
                        ...result.card!,
                        badge: 'Somente desktop',
                        summary: `${result.card!.summary}\n${DESKTOP_ONLY_MESSAGE}`.trim(),
                      })
                    );
                  }
                  setCoreState('IDLE');
                  return;
                }
                if (result.electronAction.type === 'openApp' && result.electronAction.target) {
                  void bridge.openAllowedApp?.(result.electronAction.target);
                } else if (result.electronAction.type === 'volume' && result.electronAction.direction) {
                  void bridge.setSystemVolume?.(result.electronAction.direction);
                } else if (result.electronAction.type === 'mediaKey' && result.electronAction.key) {
                  void bridge.sendMediaKey?.(result.electronAction.key);
                }
              }
              setCoreState('SPEAKING');
            }
            // Narração/descrição: sempre verbaliza o conteúdo apresentado,
            // mesmo quando o backend devolve apenas cartão/lição/desambiguação.
            const spokenSummary =
              result.reply?.trim() ||
              (result.card ? describeCardForSpeech(result.card) : '') ||
              result.disambiguation?.questionPt?.trim() ||
              result.pendingApproval?.dryRunPreviewPt?.trim() ||
              result.professorLesson?.scaffoldingSteps?.[0]?.trim() ||
              (result.genUiDashboard?.title
                ? `Dashboard ${result.genUiDashboard.title} com ${result.genUiDashboard.rowCount} linhas.`
                : '') ||
              '';
            if (spokenSummary) {
              // F6-A: o provedor ativo pode não executar ferramentas do Studio.
              const toolsNote = result.llm?.toolsUnavailable ? TOOLS_UNAVAILABLE_MESSAGE : '';
              setLiveAssistantCaption(toolsNote ? `${spokenSummary}\n${toolsNote}` : spokenSummary);
              void speakHudText(toolsNote ? `${spokenSummary} ${toolsNote}` : spokenSummary);
            }
            return;
          }
        } catch {
          setCoreState('ERROR');
          const errorMsg = 'Ocorreu uma falha ao processar seu pedido.';
          setLiveAssistantCaption(errorMsg);
          void speakHudText(errorMsg);
          return;
        }
      } else {
        setCoreState('SPEAKING');
        const fallback = `${assistantName} recebeu: "${text}".`;
        setLiveAssistantCaption(fallback);
        void speakHudText(fallback);
        return;
      }

      setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
    },
    [
      activeSessionId,
      assistantName,
      isOnline,
      muted,
      onSendToMaestro,
      onSwitchToStudio,
      playMusic,
      refreshAssistantSessions,
      speakHudText,
      stopMusic,
      stopSpeaking,
    ]
  );

  // Fallback de transcrição pelo servidor: usado quando o WebSocket Live não
  // devolve texto (worker/provedor indisponível) ou quando o WebView não tem
  // SpeechRecognition (WebView2 no Windows). Devolve null e já explica na UI.
  const transcribeVoiceBlob = useCallback(
    async (blob: Blob, mimeType: string): Promise<string | null> => {
      if (!blob || blob.size < 400) {
        setLiveAssistantCaption('Áudio muito curto. Clique no microfone e fale seu comando.');
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        return null;
      }
      setLiveAssistantCaption('Transcrevendo sua fala...');
      try {
        const audio_base64 = await blobToBase64(blob);
        const result = await transcribeVoiceAudio({
          audio_base64,
          mime_type: mimeType || 'audio/webm',
          language: 'pt',
        });
        const transcript = String(result?.transcript || '').trim();
        if (!transcript) {
          setLiveAssistantCaption('Nenhuma fala audível detectada. Tente falar mais perto do microfone.');
          setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
          return null;
        }
        return transcript;
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err ?? '');
        const message = /Nenhum provedor de transcrição/i.test(raw)
          ? 'Transcrição indisponível: nenhum provedor de voz configurado e o worker local (Python) está desligado. Configure uma chave em Configurações → Modelos & Provedores.'
          : `Não consegui transcrever sua fala: ${raw || 'falha no servidor de voz.'}`;
        setLiveAssistantCaption(message);
        setCoreState('ERROR');
        return null;
      }
    },
    [isOnline]
  );

  const toggleMic = useCallback(async () => {
    if (micPrivacyLocked) {
      setLiveAssistantCaption('Microfone bloqueado pelo modo de privacidade. Desbloqueie no botão de cadeado.');
      return;
    }
    if (micActive) {
      if (mediaRecorderRef.current) {
        // Gravação do fallback: envia o áudio ao servidor em vez de descartar.
        const recorder = mediaRecorderRef.current;
        mediaRecorderRef.current = null;
        setLiveAssistantCaption('Transcrevendo seu pedido...');
        setMicActive(false);
        try {
          recorder.stop();
        } catch {
          // já parado
        }
        stopAudioMonitor();
        return;
      }
      if (liveCaptureRef.current) {
        // Encerra o turno Live; a transcrição chega em `onTranscript`.
        setLiveAssistantCaption('Transcrevendo seu pedido...');
        const capture = liveCaptureRef.current;
        liveCaptureRef.current = null;
        capture.stop();
      } else {
        stopAudioMonitor();
      }
      setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
      return;
    }

    const micSupport = getMicrophoneSupport();
    if (!micSupport.supported) {
      setCoreState('ERROR');
      setLiveAssistantCaption(micSupport.message);
      return;
    }

    stopSpeaking();
    playHudChime('activation', muted);

    // F3 — tenta o transporte Live antes do Web Speech. Qualquer falha cai no
    // caminho atual, sem mudar a experiência do usuário.
    const liveFlow = await startLiveVoiceFlow(
      {
        capabilityCheck: detectLiveVoiceCapability,
        getClient: () => {
          const client = liveClientRef.current ?? new LiveSessionClient({});
          liveClientRef.current = client;
          return client;
        },
        createCapture: (client, handlers) =>
          new LocalVoiceCapture({
            live: client,
            vadPauseMs: 1200,
            onTranscript: (result) => handlers.onTranscript(String(result.transcript || '')),
            onFallback: handlers.onFallback,
            onError: handlers.onError,
            onListeningChange: handlers.onListeningChange,
          }),
      },
      {
        onTranscript: (rawTranscript) => {
          const transcript = rawTranscript.trim();
          liveCaptureRef.current = null;
          stopAudioMonitor();
          if (!transcript) return;
          setLiveUserTranscript(transcript);
          void runDemoOrLivePrompt(transcript);
        },
        onFallback: (blob, mimeType) => {
          liveCaptureRef.current = null;
          stopAudioMonitor();
          setLiveAssistantCaption('Voz Live sem transcrição. Tentando transcrever o áudio gravado...');
          void transcribeVoiceBlob(blob, mimeType).then((transcript) => {
            if (!transcript) return;
            setLiveUserTranscript(transcript);
            void runDemoOrLivePrompt(transcript);
          });
        },
        onError: (message) => {
          console.warn(
            JSON.stringify({ event: 'assistant.live_capture_error', reason: message.slice(0, 180) })
          );
          liveCaptureRef.current = null;
          stopAudioMonitor();
        },
        onListeningChange: (listening) => {
          if (!listening) setMicActive(false);
        },
      }
    );
    if (liveFlow.status === 'started' && liveFlow.capture) {
      liveCaptureRef.current = liveFlow.capture;
      setVoiceTransport('live');
      setMicActive(true);
      setCoreState('LISTENING');
      setLiveUserTranscript('Ouvindo sua voz (Live)...');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / Math.max(1, data.length) / 255;
        setAudioLevel(Math.min(1, avg * 2.2));
        audioRafRef.current = requestAnimationFrame(tick);
      };
      tick();

      // Transcrição em tempo real via Web Speech API quando disponível
      const SpeechRec =
        (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any })
          .SpeechRecognition ||
        (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition;

      if (SpeechRec) {
        const rec = new SpeechRec();
        rec.lang = 'pt-BR';
        rec.interimResults = true;
        rec.continuous = continuousWakeWord;
        rec.onresult = (evt: any) => {
          const transcript = Array.from(evt.results)
            .map((r: any) => r[0]?.transcript || '')
            .join(' ')
            .trim();
          if (transcript) setLiveUserTranscript(transcript);
          const last = evt.results[evt.results.length - 1];
          if (last?.isFinal && transcript) {
            if (continuousWakeWord) {
              const wake = detectWakeWord(transcript, assistantName);
              if (wake.detected) {
                playHudChime('activation', muted);
                const cleanCmd = wake.command?.trim() || transcript;
                void runDemoOrLivePrompt(cleanCmd);
              }
              return;
            }
            stopAudioMonitor();
            void runDemoOrLivePrompt(transcript);
          }
        };
        rec.onerror = () => {
          stopAudioMonitor();
        };
        rec.start();
        recognitionRef.current = rec;
      } else if (typeof MediaRecorder !== 'undefined') {
        // WebView2 não implementa SpeechRecognition: grava e transcreve no
        // servidor (/voice/transcribe) em vez de deixar o microfone aberto
        // sem produzir texto nenhum.
        const mimeType = pickRecorderMimeType((candidate) => MediaRecorder.isTypeSupported(candidate));
        let recorder: MediaRecorder;
        try {
          recorder = new MediaRecorder(stream, { mimeType });
        } catch {
          recorder = new MediaRecorder(stream);
        }
        const chunks: Blob[] = [];
        mediaRecorderRef.current = recorder;
        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) chunks.push(event.data);
        };
        recorder.onstop = () => {
          const recorded = new Blob(chunks, { type: recorder.mimeType || mimeType });
          void transcribeVoiceBlob(recorded, recorder.mimeType || mimeType).then((transcript) => {
            if (!transcript) return;
            setLiveUserTranscript(transcript);
            void runDemoOrLivePrompt(transcript);
          });
        };
        recorder.start();
        setLiveUserTranscript('Ouvindo sua voz… clique no microfone para enviar.');
      } else {
        stopAudioMonitor();
        setCoreState('ERROR');
        setLiveAssistantCaption(
          'Reconhecimento de voz indisponível neste WebView e o modo Live não abriu. Atualize o WebView2 ou use o Calmon no navegador.'
        );
        return;
      }

      setMicActive(true);
      setCoreState('LISTENING');
      if (SpeechRec) setLiveUserTranscript('Ouvindo sua voz...');
    } catch (err) {
      stopAudioMonitor();
      setCoreState('ERROR');
      setLiveAssistantCaption(describeMicrophoneError(err));
    }
  }, [
    assistantName,
    continuousWakeWord,
    isOnline,
    micActive,
    muted,
    runDemoOrLivePrompt,
    stopAudioMonitor,
    stopSpeaking,
    transcribeVoiceBlob,
  ]);

  // F3/PR10 — depois do barge-in, reabre o microfone e volta a ouvir.
  useEffect(() => {
    resumeListeningRef.current = () => {
      if (micActive || micPrivacyLocked) return;
      setLiveAssistantCaption('Pode falar — interrompi a resposta.');
      void toggleMic();
    };
    return () => {
      resumeListeningRef.current = null;
    };
  }, [micActive, micPrivacyLocked, toggleMic]);

  const handleLedChange = (nextStyle: LedRingStyle) => {
    setLedStyle(nextStyle);
    saveStoredLedRingStyle(nextStyle);
    try {
      window.dispatchEvent(new Event('calmon_hud_prefs_changed'));
    } catch {}
  };

  const handleFinishOnboarding = async (openFolders = false) => {
    const cleanName = onboardingNameDraft.trim() || 'Calmon';
    await setAssistantName(cleanName);
    markAssistantOnboardingDone();
    setShowOnboarding(false);
    setLiveAssistantCaption(`Tudo pronto! Agora eu atendo por ${cleanName}.`);
    if (openFolders) {
      onSwitchToStudio('knowledge');
    }
  };

  const stateLabelPt = getAssistantStateLabelPt(coreState);
  const formattedTime = nowClock.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const formattedDate = nowClock.toLocaleDateString('pt-BR', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
  });

  useEffect(() => {
    if (!showSessionPanel) return;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest('.calmon-hud-session-wrap')) return;
      setShowSessionPanel(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [showSessionPanel]);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      const isEditing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (ev.key === 'Escape') {
        if (showSessionPanel) {
          setShowSessionPanel(false);
          return;
        }
        stopSpeaking();
        if (micActive) stopAudioMonitor();
        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
        return;
      }

      if (ev.code === 'Space' && !isEditing && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ev.preventDefault();
        void toggleMic();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOnline, micActive, showSessionPanel, stopAudioMonitor, stopSpeaking, toggleMic]);

  return (
    <section
      className="calmon-hud-root"
      data-hud-density={hudDensity}
      aria-label={`Modo Assistente ${assistantName}`}
    >
      {/* Barra Superior HUD */}
      <header className="calmon-hud-topbar">
        <div className="calmon-hud-brand">
          <span className="calmon-hud-name">{assistantName.toUpperCase()}</span>
          <span className="calmon-hud-state-pill" data-state={coreState}>
            {stateLabelPt}
          </span>
        </div>

        <div className="calmon-hud-health-strip" style={{ display: isFocusMode ? 'none' : undefined }}>
          <span className="calmon-hud-health-item">
            {isOnline ? <Wifi size={13} /> : <WifiOff size={13} />}
            <span>Internet: {isOnline ? 'Conectada' : 'Offline'}</span>
          </span>
          <span className="calmon-hud-health-item" data-voice={voiceState}>
            {voiceState === 'error' ? (
              <VolumeX size={13} />
            ) : (
              <Volume2 size={13} className={voiceState === 'speaking' ? 'calmon-hud-voice-pulse' : undefined} />
            )}
            <span>
              Voz:{' '}
              {voiceState === 'speaking'
                ? 'Falando'
                : voiceState === 'fallback'
                  ? 'Nativa'
                  : voiceState === 'error'
                    ? 'Indisponível'
                    : 'Pronta'}
            </span>
          </span>
          <span className="calmon-hud-health-item">
            <CheckCircle2 size={13} />
            <span>Cérebro: Sincronizado</span>
          </span>
          <span className="calmon-hud-health-item tabular-nums">
            <Clock size={13} />
            <span>
              {formattedDate} • {formattedTime}
            </span>
          </span>
        </div>

        <div className="calmon-hud-actions">
          <div className="calmon-hud-session-wrap">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowSessionPanel((prev) => !prev)}
              aria-expanded={showSessionPanel}
              title="Conversas recentes do Modo Assistente"
            >
              <History size={14} />
              <span>Conversas</span>
            </Button>
            {showSessionPanel && (
              <div className="calmon-hud-session-panel" role="dialog" aria-label="Conversas recentes">
                <div className="calmon-hud-session-head">
                  <strong>Conversas</strong>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={startNewAssistantSession}
                  >
                    <Plus size={13} />
                    <span>Nova</span>
                  </Button>
                </div>
                {sessionBusy && <p className="calmon-hud-sidedesc">Carregando…</p>}
                {!sessionBusy && sessions.length === 0 && (
                  <p className="calmon-hud-sidedesc">Nenhuma conversa ainda.</p>
                )}
                <ul className="calmon-hud-session-list">
                  {sessions.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        className="calmon-hud-session-item"
                        data-active={item.id === activeSessionId}
                        onClick={() => void openAssistantSession(item.id)}
                        title={item.lastMessagePreview || item.title}
                      >
                        <span className="calmon-hud-session-title">{item.title}</span>
                        <span className="calmon-hud-session-meta">
                          {item.messageCount} msg
                        </span>
                      </button>
                      <button
                        type="button"
                        className="calmon-hud-session-del"
                        aria-label={`Excluir conversa ${item.title}`}
                        onClick={(event) => void removeAssistantSession(item.id, event)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            style={{ display: isFocusMode ? 'none' : undefined }}
            onClick={() =>
              void speakHudText(
                `Olá! Sou o ${assistantName}. Esta é uma amostra da minha voz unificada no modo Assistente.`
              )
            }
            title="Reproduzir uma amostra da voz do assistente"
          >
            <Volume2 size={14} />
            <span>Testar voz</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            style={{ display: isFocusMode ? 'none' : undefined }}
            onClick={() => {
              primeAudioPlayback();
              readAllCards();
            }}
            title="Ler em voz alta todos os cartões visíveis"
          >
            <LayoutGrid size={14} />
            <span>Ler cards</span>
          </Button>


          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={toggleHudDensity}
            aria-expanded={!isFocusMode}
            title={isFocusMode ? 'Mostrar telemetria, atalhos e cartões' : 'Voltar ao modo foco'}
          >
            {isFocusMode ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            <span>{isFocusMode ? 'Mais' : 'Menos'}</span>
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onSwitchToStudio('chat')}
            title="Alternar para o Modo Studio completo"
          >
            <LayoutGrid size={14} />
            <span>Modo Studio</span>
          </Button>
        </div>
      </header>

      {/* Corpo Principal HUD (Laterais discretas + Núcleo Central) */}
      <div className={`calmon-hud-stage${isFocusMode ? ' is-focus' : ''}`}>
        {!isFocusMode && (
        <aside className="calmon-hud-sidepanel hide-mobile" aria-label="Telemetria rápida">
          <div className="calmon-hud-sidecard">
            <div className="calmon-hud-sidetitle">
              <Cpu size={13} />
              <span>Sistema</span>
            </div>
            <div className="calmon-hud-metric-row tabular-nums">
              <span>Processador</span>
              <strong>
                {systemResources?.cpu_percent !== undefined
                  ? `${Math.round(systemResources.cpu_percent)}%`
                  : 'Estável'}
              </strong>
            </div>
            <div className="calmon-hud-metric-row tabular-nums">
              <span>Memória</span>
              <strong>
                {systemResources?.ram_percent !== undefined
                  ? `${Math.round(systemResources.ram_percent)}%`
                  : 'Normal'}
              </strong>
            </div>
            {pendingApprovalsCount > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="badge-warning"
                onClick={() => onSwitchToStudio('approvals')}
                title={`${pendingApprovalsCount} autorização(ões) pendente(s)`}
                style={{
                  width: '100%',
                  marginTop: '8px',
                  whiteSpace: 'normal',
                  lineHeight: 1.25,
                  overflowWrap: 'anywhere',
                }}
              >
                {pendingApprovalsCount} pendente{pendingApprovalsCount === 1 ? '' : 's'}
              </Button>
            )}
          </div>

          <div className="calmon-hud-sidecard">
            <div className="calmon-hud-sidetitle">
              <Sparkles size={13} />
              <span>Ações rápidas</span>
            </div>
            <div className="calmon-hud-chips">
              <button
                type="button"
                className="calmon-hud-chip"
                onClick={() => void runDemoOrLivePrompt('Bom dia, resumo do dia')}
              >
                Resumo do dia
              </button>
              <button
                type="button"
                className="calmon-hud-chip"
                onClick={() => void runDemoOrLivePrompt('Quais as notícias de hoje?')}
              >
                Ouvir notícias
              </button>
              <button
                type="button"
                className="calmon-hud-chip"
                onClick={() => void runDemoOrLivePrompt('toca lofi para estudar')}
              >
                🎵 Tocar lofi
              </button>
              {musicTrack && (
                <button
                  type="button"
                  className="calmon-hud-chip is-danger"
                  onClick={() => stopMusic()}
                >
                  Parar música
                </button>
              )}
              <button
                type="button"
                className="calmon-hud-chip"
                onClick={() => {
                  primeAudioPlayback();
                  readAllCards();
                }}
              >
                Ler cards
              </button>
              <button
                type="button"
                className="calmon-hud-chip"
                onClick={() => {
                  setPomodoroSeconds(25 * 60);
                  setPomodoroRunning(true);
                  setLiveAssistantCaption('Sessão Pomodoro de 25 minutos iniciada. Bom foco!');
                  setCardStage((prev) =>
                    stageCardToCenter(prev, {
                      id: `pomo_${Date.now()}`,
                      kind: 'pomodoro',
                      title: 'Temporizador Pomodoro',
                      badge: 'Foco 25m',
                      summary: 'Sessão de foco profundo iniciada.',
                      timerSeconds: 25 * 60,
                      sourceLabel: 'Relógio Calmon',
                      timestampLabel: 'Agora',
                    })
                  );
                }}
              >
                Pomodoro 25m
              </button>
              <button
                type="button"
                className="calmon-hud-chip"
                onClick={() =>
                  setCardStage((prev) =>
                    stageCardToCenter(prev, {
                      id: `health_pc_${Date.now()}`,
                      kind: 'sistema',
                      title: 'Saúde do PC & Drivers',
                      badge: 'Sistema',
                      summary: 'Telemetria em tempo real da estação local.',
                      healthMetrics: [
                        {
                          label: 'CPU',
                          value:
                            systemResources?.cpu_percent !== undefined
                              ? `${Math.round(systemResources.cpu_percent)}%`
                              : 'Estável',
                        },
                        {
                          label: 'Memória',
                          value:
                            systemResources?.ram_percent !== undefined
                              ? `${Math.round(systemResources.ram_percent)}%`
                              : 'Normal',
                        },
                        {
                          label: 'Disco Livre',
                          value:
                            systemResources?.disk_free_gb !== undefined
                              ? `${Math.round(systemResources.disk_free_gb)} GB`
                              : 'OK',
                        },
                        {
                          label: 'Modo Offline',
                          value: systemResources?.offline_mode_active ? 'Ativo' : 'Online',
                        },
                      ],
                      sourceLabel: 'Diagnóstico Local',
                      timestampLabel: 'Agora',
                    })
                  )
                }
              >
                Saúde do PC
              </button>
              <button
                type="button"
                className="calmon-hud-chip"
                onClick={() => onSwitchToStudio('knowledge')}
              >
                Abrir pastas
              </button>
            </div>
          </div>
        </aside>
        )}

        <main className="calmon-hud-center">
          <div className="calmon-hud-avatar-stage">
            <button
              type="button"
              onClick={() => void toggleMic()}
              aria-label={`Interagir por voz com ${assistantName} (${getAssistantStateLabelPt(coreState)})`}
              style={{
                border: 'none',
                background: 'transparent',
                cursor: 'pointer',
                padding: 4,
              }}
            >
              <HolographicOrb
                state={
                  identityConfirmed && coreState === 'IDLE'
                    ? 'SUCCESS'
                    : mapHudStateToSlimeState(coreState)
                }
                size={152}
                audioLevel={audioLevel}
                label={assistantName}
              />
            </button>
            {!isFocusMode && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="ds-badge ds-badge--accent">CALMON CORE</span>
                <span style={{ fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                  {assistantName} · {getAssistantStateLabelPt(coreState)}
                </span>
              </div>
            )}
          </div>

          {isFocusMode && (
            <div className="calmon-hud-focus-actions" aria-label="Ações rápidas">
              <button
                type="button"
                className="calmon-hud-chip"
                onClick={() => void runDemoOrLivePrompt('Bom dia, resumo do dia')}
              >
                <Sparkles size={12} /> Resumo do dia
              </button>
              <button
                type="button"
                className="calmon-hud-chip"
                onClick={() => void runDemoOrLivePrompt('Quais as notícias de hoje?')}
              >
                <Newspaper size={12} /> Ouvir notícias
              </button>
              <button
                type="button"
                className="calmon-hud-chip"
                onClick={() => void runDemoOrLivePrompt('toca lofi para estudar')}
              >
                🎵 Tocar lofi
              </button>
              {cardStage.dockedCards.length > 0 && (
                <button type="button" className="calmon-hud-chip" onClick={toggleHudDensity}>
                  {cardStage.dockedCards.length} cartão(ões) guardado(s)
                </button>
              )}
            </div>
          )}

          {musicTrack && (
            <MusicPlayerCard
              key={musicTrack.videoId}
              track={musicTrack}
              previews={musicPreviews}
              onStop={() => stopMusic()}
              onSpeak={() =>
                void speakHudText(
                  `Tocando ${musicTrack.title}, de ${musicTrack.author}. Pedido: ${musicTrack.query}.`
                )
              }
            />
          )}

          {musicStatus === 'loading' && (
            <div className="calmon-hud-music-loading" role="status">
              <Music2 size={14} /> Buscando música no YouTube…
            </div>
          )}

          {musicStatus === 'error' && musicError && (
            <div className="calmon-hud-music-error" role="alert">
              {musicError}
            </div>
          )}

          {showBriefingSteps && (
            <div className="calmon-hud-briefing-bar" role="status" aria-label="Etapas do resumo">
              {briefingSteps.map((step) => (
                <span key={step.id} className={`calmon-hud-step-chip is-${step.status}`}>
                  {step.label}
                </span>
              ))}
            </div>
          )}

          {cardStage.spotlightCard && (
            <article className="calmon-hud-spotlight-card">
              <div className="calmon-hud-card-header">
                <span className="calmon-hud-card-badge">
                  {cardStage.spotlightCard.badge || 'Destaque'}
                </span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                  {cardStage.spotlightCard.deltaText && (
                    <span
                      className="tabular-nums"
                      style={{
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        color: cardStage.spotlightCard.deltaText.startsWith('-')
                          ? 'var(--danger-text)'
                          : 'var(--success-text)',
                      }}
                    >
                      {cardStage.spotlightCard.deltaText}
                    </span>
                  )}
                  {cardStage.spotlightCard.timestampLabel && (
                    <span className="calmon-hud-card-meta">
                      {cardStage.spotlightCard.timestampLabel}
                    </span>
                  )}
                </div>
              </div>
              <h3>{cardStage.spotlightCard.title}</h3>
              {cardStage.spotlightCard.imageUrl && (
                <img
                  src={cardStage.spotlightCard.imageUrl}
                  alt={cardStage.spotlightCard.title}
                  style={{ width: '100%', maxHeight: 140, objectFit: 'cover', borderRadius: '8px', marginBottom: '8px' }}
                />
              )}
              {cardStage.spotlightCard.videoUrl && (
                <video
                  src={cardStage.spotlightCard.videoUrl}
                  controls
                  style={{ width: '100%', maxHeight: 150, borderRadius: '8px', marginBottom: '8px' }}
                >
                  <track kind="captions" />
                </video>
              )}
              <p>{cardStage.spotlightCard.summary}</p>
              {cardStage.spotlightCard.kind === 'pomodoro' && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' }}>
                  <strong style={{ fontSize: '1.4rem', fontVariantNumeric: 'tabular-nums', color: 'var(--info-color)' }}>
                    {formatPomodoroClock(pomodoroSeconds)}
                  </strong>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      className="calmon-hud-chip"
                      onClick={() => setPomodoroRunning((r) => !r)}
                    >
                      {pomodoroRunning ? 'Pausar' : 'Iniciar'}
                    </button>
                    <button
                      type="button"
                      className="calmon-hud-chip"
                      onClick={() => {
                        setPomodoroRunning(false);
                        setPomodoroSeconds(25 * 60);
                      }}
                    >
                      Reiniciar
                    </button>
                  </div>
                </div>
              )}
              {cardStage.spotlightCard.healthMetrics && cardStage.spotlightCard.healthMetrics.length > 0 && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px', marginBottom: '8px' }}>
                  {cardStage.spotlightCard.healthMetrics.map((m) => (
                    <div key={m.label} style={{ padding: '6px', borderRadius: 'var(--radius-md)', background: 'var(--bg-tertiary)' }}>
                      <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{m.label}</div>
                      <div style={{ fontSize: '0.88rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{m.value}</div>
                    </div>
                  ))}
                </div>
              )}
              {cardStage.spotlightCard.linkUrl && (
                <a
                  href={cardStage.spotlightCard.linkUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem', color: 'var(--info-color)', marginBottom: '6px' }}
                >
                  <span>Abrir fonte completa</span>
                  <ExternalLink size={12} />
                </a>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                {cardStage.spotlightCard.sourceLabel && (
                  <span className="calmon-hud-card-source">
                    Fonte: {cardStage.spotlightCard.sourceLabel}
                  </span>
                )}
                <button
                  type="button"
                  className="calmon-hud-chip"
                  onClick={() => {
                    primeAudioPlayback();
                    readCard(cardStage.spotlightCard!);
                  }}
                  title="Ler este cartão em voz alta"
                >
                  <Volume2 size={11} /> Ler
                </button>
                <button
                  type="button"
                  className="calmon-hud-chip"
                  onClick={() => setCardStage((prev) => dockCenterCardToGrid(prev))}
                >
                  Encaixar na grade
                </button>
              </div>
            </article>
          )}

          {activeSpecialist && (
            <div className="calmon-hud-agent-bar">
              <span className="calmon-hud-card-badge">Especialista: {activeSpecialist.label}</span>
              <span className="calmon-hud-card-meta">
                {activeSpecialist.reversible ? 'Ação reversível' : 'Requer autorização'}
              </span>
              <button className="calmon-hud-chip" type="button" onClick={() => { cancelAgentRef.current = true; setLiveAssistantCaption('Cancelando tarefa do agente...'); }}>
                Cancelar
              </button>
            </div>
          )}

          {agentInteractionLog.length > 0 && (
            <div className="calmon-hud-agent-log">
              {agentInteractionLog.slice(-6).map((entry, index) => (
                <p key={index}>
                  {entry.role}: {entry.text}
                </p>
              ))}
            </div>
          )}

          {disambiguation && (
            <div className="calmon-hud-spotlight-card" style={{ marginBottom: '10px' }}>
              <p style={{ margin: '0 0 8px 0', fontWeight: 600 }}>{disambiguation.questionPt}</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {disambiguation.options.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    className="calmon-hud-chip"
                    onClick={() => void runDemoOrLivePrompt(opt)}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {pendingApproval && (
            <article className="calmon-hud-spotlight-card" style={{ marginBottom: '10px', borderColor: 'var(--warning-color)' }}>
              <div className="calmon-hud-card-header">
                <span className="calmon-hud-card-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <ShieldAlert size={13} />
                  <span>{pendingApproval.titlePt}</span>
                </span>
                <span className="calmon-hud-card-meta">
                  {pendingApproval.status === 'pending'
                    ? 'Aguardando autorização'
                    : pendingApproval.status === 'approved'
                      ? 'Autorizado'
                      : 'Recusado'}
                </span>
              </div>
              <p>{pendingApproval.dryRunPreviewPt}</p>
              {pendingApproval.status === 'pending' && (
                <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={async () => {
                      try {
                        const isControl = pendingApproval.source === 'control_plane';
                        const resp = await apiFetch(
                          isControl
                            ? `${API_BASE}/control-plane/approvals/${pendingApproval.id}/decide`
                            : `${API_BASE}/assistant/automations/decide`,
                          {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: isControl
                              ? JSON.stringify({ action: 'approve' })
                              : JSON.stringify({
                                  id: pendingApproval.id,
                                  decision: 'approve',
                                  rule: pendingApproval.rule,
                                }),
                          }
                        );
                        const data = (await resp.json()) as { messagePt?: string };
                        setPendingApproval((p) => (p ? { ...p, status: 'approved' } : null));
                        const bridge = getDesktopBridge();
                        if (pendingElectronAction && !bridge.isDesktop) {
                          // Sem desktop: a outbox executa quando o app abrir.
                          console.info(
                            JSON.stringify({
                              event: 'assistant.desktop_unavailable',
                              reason: 'approval_pending',
                              action: pendingElectronAction.type,
                            })
                          );
                          setPendingElectronAction(null);
                          setLiveAssistantCaption(DESKTOP_PENDING_MESSAGE);
                          setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
                          return;
                        }
                        if (pendingElectronAction?.type === 'lockWorkstation') {
                          void bridge.lockWorkstation().catch(() => undefined);
                        } else if (pendingElectronAction?.type === 'wingetInstall' && pendingElectronAction.target) {
                          void bridge.runWingetInstall(pendingElectronAction.target).catch(() => undefined);
                        } else if (pendingElectronAction?.type === 'uacRepair' && pendingElectronAction.target) {
                          void bridge
                            .runUacUpdate(pendingElectronAction.target as UacUpdateAction)
                            .catch(() => undefined);
                        }
                        setPendingElectronAction(null);
                        setLiveAssistantCaption(data.messagePt || 'Ação autorizada.');
                        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
                      } catch {
                        setCoreState('ERROR');
                      }
                    }}
                  >
                    Autorizar
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={async () => {
                      try {
                        const isControl = pendingApproval.source === 'control_plane';
                        const resp = await apiFetch(
                          isControl
                            ? `${API_BASE}/control-plane/approvals/${pendingApproval.id}/decide`
                            : `${API_BASE}/assistant/automations/decide`,
                          {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: isControl
                              ? JSON.stringify({ action: 'reject' })
                              : JSON.stringify({ id: pendingApproval.id, decision: 'reject' }),
                          }
                        );
                        const data = (await resp.json()) as { messagePt?: string };
                        setPendingApproval((p) => (p ? { ...p, status: 'rejected' } : null));
                        setLiveAssistantCaption(data.messagePt || 'Ação recusada.');
                        setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
                      } catch {
                        setCoreState('ERROR');
                      }
                    }}
                  >
                    Recusar
                  </Button>
                </div>
              )}
            </article>
          )}

          {controlAction?.undoId && (
            <article className="calmon-hud-spotlight-card" style={{ marginBottom: '10px' }}>
              <div className="calmon-hud-card-header">
                <span className="calmon-hud-card-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <Undo2 size={13} />
                  <span>{controlAction.capabilityId || 'Ação do Studio'}</span>
                </span>
                <span className="calmon-hud-card-meta">Executado · reversível</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    try {
                      const resp = await apiFetch(
                        `${API_BASE}/control-plane/undo/${encodeURIComponent(controlAction.undoId!)}`,
                        { method: 'POST' }
                      );
                      const data = (await resp.json()) as { ok?: boolean; error?: string };
                      setControlAction((current) =>
                        current ? { ...current, undoId: undefined, status: data.ok ? 'undone' : current.status } : null
                      );
                      setLiveAssistantCaption(
                        data.ok ? 'Ação desfeita.' : 'Não foi possível desfazer esta ação.'
                      );
                      setCoreState(isOnline ? 'IDLE' : 'OFFLINE');
                    } catch {
                      setCoreState('ERROR');
                    }
                  }}
                >
                  Desfazer
                </Button>
              </div>
            </article>
          )}

          {genUiDashboard && (
            <Suspense fallback={<HudCardFallback minHeight={150} />}>
              <ExcelGenUiCard dashboard={genUiDashboard} />
            </Suspense>
          )}

          {professorLesson && (
            <article className="calmon-hud-spotlight-card" style={{ marginBottom: '10px', width: '100%', maxWidth: '540px' }}>
              <div className="calmon-hud-card-header">
                <span className="calmon-hud-card-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <GraduationCap size={13} />
                  <span>Modo Professor · {professorLesson.subjectPt}</span>
                </span>
                <a
                  href={professorLesson.youtubeSearchUrl}
                  target="_blank"
                  rel="noreferrer"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.75rem', color: 'var(--info-color)' }}
                >
                  <span>{professorLesson.youtubeTitle}</span>
                  <ExternalLink size={12} />
                </a>
              </div>
              {professorLesson.youtubeEmbedUrl && (
                <iframe
                  src={professorLesson.youtubeEmbedUrl}
                  title={professorLesson.youtubeTitle}
                  style={{ width: '100%', height: 180, border: 0, borderRadius: '8px', marginBottom: '10px' }}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              )}
              <div style={{ fontSize: '0.82rem', display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '10px' }}>
                {professorLesson.scaffoldingSteps.map((step) => (
                  <div key={step}>{step}</div>
                ))}
              </div>
              {professorLesson.diagramSvg && (
                <div
                  style={{ marginBottom: '10px', borderRadius: '8px', overflow: 'hidden' }}
                  aria-label="Diagrama explicativo da aula"
                  dangerouslySetInnerHTML={{ __html: professorLesson.diagramSvg }}
                />
              )}
              <div style={{ width: '100%', height: 130, marginBottom: '10px' }}>
                <Suspense fallback={<div style={{ width: '100%', height: '100%' }} aria-hidden="true" />}>
                  <ProfessorLessonChart series={professorLesson.chartSeries} />
                </Suspense>
              </div>
              <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '8px' }}>
                <div style={{ fontSize: '0.82rem', fontWeight: 600, marginBottom: '6px' }}>
                  {professorLesson.quiz.questionPt}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  {professorLesson.quiz.options.map((opt, idx) => (
                    <button
                      key={opt}
                      type="button"
                      className="calmon-hud-chip"
                      style={{
                        textAlign: 'left',
                        borderColor:
                          quizSelectedIdx === idx
                            ? idx === professorLesson.quiz.correctIndex
                              ? 'var(--success-color)'
                              : 'var(--danger-color)'
                            : undefined,
                      }}
                      onClick={() => setQuizSelectedIdx(idx)}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
                {quizSelectedIdx !== null && (
                  <p style={{ fontSize: '0.78rem', marginTop: '6px', color: quizSelectedIdx === professorLesson.quiz.correctIndex ? 'var(--success-color)' : 'var(--warning-color)' }}>
                    {quizSelectedIdx === professorLesson.quiz.correctIndex
                      ? `Correto! ${professorLesson.quiz.explanationPt}`
                      : `Quase! ${professorLesson.quiz.reinforcementHintPt || professorLesson.quiz.explanationPt}`}
                  </p>
                )}
              </div>
            </article>
          )}

          <div className="calmon-hud-captions" aria-live="polite">
            {liveUserTranscript && (
              <p className="calmon-hud-caption-user">Você: {liveUserTranscript}</p>
            )}
            <p className="calmon-hud-caption-assistant">
              {voiceState === 'speaking' && (
                <span className="calmon-hud-speaking-bars" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
              )}
              {liveAssistantCaption}
            </p>
          </div>
        </main>

        {!isFocusMode && (
        <aside className="calmon-hud-sidepanel hide-mobile" aria-label="Atalhos de conhecimento">
          <div className="calmon-hud-sidecard">
            <div className="calmon-hud-sidetitle">
              <FolderPlus size={13} />
              <span>Cadernos &amp; Aulas</span>
            </div>
            <p className="calmon-hud-sidedesc">
              Organize fontes, planos de aula, resumos em áudio e entregas por pasta colorida.
            </p>
            {folders.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginBottom: '8px' }}>
                {folders.slice(0, 5).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className="calmon-hud-chip"
                    style={{
                      borderColor: activeFolder?.id === f.id ? f.color_hex : undefined,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                    }}
                    onClick={() => setActiveFolder(f)}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: f.color_hex || 'var(--info-color)',
                      }}
                    />
                    <span>{f.name}</span>
                  </button>
                ))}
              </div>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              style={{ width: '100%' }}
              onClick={() => onSwitchToStudio('knowledge')}
            >
              Gerenciar pastas
            </Button>
          </div>
          <div className="calmon-hud-sidecard">
            <div className="calmon-hud-sidetitle">
              <span>Mobile Companion</span>
            </div>
            <p className="calmon-hud-sidedesc">
              Conecte seu celular sem login/senha usando código único.
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              style={{ width: '100%' }}
              onClick={async () => {
                try {
                  const res = await apiFetch(`${API_BASE}/assistant/mobile/pair/ticket`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ hostUrl: window.location.origin }),
                  });
                  if (res.ok) {
                    const data = (await res.json()) as {
                      ticket?: { code?: string; hostUrl?: string };
                    };
                    if (data.ticket?.code) {
                      const base = data.ticket.hostUrl || window.location.origin;
                      const url = `${base}/mobile-companion?code=${encodeURIComponent(data.ticket.code)}`;
                      setPairingCodeBox({ code: data.ticket.code, url });
                      setPairingQrDataUrl('');
                      // Import sob demanda: o gerador de QR só carrega quando
                      // o usuário realmente pede o pareamento.
                      void import('qrcode')
                        .then((mod) =>
                          mod.default.toDataURL(url, {
                            width: 176,
                            margin: 2,
                            color: { dark: '#0b0d12', light: '#f8fafc' },
                          })
                        )
                        .then((qr) => setPairingQrDataUrl(qr))
                        .catch(() => setPairingQrDataUrl(''));
                    }
                  }
                } catch {
                  // fallback silencioso
                }
              }}
            >
              Gerar código de pareamento
            </Button>
            {pairingCodeBox && (
              <div style={{ marginTop: '8px', fontSize: '0.78rem', color: 'var(--info-color)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {pairingQrDataUrl ? (
                  <img
                    src={pairingQrDataUrl}
                    width={88}
                    height={88}
                    alt={`QR Code de pareamento ${pairingCodeBox.code}`}
                    style={{ borderRadius: 'var(--radius-sm)', alignSelf: 'center' }}
                  />
                ) : null}
                <div>
                  Código: <strong>{pairingCodeBox.code}</strong>
                </div>
                <div style={{ wordBreak: 'break-all', color: 'var(--text-muted)' }}>{pairingCodeBox.url}</div>
              </div>
            )}
          </div>
          <div className="calmon-hud-sidecard">
            <div className="calmon-hud-sidetitle">
              <Lock size={13} />
              <span>Cofre de PIN</span>
            </div>
            <p className="calmon-hud-sidedesc">
              PIN local protegido por scrypt; nunca é enviado a LLMs ou logs.
            </p>
            <div style={{ display: 'flex', gap: '6px' }}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                style={{ flex: 1 }}
                onClick={() => {
                  setPinStatusMsg(null);
                  setPinInput('');
                  setShowPinSetup(true);
                }}
              >
                Definir PIN
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                style={{ flex: 1 }}
                onClick={() => {
                  setPinStatusMsg(null);
                  setPinInput('');
                  setPinVaultLocked(true);
                }}
              >
                Bloquear
              </Button>
            </div>
          </div>
        </aside>
        )}
      </div>

      {(showPinSetup || pinVaultLocked) && (
        <div className="calmon-hud-onboarding-backdrop" role="presentation">
          <form
            ref={pinDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={pinVaultLocked ? 'Desbloquear cofre com PIN' : 'Configurar PIN de privacidade'}
            className="calmon-hud-onboarding-modal"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const endpoint = pinVaultLocked ? '/assistant/security/pin/verify' : '/assistant/security/pin';
                const res = await apiFetch(`${API_BASE}${endpoint}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ pin: pinInput }),
                });
                const data = (await res.json()) as { configured?: boolean; unlocked?: boolean; detail?: string };
                if (pinVaultLocked) {
                  if (res.ok && data.unlocked) {
                    setPinVaultLocked(false);
                    setPinInput('');
                    setPinStatusMsg(null);
                  } else {
                    setPinStatusMsg(data.detail || 'PIN incorreto.');
                  }
                } else {
                  if (res.ok && data.configured) {
                    setShowPinSetup(false);
                    setPinInput('');
                    setLiveAssistantCaption('PIN do Cofre Calmon configurado com segurança.');
                  } else {
                    setPinStatusMsg(data.detail || 'Informe 4 a 12 dígitos.');
                  }
                }
              } catch {
                setPinStatusMsg('Erro ao validar PIN.');
              }
            }}
          >
            <div className="calmon-hud-onboarding-head">
              <h3>{pinVaultLocked ? `${assistantName} Bloqueado por PIN` : 'Configurar PIN do Cofre'}</h3>
              {!pinVaultLocked && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowPinSetup(false)}
                >
                  Fechar
                </Button>
              )}
            </div>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 0 }}>
              {pinVaultLocked
                ? 'Digite seu PIN numérico para desbloquear o assistente neste dispositivo.'
                : 'Escolha um PIN de 4 a 12 dígitos. Ele fica isolado no cofre local e nunca vaza para prompts externos.'}
            </p>
            {pinStatusMsg && <p style={{ fontSize: '0.8rem', color: 'var(--danger-text)', margin: '0 0 8px' }}>{pinStatusMsg}</p>}
            <input
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={ASSISTANT_PIN_MAX}
              className="calmon-hud-input"
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, ASSISTANT_PIN_MAX))}
              placeholder={`Digite o PIN (${ASSISTANT_PIN_MIN}-${ASSISTANT_PIN_MAX} dígitos)`}
              aria-label="PIN do Cofre"
            />
            {pinInput.length > 0 && pinInput.length < ASSISTANT_PIN_MIN && (
              <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: '0 0 8px' }}>
                {ASSISTANT_PIN_MESSAGE}
              </p>
            )}
            <div className="calmon-hud-onboarding-footer" style={{ marginTop: '10px' }}>
              <Button type="submit"
                disabled={pinInput.length < ASSISTANT_PIN_MIN}
                variant="primary"
                size="sm">
                {pinVaultLocked ? 'Desbloquear' : 'Salvar PIN'}
              </Button>
            </div>
          </form>
        </div>
      )}

      {!isFocusMode && cardStage.dockedCards.length > 0 && (
        <div className="calmon-hud-docked-grid" aria-label="Cartões ativos">
          {cardStage.dockedCards.map((card) => (
            <div
              key={card.id}
              role="button"
              tabIndex={0}
              className="calmon-hud-docked-card"
              onClick={() => setCardStage((prev) => stageCardToCenter(prev, card))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setCardStage((prev) => stageCardToCenter(prev, card));
                }
              }}
              style={{ cursor: 'pointer' }}
            >
              <div className="calmon-hud-card-header">
                <span className="calmon-hud-card-badge">{card.badge || card.kind}</span>
                {card.sourceLabel && (
                  <span className="calmon-hud-card-meta">{card.sourceLabel}</span>
                )}
              </div>
              <h4>{card.title}</h4>
              <p>{card.summary}</p>
              <div className="calmon-hud-docked-card__actions">
                <button
                  type="button"
                  className="calmon-hud-chip"
                  onClick={(e) => {
                    e.stopPropagation();
                    primeAudioPlayback();
                    readCard(card);
                  }}
                  title="Ler este cartão em voz alta"
                >
                  <Volume2 size={11} /> Ler
                </button>
                <button
                  type="button"
                  className="calmon-hud-chip"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCardStage((prev) => stageCardToCenter(prev, card));
                  }}
                  title="Abrir este cartão em destaque"
                >
                  Ver
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Dock Híbrido Unificado */}
      <form
        className="calmon-hud-input-dock"
        onSubmit={(e) => {
          e.preventDefault();
          void runDemoOrLivePrompt(inputText);
        }}
      >
        <Button
          type="button"
          variant={micActive ? 'primary' : 'secondary'}
          size="sm"
          className="ds-btn--icon"
          onClick={() => void toggleMic()}
          disabled={micPrivacyLocked}
          aria-label={micActive ? 'Desativar microfone' : 'Ativar microfone'}
          title={micPrivacyLocked ? 'Microfone bloqueado (Privacidade)' : micActive ? 'Desativar microfone' : 'Falar com o assistente'}
        >
          {micActive ? <Mic size={16} /> : <MicOff size={16} />}
        </Button>
        <span
          aria-live="polite"
          title="Transporte de voz em uso"
          style={{ fontSize: '0.7rem', color: 'var(--text-muted)', alignSelf: 'center' }}
        >
          Voz: {voiceTransport === 'live' ? 'Live' : 'Navegador'}
        </span>



        <input
          ref={csvInputRef}
          type="file"
          accept=".xlsx,.csv,.json"
          style={{ display: 'none' }}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            try {
              let payloadBody: Record<string, unknown> = { title: file.name, labelKey: 'label', valueKey: 'valor' };
              if (file.name.toLowerCase().endsWith('.xlsx')) {
                const buf = await file.arrayBuffer();
                const bytes = new Uint8Array(buf);
                let binary = '';
                for (let i = 0; i < bytes.length; i += 1) {
                  binary += String.fromCharCode(bytes[i]);
                }
                payloadBody = { title: file.name, fileBase64: btoa(binary) };
              } else {
                const rawText = await file.text();
                let rows: Array<Record<string, string | number>> = [];
                if (file.name.toLowerCase().endsWith('.json')) {
                  const parsed = JSON.parse(rawText);
                  if (Array.isArray(parsed)) rows = parsed.slice(0, 50);
                } else {
                  const lines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
                  if (lines.length >= 2) {
                    const sep = lines[0].includes(';') ? ';' : ',';
                    const headers = lines[0].split(sep).map((h) => h.trim());
                    rows = lines.slice(1, 51).map((line) => {
                      const cols = line.split(sep);
                      return {
                        label: (cols[0] || 'Item').trim(),
                        valor: Number(String(cols[1] || '0').replace(',', '.')) || 0,
                        ...(headers[0] ? { [headers[0]]: (cols[0] || '').trim() } : {}),
                      };
                    });
                  }
                }
                payloadBody = { title: file.name, rows, labelKey: 'label', valueKey: 'valor' };
              }
              const res = await apiFetch(`${API_BASE}/assistant/excel-dashboard`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payloadBody),
              });
              if (res.ok) {
                const data = (await res.json()) as {
                  dashboard?: MaestroHudResponse['genUiDashboard'];
                  truncated?: boolean;
                };
                if (data.dashboard) {
                  setGenUiDashboard(data.dashboard);
                  setLiveAssistantCaption(
                    data.truncated
                      ? `Mostrando as primeiras ${data.dashboard.rowCount} linhas do arquivo.`
                      : `Dashboard gerado com dados reais de ${file.name} (${data.dashboard.rowCount} linhas).`
                  );
                }
              }
            } catch {
              setLiveAssistantCaption('Não foi possível analisar a planilha selecionada.');
            }
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ds-btn--icon"
          onClick={() => csvInputRef.current?.click()}
          aria-label="Anexar planilha CSV ou JSON para Dashboard"
          title="Anexar planilha (.csv / .json) para Dashboard GenUI"
        >
          <Paperclip size={16} />
        </Button>

        <input
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder={`Converse com ${assistantName}, peça notícias, aulas ou comandos...`}
          className="calmon-hud-input"
          aria-label={`Mensagem para ${assistantName}`}
        />

        {isSpeakingAudio && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={stopSpeaking}
            aria-label="Interromper fala"
            title="Interromper fala agora"
          >
            <Square size={12} />
            <span>Parar</span>
          </Button>
        )}


        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!inputText.trim()}
          aria-label="Enviar mensagem"
        >
          <Send size={14} />
          <span>Enviar</span>
        </Button>
      </form>

      {/* Onboarding Guiado de 3 Passos */}
      {showOnboarding && (
        <div className="calmon-hud-onboarding-backdrop" role="presentation">
          <div
            ref={onboardingDialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Bem-vindo ao Modo Assistente"
            className="calmon-hud-onboarding-modal"
          >
            <div className="calmon-hud-onboarding-head">
              <h3>Bem-vindo ao Modo Assistente</h3>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ds-btn--icon"
                onClick={() => {
                  markAssistantOnboardingDone();
                  setShowOnboarding(false);
                }}
                aria-label="Fechar boas-vindas"
              >
                <X size={16} />
              </Button>
            </div>

            <div className="calmon-hud-onboarding-steps">
              <span className={onboardingStep === 1 ? 'is-active' : ''}>1. Nome</span>
              <span className={onboardingStep === 2 ? 'is-active' : ''}>2. Voz e LED</span>
              <span className={onboardingStep === 3 ? 'is-active' : ''}>3. Primeira Pasta</span>
            </div>

            {onboardingStep === 1 && (
              <div className="calmon-hud-onboarding-body">
                <p>Como você gostaria de chamar seu assistente pessoal?</p>
                <input
                  type="text"
                  value={onboardingNameDraft}
                  onChange={(e) => setOnboardingNameDraft(e.target.value)}
                  placeholder="Ex.: Calmon, Kira, João..."
                  className="calmon-hud-input"
                />
                <div className="calmon-hud-onboarding-footer">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => setOnboardingStep(2)}
                  >
                    Próximo
                  </Button>
                </div>
              </div>
            )}

            {onboardingStep === 2 && (
              <div className="calmon-hud-onboarding-body">
                <p>Escolha o estilo dos anéis de LED e teste a voz do assistente:</p>
                <select
                  value={ledStyle}
                  onChange={(e) => handleLedChange(e.target.value as LedRingStyle)}
                  className="calmon-hud-select"
                  style={{ width: '100%' }}
                >
                  {LED_RING_STYLE_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label} — {opt.description}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={testingVoice}
                  onClick={async () => {
                    setTestingVoice(true);
                    await speakHudText(`Olá! Eu sou o ${onboardingNameDraft.trim() || 'Calmon'}.`);
                    setTestingVoice(false);
                  }}
                >
                  <Volume2 size={14} />
                  <span>{testingVoice ? 'Reproduzindo...' : 'Testar Voz'}</span>
                </Button>
                <div className="calmon-hud-onboarding-footer">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setOnboardingStep(1)}
                  >
                    Voltar
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => setOnboardingStep(3)}
                  >
                    Próximo
                  </Button>
                </div>
              </div>
            )}

            {onboardingStep === 3 && (
              <div className="calmon-hud-onboarding-body">
                <p>
                  Tudo pronto! Você pode abrir já sua primeira pasta colorida (estilo NotebookLM)
                  ou começar conversando com o {onboardingNameDraft.trim() || 'Calmon'}.
                </p>
                <div className="calmon-hud-onboarding-footer">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setOnboardingStep(2)}
                  >
                    Voltar
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleFinishOnboarding(true)}
                  >
                    Criar primeira pasta
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => void handleFinishOnboarding(false)}
                  >
                    Começar agora
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
