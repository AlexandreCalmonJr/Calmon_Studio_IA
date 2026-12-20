#!/usr/bin/env node
/**
 * Equivalência Node × Rust do domínio `presentations` (namespace
 * `presentation_decks`).
 *
 * Semeia o namespace com 40 decks (o teto do router), incluindo um deck com 60
 * slides (o teto por deck), executa as 9 ops do example
 * `presentations-equivalence` via HTTP nas rotas reais do Express
 * (`server/routes/presentationsRouter.ts`) e compara com o Rust, que roda
 * contra uma CÓPIA idêntica do banco com o MESMO arquivo de ops.
 *
 * A op `applyAiEdit` passa pela rota real `/presentations/:id/ai-edit`: o
 * harness sobe um Ollama falso em loopback e devolve exatamente os `edits` da
 * op, então o Node aplica os mesmos campos que o Rust aplica diretamente
 * (o modelo de IA é a única peça substituída; nada é inventado no banco).
 *
 * Normalização declarada: timestamps ISO e ids aleatórios `deck_`/`slide_`
 * viram placeholders; títulos, slices, ordem e contagens são comparados exato.
 *
 * Uso: `npm run contract:rust-writes:presentations` (ou
 * `tsx scripts/contract/rust-writes-presentations.mjs`).
 */
import { runStateEquivalenceContract } from './rust-writes-state-harness.mjs';

const FIXED_CREATED_AT = '2026-01-01T00:00:00.000Z';
const FIXED_UPDATED_AT = '2026-01-02T00:00:00.000Z';
const MAX_DECKS = 40;
const MAX_SLIDES = 60;

function baseDeck(id, overrides = {}) {
  return {
    id,
    title: `Deck ${id}`,
    subtitle: '',
    theme: 'Tema Semeado',
    slides: [],
    createdAt: FIXED_CREATED_AT,
    updatedAt: FIXED_UPDATED_AT,
    ...overrides,
  };
}

/**
 * Seed: deck especial (2 slides, com `notes` e campo extra), deck vazio, deck
 * cheio (60 slides) + decks simples até o teto de 40. Ids fixos nos slides
 * para as ops referenciarem os mesmos valores nos dois lados.
 */
function buildSeed() {
  const decks = [
    baseDeck('deck_seed_a', {
      title: 'Deck Principal',
      subtitle: 'subtítulo semeado',
      theme: 'Tema Principal',
      extraDeck: 1,
      slides: [
        {
          id: 'slide_seed_1',
          title: 'Um',
          bullets: ['a', 'b'],
          layout: 'titulo',
          notes: 'nota semeada',
          custom: 'campo extra',
        },
        { id: 'slide_seed_2', title: 'Dois', bullets: [], layout: 'topicos' },
      ],
    }),
    baseDeck('deck_seed_b', { title: 'Deck Secundário' }),
    baseDeck('deck_seed_full', {
      title: 'Deck Cheio',
      slides: Array.from({ length: MAX_SLIDES }, (_value, index) => ({
        id: `slide_full_${index}`,
        title: `S${index}`,
        bullets: [],
        layout: 'topicos',
      })),
    }),
  ];
  while (decks.length < MAX_DECKS) {
    decks.push(baseDeck(`deck_seed_${decks.length - 3}`));
  }
  return decks;
}

/**
 * Ops na ordem: leituras, criações, listagem, update de deck, slides
 * (add/update/delete + limites), ajuste por IA e deletes.
 */
const OPS = [
  { op: 'listDecks' },
  { op: 'getDeck', id: 'deck_seed_a' },
  { op: 'getDeck', id: 'nao_existe' },
  { op: 'createDeck', body: { title: '  Novo Deck  ', subtitle: '  sub  ', theme: '' } },
  { op: 'createDeck', body: {} },
  { op: 'createDeck', body: { title: '   ', subtitle: null, theme: '  Tema  ' } },
  { op: 'listDecks' },
  {
    op: 'updateDeck',
    id: 'deck_seed_a',
    patch: { title: '  Título 2  ', subtitle: '', theme: '  Tema 2 ' },
  },
  { op: 'updateDeck', id: 'deck_seed_a', patch: { title: '   ', theme: '' } },
  { op: 'updateDeck', id: 'nao_existe', patch: { title: 'x' } },
  {
    op: 'addSlide',
    deckId: 'deck_seed_a',
    body: {
      title: '  Slide Novo  ',
      bullets: [' a ', '', ' b ', 1, null, 'x'.repeat(400)],
      layout: 'midia',
    },
  },
  { op: 'addSlide', deckId: 'deck_seed_a', body: {} },
  {
    op: 'addSlide',
    deckId: 'deck_seed_a',
    body: { layout: 'invalido', title: '   ', bullets: 'nao-array' },
  },
  { op: 'addSlide', deckId: 'nao_existe', body: {} },
  { op: 'addSlide', deckId: 'deck_seed_full', body: {} },
  {
    op: 'updateSlide',
    deckId: 'deck_seed_a',
    slideId: 'slide_seed_1',
    patch: {
      title: '  Editado  ',
      bullets: ['x', '', 'y'],
      notes: '  nota nova  ',
      layout: 'tabela',
    },
  },
  {
    op: 'updateSlide',
    deckId: 'deck_seed_a',
    slideId: 'slide_seed_1',
    patch: { title: '   ', layout: 'invalido', notes: '' },
  },
  { op: 'updateSlide', deckId: 'deck_seed_a', slideId: 'slide_nao', patch: { title: 'x' } },
  { op: 'updateSlide', deckId: 'nao', slideId: 'slide_seed_1', patch: { title: 'x' } },
  { op: 'deleteSlide', deckId: 'nao', slideId: 'x' },
  { op: 'deleteSlide', deckId: 'deck_seed_a', slideId: 'slide_nao' },
  { op: 'deleteSlide', deckId: 'deck_seed_a', slideId: 'slide_seed_2' },
  {
    op: 'applyAiEdit',
    deckId: 'deck_seed_a',
    edits: [
      { id: 'slide_seed_1', title: '  IA Título  ', bullets: [' um ', 'dois'] },
      { id: 'slide_nao', title: 'ignorado' },
      { id: 'slide_seed_1' },
    ],
  },
  { op: 'applyAiEdit', deckId: 'nao_existe', edits: [{ id: 'x' }] },
  { op: 'deleteDeck', id: 'deck_seed_b' },
  { op: 'deleteDeck', id: 'deck_seed_b' },
  { op: 'listDecks' },
];

/** Traduz cada op para as rotas reais e devolve o envelope do example Rust. */
async function captureOp({ request, auth, expectStatus, fakeOllama }, op) {
  const ok = (result) => ({ op: op.op, ok: true, result });
  const deckRoute = (id) => `/api/v1/presentations/${encodeURIComponent(id)}`;
  switch (op.op) {
    case 'listDecks': {
      const response = await request('/api/v1/presentations', { headers: auth });
      expectStatus(response, 200, 'GET /presentations');
      return ok(response.json.decks);
    }
    case 'getDeck': {
      const response = await request(deckRoute(op.id), { headers: auth });
      if (response.status === 404) return ok(null);
      expectStatus(response, 200, 'GET /presentations/:id');
      return ok(response.json.deck);
    }
    case 'createDeck': {
      const response = await request('/api/v1/presentations', {
        method: 'POST',
        headers: auth,
        body: op.body,
      });
      expectStatus(response, 201, 'POST /presentations');
      return ok(response.json.deck);
    }
    case 'updateDeck': {
      const response = await request(deckRoute(op.id), {
        method: 'PUT',
        headers: auth,
        body: op.patch,
      });
      if (response.status === 404) return ok(null);
      expectStatus(response, 200, 'PUT /presentations/:id');
      return ok(response.json.deck);
    }
    case 'deleteDeck': {
      const response = await request(deckRoute(op.id), { method: 'DELETE', headers: auth });
      if (response.status === 404) return ok(false);
      expectStatus(response, 200, 'DELETE /presentations/:id');
      return ok(response.json.deleted === true);
    }
    case 'addSlide': {
      const response = await request(`${deckRoute(op.deckId)}/slides`, {
        method: 'POST',
        headers: auth,
        body: op.body,
      });
      if (response.status === 404) return ok({ status: 'deckMissing' });
      if (response.status === 400) return ok({ status: 'slideLimit' });
      expectStatus(response, 201, 'POST /presentations/:id/slides');
      return ok({ status: 'added', slide: response.json.slide, deck: response.json.deck });
    }
    case 'updateSlide': {
      const response = await request(
        `${deckRoute(op.deckId)}/slides/${encodeURIComponent(op.slideId)}`,
        { method: 'PATCH', headers: auth, body: op.patch }
      );
      if (response.status === 404) return ok({ status: 'missing' });
      expectStatus(response, 200, 'PATCH /presentations/:id/slides/:slideId');
      return ok({ status: 'updated', slide: response.json.slide, deck: response.json.deck });
    }
    case 'deleteSlide': {
      const route = deckRoute(op.deckId);
      const response = await request(`${route}/slides/${encodeURIComponent(op.slideId)}`, {
        method: 'DELETE',
        headers: auth,
      });
      if (response.status === 404) {
        // O router diferencia 404 de deck × 404 de slide; a leitura do deck
        // (rota real) decide qual dos dois o Rust também devolveria.
        const deck = await request(route, { headers: auth });
        return ok({ status: deck.status === 200 ? 'slideMissing' : 'deckMissing' });
      }
      expectStatus(response, 200, 'DELETE /presentations/:id/slides/:slideId');
      return ok({ status: 'deleted', deck: response.json.deck });
    }
    case 'applyAiEdit': {
      // A rota real chama a IA; o Ollama falso devolve exatamente os edits da
      // op, então o Node aplica os mesmos campos que o Rust aplica direto.
      const slides = (op.edits ?? []).map((edit) => ({
        id: edit.id,
        ...(edit.title !== undefined ? { title: edit.title } : {}),
        ...(edit.bullets !== undefined ? { bullets: edit.bullets } : {}),
      }));
      fakeOllama.setNextChat(JSON.stringify({ slides }));
      const response = await request(`${deckRoute(op.deckId)}/ai-edit`, {
        method: 'POST',
        headers: auth,
        body: { instruction: 'Ajuste de contrato Node × Rust' },
      });
      if (response.status === 404) return ok(null);
      if (response.status === 502) {
        // Nenhum slide reconhecido: o Node responde 502 SEM persistir, e o
        // Rust devolve `updated: 0`. O deck atual (rota real) é o mesmo dos
        // dois lados, já que nada foi gravado.
        const deck = await request(deckRoute(op.deckId), { headers: auth });
        expectStatus(deck, 200, 'GET /presentations/:id após 502 do ai-edit');
        return ok({ deck: deck.json.deck, updated: 0 });
      }
      expectStatus(response, 200, 'POST /presentations/:id/ai-edit');
      return ok({ deck: response.json.deck, updated: response.json.updated });
    }
    default:
      throw new Error(`op sem captura HTTP: ${op.op}`);
  }
}

await runStateEquivalenceContract({
  domain: 'presentations',
  namespace: 'presentation_decks',
  rustExample: 'presentations-equivalence',
  seed: buildSeed(),
  ops: OPS,
  captureOp,
  needsFakeOllama: true,
});
