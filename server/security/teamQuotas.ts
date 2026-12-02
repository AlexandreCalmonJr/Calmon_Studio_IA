/**
 * Pilar 3 — Motor de Cotas e Limites de Custo por Usuário (Escala para Equipes).
 * Módulo puro e testável para avaliação de cotas diárias de requisições e orçamento mensal em USD.
 */

export interface UserQuotaConfig {
  owner_user_id: string;
  daily_request_limit: number;
  monthly_cost_limit_usd: number;
  max_tokens_per_request: number;
  enforcement_mode: 'enforce' | 'warn_only';
  updated_at: string;
}

export interface UserQuotaUsageSnapshot {
  requests_today: number;
  tokens_today: number;
  cost_month_usd: number;
  requests_month: number;
}

export interface UserQuotaEvaluation {
  allowed: boolean;
  warning: boolean;
  reason: string | null;
  requests_remaining: number;
  cost_remaining_usd: number;
  requests_percent: number;
  cost_percent: number;
}

export const DEFAULT_USER_QUOTA: Omit<UserQuotaConfig, 'owner_user_id' | 'updated_at'> = {
  daily_request_limit: 250,
  monthly_cost_limit_usd: 25.0,
  max_tokens_per_request: 32_000,
  enforcement_mode: 'enforce',
};

export function sanitizeQuotaPatch(input: {
  daily_request_limit?: unknown;
  monthly_cost_limit_usd?: unknown;
  max_tokens_per_request?: unknown;
  enforcement_mode?: unknown;
}): Partial<Omit<UserQuotaConfig, 'owner_user_id' | 'updated_at'>> {
  const out: Partial<Omit<UserQuotaConfig, 'owner_user_id' | 'updated_at'>> = {};

  if (input.daily_request_limit !== undefined) {
    const val = Number(input.daily_request_limit);
    if (Number.isFinite(val)) {
      out.daily_request_limit = Math.max(1, Math.min(100_000, Math.round(val)));
    }
  }

  if (input.monthly_cost_limit_usd !== undefined) {
    const val = Number(input.monthly_cost_limit_usd);
    if (Number.isFinite(val)) {
      out.monthly_cost_limit_usd = Number(Math.max(0.1, Math.min(100_000, val)).toFixed(2));
    }
  }

  if (input.max_tokens_per_request !== undefined) {
    const val = Number(input.max_tokens_per_request);
    if (Number.isFinite(val)) {
      out.max_tokens_per_request = Math.max(512, Math.min(500_000, Math.round(val)));
    }
  }

  if (input.enforcement_mode === 'enforce' || input.enforcement_mode === 'warn_only') {
    out.enforcement_mode = input.enforcement_mode;
  }

  return out;
}

export function evaluateUserQuotaStatus(
  quota: Pick<UserQuotaConfig, 'daily_request_limit' | 'monthly_cost_limit_usd' | 'enforcement_mode'>,
  usage: Pick<UserQuotaUsageSnapshot, 'requests_today' | 'cost_month_usd'>
): UserQuotaEvaluation {
  const dailyLimit = Math.max(1, Number(quota.daily_request_limit || DEFAULT_USER_QUOTA.daily_request_limit));
  const monthlyBudget = Math.max(0.01, Number(quota.monthly_cost_limit_usd || DEFAULT_USER_QUOTA.monthly_cost_limit_usd));
  const reqToday = Math.max(0, Number(usage.requests_today || 0));
  const costMonth = Math.max(0, Number(usage.cost_month_usd || 0));

  const requestsPercent = Number(((reqToday / dailyLimit) * 100).toFixed(1));
  const costPercent = Number(((costMonth / monthlyBudget) * 100).toFixed(1));
  const requestsRemaining = Math.max(0, dailyLimit - reqToday);
  const costRemainingUsd = Number(Math.max(0, monthlyBudget - costMonth).toFixed(4));

  const dailyExceeded = reqToday >= dailyLimit;
  const budgetExceeded = costMonth >= monthlyBudget;

  let reason: string | null = null;
  if (dailyExceeded) {
    reason = `Cota diária atingida (${reqToday}/${dailyLimit} requisições hoje). Ajuste o limite em Uso & Custos ou aguarde a renovação diária.`;
  } else if (budgetExceeded) {
    reason = `Orçamento mensal de IA atingido (US$ ${costMonth.toFixed(2)} / US$ ${monthlyBudget.toFixed(2)}). Use modelos locais (Ollama) ou ajuste seu limite em Uso & Custos.`;
  }

  const allowed = quota.enforcement_mode === 'warn_only' ? true : !dailyExceeded && !budgetExceeded;
  const warning = dailyExceeded || budgetExceeded || requestsPercent >= 80 || costPercent >= 80;

  return {
    allowed,
    warning,
    reason,
    requests_remaining: requestsRemaining,
    cost_remaining_usd: costRemainingUsd,
    requests_percent: requestsPercent,
    cost_percent: costPercent,
  };
}
