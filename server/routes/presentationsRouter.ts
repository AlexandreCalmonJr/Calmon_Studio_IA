/**
 * Decks de apresentação do Estúdio de Apresentações.
 *
 * Persistidos no namespace `presentation_decks` do cérebro SQLite (mesmo
 * padrão de fluxos/aprovações), com edição de slides, ajuste por IA e geração
 * de estrutura de exportação (PPTX/PDF/PNG) pelo motor de artefatos.
 */
import crypto from 'node:crypto';
import express, { Request, Response, Router } from 'express';
import {
  getActiveHardwareProfile,
  nowIso,
  persistStateNamespace,
  requireAuth,
  serverState,
} from '../state/serverState.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { runHybridInference } from '../providers/hybridAiEngine.ts';
import { generateStructuredArtifact } from '../studios/artifactEngine.ts';

export interface PresentationSlide {
  id: string;
  title: string;
  bullets: string[];
  layout: string;
  notes?: string;
}

export interface PresentationDeck {
  id: string;
  title: string;
  subtitle: string;
  theme: string;
  slides: PresentationSlide[];
  createdAt: string;
  updatedAt: string;
}

const NAMESPACE = 'presentation_decks';
const MAX_DECKS = 40;
const MAX_SLIDES = 60;
const LAYOUTS = ['titulo', 'topicos', 'duas-colunas', 'metrica', 'midia', 'tabela'];

function cleanText(value: unknown, max: number): string {
  return String(value ?? '').trim().slice(0, max);
}

function cleanBullets(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => cleanText(item, 280))
    .filter(Boolean)
    .slice(0, 12);
}

function extractJson(text: string): unknown {
  const raw = String(text || '')
    .replace(/^```[a-zA-Z0-9_-]*\n?/, '')
    .replace(/\n?```$/, '')
    .trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('A IA não retornou JSON válido.');
  return JSON.parse(raw.slice(start, end + 1));
}

export function createPresentationsRouter(deps: { store: LocalSqliteBrainStore }): Router {
  const router = express.Router();
  const { store } = deps;

  const loaded = store.loadStateNamespace<PresentationDeck[]>(NAMESPACE);
  let decks: PresentationDeck[] = Array.isArray(loaded) ? loaded : [];

  const persist = () => persistStateNamespace(store, NAMESPACE, decks.slice(0, MAX_DECKS));

  // O Axum pode ser o escritor deste domínio (CALMON_RUST_WRITES=presentations):
  // relê o namespace a cada requisição para nunca responder com memória velha.
  router.use((_req: Request, _res: Response, next) => {
    const current = store.loadStateNamespace<PresentationDeck[]>(NAMESPACE);
    decks = Array.isArray(current) ? current : [];
    next();
  });

  const findDeck = (id: string) => decks.find((deck) => deck.id === id) ?? null;

  router.get('/presentations', requireAuth, (_req: Request, res: Response) => {
    res.json({ decks });
  });

  router.get('/presentations/:id', requireAuth, (req: Request, res: Response) => {
    const deck = findDeck(String(req.params.id || ''));
    if (!deck) {
      res.status(404).json({ detail: 'Apresentação não encontrada.' });
      return;
    }
    res.json({ deck });
  });

  router.post('/presentations', requireAuth, (req: Request, res: Response) => {
    const title = cleanText(req.body?.title, 120) || 'Nova Apresentação';
    const now = nowIso();
    const deck: PresentationDeck = {
      id: `deck_${crypto.randomBytes(5).toString('hex')}`,
      title,
      subtitle: cleanText(req.body?.subtitle, 160),
      theme: cleanText(req.body?.theme, 80) || 'Minimalista Claro · Inter / Inter Mono',
      slides: [
        {
          id: `slide_${crypto.randomBytes(4).toString('hex')}`,
          title,
          bullets: ['Visão geral', 'Próximos passos'],
          layout: 'titulo',
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
    decks = [deck, ...decks].slice(0, MAX_DECKS);
    persist();
    res.status(201).json({ deck });
  });

  router.put('/presentations/:id', requireAuth, (req: Request, res: Response) => {
    const deck = findDeck(String(req.params.id || ''));
    if (!deck) {
      res.status(404).json({ detail: 'Apresentação não encontrada.' });
      return;
    }
    if (req.body?.title !== undefined) deck.title = cleanText(req.body.title, 120) || deck.title;
    if (req.body?.subtitle !== undefined) deck.subtitle = cleanText(req.body.subtitle, 160);
    if (req.body?.theme !== undefined) {
      deck.theme = cleanText(req.body.theme, 80) || deck.theme;
    }
    deck.updatedAt = nowIso();
    persist();
    res.json({ deck });
  });

  router.delete('/presentations/:id', requireAuth, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const before = decks.length;
    decks = decks.filter((deck) => deck.id !== id);
    if (decks.length === before) {
      res.status(404).json({ detail: 'Apresentação não encontrada.' });
      return;
    }
    persist();
    res.json({ deleted: true, id });
  });

  router.post('/presentations/:id/slides', requireAuth, (req: Request, res: Response) => {
    const deck = findDeck(String(req.params.id || ''));
    if (!deck) {
      res.status(404).json({ detail: 'Apresentação não encontrada.' });
      return;
    }
    if (deck.slides.length >= MAX_SLIDES) {
      res.status(400).json({ detail: `Limite de ${MAX_SLIDES} slides por apresentação.` });
      return;
    }
    const layout = LAYOUTS.includes(String(req.body?.layout))
      ? String(req.body.layout)
      : 'topicos';
    const slide: PresentationSlide = {
      id: `slide_${crypto.randomBytes(4).toString('hex')}`,
      title: cleanText(req.body?.title, 140) || `Slide ${deck.slides.length + 1}`,
      bullets: cleanBullets(req.body?.bullets),
      layout,
    };
    deck.slides.push(slide);
    deck.updatedAt = nowIso();
    persist();
    res.status(201).json({ slide, deck });
  });

  router.patch(
    '/presentations/:id/slides/:slideId',
    requireAuth,
    (req: Request, res: Response) => {
      const deck = findDeck(String(req.params.id || ''));
      const slide = deck?.slides.find((item) => item.id === String(req.params.slideId || ''));
      if (!deck || !slide) {
        res.status(404).json({ detail: 'Slide não encontrado.' });
        return;
      }
      if (req.body?.title !== undefined) {
        slide.title = cleanText(req.body.title, 140) || slide.title;
      }
      if (req.body?.bullets !== undefined) slide.bullets = cleanBullets(req.body.bullets);
      if (req.body?.notes !== undefined) slide.notes = cleanText(req.body.notes, 600);
      if (req.body?.layout !== undefined && LAYOUTS.includes(String(req.body.layout))) {
        slide.layout = String(req.body.layout);
      }
      deck.updatedAt = nowIso();
      persist();
      res.json({ slide, deck });
    }
  );

  router.delete(
    '/presentations/:id/slides/:slideId',
    requireAuth,
    (req: Request, res: Response) => {
      const deck = findDeck(String(req.params.id || ''));
      if (!deck) {
        res.status(404).json({ detail: 'Apresentação não encontrada.' });
        return;
      }
      const slideId = String(req.params.slideId || '');
      const before = deck.slides.length;
      deck.slides = deck.slides.filter((item) => item.id !== slideId);
      if (deck.slides.length === before) {
        res.status(404).json({ detail: 'Slide não encontrado.' });
        return;
      }
      deck.updatedAt = nowIso();
      persist();
      res.json({ deleted: true, deck });
    }
  );

  // Ajuste do roteiro por IA: reescreve títulos/bullets preservando os ids.
  router.post('/presentations/:id/ai-edit', requireAuth, async (req: Request, res: Response) => {
    const deck = findDeck(String(req.params.id || ''));
    if (!deck) {
      res.status(404).json({ detail: 'Apresentação não encontrada.' });
      return;
    }
    const instruction = cleanText(req.body?.instruction, 500);
    if (!instruction) {
      res.status(400).json({ detail: 'Descreva o ajuste desejado para a IA.' });
      return;
    }
    const targetSlideId = cleanText(req.body?.slide_id, 64);
    const target = deck.slides.find((slide) => slide.id === targetSlideId) ?? deck.slides[0];
    const activeHw = getActiveHardwareProfile();
    try {
      const inference = await runHybridInference({
        prompt: [
          `Apresentação: ${deck.title}${deck.subtitle ? ` — ${deck.subtitle}` : ''}`,
          `Slides atuais: ${JSON.stringify(deck.slides.map((slide) => ({ id: slide.id, title: slide.title, bullets: slide.bullets })))}`,
          `Ajuste pedido: ${instruction}`,
          target ? `Foque especialmente no slide ${target.id}.` : '',
          'Responda SOMENTE JSON no formato {"slides":[{"id":"<id existente>","title":"...","bullets":["..."]}]} atualizando apenas os slides citados.',
        ]
          .filter(Boolean)
          .join('\n'),
        systemInstruction:
          'Você é o editor de apresentações do Calmon Studio. Responda em português do Brasil, apenas com JSON válido.',
        routingPolicy: 'auto_hybrid',
        ollamaBaseUrl: activeHw.ollama_url,
        ollamaConnected: serverState.providerConnectivity.ollama_connected,
        geminiConnected: serverState.providerConnectivity.gemini_connected,
        enableWebSearch: false,
      });
      const parsed = extractJson(inference.text) as {
        slides?: Array<{ id?: string; title?: string; bullets?: unknown }>;
      };
      let updated = 0;
      for (const item of parsed.slides ?? []) {
        const slide = deck.slides.find((candidate) => candidate.id === String(item.id || ''));
        if (!slide) continue;
        if (item.title !== undefined) slide.title = cleanText(item.title, 140) || slide.title;
        if (item.bullets !== undefined) slide.bullets = cleanBullets(item.bullets);
        updated += 1;
      }
      if (updated === 0) throw new Error('A IA não retornou slides reconhecíveis.');
      deck.updatedAt = nowIso();
      persist();
      res.json({ deck, updated, model_used: inference.modelUsed });
    } catch (err: unknown) {
      res.status(502).json({
        detail:
          err instanceof Error && err.message
            ? err.message
            : 'Não foi possível ajustar a apresentação com IA.',
      });
    }
  });

  router.post('/presentations/:id/export', requireAuth, async (req: Request, res: Response) => {
    const deck = findDeck(String(req.params.id || ''));
    if (!deck) {
      res.status(404).json({ detail: 'Apresentação não encontrada.' });
      return;
    }
    const kind = String(req.body?.kind || 'pptx').toLowerCase();
    if (kind !== 'pptx' && kind !== 'pdf' && kind !== 'png') {
      res.status(400).json({ detail: 'Formato inválido. Escolha pptx, pdf ou png.' });
      return;
    }
    try {
      const artifact = await generateStructuredArtifact({
        kind,
        topic: deck.title,
        context: deck.slides
          .map((slide) => `${slide.title}: ${slide.bullets.join('; ')}`)
          .join('\n'),
      });
      res.json({ artifact });
    } catch (err: unknown) {
      res.status(502).json({
        detail:
          err instanceof Error && err.message
            ? err.message
            : 'Não foi possível gerar a estrutura de exportação.',
      });
    }
  });

  return router;
}
