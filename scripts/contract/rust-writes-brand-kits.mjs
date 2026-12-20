#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `brand-kits` (namespace `brand_kits`).
 *
 * Semeia o namespace com 40 kits (o teto do router), executa as 5 ops do
 * example `brand-kits-equivalence` via HTTP nas rotas reais do Express
 * (`server/routes/brandKitsRouter.ts`) e compara com o Rust, que roda contra
 * uma CÓPIA idêntica do banco com o MESMO arquivo de ops.
 *
 * Normalização declarada: timestamps ISO e ids aleatórios `kit_` viram
 * placeholders; versões, slices, ordem e contagens são comparados exato.
 *
 * Uso: `npm run contract:rust-writes:brand-kits` (ou
 * `tsx scripts/contract/rust-writes-brand-kits.mjs`).
 */
import { runStateEquivalenceContract } from './rust-writes-state-harness.mjs';

const FIXED_CREATED_AT = '2026-01-01T00:00:00.000Z';
const FIXED_UPDATED_AT = '2026-01-02T00:00:00.000Z';
const MAX_KITS = 40;

/** Kit completo usado como base dos kits semeados. */
function baseKit(id, overrides = {}) {
  return {
    id,
    name: `Kit ${id}`,
    status: 'Rascunho',
    description: '',
    version: 'v1.0',
    colors: [],
    typography: [],
    components: [],
    createdAt: FIXED_CREATED_AT,
    updatedAt: FIXED_UPDATED_AT,
    ...overrides,
  };
}

/**
 * Seed: 3 kits especiais (versão válida, status, versão estranha) + kits
 * simples até o teto de 40. Ids são fixos para as ops poderem referenciá-los
 * nos dois lados (o Rust gera ids aleatórios só nas criações).
 */
function buildSeed() {
  const kits = [
    baseKit('kit_seed_a', {
      name: 'Kit Principal',
      status: 'Ativo',
      description: 'descrição semeada',
      version: 'v1.7',
      colors: [
        { name: 'Primária', role: 'brand', hex: '#112233' },
        { name: 'Secundária', role: 'accent', hex: '#abc' },
        { name: 'Sem hex válido', role: 'x', hex: 'invalido' },
      ],
      typography: [{ label: 'Título', spec: '32/40', sample: 'Aa' }],
      components: [{ name: 'Botão', kind: 'UI', files: 3 }],
    }),
    baseKit('kit_seed_b', { name: 'Kit Secundário', status: 'Rascunho' }),
    baseKit('kit_seed_weird', { name: 'Kit Versão Estranha', status: 'Arquivado', version: 'v2.5' }),
  ];
  while (kits.length < MAX_KITS) {
    kits.push(baseKit(`kit_seed_${kits.length - 3}`));
  }
  return kits;
}

/**
 * Ops na ordem: leitura, criações (válida + validações), listagem, updates
 * (parcial, inválido, versão estranha, inexistente), exports e deletes.
 */
const OPS = [
  { op: 'listKits' },
  {
    op: 'createKit',
    input: {
      name: '  Novo Kit  ',
      status: 'Ativo',
      description: '  uma descrição  ',
      colors: [
        { name: '  Primária  ', role: ' brand ', hex: '#ABCDEF' },
        { name: 'Inválida', role: '', hex: 'zzz' },
        { role: 'sem nome', hex: '#fff' },
        'primitivo',
        { name: 'Curta', hex: '#123' },
      ],
      typography: [
        { label: '  Título  ', spec: ' 32/40 ', sample: ' Aa ' },
        { spec: 'sem label' },
        'primitivo',
      ],
      components: [
        { name: '  Botão  ', kind: '', files: '3.9' },
        { name: 'Sem kind', files: -2 },
        { name: 'NaN', kind: '  X  ', files: 'abc' },
        { name: 'Booleano', files: true },
        { files: 1 },
      ],
    },
  },
  { op: 'createKit', input: { name: '   ', colors: [] } },
  { op: 'createKit', input: {} },
  { op: 'listKits' },
  {
    op: 'updateKit',
    id: 'kit_seed_a',
    patch: {
      name: '  Renomeado  ',
      description: '',
      status: 'Arquivado',
      colors: [
        { name: 'Nova', role: 'r', hex: '#010203' },
        { name: '', hex: '#fff' },
      ],
      typography: [{ label: 'Nova tipografia', spec: 's', sample: 'x' }],
      components: [{ name: 'Novo componente', files: 2 }],
    },
  },
  {
    op: 'updateKit',
    id: 'kit_seed_a',
    patch: { name: '   ', status: 'Inválido', version: 'v9.9' },
  },
  { op: 'updateKit', id: 'kit_seed_weird', patch: { description: '  outra  ' } },
  { op: 'updateKit', id: 'kit_nao_existe', patch: { name: 'x' } },
  { op: 'exportKit', id: 'kit_seed_a' },
  { op: 'exportKit', id: 'kit_seed_b' },
  { op: 'exportKit', id: 'kit_nao_existe' },
  { op: 'deleteKit', id: 'kit_seed_b' },
  { op: 'deleteKit', id: 'kit_seed_b' },
  { op: 'deleteKit', id: 'kit_seed_0' },
  { op: 'listKits' },
];

/** Traduz cada op para as rotas reais e devolve o envelope do example Rust. */
async function captureOp({ request, auth, expectStatus }, op) {
  const ok = (result) => ({ op: op.op, ok: true, result });
  switch (op.op) {
    case 'listKits': {
      const response = await request('/api/v1/brand-kits', { headers: auth });
      expectStatus(response, 200, 'GET /brand-kits');
      return ok(response.json.kits);
    }
    case 'createKit': {
      const response = await request('/api/v1/brand-kits', {
        method: 'POST',
        headers: auth,
        body: op.input,
      });
      if (response.status === 400) {
        return { op: op.op, ok: false, error: { kind: 'validation', message: response.json.detail } };
      }
      expectStatus(response, 201, 'POST /brand-kits');
      return ok(response.json.kit);
    }
    case 'updateKit': {
      const response = await request(`/api/v1/brand-kits/${encodeURIComponent(op.id)}`, {
        method: 'PUT',
        headers: auth,
        body: op.patch,
      });
      if (response.status === 404) return ok(null);
      expectStatus(response, 200, 'PUT /brand-kits/:id');
      return ok(response.json.kit);
    }
    case 'deleteKit': {
      const response = await request(`/api/v1/brand-kits/${encodeURIComponent(op.id)}`, {
        method: 'DELETE',
        headers: auth,
      });
      if (response.status === 404) return ok(false);
      expectStatus(response, 200, 'DELETE /brand-kits/:id');
      return ok(response.json.deleted === true);
    }
    case 'exportKit': {
      const response = await request(`/api/v1/brand-kits/${encodeURIComponent(op.id)}/export`, {
        headers: auth,
      });
      if (response.status === 404) return ok(null);
      expectStatus(response, 200, 'GET /brand-kits/:id/export');
      return ok({ kit: response.json.kit, css: response.json.css, json: response.json.json });
    }
    default:
      throw new Error(`op sem captura HTTP: ${op.op}`);
  }
}

await runStateEquivalenceContract({
  domain: 'brand-kits',
  namespace: 'brand_kits',
  rustExample: 'brand-kits-equivalence',
  seed: buildSeed(),
  ops: OPS,
  captureOp,
});
