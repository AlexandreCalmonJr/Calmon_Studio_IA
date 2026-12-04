/**
 * Proatividade com orçamento de interrupção.
 *
 * Regras: quiet hours, snooze, intervalo mínimo e no máximo uma sugestão por
 * janela. Na dúvida, não interromper.
 */
import crypto from 'node:crypto';
import { nowIso } from '../state/serverState.ts';
import { getProactivityPreferences } from './state.ts';

export interface ProactivityDecision {
  allowed: boolean;
  reason: string;
  suggestion?: { id: string; title: string; body: string; created_at: string };
  nextAllowedAt?: string;
}

function isWithinQuietHours(startHour: number, endHour: number, date = new Date()): boolean {
  const hour = date.getHours();
  if (startHour === endHour) return false;
  if (startHour < endHour) return hour >= startHour && hour < endHour;
  return hour >= startHour || hour < endHour;
}

export function evaluateProactivity(userId: string, now = new Date()): ProactivityDecision {
  const prefs = getProactivityPreferences(userId);

  if (!prefs.enabled) {
    return { allowed: false, reason: 'proactivity_disabled' };
  }

  if (prefs.snoozed_until && Date.parse(prefs.snoozed_until) > now.getTime()) {
    return { allowed: false, reason: 'snoozed', nextAllowedAt: prefs.snoozed_until };
  }

  if (isWithinQuietHours(prefs.quiet_hours_start, prefs.quiet_hours_end, now)) {
    return { allowed: false, reason: 'quiet_hours' };
  }

  if (prefs.last_suggestion_at) {
    const elapsedMs = now.getTime() - Date.parse(prefs.last_suggestion_at);
    const minMs = Math.max(1, prefs.min_interval_minutes) * 60_000;
    if (elapsedMs < minMs) {
      return {
        allowed: false,
        reason: 'min_interval',
        nextAllowedAt: new Date(Date.parse(prefs.last_suggestion_at) + minMs).toISOString(),
      };
    }
  }

  return { allowed: true, reason: 'ok' };
}

export function suggest(
  userId: string,
  input: { title: string; body?: string; now?: Date }
): ProactivityDecision {
  const decision = evaluateProactivity(userId, input.now);
  if (!decision.allowed) return decision;

  const prefs = getProactivityPreferences(userId);
  const suggestion = {
    id: `sug_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    title: String(input.title || '').slice(0, 200),
    body: String(input.body || '').slice(0, 800),
    created_at: nowIso(),
    accepted: null as boolean | null,
  };
  prefs.suggestions.unshift(suggestion);
  if (prefs.suggestions.length > 50) prefs.suggestions.length = 50;
  prefs.last_suggestion_at = suggestion.created_at;

  return { allowed: true, reason: 'ok', suggestion };
}

export function snooze(userId: string, minutes: number): { snoozed_until: string } {
  const prefs = getProactivityPreferences(userId);
  const until = new Date(Date.now() + Math.max(1, minutes) * 60_000).toISOString();
  prefs.snoozed_until = until;
  return { snoozed_until: until };
}

export function configure(
  userId: string,
  patch: {
    enabled?: boolean;
    min_interval_minutes?: number;
    quiet_hours_start?: number;
    quiet_hours_end?: number;
  }
): ReturnType<typeof getProactivityPreferences> {
  const prefs = getProactivityPreferences(userId);
  if (typeof patch.enabled === 'boolean') prefs.enabled = patch.enabled;
  if (Number.isFinite(Number(patch.min_interval_minutes))) {
    prefs.min_interval_minutes = Math.max(1, Math.min(1440, Number(patch.min_interval_minutes)));
  }
  if (Number.isFinite(Number(patch.quiet_hours_start))) {
    prefs.quiet_hours_start = Math.max(0, Math.min(23, Number(patch.quiet_hours_start)));
  }
  if (Number.isFinite(Number(patch.quiet_hours_end))) {
    prefs.quiet_hours_end = Math.max(0, Math.min(23, Number(patch.quiet_hours_end)));
  }
  return prefs;
}

export function status(userId: string): {
  preferences: ReturnType<typeof getProactivityPreferences>;
  decision: ProactivityDecision;
} {
  return {
    preferences: getProactivityPreferences(userId),
    decision: evaluateProactivity(userId),
  };
}
