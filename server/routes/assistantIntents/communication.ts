import type { IntentContext, IntentHandler, IntentResult } from './types.ts';
import { card, ok } from './types.ts';
import { insertRow, listRows, newId, nowIso } from './dbHelpers.ts';
import {
  cleanTaskText,
  extractAfter,
  extractEmail,
  extractMessageBody,
  extractPhone,
  extractQuoted,
  extractRecipient,
  humanizeDate,
  normalizeIntentText,
} from './parsing.ts';
import {
  fetchGmailRecentMessages,
  fetchTelegramUpdates,
  type DomainDataCard,
} from '../../integrations/domainConnectors.ts';
import {
  getOutboundChannelsReadiness,
  sendChannelOutboundReply,
} from '../../infra/channelsAndScheduler.ts';
import {
  getChannelCredentialOverrides,
  getTelegramBotToken,
  resolveGoogleAccessToken,
} from '../../integrations/personalChannels.ts';

function detectChannel(text: string): 'telegram' | 'whatsapp' | 'discord' | 'slack' {
  const normalized = normalizeIntentText(text);
  if (/\b(telegram)\b/.test(normalized)) return 'telegram';
  if (/\b(discord)\b/.test(normalized)) return 'discord';
  if (/\b(slack)\b/.test(normalized)) return 'slack';
  return 'whatsapp';
}

export const sendMessage: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const channel = detectChannel(ctx.prompt);
  const recipient = extractRecipient(ctx.prompt) || extractPhone(ctx.prompt);
  const body = extractMessageBody(ctx.prompt) || extractQuoted(ctx.prompt) || extractAfter(ctx.prompt, ['\\bmensagem\\b']);
  if (!recipient || !body) {
    return ok('Diga para quem e qual mensagem. Exemplo: “manda mensagem no WhatsApp para 5511999999999 dizendo que chego às 19h”.');
  }
  const credentialOverrides = getChannelCredentialOverrides(ctx.store);
  const readiness = getOutboundChannelsReadiness(process.env, credentialOverrides);
  const provider = channel;
  if (!readiness[provider].configured) {
    insertRow(ctx.db, 'messages_log', {
      id: newId('msg'),
      user_id: ctx.userId,
      channel,
      recipient,
      body,
      status: 'pending_configuration',
      detail: `Configure ${readiness[provider].env_vars.join(', ')}`,
      created_at: nowIso(),
    });
    return ok(
      `Mensagem preparada para ${recipient}, mas o canal ${channel} não está configurado. ` +
        `Defina ${readiness[provider].env_vars.join(', ')} no ambiente do servidor ou configure em Configurações > Integrações > Google, WhatsApp & Telegram para envio real.`
    );
  }
  const result = await sendChannelOutboundReply({
    provider,
    externalChatId: recipient,
    text: body,
    credentials: credentialOverrides,
  });
  insertRow(ctx.db, 'messages_log', {
    id: newId('msg'),
    user_id: ctx.userId,
    channel,
    recipient,
    body,
    status: result.status,
    detail: result.detail,
    created_at: nowIso(),
  });
  if (result.status === 'sent') {
    return ok(`Mensagem enviada para ${recipient} via ${channel}.`, {
      card: card('emails', 'Mensagem enviada', 'Comunicação', body.slice(0, 240), channel),
    });
  }
  return ok(`Não consegui enviar: ${result.detail}`);
};

function buildGmailRaw(input: {
  to: string;
  subject: string;
  body: string;
}): string {
  const lines = [
    `To: ${input.to}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'MIME-Version: 1.0',
    `Subject: ${input.subject}`,
    '',
    input.body,
  ];
  return Buffer.from(lines.join('\r\n'))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export const sendEmail: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const to = extractEmail(ctx.prompt);
  const subject =
    /\bassunto\s*[:\-]?\s*(.+?)(?:\n|$)/i.exec(ctx.prompt)?.[1]?.trim() ||
    extractAfter(ctx.prompt, ['\\bassunto\\b']) ||
    'Mensagem do Calmon';
  const body =
    extractAfter(ctx.prompt, ['\\bcorpo\\b', '\\bdizendo\\b', '\\bcom o texto\\b', '\\btexto\\b']) ||
    cleanTaskText(ctx.prompt).replace(/^envie?\s+(um\s+)?e-?mail\s+(para\s+)?/i, '');
  if (!to) return ok('Qual o e-mail do destinatário? Exemplo: “envie um e-mail para joao@empresa.com sobre a reunião”.');

  const token = (await resolveGoogleAccessToken(ctx.store)).trim();
  if (token) {
    try {
      const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: buildGmailRaw({ to, subject, body }) }),
        signal: AbortSignal.timeout(9000),
      });
      if (response.ok) {
        return ok(`E-mail enviado para ${to} com assunto "${subject}".`, {
          card: card('emails', 'E-mail enviado', 'Comunicação', `${to} — ${subject}`, 'Gmail'),
        });
      }
    } catch {
      // cai no rascunho
    }
  }

  insertRow(ctx.db, 'messages_log', {
    id: newId('mail'),
    user_id: ctx.userId,
    channel: 'email',
    recipient: to,
    body: `Assunto: ${subject}\n\n${body}`,
    status: 'draft',
    detail: 'GOOGLE_ACCESS_TOKEN ausente ou inválido; rascunho salvo.',
    created_at: nowIso(),
  });
  return ok(
    `Rascunho de e-mail salvo para ${to}, assunto "${subject}". ` +
      'Para envio real, configure GOOGLE_ACCESS_TOKEN com escopo gmail.send.'
  );
};

async function gatherMessages(ctx: IntentContext): Promise<DomainDataCard[]> {
  const cards: DomainDataCard[] = [];
  const telegramToken = getTelegramBotToken(ctx.store).trim();
  if (telegramToken) {
    const telegram = await fetchTelegramUpdates(telegramToken, 5).catch(() => null);
    if (telegram) cards.push(telegram);
  }
  const googleToken = (await resolveGoogleAccessToken(ctx.store)).trim();
  if (googleToken) {
    const gmail = await fetchGmailRecentMessages(googleToken, 5).catch(() => null);
    if (gmail) cards.push(gmail);
  }
  return cards;
}

export const readNotifications: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const cards = await gatherMessages(ctx);
  if (cards.length > 0) {
    const summary = cards.map((item) => item.summary).join(' ');
    return ok(summary, {
      card: card('emails', 'Notificações', 'Comunicação', summary, cards.map((item) => item.source).join(' + ')),
    });
  }
  const reminders = listRows(ctx.db, 'reminders', ctx.userId, {
    where: "status = 'pending'",
    orderBy: 'due_at ASC',
    limit: 5,
  });
  const tasks = listRows(ctx.db, 'tasks', ctx.userId, {
    where: "status = 'pending'",
    orderBy: 'created_at DESC',
    limit: 5,
  });
  const lines = [
    ...reminders.map((row) => `Lembrete: ${row.task}${row.due_at ? ` (${humanizeDate(String(row.due_at))})` : ''}`),
    ...tasks.map((row) => `Tarefa: ${row.title}`),
  ];
  if (lines.length === 0) {
    return ok('Não há notificações externas configuradas nem pendências locais.');
  }
  return ok(`Suas notificações locais: ${lines.join('; ')}.`, {
    card: card('agenda', 'Notificações locais', 'Comunicação', lines.join('\n'), 'Assistente pessoal'),
  });
};

export const summarizeMessages: IntentHandler = async (ctx: IntentContext): Promise<IntentResult> => {
  const cards = await gatherMessages(ctx);
  if (cards.length === 0) {
    return ok(
      'Para resumir mensagens externas, configure TELEGRAM_BOT_TOKEN ou GOOGLE_ACCESS_TOKEN. ' +
        'Enquanto isso, posso resumir as pendências locais: use “lê minhas notificações”.'
    );
  }
  const raw = cards.map((item) => item.summary).join('\n').slice(0, 6000);
  const llm = await ctx.llm(
    `Resuma em até 5 tópicos, em português do Brasil, as mensagens/e-mails recentes abaixo. ` +
      `Destaque o que exige resposta.\n\n${raw}`
  );
  const summary = llm || raw;
  return ok(summary, {
    card: card('emails', 'Resumo de mensagens', 'Comunicação', summary, 'Caixa de entrada'),
  });
};

export const makeCall: IntentHandler = (ctx: IntentContext): IntentResult => {
  const recipient = extractRecipient(ctx.prompt) || extractPhone(ctx.prompt);
  const phone = extractPhone(recipient || ctx.prompt);
  if (!phone) {
    return ok(
      'Para chamadas reais, informe o número com DDD. Exemplo: “liga para +55 11 99999-9999”. ' +
        'Também posso abrir o discador do sistema se o número for informado.'
    );
  }
  const link = `tel:${phone}`;
  insertRow(ctx.db, 'messages_log', {
    id: newId('call'),
    user_id: ctx.userId,
    channel: 'call',
    recipient: phone,
    body: 'Chamada iniciada',
    status: 'requested',
    detail: link,
    created_at: nowIso(),
  });
  return ok(`Chamada preparada para ${phone}. Abra o link para discar.`, {
    card: card('emails', 'Chamada', 'Comunicação', `Discar para ${phone}`, 'Telefone', { linkUrl: link }),
  });
};

export const COMMUNICATION_HANDLERS: Record<string, IntentHandler> = {
  send_message: sendMessage,
  send_email: sendEmail,
  read_notifications: readNotifications,
  summarize_messages: summarizeMessages,
  make_call: makeCall,
};
