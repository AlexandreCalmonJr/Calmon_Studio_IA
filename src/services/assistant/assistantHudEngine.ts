import { getAccountStorageKey } from '../security/accountScope';

export type AssistantCoreState =
  | 'IDLE'
  | 'LISTENING'
  | 'THINKING'
  | 'PLANNING'
  | 'EXECUTING'
  | 'SPEAKING'
  | 'WAITING_APPROVAL'
  | 'ERROR'
  | 'OFFLINE';

export type LedRingStyle = 'semantic' | 'cyan_hud' | 'rgb_fluid';

export type BriefingStepId = 'agenda' | 'emails' | 'noticias' | 'clima' | 'proatividade';

export interface BriefingStepItem {
  id: BriefingStepId;
  label: string;
  status: 'pending' | 'active' | 'done';
}

export type MultimodalCardKind =
  | 'clima'
  | 'agenda'
  | 'emails'
  | 'noticias'
  | 'observacoes'
  | 'sistema'
  | 'midia'
  | 'pomodoro';

export interface MultimodalHudCard {
  id: string;
  kind: MultimodalCardKind;
  title: string;
  subtitle?: string;
  badge?: string;
  summary: string;
  sourceLabel?: string;
  timestampLabel?: string;
  imageUrl?: string;
  videoUrl?: string;
  linkUrl?: string;
  timerSeconds?: number;
  healthMetrics?: Array<{ label: string; value: string }>;
  deltaText?: string;
  deltaTone?: 'positive' | 'negative' | 'neutral';
  actionLabel?: string;
}

export function formatPomodoroClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = String(Math.floor(safe / 60)).padStart(2, '0');
  const secs = String(safe % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

export interface AssistantHudCardStage {
  spotlightCard: MultimodalHudCard | null;
  dockedCards: MultimodalHudCard[];
}

export const ASSISTANT_STATE_LABELS_PT: Record<AssistantCoreState, string> = {
  IDLE: 'Em repouso',
  LISTENING: 'Ouvindo',
  THINKING: 'Pensando',
  PLANNING: 'Planejando',
  EXECUTING: 'Executando',
  SPEAKING: 'Falando',
  WAITING_APPROVAL: 'Aguardando autorização',
  ERROR: 'Erro',
  OFFLINE: 'Offline',
};

export const LED_RING_STYLE_OPTIONS: Array<{
  id: LedRingStyle;
  label: string;
  description: string;
}> = [
  {
    id: 'semantic',
    label: 'Semântico Inteligente',
    description: 'Ciano ao ouvir, roxo ao pensar e verde esmeralda ao falar.',
  },
  {
    id: 'cyan_hud',
    label: 'Ciano HUD Clássico',
    description: 'Anéis em azul elétrico e ciano luminoso.',
  },
  {
    id: 'rgb_fluid',
    label: 'RGB Fluido (Prisma)',
    description: 'Gradiente multicolorido suave sincronizado com a voz.',
  },
];

export const DEFAULT_BRIEFING_STEPS: BriefingStepItem[] = [
  { id: 'agenda', label: 'Agenda', status: 'pending' },
  { id: 'emails', label: 'E-mails', status: 'pending' },
  { id: 'noticias', label: 'Notícias', status: 'pending' },
  { id: 'clima', label: 'Clima', status: 'pending' },
  { id: 'proatividade', label: 'Proatividade', status: 'pending' },
];

export function getAssistantStateLabelPt(state: AssistantCoreState): string {
  return ASSISTANT_STATE_LABELS_PT[state] || 'Em repouso';
}

export function resolveLedRingColors(
  state: AssistantCoreState,
  style: LedRingStyle,
  accentHex?: string | null
): { primary: string; secondary: string; glow: string } {
  if (state === 'OFFLINE') {
    return { primary: '#64748b', secondary: '#334155', glow: 'rgba(100, 116, 139, 0.25)' };
  }
  if (state === 'ERROR') {
    return { primary: '#f87171', secondary: '#ef4444', glow: 'rgba(248, 113, 113, 0.55)' };
  }
  if (state === 'WAITING_APPROVAL') {
    return { primary: '#fbbf24', secondary: '#f59e0b', glow: 'rgba(251, 191, 36, 0.55)' };
  }

  if (style === 'cyan_hud') {
    const base = accentHex || '#00e5ff';
    return {
      primary: base,
      secondary: '#2563eb',
      glow: state === 'IDLE' ? 'rgba(0, 229, 255, 0.28)' : 'rgba(0, 229, 255, 0.62)',
    };
  }

  if (style === 'rgb_fluid') {
    return {
      primary: '#38bdf8',
      secondary: '#a855f7',
      glow: state === 'IDLE' ? 'rgba(56, 189, 248, 0.30)' : 'rgba(168, 85, 247, 0.62)',
    };
  }

  // Semântico Inteligente (padrão recomendado)
  switch (state) {
    case 'LISTENING':
      return { primary: '#00f2fe', secondary: '#4facfe', glow: 'rgba(0, 242, 254, 0.65)' };
    case 'THINKING':
    case 'PLANNING':
      return { primary: '#9b51e0', secondary: '#56ccf2', glow: 'rgba(155, 81, 224, 0.60)' };
    case 'SPEAKING':
    case 'EXECUTING':
      return { primary: '#00ff87', secondary: '#34d399', glow: 'rgba(0, 255, 135, 0.62)' };
    case 'IDLE':
    default:
      return {
        primary: accentHex || '#38bdf8',
        secondary: '#1d4ed8',
        glow: 'rgba(56, 189, 248, 0.28)',
      };
  }
}

export function advanceBriefingStep(
  steps: BriefingStepItem[],
  activeStepId: BriefingStepId | null
): BriefingStepItem[] {
  if (!activeStepId) {
    return steps.map((step) => ({ ...step, status: 'done' }));
  }
  const activeIdx = steps.findIndex((s) => s.id === activeStepId);
  return steps.map((step, idx) => {
    if (activeIdx === -1) return step;
    if (idx < activeIdx) return { ...step, status: 'done' };
    if (idx === activeIdx) return { ...step, status: 'active' };
    return { ...step, status: 'pending' };
  });
}

export function stageCardToCenter(
  stage: AssistantHudCardStage,
  nextCard: MultimodalHudCard
): AssistantHudCardStage {
  const previousSpotlight = stage.spotlightCard;
  const filteredDocked = stage.dockedCards.filter((c) => c.id !== nextCard.id);
  const nextDocked =
    previousSpotlight && previousSpotlight.id !== nextCard.id
      ? [...filteredDocked, previousSpotlight]
      : filteredDocked;
  return {
    spotlightCard: nextCard,
    dockedCards: nextDocked,
  };
}

export function dockCenterCardToGrid(stage: AssistantHudCardStage): AssistantHudCardStage {
  if (!stage.spotlightCard) return stage;
  const exists = stage.dockedCards.some((c) => c.id === stage.spotlightCard?.id);
  return {
    spotlightCard: null,
    dockedCards: exists ? stage.dockedCards : [...stage.dockedCards, stage.spotlightCard],
  };
}

export function detectModeSwitchIntent(
  text: string,
  assistantName: string
): 'studio' | 'assistant' | null {
  const normalized = (text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  if (!normalized) return null;

  if (
    /\b(abrir|ir para|mudar para|entrar no)\b.*\b(modo\s+)?(studio|workspace|estudio)\b/.test(
      normalized
    )
  ) {
    return 'studio';
  }

  const safeAssistant = assistantName
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  if (
    /\b(voltar|abrir|ir)\b.*\b(modo\s+)?assistente\b/.test(normalized) ||
    (safeAssistant && new RegExp(`\\b(voltar|abrir)\\b.*\\b${safeAssistant}\\b`).test(normalized))
  ) {
    return 'assistant';
  }

  return null;
}

export function getStoredLedRingStyle(): LedRingStyle {
  try {
    const raw = localStorage.getItem(getAccountStorageKey('calmon_led_ring_style'));
    if (raw === 'semantic' || raw === 'cyan_hud' || raw === 'rgb_fluid') {
      return raw;
    }
  } catch {}
  return 'semantic';
}

export function saveStoredLedRingStyle(style: LedRingStyle): void {
  try {
    localStorage.setItem(getAccountStorageKey('calmon_led_ring_style'), style);
  } catch {}
}

export function isAssistantOnboardingDone(): boolean {
  try {
    return localStorage.getItem(getAccountStorageKey('calmon_assistant_onboarding_done')) === '1';
  } catch {
    return false;
  }
}

export function markAssistantOnboardingDone(): void {
  try {
    localStorage.setItem(getAccountStorageKey('calmon_assistant_onboarding_done'), '1');
  } catch {}
}
