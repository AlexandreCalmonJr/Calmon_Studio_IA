/**
 * Artefatos determinísticos do worker Python (sem modelo de IA):
 * planilhas XLSX/CSV, slides PPTX, PDF, imagem PNG, animação GIF, notebook
 * Jupyter, gráfico PNG, dashboard HTML e documento DOCX/Markdown.
 *
 * O worker responde `{filename, mime_type, size_bytes, data_base64}`; o
 * servidor devolve esse payload e o frontend monta o download. Sem o worker
 * (ou sem a biblioteca instalada) a rota responde 503 de forma explícita.
 */
import express, { Request, Response, Router } from 'express';
import { requireAuth } from '../state/serverState.ts';
import {
  callPythonWorkerJson,
  callPythonWorkerRoute,
  getPythonWorkerBaseUrl,
} from '../brain/pythonWorkerHttpClient.ts';

const WORKER_TIMEOUT_MS = 60_000;

type ArtifactRoute =
  | '/artifacts/spreadsheet'
  | '/artifacts/slides'
  | '/artifacts/pdf'
  | '/render/image'
  | '/render/animation'
  | '/artifacts/notebook'
  | '/render/chart'
  | '/artifacts/dashboard'
  | '/artifacts/document'
  | '/render/video';

const errorText = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

function unavailable(res: Response): void {
  res.status(503).json({
    detail:
      'Worker Python indisponível para gerar o artefato. Inicie o sidecar Python (npm run sidecar:install) e tente novamente.',
    code: 'python_worker_unavailable',
  });
}

async function forwardArtifact(res: Response, route: ArtifactRoute, body: unknown): Promise<void> {
  const result = await callPythonWorkerRoute(route, {
    method: 'POST',
    body: body as never,
    timeoutMs: WORKER_TIMEOUT_MS,
  });
  if (!result) {
    unavailable(res);
    return;
  }
  res.json(result);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isClampedDimension(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'number' && Number.isInteger(value) && value >= 64 && value <= 2048)
  );
}

export function createPythonArtifactsRouter(): Router {
  const router = express.Router();

  router.get('/python/artifacts/status', requireAuth, async (_req: Request, res: Response) => {
    const url = getPythonWorkerBaseUrl();
    try {
      const health = await callPythonWorkerJson<{
        status?: string;
        kind?: string;
        artifacts?: Record<string, boolean>;
        sidecar?: { tts?: { kokoro_onnx?: boolean; piper?: boolean } };
      }>('/health', { timeoutMs: 1_500 });
      if (!health) {
        res.json({
          available: false,
          url,
          kind: null,
          artifacts: null,
          tts: null,
        });
        return;
      }
      res.json({
        available: true,
        url,
        kind: health.kind ?? null,
        artifacts: health.artifacts ?? null,
        tts: health.sidecar?.tts ?? null,
      });
    } catch (err) {
      res.status(502).json({
        detail: errorText(err, 'Falha ao consultar o worker Python.'),
        code: 'python_worker_failed',
      });
    }
  });

  router.post(
    '/python/artifacts/spreadsheet',
    requireAuth,
    async (req: Request, res: Response) => {
      const { title, columns, rows, format, sheet_name } = req.body ?? {};
      if (!isNonEmptyString(title)) {
        res.status(400).json({ detail: 'Informe o título da planilha.', code: 'api_error' });
        return;
      }
      if (!Array.isArray(columns) || columns.length === 0) {
        res.status(400).json({ detail: 'Informe ao menos uma coluna.', code: 'api_error' });
        return;
      }
      if (rows !== undefined && !Array.isArray(rows)) {
        res.status(400).json({ detail: 'rows deve ser uma lista de linhas.', code: 'api_error' });
        return;
      }
      if (format !== undefined && format !== 'xlsx' && format !== 'csv') {
        res.status(400).json({ detail: 'Formato inválido: use xlsx ou csv.', code: 'api_error' });
        return;
      }
      await forwardArtifact(res, '/artifacts/spreadsheet', {
        title: title.trim(),
        columns: columns.map((item: unknown) => String(item)),
        rows: rows ?? [],
        format: format ?? 'xlsx',
        ...(isNonEmptyString(sheet_name) ? { sheet_name } : {}),
      });
    }
  );

  router.post(
    '/python/artifacts/slides',
    requireAuth,
    async (req: Request, res: Response) => {
      const { title, subtitle, slides } = req.body ?? {};
      if (!isNonEmptyString(title)) {
        res.status(400).json({ detail: 'Informe o título da apresentação.', code: 'api_error' });
        return;
      }
      if (slides !== undefined && !Array.isArray(slides)) {
        res.status(400).json({ detail: 'slides deve ser uma lista.', code: 'api_error' });
        return;
      }
      await forwardArtifact(res, '/artifacts/slides', {
        title: title.trim(),
        subtitle: isNonEmptyString(subtitle) ? subtitle.trim() : '',
        slides: slides ?? [],
      });
    }
  );

  router.post('/python/artifacts/pdf', requireAuth, async (req: Request, res: Response) => {
    const { title, sections } = req.body ?? {};
    if (!isNonEmptyString(title)) {
      res.status(400).json({ detail: 'Informe o título do PDF.', code: 'api_error' });
      return;
    }
    if (sections !== undefined && !Array.isArray(sections)) {
      res.status(400).json({ detail: 'sections deve ser uma lista.', code: 'api_error' });
      return;
    }
    await forwardArtifact(res, '/artifacts/pdf', {
      title: title.trim(),
      sections: sections ?? [],
    });
  });

  router.post('/python/artifacts/image', requireAuth, async (req: Request, res: Response) => {
    const {
      title,
      subtitle,
      items,
      width,
      height,
      background,
      accent,
      text_color,
    } = req.body ?? {};
    if (!isClampedDimension(width) || !isClampedDimension(height)) {
      res.status(400).json({
        detail: 'width/height devem ser inteiros entre 64 e 2048.',
        code: 'api_error',
      });
      return;
    }
    if (items !== undefined && !Array.isArray(items)) {
      res.status(400).json({ detail: 'items deve ser uma lista.', code: 'api_error' });
      return;
    }
    await forwardArtifact(res, '/render/image', {
      title: isNonEmptyString(title) ? title.trim() : 'Calmon Studio',
      subtitle: isNonEmptyString(subtitle) ? subtitle.trim() : '',
      items: items ?? [],
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(isNonEmptyString(background) ? { background } : {}),
      ...(isNonEmptyString(accent) ? { accent } : {}),
      ...(isNonEmptyString(text_color) ? { text_color } : {}),
    });
  });

  router.post('/python/artifacts/animation', requireAuth, async (req: Request, res: Response) => {    const { frames, fps, width, height, background, accent, text_color } = req.body ?? {};
    if (!Array.isArray(frames) || frames.length === 0) {
      res.status(400).json({ detail: 'Informe ao menos um quadro.', code: 'api_error' });
      return;
    }
    if (fps !== undefined && (typeof fps !== 'number' || !Number.isInteger(fps) || fps < 1 || fps > 30)) {
      res.status(400).json({ detail: 'fps deve ser inteiro entre 1 e 30.', code: 'api_error' });
      return;
    }
    if (!isClampedDimension(width) || !isClampedDimension(height)) {
      res.status(400).json({
        detail: 'width/height devem ser inteiros entre 64 e 2048.',
        code: 'api_error',
      });
      return;
    }
    await forwardArtifact(res, '/render/animation', {
      frames,
      ...(fps !== undefined ? { fps } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(isNonEmptyString(background) ? { background } : {}),
      ...(isNonEmptyString(accent) ? { accent } : {}),
      ...(isNonEmptyString(text_color) ? { text_color } : {}),
    });
  });

  router.post('/python/artifacts/notebook', requireAuth, async (req: Request, res: Response) => {
    const { title, cells } = req.body ?? {};
    if (!isNonEmptyString(title)) {
      res.status(400).json({ detail: 'Informe o título do notebook.', code: 'api_error' });
      return;
    }
    if (cells !== undefined && !Array.isArray(cells)) {
      res.status(400).json({ detail: 'cells deve ser uma lista.', code: 'api_error' });
      return;
    }
    await forwardArtifact(res, '/artifacts/notebook', {
      title: title.trim(),
      cells: cells ?? [],
    });
  });

  router.post('/python/artifacts/chart', requireAuth, async (req: Request, res: Response) => {
    const { title, labels, values, kind, width, height, accent, background, text_color } =
      req.body ?? {};
    if (!Array.isArray(labels) || !Array.isArray(values) || labels.length !== values.length) {
      res.status(400).json({
        detail: 'labels e values devem ser listas de mesmo tamanho.',
        code: 'api_error',
      });
      return;
    }
    if (values.some((value: unknown) => typeof value !== 'number' || !Number.isFinite(value))) {
      res.status(400).json({ detail: 'values deve conter números.', code: 'api_error' });
      return;
    }
    if (kind !== undefined && kind !== 'bar' && kind !== 'line') {
      res.status(400).json({ detail: 'kind deve ser bar ou line.', code: 'api_error' });
      return;
    }
    if (!isClampedDimension(width) || !isClampedDimension(height)) {
      res.status(400).json({
        detail: 'width/height devem ser inteiros entre 64 e 2048.',
        code: 'api_error',
      });
      return;
    }
    await forwardArtifact(res, '/render/chart', {
      title: isNonEmptyString(title) ? title.trim() : 'Gráfico',
      labels: labels.map((label: unknown) => String(label)),
      values,
      ...(kind ? { kind } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(isNonEmptyString(accent) ? { accent } : {}),
      ...(isNonEmptyString(background) ? { background } : {}),
      ...(isNonEmptyString(text_color) ? { text_color } : {}),
    });
  });

  router.post('/python/artifacts/dashboard', requireAuth, async (req: Request, res: Response) => {
    const { title, kpis, columns, rows } = req.body ?? {};
    if (!isNonEmptyString(title)) {
      res.status(400).json({ detail: 'Informe o título do dashboard.', code: 'api_error' });
      return;
    }
    if (kpis !== undefined && !Array.isArray(kpis)) {
      res.status(400).json({ detail: 'kpis deve ser uma lista.', code: 'api_error' });
      return;
    }
    if (columns !== undefined && !Array.isArray(columns)) {
      res.status(400).json({ detail: 'columns deve ser uma lista.', code: 'api_error' });
      return;
    }
    if (rows !== undefined && !Array.isArray(rows)) {
      res.status(400).json({ detail: 'rows deve ser uma lista de linhas.', code: 'api_error' });
      return;
    }
    await forwardArtifact(res, '/artifacts/dashboard', {
      title: title.trim(),
      kpis: kpis ?? [],
      ...(columns ? { columns: columns.map((column: unknown) => String(column)) } : {}),
      ...(rows ? { rows } : {}),
    });
  });

  router.post('/python/artifacts/document', requireAuth, async (req: Request, res: Response) => {
    const { title, sections } = req.body ?? {};
    if (!isNonEmptyString(title)) {
      res.status(400).json({ detail: 'Informe o título do documento.', code: 'api_error' });
      return;
    }
    if (sections !== undefined && !Array.isArray(sections)) {
      res.status(400).json({ detail: 'sections deve ser uma lista.', code: 'api_error' });
      return;
    }
    await forwardArtifact(res, '/artifacts/document', {
      title: title.trim(),
      sections: sections ?? [],
    });
  });

  router.post('/python/artifacts/video', requireAuth, async (req: Request, res: Response) => {
    const { frames, fps, width, height, background, accent, text_color } = req.body ?? {};
    if (!Array.isArray(frames) || frames.length === 0) {
      res.status(400).json({ detail: 'Informe ao menos um quadro.', code: 'api_error' });
      return;
    }
    if (fps !== undefined && (typeof fps !== 'number' || !Number.isInteger(fps) || fps < 1 || fps > 30)) {
      res.status(400).json({ detail: 'fps deve ser inteiro entre 1 e 30.', code: 'api_error' });
      return;
    }
    if (!isClampedDimension(width) || !isClampedDimension(height)) {
      res.status(400).json({
        detail: 'width/height devem ser inteiros entre 64 e 2048.',
        code: 'api_error',
      });
      return;
    }
    await forwardArtifact(res, '/render/video', {
      frames,
      ...(fps !== undefined ? { fps } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(isNonEmptyString(background) ? { background } : {}),
      ...(isNonEmptyString(accent) ? { accent } : {}),
      ...(isNonEmptyString(text_color) ? { text_color } : {}),
    });
  });

  return router;
}
