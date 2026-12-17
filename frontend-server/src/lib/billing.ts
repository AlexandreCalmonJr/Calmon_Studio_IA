/** Contratos de consumo/custos usados pela aba Planos & Faturamento. */
import { apiJson } from './api';

export interface TelemetrySummary {
  total_inferences?: number;
  successful?: number;
  failed?: number;
  total_tokens?: number;
  total_cost_usd?: number;
  average_latency_ms?: number;
}

export interface TelemetryResponse {
  summary?: TelemetrySummary;
}

export interface HybridConfigView {
  provider_name?: string;
  enabled?: boolean;
  default_model?: string;
  current_spend_usd?: number;
  max_budget_usd?: number;
  has_api_key?: boolean;
}

export const fetchTelemetrySummary = (): Promise<TelemetryResponse> =>
  apiJson<TelemetryResponse>('/system/inference-telemetry?limit=1');

export const fetchHybridConfig = (): Promise<HybridConfigView> =>
  apiJson<HybridConfigView>('/models/hybrid-config');
