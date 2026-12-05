import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BARGE_IN_FRAMES,
  BARGE_IN_RMS_THRESHOLD,
  evaluateBargeIn,
  type BargeInGateState,
} from '../voice/bargeInMonitor';

function freshState(): BargeInGateState {
  return { frames: 0, triggered: false };
}

test('bargeIn: silêncio e ruído fraco não disparam', () => {
  const state = freshState();
  for (let i = 0; i < 20; i += 1) {
    assert.equal(evaluateBargeIn(state, BARGE_IN_RMS_THRESHOLD / 2), false);
  }
  assert.equal(state.triggered, false);
});

test('bargeIn: N frames consecutivos acima do limiar disparam uma única vez', () => {
  const state = freshState();
  for (let i = 0; i < BARGE_IN_FRAMES - 1; i += 1) {
    assert.equal(evaluateBargeIn(state, 0.5), false);
  }
  assert.equal(evaluateBargeIn(state, 0.5), true);
  assert.equal(evaluateBargeIn(state, 0.5), false);
  assert.equal(state.triggered, true);
});

test('bargeIn: frame abaixo do limiar zera a janela de confirmação', () => {
  const state = freshState();
  evaluateBargeIn(state, 0.5);
  evaluateBargeIn(state, 0.5);
  evaluateBargeIn(state, 0.01);
  assert.equal(state.frames, 0);
  assert.equal(evaluateBargeIn(state, 0.5), false);
  assert.equal(evaluateBargeIn(state, 0.5), false);
  assert.equal(evaluateBargeIn(state, 0.5), true);
});

test('bargeIn: limiar e janela configuráveis', () => {
  const state = freshState();
  assert.equal(evaluateBargeIn(state, 0.2, 0.3, 1), false);
  assert.equal(evaluateBargeIn(state, 0.4, 0.3, 1), true);
});
