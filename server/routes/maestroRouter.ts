import { Router, type Request, type Response } from 'express';
import { getOwnerUserId, requireAuth } from '../state/serverState.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  ENRICHED_AGENT_PLAYBOOKS,
  buildExcelGenUiDashboard,
  routeMaestroCommand,
} from '../maestro/maestroEngine.ts';
import {
  OfflineBrainEngine,
  type OfflineSyncQueueItem,
} from '../brain/offlineBrainEngine.ts';
import {
  fetchBcbSelicSnapshot,
  fetchOpenAlexWorks,
  fetchOpenFoodFactsProduct,
} from '../integrations/domainConnectors.ts';

export function createMaestroRouter(deps: { store: LocalSqliteBrainStore }): Router {
  const router = Router();
  const offlineBrain = new OfflineBrainEngine(deps.store.getDatabaseHandle());

  router.get('/maestro/playbooks', requireAuth, (_req: Request, res: Response) => {
    res.json({ playbooks: ENRICHED_AGENT_PLAYBOOKS });
  });

  router.post('/maestro/route', requireAuth, async (req: Request, res: Response) => {
    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt) {
      res.status(400).json({ detail: 'Comando obrigatório.', code: 'MAESTRO_EMPTY_PROMPT' });
      return;
    }

    const decision = routeMaestroCommand(prompt);
    const userId = String(getOwnerUserId(req) || 'default_user');

    // Se houver resposta rápida no Cache Semântico Offline para consultas diretas
    const cached = offlineBrain.querySemanticCache(userId, prompt);

    try {
      if (decision.actionKind === 'economia') {
        const card = await fetchBcbSelicSnapshot();
        offlineBrain.storeSemanticCache(userId, prompt, card.summary, card.source);
        res.json({ decision, card, spokenText: card.summary });
        return;
      }
      if (decision.actionKind === 'ciencia') {
        const card = await fetchOpenAlexWorks(prompt, 3);
        offlineBrain.storeSemanticCache(userId, prompt, card.summary, card.source);
        res.json({ decision, card, spokenText: card.summary });
        return;
      }
    } catch {
      if (cached) {
        res.json({
          decision,
          offlineCacheHit: true,
          spokenText: `${cached.answer} (via Cérebro Offline: ${cached.sourceLabel})`,
        });
        return;
      }
    }

    res.json({ decision, cachedHit: cached });
  });

  router.post('/maestro/excel-dashboard', requireAuth, (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      title?: string;
      rows?: Array<Record<string, string | number>>;
      labelKey?: string;
      valueKey?: string;
    };
    const dashboard = buildExcelGenUiDashboard(
      body.title || 'Dashboard da Planilha',
      Array.isArray(body.rows) ? body.rows : [],
      body.labelKey || 'label',
      body.valueKey || 'value'
    );
    res.json({ dashboard });
  });

  // --- CÉREBRO OFFLINE-FIRST & SYNC DELTA ---
  router.post('/offline-brain/cache', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'default_user');
    const question = String(req.body?.question || '').trim();
    const answer = String(req.body?.answer || '').trim();
    const sourceLabel = String(req.body?.sourceLabel || 'Cérebro Local').trim();
    if (!question || !answer) {
      res.status(400).json({ detail: 'Pergunta e resposta são obrigatórias.' });
      return;
    }
    offlineBrain.storeSemanticCache(userId, question, answer, sourceLabel);
    res.status(201).json({ stored: true });
  });

  router.post('/offline-brain/query', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'default_user');
    const question = String(req.body?.question || '').trim();
    const hit = offlineBrain.querySemanticCache(userId, question);
    res.json({ hit });
  });

  router.get('/offline-brain/queue', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'default_user');
    res.json({ items: offlineBrain.listPendingSync(userId) });
  });

  router.post('/offline-brain/queue', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'default_user');
    const entityType = (req.body?.entityType || 'nota') as OfflineSyncQueueItem['entity_type'];
    const payload = (req.body?.payload || {}) as Record<string, unknown>;
    const item = offlineBrain.enqueueOfflineAction(userId, entityType, payload);
    res.status(201).json({ item });
  });

  router.post('/offline-brain/sync', requireAuth, (req: Request, res: Response) => {
    const userId = String(getOwnerUserId(req) || 'default_user');
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    const syncedCount = offlineBrain.markSynced(userId, ids);
    res.json({ syncedCount });
  });

  // --- INTEGRAÇÕES DE DOMÍNIO (ECONOMIA, CIÊNCIA, SAÚDE) ---
  router.get('/domains/economy/selic', requireAuth, async (_req: Request, res: Response) => {
    try {
      res.json(await fetchBcbSelicSnapshot());
    } catch (err) {
      res.status(502).json({ detail: err instanceof Error ? err.message : 'Erro BCB SGS.' });
    }
  });

  router.get('/domains/science/search', requireAuth, async (req: Request, res: Response) => {
    const q = String(req.query?.q || '').trim();
    if (!q) {
      res.status(400).json({ detail: 'Parâmetro q obrigatório.' });
      return;
    }
    try {
      res.json(await fetchOpenAlexWorks(q, 5));
    } catch (err) {
      res.status(502).json({ detail: err instanceof Error ? err.message : 'Erro OpenAlex.' });
    }
  });

  router.get('/domains/health/product/:barcode', requireAuth, async (req: Request, res: Response) => {
    try {
      res.json(await fetchOpenFoodFactsProduct(String(req.params.barcode || '')));
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'Erro Open Food Facts.' });
    }
  });

  return router;
}
