import express, { Request, Response, Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  serverState,
  requireAuth,
  getOwnerUserId,
  resolveExternalCredentialForRequest,
  persistStateNamespace,
} from '../state/serverState.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  SPREADSHEET_PRESETS,
  SpreadsheetPresetInfo,
  SpreadsheetSpec,
  spreadsheetToCsv,
} from '../../frontend-antigo/services/studios/spreadsheetEngine.ts';
import {
  generateSpreadsheetSpec,
  renderSpreadsheetToXlsxBuffer,
} from '../studios/spreadsheetServer.ts';
import {
  GeneratedImageAsset,
  VideoJobStoreEntry,
  generateStudioImage,
  startStudioVideoJob,
} from '../media/mediaEngine.ts';
import { isGeminiApiConfigured } from '../providers/hybridAiEngine.ts';
import {
  isGeminiImageModelName,
  isGeminiVideoModelName,
  supportsCapability,
} from '../providers/modelCapabilities.ts';
import { isYouTubePlaybackBlocked, resolveYouTubeTrack } from '../media/musicResolver.ts';
import { searchDeezerPreviews } from '../media/musicPreview.ts';
import { redactSecrets } from '../security/redaction.ts';

type MediaFailureCode =
  | 'provider_timeout'
  | 'image_provider_missing'
  | 'video_provider_missing'
  | 'model_not_image_capable'
  | 'model_not_video_capable'
  | 'content_blocked'
  | 'api_error';

export function mapMediaFailure(err: unknown, kind: 'image' | 'video'): {
  status: number;
  code: MediaFailureCode;
  error: string;
} {
  const raw = err instanceof Error ? err.message : String(err || '');
  const providerWord = kind === 'image' ? 'imagem' : 'vídeo';
  const modelCode: MediaFailureCode =
    kind === 'image' ? 'model_not_image_capable' : 'model_not_video_capable';

  if (/timeout|timed out|tempo limite|abort|ETIMEDOUT|ECONNRESET|fetch failed/i.test(raw)) {
    return {
      status: 504,
      code: 'provider_timeout',
      error: `O provedor demorou demais para gerar o ${providerWord}. Tente novamente ou escolha outro modelo.`,
    };
  }
  if (/não configurada|não configurado|api[_ -]?key|configur(e|ada|ado)/i.test(raw)) {
    return {
      status: 422,
      code: kind === 'image' ? 'image_provider_missing' : 'video_provider_missing',
      error:
        kind === 'image'
          ? 'Nenhum provedor com suporte a imagem está configurado. Adicione uma chave de imagem em Configurações > Chaves de API (ou GEMINI_API_KEY no servidor).'
          : 'Nenhum provedor com suporte a vídeo está configurado. Adicione uma chave de vídeo em Configurações > Chaves de API (ou GEMINI_API_KEY no servidor).',
    };
  }
  if (/404|not found|does not exist|unsupported|não gera|not supported|invalid model/i.test(raw)) {
    return {
      status: 422,
      code: modelCode,
      error:
        kind === 'image'
          ? 'O modelo escolhido não gera imagens. Selecione um modelo de imagem na lista.'
          : 'O modelo escolhido não gera vídeos. Selecione um modelo de vídeo na lista.',
    };
  }
  if (/safety|blocked|policy|content filter/i.test(raw)) {
    return {
      status: 422,
      code: 'content_blocked',
      error: 'O pedido foi bloqueado pela política de conteúdo do provedor. Ajuste a descrição e tente novamente.',
    };
  }
  return {
    status: 502,
    code: 'api_error',
    error: `Não foi possível gerar o ${providerWord} agora. Tente novamente em instantes.`,
  };
}

export function imageRouteIsViable(input: {
  requestedModel: string;
  hasGeminiKey: boolean;
  externalCredentialModel: string | null;
}): boolean {
  const { requestedModel, hasGeminiKey, externalCredentialModel } = input;
  if (!requestedModel) {
    return (
      hasGeminiKey ||
      Boolean(externalCredentialModel && supportsCapability(externalCredentialModel, 'image'))
    );
  }
  if (isGeminiImageModelName(requestedModel)) return hasGeminiKey;
  if (!supportsCapability(requestedModel, 'image')) return false;
  return Boolean(externalCredentialModel && !isGeminiImageModelName(externalCredentialModel));
}

export function videoRouteIsViable(input: {
  requestedModel: string;
  hasGeminiKey: boolean;
  externalCredentialModel: string | null;
}): boolean {
  const { requestedModel, hasGeminiKey, externalCredentialModel } = input;
  if (!requestedModel) {
    return (
      hasGeminiKey ||
      Boolean(externalCredentialModel && supportsCapability(externalCredentialModel, 'video'))
    );
  }
  if (isGeminiVideoModelName(requestedModel)) return hasGeminiKey;
  if (!supportsCapability(requestedModel, 'video')) return false;
  return Boolean(externalCredentialModel && !isGeminiVideoModelName(externalCredentialModel));
}

export function createMediaRouter(deps?: { store?: LocalSqliteBrainStore }): Router {
  const router = express.Router();
  const store = deps?.store;
  const assetOwners = new Map<string, string>();

  // --- Persistência da galeria (metadados no SQLite, bytes em disco) ---
  // O Node ainda é o dono da geração nesta fase; o schema fica em
  // `.calmon-brain/media/` + namespaces `media_library_*`, pronto para o Rust ler.
  const mediaDir = store ? path.join(store.dataDir, 'media') : null;
  try {
    if (mediaDir) fs.mkdirSync(mediaDir, { recursive: true });
  } catch {
    // Best-effort: sem diretório, a galeria segue só em memória.
  }

  interface PersistedImage {
    asset: GeneratedImageAsset;
    file: string | null;
    owner: string;
  }
  interface PersistedVideo {
    job: VideoJobStoreEntry['job'];
    file: string | null;
    owner: string;
  }

  const extensionForMime = (mime: string): string =>
    (String(mime || '').split('/')[1] || 'png')
      .replace('jpeg', 'jpg')
      .replace(/[^a-z0-9]/gi, '') || 'png';

  /** Remove os bytes persistidos de um ativo (exclusão ou saída do teto). */
  const removePersistedFiles = (id: string): void => {
    if (!mediaDir) return;
    try {
      for (const name of fs.readdirSync(mediaDir)) {
        if (name === id || name.startsWith(`${id}.`)) {
          fs.unlinkSync(path.join(mediaDir, name));
        }
      }
    } catch {
      // Arquivo já ausente ou sem permissão: o metadado é o que importa.
    }
  };

  const persistMediaLibrary = (): void => {
    if (!store || !mediaDir) return;
    try {
      const images: PersistedImage[] = serverState.imageGallery.map((asset) => {
        const match = asset.dataUrl.match(/^data:([^;]+);base64,(.+)$/);
        let file: string | null = null;
        let persisted = asset;
        if (match) {
          file = `${asset.id}.${extensionForMime(match[1])}`;
          const target = path.join(mediaDir, file);
          if (!fs.existsSync(target)) fs.writeFileSync(target, Buffer.from(match[2], 'base64'));
          persisted = { ...asset, dataUrl: '' };
        }
        return { asset: persisted, file, owner: assetOwners.get(asset.id) ?? '' };
      });
      const videos: PersistedVideo[] = Array.from(serverState.videoJobStore.entries()).map(
        ([id, entry]) => {
          let file: string | null = null;
          if (entry.buffer) {
            file = `${id}.mp4`;
            const target = path.join(mediaDir, file);
            if (!fs.existsSync(target)) fs.writeFileSync(target, entry.buffer);
          }
          return { job: entry.job, file, owner: assetOwners.get(id) ?? '' };
        }
      );
      persistStateNamespace(store, 'media_library_images', images);
      persistStateNamespace(store, 'media_library_videos', videos);
    } catch {
      // Falha de disco não desfaz a geração já entregue ao cliente.
    }
  };

  const restoreMediaLibrary = (): void => {
    if (!store || !mediaDir) return;
    try {
      const images = store.loadStateNamespace<PersistedImage[]>('media_library_images');
      if (Array.isArray(images)) {
        for (const item of images) {
          if (!item?.asset?.id) continue;
          let dataUrl = item.asset.dataUrl;
          if (item.file) {
            try {
              const bytes = fs.readFileSync(path.join(mediaDir, item.file));
              dataUrl = `data:${item.asset.mimeType || 'image/png'};base64,${bytes.toString('base64')}`;
            } catch {
              continue;
            }
          }
          if (!dataUrl) continue;
          serverState.imageGallery.push({ ...item.asset, dataUrl });
          if (item.owner) assetOwners.set(item.asset.id, item.owner);
        }
      }
      const videos = store.loadStateNamespace<PersistedVideo[]>('media_library_videos');
      if (Array.isArray(videos)) {
        for (const item of videos) {
          if (!item?.job?.id) continue;
          let buffer: Buffer | undefined;
          if (item.file) {
            try {
              buffer = fs.readFileSync(path.join(mediaDir, item.file));
            } catch {
              continue;
            }
          }
          serverState.videoJobStore.set(item.job.id, {
            job:
              item.job.status === 'running'
                ? {
                    ...item.job,
                    status: 'failed',
                    error: 'Geração interrompida pelo reinício do servidor.',
                    progressMessage: 'Interrompido',
                  }
                : item.job,
            buffer,
          });
          if (item.owner) assetOwners.set(item.job.id, item.owner);
        }
      }
    } catch {
      // Banco indisponível: mantém a galeria vazia em memória.
    }
  };

  restoreMediaLibrary();

  // ==================== ESTÚDIO CRIATIVO: PLANILHAS EXCEL (.XLSX/.CSV) & MÍDIA GEMINI ====================
  router.get('/spreadsheets', requireAuth, (_req: Request, res: Response) => {
    const items = Array.from(serverState.spreadsheetStore.values())
      .map((entry) => entry.spec)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    res.json({ presets: SPREADSHEET_PRESETS, items });
  });

  router.post('/spreadsheets/generate', requireAuth, async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as {
        prompt?: string;
        presetId?: SpreadsheetPresetInfo['id'];
        title?: string;
        useAi?: boolean;
      };
      const ownerUserId = getOwnerUserId(req);
      const externalCredential = store
        ? resolveExternalCredentialForRequest(req, store, ownerUserId)
        : null;
      const spec = await generateSpreadsheetSpec({
        prompt: body.prompt,
        presetId: body.presetId,
        title: body.title,
        useAi: Boolean(body.useAi),
        externalCredential,
      });
      const xlsxBuffer = await renderSpreadsheetToXlsxBuffer(spec);
      serverState.spreadsheetStore.set(spec.id, { spec, xlsxBuffer });

      // Keep latest 25 spreadsheets in memory
      if (serverState.spreadsheetStore.size > 25) {
        const oldestKey = serverState.spreadsheetStore.keys().next().value;
        if (oldestKey) serverState.spreadsheetStore.delete(oldestKey);
      }

      res.json({
        spreadsheet: spec,
        download_xlsx_url: `/api/v1/spreadsheets/${spec.id}/download?format=xlsx`,
        download_csv_url: `/api/v1/spreadsheets/${spec.id}/download?format=csv`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[MediaRouter] Falha ao gerar planilha:', redactSecrets(msg));
      res.status(400).json({
        error: 'Não foi possível gerar a planilha Excel.',
      });
    }
  });

  router.get('/spreadsheets/:id/download', requireAuth, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const format = String(req.query.format || 'xlsx').toLowerCase();
    const sheetIndex = Math.max(0, Number(req.query.sheet || 0) || 0);
    const entry = serverState.spreadsheetStore.get(id);
    if (!entry) {
      res.status(404).json({ error: 'Planilha não encontrada ou expirada.' });
      return;
    }

    const safeSlug =
      entry.spec.title
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'planilha-iris';

    if (format === 'csv') {
      const targetSheet = entry.spec.sheets[sheetIndex] || entry.spec.sheets[0];
      const csv = spreadsheetToCsv(targetSheet);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}.csv"`);
      res.send(csv);
      return;
    }

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}.xlsx"`);
    res.send(entry.xlsxBuffer);
  });

  router.delete('/spreadsheets/:id', requireAuth, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const deleted = serverState.spreadsheetStore.delete(id);
    res.json({ deleted, id });
  });

  // Player de música: resolve um termo em um vídeo do YouTube e devolve a URL
  // de embed com autoplay para o HUD tocar sem sair do app. Se o YouTube
  // exigir login/anti-bot nesta rede, devolve também prévias do Deezer para o
  // assistente não ficar mudo.
  router.get('/media/youtube/search', requireAuth, async (req: Request, res: Response) => {
    try {
      const query = String(req.query.q || req.query.query || '').trim();
      if (!query) {
        res.status(400).json({ error: 'Informe o termo de busca (q).' });
        return;
      }
      const track = await resolveYouTubeTrack(query);
      if (!track) {
        res.status(404).json({ error: `Nenhum vídeo encontrado para "${query}".` });
        return;
      }

      const playbackBlocked = await isYouTubePlaybackBlocked(track.videoId);
      // Sempre busca as prévias: além de servirem de fallback quando o
      // YouTube bloqueia, deixam o botão "Prévia 30s" disponível no player.
      let previews: Awaited<ReturnType<typeof searchDeezerPreviews>> = [];
      try {
        previews = await searchDeezerPreviews(query, 10);
      } catch {
        previews = [];
      }

      res.json({ track: { ...track, playbackBlocked }, previews });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[MediaRouter] Falha ao consultar YouTube:', redactSecrets(msg));
      res.status(502).json({
        error: 'Não foi possível consultar o YouTube agora.',
      });
    }
  });

  router.get('/media/assets', requireAuth, (_req: Request, res: Response) => {
    const videos = Array.from(serverState.videoJobStore.values())
      .map((entry) => entry.job)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    res.json({
      gemini_configured: isGeminiApiConfigured(),
      images: serverState.imageGallery,
      videos,
    });
  });

  router.post('/media/images', requireAuth, async (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      prompt?: string;
      model?: string;
      aspectRatio?: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
      imageSize?: '1K' | '2K' | '4K';
      referenceImageBase64?: string;
      referenceMimeType?: string;
    };
    const ownerUserId = getOwnerUserId(req);
    const requestedModel = String(body.model || '').trim();
    const externalCredential = store
      ? resolveExternalCredentialForRequest(req, store, ownerUserId, requestedModel || undefined)
      : null;
    const hasGeminiKey = isGeminiApiConfigured();

    if (requestedModel && !supportsCapability(requestedModel, 'image')) {
      res.status(422).json({
        error: `O modelo "${requestedModel}" não gera imagens. Escolha um modelo de imagem na lista.`,
        code: 'model_not_image_capable' satisfies MediaFailureCode,
      });
      return;
    }

    if (
      !imageRouteIsViable({
        requestedModel,
        hasGeminiKey,
        externalCredentialModel: externalCredential?.model || null,
      })
    ) {
      res.status(422).json({
        error:
          'Nenhum provedor com suporte a imagem está configurado. Adicione uma chave de imagem em Configurações > Chaves de API (ou GEMINI_API_KEY no servidor).',
        code: 'image_provider_missing' satisfies MediaFailureCode,
      });
      return;
    }

    try {
      const asset = await generateStudioImage({
        prompt: String(body.prompt || ''),
        model: body.model,
        aspectRatio: body.aspectRatio,
        imageSize: body.imageSize,
        referenceImageBase64: body.referenceImageBase64,
        referenceMimeType: body.referenceMimeType,
        externalCredential,
      });
      serverState.imageGallery.unshift(asset);
      assetOwners.set(asset.id, ownerUserId);
      if (serverState.imageGallery.length > 24) {
        const removed = serverState.imageGallery.pop();
        if (removed) {
          assetOwners.delete(removed.id);
          removePersistedFiles(removed.id);
        }
      }
      persistMediaLibrary();
      res.json({ asset });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[MediaRouter] Falha ao gerar imagem:', redactSecrets(msg));
      const failure = mapMediaFailure(err, 'image');
      res.status(failure.status).json({ error: failure.error, code: failure.code });
    }
  });

  router.post('/media/videos', requireAuth, (req: Request, res: Response) => {
    const body = (req.body || {}) as {
      prompt?: string;
      model?: string;
      aspectRatio?: '16:9' | '9:16';
      duration?: '5s' | '8s' | '10s';
      resolution?: '720p' | '1080p';
      referenceImageBase64?: string;
      referenceMimeType?: string;
      previousInteractionId?: string;
    };
    const ownerUserId = getOwnerUserId(req);
    const requestedModel = String(body.model || '').trim();
    const externalCredential = store
      ? resolveExternalCredentialForRequest(req, store, ownerUserId, requestedModel || undefined)
      : null;
    const hasGeminiKey = isGeminiApiConfigured();

    if (requestedModel && !supportsCapability(requestedModel, 'video')) {
      res.status(422).json({
        error: `O modelo "${requestedModel}" não gera vídeos. Escolha um modelo de vídeo na lista.`,
        code: 'model_not_video_capable' satisfies MediaFailureCode,
      });
      return;
    }

    if (
      !videoRouteIsViable({
        requestedModel,
        hasGeminiKey,
        externalCredentialModel: externalCredential?.model || null,
      })
    ) {
      res.status(422).json({
        error:
          'Nenhum provedor com suporte a vídeo está configurado. Adicione uma chave de vídeo em Configurações > Chaves de API (ou GEMINI_API_KEY no servidor).',
        code: 'video_provider_missing' satisfies MediaFailureCode,
      });
      return;
    }

    try {
      const job = startStudioVideoJob(serverState.videoJobStore, {
        prompt: String(body.prompt || ''),
        model: body.model,
        aspectRatio: body.aspectRatio,
        duration: body.duration,
        resolution: body.resolution,
        referenceImageBase64: body.referenceImageBase64,
        referenceMimeType: body.referenceMimeType,
        previousInteractionId: body.previousInteractionId,
        externalCredential,
      });

      assetOwners.set(job.id, ownerUserId);

      if (serverState.videoJobStore.size > 12) {
        const oldestKey = serverState.videoJobStore.keys().next().value;
        if (oldestKey) {
          serverState.videoJobStore.delete(oldestKey);
          assetOwners.delete(oldestKey);
          removePersistedFiles(oldestKey);
        }
      }

      persistMediaLibrary();
      res.status(202).json({ job });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[MediaRouter] Falha ao gerar vídeo:', redactSecrets(msg));
      const failure = mapMediaFailure(err, 'video');
      res.status(failure.status).json({ error: failure.error, code: failure.code });
    }
  });

  router.get('/media/videos/:jobId', requireAuth, (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '');
    const entry = serverState.videoJobStore.get(jobId);
    if (!entry) {
      res.status(404).json({ error: 'Tarefa de vídeo não encontrada.' });
      return;
    }
    persistMediaLibrary();
    res.json({ job: entry.job });
  });

  router.get('/media/videos/:jobId/file', requireAuth, (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '');
    const entry = serverState.videoJobStore.get(jobId);
    if (!entry || !entry.buffer) {
      res.status(404).json({ error: 'Arquivo de vídeo ainda não disponível.' });
      return;
    }
    res.setHeader('Content-Type', entry.job.mimeType || 'video/mp4');
    res.setHeader('Content-Disposition', `inline; filename="calmon-video-${jobId}.mp4"`);
    res.send(entry.buffer);
  });

  router.delete('/media/assets/:id', requireAuth, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const actor = getOwnerUserId(req);
    const owner = assetOwners.get(id);
    if (owner && owner !== actor) {
      res.status(404).json({ error: 'Ativo de mídia não encontrado.' });
      return;
    }
    const imgIdx = serverState.imageGallery.findIndex((i) => i.id === id);
    if (imgIdx >= 0) {
      serverState.imageGallery.splice(imgIdx, 1);
      assetOwners.delete(id);
      removePersistedFiles(id);
      persistMediaLibrary();
      res.json({ deleted: true, id, kind: 'image' });
      return;
    }
    const deletedVideo = serverState.videoJobStore.delete(id);
    if (deletedVideo) {
      assetOwners.delete(id);
      removePersistedFiles(id);
    }
    persistMediaLibrary();
    res.json({ deleted: deletedVideo, id, kind: 'video' });
  });

  return router;
}
