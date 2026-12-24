/**
 * Configuração por interface das contas pessoais do assistente:
 * Google (Gmail/Agenda), WhatsApp Cloud API e Telegram.
 *
 * - `GET    /assistant/channels`        → status mascarado (nunca segredo puro)
 * - `PUT    /assistant/channels/:id`    → salva/atualiza credenciais criptografadas
 * - `DELETE /assistant/channels/:id`    → remove as credenciais salvas
 * - `POST   /assistant/channels/:id/test` → testa de verdade no serviço externo
 *
 * Os valores ficam no cérebro SQLite (namespace `assistant_channel_credentials`),
 * então valem sem variável de ambiente.
 */
import express, { Request, Response, Router } from 'express';
import { requireAuth } from '../state/serverState.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  clearPersonalChannel,
  describePersonalChannels,
  getChannelRuntime,
  PERSONAL_CHANNEL_IDS,
  savePersonalChannel,
  testPersonalChannel,
  type PersonalChannelId,
} from '../integrations/personalChannels.ts';

export interface PersonalChannelsRouterDeps {
  store?: LocalSqliteBrainStore;
}

function normalizeChannel(raw: unknown): PersonalChannelId | null {
  const id = String(raw || '').trim().toLowerCase() as PersonalChannelId;
  return PERSONAL_CHANNEL_IDS.includes(id) ? id : null;
}

export function createPersonalChannelsRouter(deps: PersonalChannelsRouterDeps = {}): Router {
  const router = express.Router();
  const { store } = deps;

  router.get('/assistant/channels', requireAuth, (_req: Request, res: Response) => {
    res.json(describePersonalChannels(store));
  });

  router.put('/assistant/channels/:channel', requireAuth, (req: Request, res: Response) => {
    const channel = normalizeChannel(req.params.channel);
    if (!channel) {
      res.status(400).json({ detail: 'Canal inválido. Use google, whatsapp ou telegram.' });
      return;
    }
    if (!store) {
      res.status(503).json({ detail: 'Cérebro SQLite indisponível para salvar credenciais.' });
      return;
    }
    try {
      const result = savePersonalChannel(store, channel, (req.body || {}) as Record<string, unknown>);
      res.json({ ...result, saved: channel });
    } catch (err) {
      res.status(400).json({
        detail: err instanceof Error ? err.message : 'Falha ao salvar as credenciais do canal.',
      });
    }
  });

  router.delete('/assistant/channels/:channel', requireAuth, (req: Request, res: Response) => {
    const channel = normalizeChannel(req.params.channel);
    if (!channel) {
      res.status(400).json({ detail: 'Canal inválido. Use google, whatsapp ou telegram.' });
      return;
    }
    if (!store) {
      res.status(503).json({ detail: 'Cérebro SQLite indisponível.' });
      return;
    }
    res.json({ ...clearPersonalChannel(store, channel), cleared: channel });
  });

  router.post(
    '/assistant/channels/:channel/test',
    requireAuth,
    async (req: Request, res: Response) => {
      const channel = normalizeChannel(req.params.channel);
      if (!channel) {
        res.status(400).json({ detail: 'Canal inválido. Use google, whatsapp ou telegram.' });
        return;
      }
      const result = await testPersonalChannel(store, channel);
      res.json({ channel, ...result });
    }
  );

  // Diagnóstico sem segredos: só quais campos estão presentes.
  router.get('/assistant/channels/runtime', requireAuth, (req: Request, res: Response) => {
    if (!store) {
      res.status(503).json({ detail: 'Cérebro SQLite indisponível.' });
      return;
    }
    const user = (req as Request & { calmonUser?: { role?: string } }).calmonUser;
    if (user?.role !== 'admin' && user?.role !== 'developer') {
      res.status(403).json({ detail: 'Permissão administrativa necessária.' });
      return;
    }
    const runtime = getChannelRuntime(store);
    res.json({
      google: {
        accessToken: Boolean(runtime.google.accessToken),
        refreshToken: Boolean(runtime.google.refreshToken),
        clientId: Boolean(runtime.google.clientId),
        clientSecret: Boolean(runtime.google.clientSecret),
      },
      whatsapp: {
        accessToken: Boolean(runtime.whatsapp.accessToken),
        phoneNumberId: Boolean(runtime.whatsapp.phoneNumberId),
      },
      telegram: {
        botToken: Boolean(runtime.telegram.botToken),
        chatId: Boolean(runtime.telegram.chatId),
      },
    });
  });

  return router;
}
