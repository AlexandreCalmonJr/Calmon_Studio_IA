/**
 * Contratos defensivos de diagnóstico do servidor para a página de monitoramento.
 *
 * Os endpoints de sistema variam entre versões do backend (campos opcionais,
 * `components` como objeto ou lista, valores string ou objeto), então tudo é
 * lido com fallback e nada assume um formato rígido. Sem `any`.
 */
import { apiJson } from './api';

// --- GET /system/health ---

export interface SystemHealthResponse {
  status?: string;
  /** Objeto `{ nome: estado }` ou lista; cada valor pode ser string, número ou objeto. */
  components?: Record<string, unknown> | unknown[];
  uptime_s?: number;
  uptime_seconds?: number;
  version?: string;
}

/** Componente de saúde já normalizado para a tabela da UI. */
export interface HealthComponentInfo {
  name: string;
  status?: string;
  latency_ms?: number;
  detail?: string;
}

// --- GET /system/resources ---

export interface SystemResourcesResponse {
  cpu_percent?: number;
  ram_percent?: number;
  ram_used_mb?: number;
  ram_total_mb?: number;
  disk_percent?: number;
  disk_free_gb?: number;
  disk_total_gb?: number;
  inference_queue_active?: number;
  inference_queue_waiting?: number;
  is_throttled?: boolean;
  offline_mode_active?: boolean;
}

// --- GET /system/sidecar ---

/** Estado do sidecar Python; nomes alternativos cobertos com fallback na UI. */
export interface SidecarStatusResponse {
  state?: string;
  status?: string;
  url?: string;
  pid?: number | null;
  restarts?: number;
  lastError?: string | null;
  last_error?: string | null;
  detail?: string;
}

export const fetchSystemHealth = (): Promise<SystemHealthResponse> =>
  apiJson<SystemHealthResponse>('/system/health');

export const fetchSystemResources = (): Promise<SystemResourcesResponse> =>
  apiJson<SystemResourcesResponse>('/system/resources');

export const fetchSidecarStatus = (): Promise<SidecarStatusResponse> =>
  apiJson<SidecarStatusResponse>('/system/sidecar');

// --- Normalização defensiva de `components` ---

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function toText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

function toDetail(value: unknown): string | undefined {
  const text = toText(value);
  if (text) return text;
  if (value === null || value === undefined) return undefined;
  try {
    const json = JSON.stringify(value);
    return json ? json.slice(0, 160) : undefined;
  } catch {
    return undefined;
  }
}

function summarize(record: Record<string, unknown>): string | undefined {
  const parts = Object.entries(record)
    .filter(([key, value]) => !['status', 'latency_ms', 'detail', 'name'].includes(key) && value != null)
    .map(([key, value]) => {
      const text = toText(value) ?? (Array.isArray(value) ? `${value.length} item(ns)` : undefined);
      return text ? `${key}: ${text}` : null;
    })
    .filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.slice(0, 4).join(' · ') : undefined;
}

function normalizeComponent(name: string, value: unknown): HealthComponentInfo {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { name, status: toText(value) };
  }
  const record = value as Record<string, unknown>;
  const latency = record.latency_ms;
  return {
    name,
    status: toText(record.status),
    latency_ms: typeof latency === 'number' && Number.isFinite(latency) ? latency : undefined,
    detail: toDetail(record.detail) ?? summarize(record),
  };
}

/**
 * Converte `components` (objeto OU lista, valores string OU objeto) em linhas
 * estáveis para a tabela. Nunca lança: entradas estranhas viram só o nome.
 */
export function normalizeHealthComponents(
  components: SystemHealthResponse['components']
): HealthComponentInfo[] {
  if (Array.isArray(components)) {
    return components.map((item, index) => {
      const record = asRecord(item);
      const name = (record ? toText(record.name) : toText(item)) ?? `componente-${index + 1}`;
      return normalizeComponent(name, item);
    });
  }
  const record = asRecord(components);
  if (!record) return [];
  return Object.entries(record).map(([name, value]) => normalizeComponent(name, value));
}
