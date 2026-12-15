import { API_BASE } from '../../services/api/client';
import { apiFetch } from '../../services/chat/sessionTransport';

/** Resposta real de `GET /api/v1/system/check-release`. */
export interface ReleaseInfo {
  current_version?: string;
  latest_version?: string;
  update_available?: boolean;
  release_url?: string;
  release_name?: string;
  status?: string;
}

/** Recorte de `GET /api/v1/system/health/details` usado na página Sobre. */
export interface RuntimeDetails {
  status?: string;
  uptime_seconds?: number;
  node_version?: string;
  platform?: string;
  arch?: string;
  kill_switch?: boolean;
  network_isolated?: boolean;
}

async function getJson<T>(path: string): Promise<T> {
  const response = await apiFetch(`${API_BASE}${path}`, { credentials: 'include' });
  if (!response.ok) {
    throw new Error(`O servidor respondeu ${response.status} ao consultar ${path}.`);
  }
  return (await response.json()) as T;
}

export const fetchReleaseInfo = (): Promise<ReleaseInfo> =>
  getJson<ReleaseInfo>('/system/check-release');

export const fetchRuntimeDetails = (): Promise<RuntimeDetails> =>
  getJson<RuntimeDetails>('/system/health/details');
