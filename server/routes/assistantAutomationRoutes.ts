/**
 * Rotas de automações do Modo Assistente.
 *
 * Inclui disparo por webhook assinado, listagem de automações/execuções,
 * execução manual, outbox de ações de dispositivo e aprovação/recusa.
 * Extraído de `assistantRouter.ts` para reduzir o arquivo de rotas.
 */
import crypto from 'node:crypto';
import type { RequestHandler, Router, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { getOwnerUserId, requireAuth } from '../state/serverState.ts';
import { parseBody } from '../security/validateRequest.ts';
import { AutomationOutboxAckSchema } from '../security/routeSchemas.ts';
import { ackAutomationOutboxItem, executeAutomationRule, listAutomationOutbox, type AutomationExecutorDeps } from '../maestro/automationExecutor.ts';

export interface AssistantAutomationRouteDeps {
  db: DatabaseSync;
  requireAuthOrCompanion: RequestHandler;
  automationDeps: AutomationExecutorDeps;
}

export function registerAssistantAutomationRoutes(
  router: Router,
  deps: AssistantAutomationRouteDeps,
): void {
  const { db, requireAuthOrCompanion, automationDeps } = deps;

  // Disparo por webhook HTTP assinado para automação já aprovada
  router.post('/assistant/automations/webhook/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const secret = process.env.CALMON_WEBHOOK_SECRET || '';
    if (secret) {
      const sig = String(req.headers['x-calmon-signature'] || '');
      const expected = crypto
        .createHmac('sha256', secret)
        .update(JSON.stringify(req.body || {}))
        .digest('hex');
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        res.status(401).json({ detail: 'Assinatura HMAC de webhook inválida.' });
        return;
      }
    }
    const row = db
      .prepare('SELECT id, status, rule_text, user_id FROM assistant_automations WHERE id = ?')
      .get(id) as
      | { id: string; status: string; rule_text: string | null; user_id: string | null }
      | undefined;
    if (!row || row.status !== 'approved') {
      res.status(403).json({ detail: 'Automação não encontrada ou não autorizada.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const ownerId = String(row.user_id || 'admin');
    const ruleText = row.rule_text || '';
    let execution;
    try {
      execution = executeAutomationRule(db, automationDeps, {
        automationId: id,
        userId: ownerId,
        ruleText,
        now: new Date(nowIso),
      });
    } catch (err) {
      execution = {
        status: 'failed' as const,
        actionKind: 'desconhecida' as const,
        summaryPt: `Falha ao executar: ${(err instanceof Error ? err.message : 'erro desconhecido').slice(0, 180)}`,
      };
    }

    db.prepare('UPDATE assistant_automations SET last_run_at = ? WHERE id = ?').run(nowIso, id);
    db.prepare(
      `INSERT INTO assistant_automation_runs
         (id, automation_id, rule_text, fired_at, user_id, status, action_kind, summary_pt, outbox_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      id,
      ruleText,
      nowIso,
      ownerId,
      execution.status,
      execution.actionKind,
      execution.summaryPt,
      execution.outboxId || null
    );

    res.json({
      triggered: true,
      id,
      receivedAt: nowIso,
      execution,
    });
  });

  router.get('/assistant/automations', requireAuth, (req: Request, res: Response) => {
    const ownerId = String(getOwnerUserId(req) || 'admin');
    const items = db
      .prepare(
        `SELECT id, status, trigger_type, rule_text, user_id, last_run_at, decided_at
         FROM assistant_automations
         WHERE user_id = ?
         ORDER BY decided_at DESC
         LIMIT 50`
      )
      .all(ownerId);
    res.json({ automations: items });
  });

  router.get('/assistant/automations/runs', requireAuth, (req: Request, res: Response) => {
    const ownerId = String(getOwnerUserId(req) || 'admin');
    const runs = db
      .prepare(
        `SELECT id, automation_id, rule_text, fired_at, status, action_kind, summary_pt, outbox_id
         FROM assistant_automation_runs
         WHERE user_id = ?
         ORDER BY fired_at DESC
         LIMIT 30`
      )
      .all(ownerId);
    res.json({ runs });
  });

  // Execução manual (útil para testar a regra antes do próximo horário).
  router.post('/assistant/automations/:id/run', requireAuth, (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const ownerId = String(getOwnerUserId(req) || 'admin');
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) {
      res.status(400).json({ error: 'invalid_automation_id' });
      return;
    }
    const row = db
      .prepare(
        'SELECT id, status, rule_text, user_id FROM assistant_automations WHERE id = ? AND user_id = ?'
      )
      .get(id, ownerId) as
      | { id: string; status: string; rule_text: string | null; user_id: string }
      | undefined;
    if (!row) {
      res.status(404).json({ error: 'automation_not_found' });
      return;
    }
    if (row.status !== 'approved') {
      res.status(409).json({ error: 'automation_not_approved' });
      return;
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const ruleText = row.rule_text || '';
    let execution;
    try {
      execution = executeAutomationRule(db, automationDeps, {
        automationId: id,
        userId: ownerId,
        ruleText,
        now,
      });
    } catch (err) {
      execution = {
        status: 'failed' as const,
        actionKind: 'desconhecida' as const,
        summaryPt: `Falha ao executar: ${(err instanceof Error ? err.message : 'erro desconhecido').slice(0, 180)}`,
      };
    }

    db.prepare('UPDATE assistant_automations SET last_run_at = ? WHERE id = ?').run(nowIso, id);
    db.prepare(
      `INSERT INTO assistant_automation_runs
         (id, automation_id, rule_text, fired_at, user_id, status, action_kind, summary_pt, outbox_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      id,
      ruleText,
      nowIso,
      ownerId,
      execution.status,
      execution.actionKind,
      execution.summaryPt,
      execution.outboxId || null
    );

    res.json({ id, executedAt: nowIso, execution });
  });

  // Ações de dispositivo aguardando o cliente (HUD/desktop) executar e confirmar.
  router.get('/assistant/automations/outbox', requireAuth, (req: Request, res: Response) => {
    const ownerId = String(getOwnerUserId(req) || 'admin');
    const rawLimit = Number(req.query.limit);
    res.json({
      actions: listAutomationOutbox(db, ownerId, Number.isFinite(rawLimit) ? rawLimit : 20),
    });
  });

  router.post(
    '/assistant/automations/outbox/:id/ack',
    requireAuth,
    (req: Request, res: Response) => {
      const ownerId = String(getOwnerUserId(req) || 'admin');
      const id = String(req.params.id || '');
      const body = parseBody(AutomationOutboxAckSchema, req, res);
      if (!body) return;
      const status = body.status;
      const updated = ackAutomationOutboxItem(db, ownerId, id, status);
      if (!updated) {
        res.status(404).json({ error: 'outbox_item_not_found' });
        return;
      }
      res.json({ id, status });
    }
  );

  // Aprovação ou recusa de automação / ação administrativa (Autorizar / Recusar)
  router.post('/assistant/automations/decide', requireAuthOrCompanion, (req: Request, res: Response) => {
    const id = String(req.body?.id || `apr_${Date.now()}`);
    const decision = req.body?.decision === 'approve' ? 'approved' : 'rejected';
    const triggerType = String(req.body?.rule?.triggerType || 'cron');
    const ruleText = String(req.body?.rule?.actionPt || '');
    const ownerId = String(getOwnerUserId(req) || 'admin');
    db.prepare(
      `INSERT INTO assistant_automations (id, status, trigger_type, rule_text, user_id, decided_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status,
         trigger_type = excluded.trigger_type,
         rule_text = excluded.rule_text,
         user_id = excluded.user_id,
         decided_at = excluded.decided_at`
    ).run(id, decision, triggerType, ruleText, ownerId, new Date().toISOString());
    res.json({
      id,
      status: decision,
      messagePt:
        decision === 'approved'
          ? 'Ação autorizada e registrada na trilha de execução.'
          : 'Ação recusada com segurança. Nenhuma alteração foi feita.',
    });
  });
}
