import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DEFAULT_CALMON_AVATAR_CONFIG,
  sanitizeCalmonAvatarConfig,
} from '../core/calmonAvatarEngine';
import {
  createCalmonStateSnapshot,
  resolveCalmonCoreState,
  type CalmonCoreVisualState,
} from '../core/calmonStateMachine';
import { CalmonSlimeSvg } from '../../../features/assistant/mascot/CalmonSlimeSvg';

test('calmonAvatarEngine sanitizes inputs and falls back safely on invalid values', () => {
  const valid = sanitizeCalmonAvatarConfig({
    color: 'cyan',
    accessory: 'wizard_hat',
    outfit: 'mage',
    personality: 'curious',
    animationsEnabled: false,
  });
  assert.deepEqual(valid, {
    form: 'slime',
    color: 'cyan',
    accessory: 'wizard_hat',
    outfit: 'mage',
    personality: 'curious',
    animationsEnabled: false,
  });

  const fallback = sanitizeCalmonAvatarConfig({
    color: 'neon_pink',
    accessory: 'laser_gun',
    outfit: 'cyborg',
    personality: 'chaotic',
  });
  assert.deepEqual(fallback, DEFAULT_CALMON_AVATAR_CONFIG);
});

test('calmonStateMachine resolves all 8 states with deterministic priority', () => {
  assert.equal(resolveCalmonCoreState({}), 'IDLE');
  assert.equal(resolveCalmonCoreState({ isSleeping: true }), 'SLEEPING');
  assert.equal(resolveCalmonCoreState({ hasSuccess: true, isSleeping: true }), 'SUCCESS');
  assert.equal(resolveCalmonCoreState({ isSpeaking: true, hasSuccess: true }), 'SPEAKING');
  assert.equal(resolveCalmonCoreState({ isThinking: true, isSpeaking: true }), 'THINKING');
  assert.equal(resolveCalmonCoreState({ isWorking: true, isThinking: true }), 'WORKING');
  assert.equal(resolveCalmonCoreState({ isListening: true, isWorking: true }), 'LISTENING');
  assert.equal(
    resolveCalmonCoreState({ hasError: true, isListening: true, isWorking: true }),
    'ERROR'
  );

  const workSnap = createCalmonStateSnapshot({
    isWorking: true,
    activeAgentName: 'Arquiteto',
  });
  assert.equal(workSnap.state, 'WORKING');
  assert.equal(workSnap.statusLabel, 'Executando');
  assert.match(workSnap.activityText, /Arquiteto/);
});

test('CalmonSlimeSvg renders lightweight vector SVG across states and RPG accessories', () => {
  const states: CalmonCoreVisualState[] = [
    'IDLE',
    'LISTENING',
    'THINKING',
    'SPEAKING',
    'WORKING',
    'SUCCESS',
    'ERROR',
    'SLEEPING',
  ];

  for (const state of states) {
    const html = renderToStaticMarkup(
      React.createElement(CalmonSlimeSvg, {
        state,
        avatarConfig: {
          form: 'slime',
          color: 'blue',
          accessory: 'crown',
          outfit: 'mage',
          personality: 'cheerful',
          animationsEnabled: true,
        },
        size: 120,
      })
    );
    assert.match(html, /role="img"/);
    assert.match(html, /<svg/);
    assert.match(html, new RegExp(`calmon-slime--${state.toLowerCase()}`));
  }
});

