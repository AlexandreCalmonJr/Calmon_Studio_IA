/** Contratos de segurança/cofre usados pela aba Segurança & Chaves. */
import { apiJson } from './api';

export interface CyberShieldStatus {
  status?: string;
  network_isolated?: boolean;
  pii_shield_enabled?: boolean;
  kill_switch_active?: boolean;
}

export interface SentinelState {
  vault_locked?: boolean;
  kill_switch_active?: boolean;
  pii_shield_enabled?: boolean;
  quarantined_agents?: string[];
  incidents?: unknown[];
}

export interface LocalSecurityState {
  enabled?: boolean;
  method?: string;
  hasCredential?: boolean;
  hasPasswordFallback?: boolean;
}

export const fetchCyberShieldStatus = (): Promise<CyberShieldStatus> =>
  apiJson<CyberShieldStatus>('/security/cyber-shield-status');

export const fetchSentinelState = (): Promise<SentinelState> =>
  apiJson<SentinelState>('/security/sentinel');

export const fetchLocalSecurity = (): Promise<LocalSecurityState> =>
  apiJson<LocalSecurityState>('/auth/local-security');

/** Alterna o isolamento de rede (admin). */
export const setNetworkIsolation = (enabled: boolean): Promise<unknown> =>
  apiJson('/security/network-isolation', {
    method: 'POST',
    body: JSON.stringify({ enabled }),
  });
