import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_INTENTS,
  INTENT_CATEGORIES,
} from '../../frontend-antigo/services/assistant/intents/intentCatalog.ts';
import { DETECTABLE_INTENT_NAMES } from '../../frontend-antigo/services/assistant/intents/intentDetector.ts';
import { ASSISTANT_INTENT_HANDLERS } from './assistantIntents/index.ts';

/**
 * `fallback` e `unknown` são internos: existem no catálogo e no executor, mas
 * não têm regra no detector porque nunca são "pedidos" pelo usuário.
 */
const INTERNAL = new Set(['fallback', 'unknown']);

const catalogNames = ALL_INTENTS.map((intent) => intent.name);

test('catálogo: sem nomes duplicados e toda intenção tem descrição e exemplos', () => {
  assert.equal(new Set(catalogNames).size, catalogNames.length, 'nome duplicado no catálogo');
  for (const intent of ALL_INTENTS) {
    assert.ok(intent.name.trim().length > 0, 'intenção sem nome');
    assert.ok(intent.description.trim().length > 0, `${intent.name} sem descrição`);
    assert.ok(intent.examples.length > 0, `${intent.name} sem exemplos`);
    assert.ok(Array.isArray(intent.slots), `${intent.name} sem lista de slots`);
    assert.ok(intent.category.trim().length > 0, `${intent.name} sem categoria`);
  }
  assert.ok(INTENT_CATEGORIES.length > 0);
});

test('contrato: toda intenção do catálogo tem regra no detector', () => {
  const detected = new Set(DETECTABLE_INTENT_NAMES);
  assert.deepEqual(
    catalogNames.filter((name) => !detected.has(name) && !INTERNAL.has(name)),
    [],
    'catálogo sem regra no detector'
  );
});

test('contrato: toda intenção do catálogo tem handler no executor', () => {
  const handled = new Set(Object.keys(ASSISTANT_INTENT_HANDLERS));
  assert.deepEqual(
    catalogNames.filter((name) => !handled.has(name)),
    [],
    'catálogo sem handler no executor'
  );
});

test('contrato: toda regra do detector está no catálogo', () => {
  const catalog = new Set(catalogNames);
  assert.deepEqual(
    [...DETECTABLE_INTENT_NAMES].filter((name) => !catalog.has(name)),
    [],
    'regra detectável sem entrada no catálogo'
  );
});

test('contrato: nenhum handler órfão fora do catálogo', () => {
  const catalog = new Set(catalogNames);
  assert.deepEqual(
    Object.keys(ASSISTANT_INTENT_HANDLERS).filter(
      (name) => !catalog.has(name) && !INTERNAL.has(name)
    ),
    [],
    'handler sem intenção no catálogo'
  );
});
