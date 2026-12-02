import { Router, type Request, type Response } from 'express';
import { getOwnerUserId, requireAuth } from '../state/serverState.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  NotebookEngine,
  extractReadableTextFromHtml,
  extractTextFromUploadedFile,
  isSafePublicWebUrl,
  type FolderDeliverableKind,
  type FolderSourceType,
} from '../notebooks/notebookEngine.ts';

function resolveUserId(req: Request): string {
  return String(getOwnerUserId(req) || 'default_user');
}

export function createNotebooksRouter(deps: { store: LocalSqliteBrainStore }): Router {
  const router = Router();
  const engine = new NotebookEngine(deps.store.getDatabaseHandle());

  router.get('/notebooks/folders', requireAuth, (req: Request, res: Response) => {
    const folders = engine.listFolders(resolveUserId(req));
    res.json({ folders });
  });

  router.post('/notebooks/folders', requireAuth, (req: Request, res: Response) => {
    const body = (req.body || {}) as { name?: string; color_hex?: string; icon?: string; description?: string };
    const folder = engine.createFolder(resolveUserId(req), {
      name: body.name || 'Nova Pasta',
      color_hex: body.color_hex,
      icon: body.icon,
      description: body.description,
    });
    res.status(201).json({ folder });
  });

  router.delete('/notebooks/folders/:id', requireAuth, (req: Request, res: Response) => {
    const ok = engine.deleteFolder(resolveUserId(req), String(req.params.id));
    if (!ok) {
      res.status(404).json({ detail: 'Pasta não encontrada.', code: 'NOTEBOOK_FOLDER_NOT_FOUND' });
      return;
    }
    res.json({ deleted: true });
  });

  router.get('/notebooks/folders/:id/sources', requireAuth, (req: Request, res: Response) => {
    const sources = engine.listSources(resolveUserId(req), String(req.params.id));
    res.json({ sources });
  });

  router.post('/notebooks/folders/:id/sources', requireAuth, async (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      title?: string;
      source_type?: FolderSourceType;
      content?: string;
      selected?: boolean;
    };
    let finalContent = String(body.content || '').trim();
    if (body.source_type === 'link' && /^https?:\/\//i.test(finalContent)) {
      if (!isSafePublicWebUrl(finalContent)) {
        res.status(400).json({ detail: 'URL bloqueada pela política de segurança.', code: 'UNSAFE_URL' });
        return;
      }
      try {
        const pageResp = await fetch(finalContent, { signal: AbortSignal.timeout(7000) });
        if (pageResp.ok) {
          const rawHtml = await pageResp.text();
          const extracted = extractReadableTextFromHtml(rawHtml);
          if (extracted) {
            finalContent = `Fonte Web: ${finalContent}\n\n${extracted.slice(0, 80_000)}`;
          }
        }
      } catch {
        // mantém a URL registrada caso o site bloqueie fetch
      }
    }
    try {
      const source = engine.addSource(resolveUserId(req), String(req.params.id), {
        title: body.title || 'Fonte sem título',
        source_type: body.source_type,
        content: finalContent,
        selected: body.selected,
      });
      res.status(201).json({ source });
    } catch (err) {
      res.status(404).json({
        detail: err instanceof Error ? err.message : 'Pasta não encontrada.',
        code: 'NOTEBOOK_FOLDER_NOT_FOUND',
      });
    }
  });

  router.post(
    '/notebooks/folders/:id/sources/upload',
    requireAuth,
    async (req: Request, res: Response) => {
      const body = (req.body || {}) as { filename?: string; base64?: string };
      const filename = String(body.filename || 'arquivo.txt').trim();
      const b64 = String(body.base64 || '').trim();
      if (!b64) {
        res.status(400).json({ detail: 'Arquivo vazio.', code: 'NOTEBOOK_EMPTY_UPLOAD' });
        return;
      }
      try {
        const buffer = Buffer.from(b64, 'base64');
        const extracted = await extractTextFromUploadedFile(filename, buffer);
        const source = engine.addSource(resolveUserId(req), String(req.params.id), {
          title: filename,
          source_type: extracted.sourceType,
          content: extracted.content,
          selected: true,
        });
        res.status(201).json({ source });
      } catch (err) {
        res.status(400).json({
          detail: err instanceof Error ? err.message : 'Falha ao processar arquivo.',
          code: 'NOTEBOOK_UPLOAD_FAILED',
        });
      }
    }
  );

  router.patch(
    '/notebooks/folders/:id/sources/:sourceId',
    requireAuth,
    (req: Request, res: Response) => {
      const selected = Boolean((req.body as { selected?: boolean })?.selected);
      const ok = engine.toggleSourceSelected(
        resolveUserId(req),
        String(req.params.id),
        String(req.params.sourceId),
        selected
      );
      if (!ok) {
        res.status(404).json({ detail: 'Fonte não encontrada.', code: 'NOTEBOOK_SOURCE_NOT_FOUND' });
        return;
      }
      res.json({ updated: true, selected });
    }
  );

  router.delete(
    '/notebooks/folders/:id/sources/:sourceId',
    requireAuth,
    (req: Request, res: Response) => {
      const ok = engine.deleteSource(
        resolveUserId(req),
        String(req.params.id),
        String(req.params.sourceId)
      );
      if (!ok) {
        res.status(404).json({ detail: 'Fonte não encontrada.', code: 'NOTEBOOK_SOURCE_NOT_FOUND' });
        return;
      }
      res.json({ deleted: true });
    }
  );

  router.post('/notebooks/folders/:id/query', requireAuth, (req: Request, res: Response) => {
    const question = String((req.body as { question?: string })?.question || '').trim();
    if (!question) {
      res.status(400).json({ detail: 'Pergunta obrigatória.', code: 'NOTEBOOK_EMPTY_QUERY' });
      return;
    }
    const result = engine.queryFolderWithCitations(
      resolveUserId(req),
      String(req.params.id),
      question
    );
    res.json(result);
  });

  router.get('/notebooks/folders/:id/deliverables', requireAuth, (req: Request, res: Response) => {
    const deliverables = engine.listDeliverables(resolveUserId(req), String(req.params.id));
    res.json({ deliverables });
  });

  router.post('/notebooks/folders/:id/deliverables', requireAuth, (req: Request, res: Response) => {
    const body = (req.body || {}) as { kind?: FolderDeliverableKind; title?: string };
    const deliverable = engine.generateDeliverable(
      resolveUserId(req),
      String(req.params.id),
      body.kind || 'plano_aula',
      body.title
    );
    res.status(201).json({ deliverable });
  });

  return router;
}
