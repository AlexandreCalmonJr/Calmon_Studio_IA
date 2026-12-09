/**
 * Estado do Control Plane.
 *
 * Mantido separado do `serverState` para que a camada de controle tenha ciclo de
 * vida próprio (testável e resetável) sem poluir o estado legado do app.
 */
import { nowIso } from '../state/serverState.ts';
import type { LiveSessionState } from './types.ts';

export interface DesignTokenSet {
  id: string;
  name: string;
  colors: Record<string, string>;
  typography: Record<string, string | number>;
  spacing: number[];
  radius: number[];
  updated_at: string;
}

export interface CreativeJob {
  id: string;
  kind: 'image' | 'video' | 'spreadsheet' | 'music';
  prompt: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  provider: string;
  result_url?: string;
  artifact_id?: string;
  metadata?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ArtifactRecord {
  id: string;
  kind: 'image' | 'video' | 'spreadsheet' | 'document' | 'spec' | 'package' | 'report';
  title: string;
  mime_type: string;
  size_bytes: number;
  url?: string;
  created_at: string;
}

export interface NavigationState {
  active_module: string | null;
  history: string[];
  updated_at: string;
}

export interface KnowledgeMemoryRecord {
  id: string;
  title: string;
  content: string;
  tags: string[];
  source: string;
  created_at: string;
  updated_at: string;
}

export interface SessionMemoryRecord {
  key: string;
  value: string;
  updated_at: string;
}

export interface MediaState {
  playing: boolean;
  track: string | null;
  volume: number;
  voice: string;
  updated_at: string;
}

export interface ProactivityPreferences {
  enabled: boolean;
  min_interval_minutes: number;
  quiet_hours_start: number;
  quiet_hours_end: number;
  snoozed_until: string | null;
  last_suggestion_at: string | null;
  suggestions: Array<{ id: string; title: string; body: string; created_at: string; accepted: boolean | null }>;
}

export interface QaRunRecord {
  id: string;
  project_id: string;
  suite: string;
  status: 'queued' | 'running' | 'passed' | 'failed';
  checks: Array<{ name: string; status: 'passed' | 'failed' | 'skipped'; detail: string }>;
  started_at: string;
  finished_at: string | null;
}

export interface AppBuildRecord {
  id: string;
  app_id: string;
  target: 'android' | 'windows' | 'both';
  status: 'queued' | 'running' | 'done' | 'failed';
  artifact_id?: string;
  created_at: string;
  updated_at: string;
}

export interface MetricRecord {
  capabilityId: string;
  status: 'executed' | 'pending_approval' | 'denied' | 'failed' | 'undone';
  risk: string;
  durationMs: number;
  actor: string;
  source: string;
  sessionId?: string;
  timestamp: string;
  /** Orçamento de latência declarado pela capacidade, quando houver. */
  budgetMs?: number;
  /** `true` quando `durationMs` ultrapassou `budgetMs`. */
  budgetExceeded?: boolean;
}

const MAX_METRICS = 2_000;
const MAX_JOBS = 200;

export const controlPlaneState = {
  navigation: {
    active_module: null,
    history: [],
    updated_at: nowIso(),
  } as NavigationState,
  creativeJobs: [] as CreativeJob[],
  artifacts: [] as ArtifactRecord[],
  designTokens: [
    {
      id: 'brand_default',
      name: 'Marca Padrão',
      colors: {
        primary: '#f97316',
        secondary: '#38bdf8',
        background: '#0b1120',
        surface: '#111827',
        text: '#f8fafc',
        muted: '#94a3b8',
        success: '#10b981',
        warning: '#f59e0b',
        danger: '#ef4444',
      },
      typography: { font_family: 'Inter', base_size: 16, scale: 1.25, weight_regular: 400, weight_bold: 700 },
      spacing: [4, 8, 12, 16, 24, 32, 48, 64],
      radius: [4, 8, 12, 16, 999],
      updated_at: nowIso(),
    },
  ] as DesignTokenSet[],
  knowledge: [] as KnowledgeMemoryRecord[],
  sessionMemory: new Map<string, SessionMemoryRecord[]>(),
  media: {
    playing: false,
    track: null,
    volume: 70,
    voice: 'Calmon',
    updated_at: nowIso(),
  } as MediaState,
  proactivity: new Map<string, ProactivityPreferences>(),
  qaRuns: [] as QaRunRecord[],
  appBuilds: [] as AppBuildRecord[],
  metrics: [] as MetricRecord[],
  liveSessions: new Map<string, LiveSessionState>(),
};

export function resetControlPlaneState(): void {
  controlPlaneState.navigation = { active_module: null, history: [], updated_at: nowIso() };
  controlPlaneState.creativeJobs = [];
  controlPlaneState.artifacts = [];
  controlPlaneState.designTokens = [];
  controlPlaneState.knowledge = [];
  controlPlaneState.sessionMemory = new Map();
  controlPlaneState.media = {
    playing: false,
    track: null,
    volume: 70,
    voice: 'Calmon',
    updated_at: nowIso(),
  };
  controlPlaneState.proactivity = new Map();
  controlPlaneState.qaRuns = [];
  controlPlaneState.appBuilds = [];
  controlPlaneState.metrics = [];
  controlPlaneState.liveSessions = new Map();
}

export function pushMetric(record: MetricRecord): void {
  controlPlaneState.metrics.unshift(record);
  if (controlPlaneState.metrics.length > MAX_METRICS) {
    controlPlaneState.metrics.length = MAX_METRICS;
  }
}

export function pushCreativeJob(job: CreativeJob): CreativeJob {
  controlPlaneState.creativeJobs.unshift(job);
  if (controlPlaneState.creativeJobs.length > MAX_JOBS) {
    controlPlaneState.creativeJobs.length = MAX_JOBS;
  }
  return job;
}

export function pushArtifact(artifact: ArtifactRecord): ArtifactRecord {
  controlPlaneState.artifacts.unshift(artifact);
  if (controlPlaneState.artifacts.length > MAX_JOBS) {
    controlPlaneState.artifacts.length = MAX_JOBS;
  }
  return artifact;
}

export function getProactivityPreferences(userId: string): ProactivityPreferences {
  const existing = controlPlaneState.proactivity.get(userId);
  if (existing) return existing;
  const seeded: ProactivityPreferences = {
    enabled: true,
    min_interval_minutes: 30,
    quiet_hours_start: 22,
    quiet_hours_end: 7,
    snoozed_until: null,
    last_suggestion_at: null,
    suggestions: [],
  };
  controlPlaneState.proactivity.set(userId, seeded);
  return seeded;
}

export function getSessionMemory(userId: string, sessionId: string): SessionMemoryRecord[] {
  const key = `${userId}:${sessionId}`;
  const existing = controlPlaneState.sessionMemory.get(key);
  if (existing) return existing;
  const seeded: SessionMemoryRecord[] = [];
  controlPlaneState.sessionMemory.set(key, seeded);
  return seeded;
}
