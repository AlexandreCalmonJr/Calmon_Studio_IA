import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import type { IntentContext, IntentHandler, IntentResult } from './types.ts';
import { card, ok } from './types.ts';
import {
  deleteRow,
  insertRow,
  listRows,
  newId,
  nowIso,
  setIntentState,
  takeLastUndo,
} from './dbHelpers.ts';
import { normalizeIntentText } from './parsing.ts';
import { listCommands } from '../../control-plane/commandRegistry.ts';
import { ALL_INTENTS, INTENT_CATEGORIES } from '../../../frontend-antigo/services/assistant/intents/intentCatalog.ts';

const execAsync = promisify(exec);

function describePending(ctx: IntentContext): string | null {
  const pending = listRows(ctx.db, 'pending_actions', ctx.userId, {
    where: "status = 'pending'",
    orderBy: 'created_at DESC',
    limit: 1,
  })[0];
  if (!pending) return null;
  const payload = JSON.parse(String(pending.payload || '{}')) as Record<string, unknown>;
  return String(payload.preview || payload.command || payload.script || 'ação pendente');
}

export const confirmAction: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const normalized = normalizeIntentText(ctx.prompt);
  const denied = /\b(nao|recuso|recusar|neg[oa]|cancela)\b/.test(normalized);
  const pending = listRows(ctx.db, 'pending_actions', ctx.userId, {
    where: "status = 'pending'",
    orderBy: 'created_at DESC',
    limit: 1,
  })[0];
  if (!pending) return ok('Não há nenhuma ação aguardando confirmação.');

  if (denied) {
    ctx.db
      .prepare("UPDATE assistant_intent_pending_actions SET status = 'cancelled' WHERE id = ? AND user_id = ?")
      .run(String(pending.id), ctx.userId);
    return ok('Ação recusada e descartada.');
  }

  const payload = JSON.parse(String(pending.payload || '{}')) as Record<string, unknown>;
  // Reivindicação atômica: só executa quem ainda vê a ação como pendente.
  // Dois "confirmo" simultâneos nunca executam o mesmo comando duas vezes.
  const claim = ctx.db
    .prepare(
      "UPDATE assistant_intent_pending_actions SET status = 'executing' WHERE id = ? AND user_id = ? AND status = 'pending'"
    )
    .run(String(pending.id), ctx.userId);
  if (Number((claim as { changes?: number }).changes || 0) !== 1) {
    return ok('Essa ação já foi tratada.');
  }

  try {
    if (pending.action_type === 'command' && typeof payload.command === 'string') {
      const { stdout, stderr } = await execAsync(payload.command, {
        timeout: 15_000,
        windowsHide: true,
        maxBuffer: 200_000,
        cwd: process.cwd(),
      });
      ctx.db
        .prepare(
          "UPDATE assistant_intent_pending_actions SET status = 'executed' WHERE id = ? AND user_id = ?"
        )
        .run(String(pending.id), ctx.userId);
      const output = `${stdout || ''}${stderr ? `\n${stderr}` : ''}`.trim().slice(0, 1200);
      return ok(`Comando executado. Saída: ${output || '(sem saída)'}`, {
        card: card('sistema', 'Comando executado', 'Sistema', output || 'Sem saída', 'Terminal local'),
      });
    }
    if (pending.action_type === 'memory_delete' && typeof payload.query === 'string') {
      const query = String(payload.query).slice(0, 200);
      const removed = ctx.db
        .prepare(
          'DELETE FROM assistant_intent_memory WHERE user_id = ? AND (key LIKE ? OR value LIKE ?)'
        )
        .run(ctx.userId, `%${query}%`, `%${query}%`);
      ctx.db
        .prepare(
          "UPDATE assistant_intent_pending_actions SET status = 'executed' WHERE id = ? AND user_id = ?"
        )
        .run(String(pending.id), ctx.userId);
      const count = Number((removed as { changes?: number }).changes || 0);
      return ok(
        count > 0 ? `Removi ${count} registro(s) da memória.` : 'Não encontrei nada na memória com esse termo.'
      );
    }
    if (pending.action_type === 'script' && typeof payload.script === 'string') {
      const { stdout, stderr } = await execAsync(`"${process.execPath}" "${payload.script}"`, {
        timeout: 30_000,
        windowsHide: true,
        maxBuffer: 200_000,
        cwd: process.cwd(),
      });
      ctx.db
        .prepare(
          "UPDATE assistant_intent_pending_actions SET status = 'executed' WHERE id = ? AND user_id = ?"
        )
        .run(String(pending.id), ctx.userId);
      const output = `${stdout || ''}${stderr ? `\n${stderr}` : ''}`.trim().slice(0, 1200);
      return ok(`Script executado. Saída: ${output || '(sem saída)'}`, {
        card: card('sistema', 'Script executado', 'Sistema', output || 'Sem saída', 'Runtime local'),
      });
    }
    return ok('Ação pendente não reconhecida.');
  } catch (error) {
    ctx.db
      .prepare(
        "UPDATE assistant_intent_pending_actions SET status = 'failed' WHERE id = ? AND user_id = ?"
      )
      .run(String(pending.id), ctx.userId);
    const message = error instanceof Error ? error.message : 'falha desconhecida';
    return ok(`A ação falhou: ${message.slice(0, 300)}`);
  }
};

export const cancelIntent: IntentHandler = (ctx: IntentContext): IntentResult => {
  const pending = describePending(ctx);
  ctx.db
    .prepare("UPDATE assistant_intent_pending_actions SET status = 'cancelled' WHERE user_id = ? AND status = 'pending'")
    .run(ctx.userId);
  setIntentState(ctx.db, `cancel:${ctx.userId}`, nowIso());
  return ok(pending ? `Cancelei a ação pendente: ${pending}.` : 'Nenhuma operação pendente para cancelar.');
};

export const stopIntent: IntentHandler = (): IntentResult => {
  return ok('Interrompido.');
};

export const undoIntent: IntentHandler = (ctx: IntentContext): IntentResult => {
  const entry = takeLastUndo(ctx.db, ctx.userId);
  if (!entry) return ok('Não há nenhuma ação recente para desfazer.');
  if (entry.operation === 'insert' && entry.entityId) {
    deleteRow(ctx.db, entry.entity, ctx.userId, entry.entityId);
    return ok(`Desfiz a última criação em ${entry.entity}.`);
  }
  if (entry.operation === 'delete' && entry.payload) {
    insertRow(ctx.db, entry.entity, entry.payload);
    return ok(`Restaurei o registro removido em ${entry.entity}.`);
  }
  if (entry.operation === 'update' && entry.entityId && entry.payload) {
    const { id, user_id, ...rest } = entry.payload as Record<string, unknown>;
    void id;
    void user_id;
    ctx.db
      .prepare(
        `UPDATE ${entry.entity} SET ${Object.keys(rest)
          .map((key) => `${key} = ?`)
          .join(', ')} WHERE id = ? AND user_id = ?`
      )
      .run(...(Object.values(rest) as never[]), entry.entityId, ctx.userId);
    return ok(`Desfiz a última alteração em ${entry.entity}.`);
  }
  return ok('Não consegui desfazer essa ação automaticamente.');
};

export const togglePrivacyMode: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  const wantsOff = /\b(desativar?|desligar?|sair|desligue|off)\b/.test(normalized);
  const prefs = ctx.offlineBrain.getGovernancePrefs(ctx.userId);

  // F4/ADR-04: sair do air-gapped por voz é sensível — só pela UI de governança.
  if (wantsOff && prefs.privacyMode === 'air_gapped') {
    return ok(
      'Para mudar o modo de privacidade, use o painel de governança. Por segurança, não faço isso por voz.',
      {
        card: card(
          'sistema',
          'Privacidade',
          'Segurança',
          'Alteração de modo de privacidade só pelo painel de governança.',
          'Governança local'
        ),
      }
    );
  }

  if (/\b(historico|microfone|camera|mic)\b/.test(normalized)) {
    const feature = /\bhistorico\b/.test(normalized)
      ? 'histórico'
      : /\b(camera)\b/.test(normalized)
        ? 'câmera'
        : 'microfone';
    return ok(
      `O ${feature} é controlado na própria interface do Calmon. Use o botão de microfone/câmera no HUD ou em Configurações → Assistente. ` +
        'A preferência fica salva na sua conta.'
    );
  }

  const nextMode = wantsOff ? 'hybrid_redacted' : 'air_gapped';
  ctx.offlineBrain.setGovernancePrefs(ctx.userId, prefs.autonomyLevel, nextMode);
  const reply =
    nextMode === 'air_gapped'
      ? 'Modo 100% local ativado: nenhuma consulta externa será feita até você desativar.'
      : 'Modo de privacidade híbrido reativado: consultas externas voltam a ser permitidas com dados sensíveis redigidos.';
  return ok(reply, {
    card: card('sistema', 'Privacidade', 'Segurança', reply, 'Governança local'),
  });
};

export const greeting: IntentHandler = (): IntentResult => {
  const hour = new Date().getHours();
  const period = hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite';
  return ok(`${period}! Em que posso ajudar?`);
};

export const farewell: IntentHandler = (): IntentResult => ok('Até mais! Estarei aqui quando precisar.');

export const smallTalk: IntentHandler = (ctx: IntentContext): IntentResult => {
  const normalized = normalizeIntentText(ctx.prompt);
  if (/\b(piada)\b/.test(normalized)) {
    return ok(
      'Por que o programador foi ao médico? Porque estava com um bug no sistema imunológico. 😄'
    );
  }
  if (/^(obrigad|valeu|agradeco)/.test(normalized)) {
    return ok('De nada! Se precisar de mais alguma coisa, é só chamar.');
  }
  return ok('Estou bem e pronto para ajudar. Posso organizar sua agenda, finanças, estudos, saúde e muito mais.');
};

export const helpIntent: IntentHandler = (): IntentResult => {
  const examples = [
    '“me lembra de pagar a fatura amanhã às 10h”',
    '“gastei 45 reais no mercado”',
    '“quanto gastei este mês?”',
    '“cria uma tarefa para revisar o relatório”',
    '“anota que a reunião foi adiada”',
    '“toca lofi”',
    '“qual a previsão do tempo?”',
    '“resume os e-mails de hoje”',
  ];
  return ok(`Posso executar ${ALL_INTENTS.length} intenções pessoais e ${listCommands().length} comandos de Studio. Exemplos: ${examples.join(' · ')}.`);
};

export const listCapabilities: IntentHandler = (): IntentResult => {
  const categories = INTENT_CATEGORIES.map((category) => `${category.category} (${category.intents.length})`);
  return ok(
    `Tenho ${ALL_INTENTS.length} intenções executáveis em ${INTENT_CATEGORIES.length} categorias: ${categories.join(', ')}. ` +
      `Além disso, executo ${listCommands().length} comandos de Studio (abrir telas, agentes, mídia e automações).`,
    {
      card: card(
        'observacoes',
        'Capacidades do assistente',
        'Assistente',
        categories.join(' · '),
        'Catálogo executável'
      ),
    }
  );
};

export const fallbackIntent: IntentHandler = (): IntentResult =>
  ok('Não entendi bem o pedido. Pode reformular ou dizer “ajuda” para ver o que eu executo?');

export const unknownIntent: IntentHandler = fallbackIntent;

export const META_HANDLERS: Record<string, IntentHandler> = {
  toggle_privacy_mode: togglePrivacyMode,
  confirm_action: confirmAction,
  cancel: cancelIntent,
  stop: stopIntent,
  undo: undoIntent,
  greeting,
  farewell,
  small_talk: smallTalk,
  help: helpIntent,
  list_capabilities: listCapabilities,
  fallback: fallbackIntent,
  unknown: unknownIntent,
};
