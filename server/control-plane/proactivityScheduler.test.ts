import test from 'node:test';
import assert from 'node:assert/strict';
import { getProactivityPreferences, resetControlPlaneState } from './state.ts';
import {
  listProactiveCandidates,
  queueProactiveCandidate,
  resetProactivityScheduler,
  runProactivityTick,
} from './proactivityScheduler.ts';

function allow(userId: string, now: Date): void {
  const prefs = getProactivityPreferences(userId);
  prefs.enabled = true;
  prefs.quiet_hours_start = 0;
  prefs.quiet_hours_end = 0;
  prefs.min_interval_minutes = 1;
  prefs.snoozed_until = null;
  prefs.last_suggestion_at = new Date(now.getTime() - 5 * 60_000).toISOString();
}

test('tick entrega no máximo um candidato e não repete', () => {
  resetControlPlaneState();
  resetProactivityScheduler();
  const now = new Date('2026-12-04T12:00:00');
  allow('user-tick', now);
  queueProactiveCandidate({ id: 'c1', userId: 'user-tick', title: 'Aprovação antiga' });

  const events: Array<{ type: string; payload: any }> = [];
  const first = runProactivityTick({
    now,
    automatic: false,
    broadcast: (type, payload) => events.push({ type, payload }),
  });
  assert.equal(first.sent.length, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'proactivity_suggestion');
  assert.equal(events[0].payload.title, 'Aprovação antiga');

  const second = runProactivityTick({
    now: new Date(now.getTime() + 2 * 60_000),
    automatic: false,
    broadcast: () => {
      throw new Error('não deveria reenviar');
    },
  });
  assert.equal(second.sent.length, 0);
  assert.equal(listProactiveCandidates('user-tick')[0].sentAt !== undefined, true);
});

test('snooze e intervalo mínimo bloqueiam o tick com motivo', () => {
  resetControlPlaneState();
  resetProactivityScheduler();
  const now = new Date('2026-12-04T12:00:00');

  const snoozed = getProactivityPreferences('user-snooze');
  snoozed.enabled = true;
  snoozed.quiet_hours_start = 0;
  snoozed.quiet_hours_end = 0;
  snoozed.snoozed_until = new Date(now.getTime() + 10 * 60_000).toISOString();
  queueProactiveCandidate({ id: 'c2', userId: 'user-snooze', title: 'Incidente' });

  const snoozedTick = runProactivityTick({ now, automatic: false, broadcast: () => undefined });
  assert.equal(snoozedTick.sent.length, 0);
  assert.equal(
    snoozedTick.skipped.find((item) => item.candidate.userId === 'user-snooze')?.decision.reason,
    'snoozed'
  );

  const intervalo = getProactivityPreferences('user-interval');
  intervalo.enabled = true;
  intervalo.quiet_hours_start = 0;
  intervalo.quiet_hours_end = 0;
  intervalo.min_interval_minutes = 30;
  intervalo.last_suggestion_at = new Date(now.getTime() - 60_000).toISOString();
  queueProactiveCandidate({ id: 'c3', userId: 'user-interval', title: 'Outro' });

  const intervalTick = runProactivityTick({ now, automatic: false, broadcast: () => undefined });
  assert.equal(intervalTick.sent.length, 0);
  assert.equal(
    intervalTick.skipped.find((item) => item.candidate.userId === 'user-interval')?.decision.reason,
    'min_interval'
  );
});
