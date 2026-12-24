/**
 * Pipeline unificado do comando do assistente.
 *
 * Extraído de `assistantRouter.ts` para isolar o roteamento Maestro/offline da
 * declaração das rotas. O router injeta `db`, `offlineBrain` e `store`; o
 * streaming SSE reutiliza exatamente esta função.
 */
import type { Request, Response } from 'express';
import { z } from 'zod';
import { getOwnerUserId } from '../state/serverState.ts';
import { handleAssistantMediaCommand } from './assistantMediaCommand.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { AssistantCommandSchema } from '../security/routeSchemas.ts';
import { HEALTH_INFO_DISCLAIMER_PT, adaptMaestroPlanOnFailure, buildExcelGenUiDashboard, buildProfessorLesson, evaluateQuickMathOrConversion, parseAutomationRule, reflectBeforeDelivery, routeMaestroCommand, selectCascadeTier } from '../maestro/maestroEngine.ts';
import { OfflineBrainEngine, redactSensitivePiiForCloud, routeOfflineIntentBySimilarity } from '../brain/offlineBrainEngine.ts';
import { callHomeAssistantService, controlSpotifyPlayback, fetchArxivPapers, fetchAwesomeApiRates, fetchBcbSelicSnapshot, fetchIbgeIpcaSnapshot, fetchOpenAlexWorks, fetchOpenFoodFactsProduct, fetchPubMedSummary, parseRssHeadlines, runAgentWebSearchFallback, searchYouTubeVideos } from '../integrations/domainConnectors.ts';
import { NotebookEngine } from '../notebooks/notebookEngine.ts';
import { generateAssistantReply } from '../maestro/assistantLlm.ts';
import { buildAssistantOrchestration, summarizeOrchestration, tryHandleAssistantControlCommand } from '../control-plane/assistantBridge.ts';
import { buildToolContext } from '../control-plane/controlPlaneRouter.ts';
import { buildMemoryContext, summarizeSession } from '../control-plane/memorySummarizer.ts';
import { buildPersonalContext } from './assistantIntents/personalContext.ts';
import { extractAssistantReplyText, loadAssistantHistory, normalizeAssistantSessionId, recordAssistantTurn } from '../maestro/assistantSessions.ts';
import { resolveAllowedAppLaunch, sanitizeWingetPackageId, stripPinFromOutgoingText } from '../system/itTechEngine.ts';
import { tryExecuteAssistantIntent } from './assistantIntents/index.ts';
import { resolveVoiceNavigationAction } from '../voice/navigationIntent.ts';

export type AssistantCommandInput = z.infer<typeof AssistantCommandSchema>;

/** Pedido informacional (pesquisa/pergunta) que deve tentar a busca web real. */
function isInformationalRequest(prompt: string): boolean {
  const norm = String(prompt || '').toLowerCase();
  if (
    /\b(pesquis\w*|busc\w*|procur\w*|descobr\w*|descubr\w*|me fale|fale sobre|fala sobre|quero saber|gostaria de saber|informa[cç]\w*|quem (foi|e|é)|o que (e|é|foi)|onde fica|explique|explica)\b/.test(
      norm
    )
  ) {
    return true;
  }
  return String(prompt || '').trim().endsWith('?');
}

export interface AssistantCommandContext {
  db: DatabaseSync;
  offlineBrain: OfflineBrainEngine;
  store: LocalSqliteBrainStore;
}

// Roteador unificado do Maestro (Economia, Ciência, Saúde, Notícias, Professor, Alexa, TI, Offline)
export async function handleAssistantCommand(
  req: Request,
  res: Response,
  parsed: AssistantCommandInput,
  context: AssistantCommandContext,
  options: {
    onToken?: (chunk: string) => void;
    onToolStep?: (event: { tool: string; phase: 'start' | 'done'; summary: string }) => void;
    /**
     * Para antes do LLM: executa só os passos determinísticos (comandos do
     * Studio, intenções pessoais e rotas especiais) e responde `{handled:false}`
     * quando nada casar. Usado pelo `live.text` do Axum no frontdoor.
     */
    deterministicOnly?: boolean;
  } = {}
): Promise<void> {
  const { db, offlineBrain, store } = context;
  const userId = String(getOwnerUserId(req) || 'admin');
  const rawPrompt = parsed.prompt;

  const strippedPin = stripPinFromOutgoingText(rawPrompt);
  const gov = offlineBrain.getGovernancePrefs(userId);
  const safePrompt =
    gov.privacyMode === 'hybrid_redacted'
      ? redactSensitivePiiForCloud(strippedPin)
      : strippedPin;
  const route = routeMaestroCommand(safePrompt);
  const cascadeTier = selectCascadeTier(safePrompt);

  // A3 — sessão/histórico. Com `sessionId` válido o backend:
  // 1. carrega o histórico persistido (quando o cliente não mandou um);
  // 2. grava o turno (prompt + resposta) antes de responder.
  // Qualquer falha de persistência é logada e nunca derruba a resposta.
  const assistantSessionId = normalizeAssistantSessionId(parsed.sessionId);
  if (!options.deterministicOnly && assistantSessionId) {
    if (!Array.isArray(parsed.history) || parsed.history.length === 0) {
      parsed.history = loadAssistantHistory(db, userId, assistantSessionId, 16);
    }
    const sendJson = res.json.bind(res);
    res.json = ((payload: unknown) => {
      const body =
        payload && typeof payload === 'object'
          ? (payload as Record<string, unknown>)
          : { reply: String(payload ?? '') };
      if (body.sessionId === undefined) body.sessionId = assistantSessionId;
      try {
        recordAssistantTurn(db, {
          userId,
          sessionId: assistantSessionId,
          userPrompt: safePrompt,
          assistantReply: extractAssistantReplyText(body),
        });
      } catch (err) {
        console.warn(
          JSON.stringify({
            event: 'assistant.session_persist_error',
            reason: (err instanceof Error ? err.message : 'erro desconhecido')
              .replace(/\s+/g, ' ')
              .slice(0, 180),
          })
        );
      }
      return sendJson(body as never);
    }) as Response['json'];

    // Memória longa: a partir de 8 turnos, consolida um resumo durável.
    // Local, determinístico e sem bloquear a resposta em caso de falha.
    if (Array.isArray(parsed.history) && parsed.history.length >= 8) {
      try {
        const turns = (parsed.history as Array<{ role?: unknown; content?: unknown }>)
          .filter((turn) => turn && (turn.role === 'user' || turn.role === 'assistant'))
          .map((turn) => ({
            role: turn.role === 'assistant' ? ('assistant' as const) : ('user' as const),
            content: String(turn.content || ''),
          }))
          .filter((turn) => turn.content.trim().length > 0)
          .concat([{ role: 'user' as const, content: safePrompt }]);
        summarizeSession({ userId, sessionId: assistantSessionId, turns });
      } catch {
        // Resumo é otimização de contexto; nunca interrompe o turno.
      }
    }
  }

  // 4. Plano multi-agente: o Modo Assistente usa o MESMO catálogo do Chat.
  const orchestrationPlan = buildAssistantOrchestration(safePrompt, parsed.assistantName);
  const orchestration = summarizeOrchestration(orchestrationPlan);
  if (options.deterministicOnly) {
    const deterministicJson = res.json.bind(res);
    res.json = ((payload: unknown) => {
      const body: Record<string, unknown> =
        payload && typeof payload === 'object'
          ? { ...(payload as Record<string, unknown>) }
          : { reply: String(payload ?? '') };
      if (body.handled === undefined) body.handled = true;
      return deterministicJson(body as never);
    }) as Response['json'];
  } else {
    const resJsonWithOrchestration = res.json.bind(res);
    res.json = ((payload: unknown) => {
      const body: Record<string, unknown> =
        payload && typeof payload === 'object'
          ? { ...(payload as Record<string, unknown>) }
          : { reply: String(payload ?? '') };
      if (body.orchestration === undefined) body.orchestration = orchestration;
      return resJsonWithOrchestration(body as never);
    }) as Response['json'];
  }

  // Contexto único do turno: usado tanto pelo registry determinístico quanto
  // pelo tool-calling nativo do LLM. Papel/autonomia vêm da sessão autenticada.
  const toolContext = buildToolContext(req, {
    store: store,
    source: 'chat',
    sessionId: parsed.sessionId,
  });

  // 5. Comandos de Studio: resolvidos pelo registry e executados pelo Gateway.
  // Rota `chat` libera qualquer comando. Rota `alexa_app` só deixa passar a
  // navegação do Studio (ex.: "abre o Design Studio"), para não confundir com
  // abertura de apps do desktop.
  if (route.actionKind === 'chat' || route.actionKind === 'alexa_app') {
    const control = await tryHandleAssistantControlCommand({
      req,
      store: store,
      prompt: safePrompt,
      ctx: toolContext,
      sessionId: parsed.sessionId,
      onlyStudioNavigation: route.actionKind !== 'chat',
    });
    if (control.handled) {
      res.json({
        route,
        cascadeTier,
        reply: control.reply || 'Comando processado.',
        control: {
          status: control.status,
          commandId: control.commandId,
          confidence: control.confidence,
          capabilityId: control.result?.capabilityId,
          undoId: control.result?.undoId,
          approval: control.result?.approval,
        },
        // Reaproveita o card de aprovação existente, mas com origem explícita
        // para a UI decidir pelo endpoint do Control Plane.
        ...(control.result?.approval
          ? {
              pendingApproval: {
                id: control.result.approval.id,
                titlePt: control.result.approval.title,
                dryRunPreviewPt: control.result.approval.summary,
                actionKind: control.result.approval.capabilityId,
                status: control.result.approval.status,
                source: 'control_plane',
              },
            }
          : {}),
        ...(control.disambiguation ? { disambiguation: control.disambiguation } : {}),
      });
      return;
    }
  }

  // 5a. Intenções pessoais do catálogo: executa a ação de verdade antes de
  // qualquer fallback. Rotas de ação específicas do Maestro continuam donas
  // de clima/notícias/mídia/cálculo/casa (ver MAESTRO_OWNED_INTENTS).
  const personalIntent = await tryExecuteAssistantIntent({
    db,
    req,
    userId,
    store,
    offlineBrain,
    prompt: safePrompt,
    routeActionKind: route.actionKind,
    privacyMode: gov.privacyMode,
  });
  if (personalIntent.handled && personalIntent.detected && personalIntent.result) {
    const intentResult = personalIntent.result;
    res.json({
      route,
      cascadeTier,
      intent: {
        name: personalIntent.detected.name,
        confidence: personalIntent.detected.confidence,
        matchedBy: personalIntent.detected.matchedBy,
      },
      reply: intentResult.reply,
      ...(intentResult.card ? { card: intentResult.card } : {}),
      ...(intentResult.timerSeconds ? { timerSeconds: intentResult.timerSeconds } : {}),
      ...(intentResult.electronAction ? { electronAction: intentResult.electronAction } : {}),
      ...(intentResult.data !== undefined ? { intentData: intentResult.data } : {}),
    });
    return;
  }

  if (gov.privacyMode === 'air_gapped') {
    const cached = offlineBrain.querySemanticCache(userId, safePrompt);
    const localIntent = routeOfflineIntentBySimilarity(safePrompt);
    if (cached) {
      res.json({
        route,
        cascadeTier: 'local_fast',
        offlineCacheHit: true,
        reply: `${cached.answer} (Modo 100% Local Air-Gapped)`,
      });
      return;
    }
    if (route.actionKind !== 'alexa_calculo' && route.actionKind !== 'alexa_lista' && route.actionKind !== 'alexa_timer') {
      offlineBrain.appendPrivacyAudit(userId, 'air_gapped_block', `Bloqueado acesso externo: ${route.actionKind}`);
      res.json({
        route,
        cascadeTier: 'local_fast',
        reply: localIntent
          ? `Modo 100% Local ativo (intenção: ${localIntent.intent}). Consultas externas bloqueadas por privacidade.`
          : 'Modo 100% Local (Air-Gapped) ativo. Nenhuma informação foi enviada para a nuvem.',
      });
      return;
    }
  }
  const entityContext = db
    .prepare(
      'SELECT subject, relation, object FROM assistant_entity_graph WHERE user_id = ? ORDER BY updated_at DESC LIMIT 5'
    )
    .all(userId) as Array<{ subject: string; relation: string; object: string }>;

  if (route.disambiguation) {
    res.json({
      route,
      cascadeTier,
      entityContext,
      reply: route.disambiguation.questionPt,
      disambiguation: route.disambiguation,
    });
    return;
  }

  if (route.actionKind === 'professor') {
    const professorLesson = buildProfessorLesson(safePrompt);
    try {
      const nb = new NotebookEngine(db);
      const folders = nb.listFolders(userId);
      for (const f of folders.slice(0, 3)) {
        const hits = nb.searchSourcesHybrid(userId, f.id, professorLesson.topic, 1);
        if (hits.length > 0) {
          professorLesson.scaffoldingSteps.push(
            `Material da sua pasta "${f.name}": ${hits[0].excerpt.slice(0, 140)}...`
          );
          break;
        }
      }
    } catch {
      // segue sem material local
    }
    let youtubeEmbedUrl: string | undefined;
    if (process.env.YOUTUBE_API_KEY) {
      try {
        const yt = await searchYouTubeVideos(professorLesson.topic, process.env.YOUTUBE_API_KEY, 1);
        const ytUrl = yt.items[0]?.url || '';
        const vMatch = /[?&]v=([a-zA-Z0-9_-]{6,15})/.exec(ytUrl);
        if (vMatch?.[1]) {
          youtubeEmbedUrl = `https://www.youtube-nocookie.com/embed/${vMatch[1]}`;
        }
      } catch {
        // fallback para link de busca
      }
    }
    res.json({
      route,
      cascadeTier,
      entityContext,
      reply: `Modo Professor (${professorLesson.subjectPt}): ${professorLesson.scaffoldingSteps[0]}`,
      professorLesson: { ...professorLesson, ...(youtubeEmbedUrl ? { youtubeEmbedUrl } : {}) },
      card: {
        id: `prof_${Date.now()}`,
        kind: 'observacoes',
        title: `Aula: ${professorLesson.topic}`,
        badge: 'Modo Professor',
        summary: professorLesson.scaffoldingSteps.join(' '),
        sourceLabel: 'Professor Interativo Calmon',
        timestampLabel: 'Agora',
      },
    });
    return;
  }

  if (route.actionKind === 'alexa_timer') {
    const mins = route.timerMinutes || 25;
    res.json({
      route,
      cascadeTier,
      reply: `Timer de ${mins} minuto(s) iniciado agora.`,
      timerSeconds: mins * 60,
      card: {
        id: `timer_${Date.now()}`,
        kind: 'pomodoro',
        title: `Timer (${mins} min)`,
        badge: 'Timer Ativo',
        summary: `Contagem regressiva de ${mins} minuto(s) em andamento.`,
        timerSeconds: mins * 60,
        sourceLabel: 'Relógio Calmon',
        timestampLabel: 'Agora',
      },
    });
    return;
  }

  if (route.actionKind === 'rotina_encadeada') {
    const isAula = route.routineId === 'modo_aula';
    res.json({
      route,
      cascadeTier,
      reply: isAula
        ? 'Modo Aula ativado: abrindo suas pastas de estudo e preparando o Professor Interativo.'
        : 'Modo Dev ativado: convocando Arquitetura & Coding e abrindo o ambiente de desenvolvimento.',
      routineTargetTab: isAula ? 'knowledge' : 'coding',
    });
    return;
  }

  if (route.actionKind === 'excel_dashboard') {
    const sampleRows = Array.isArray(req.body?.rows)
      ? (req.body.rows as Array<Record<string, string | number>>)
      : [
          { label: 'Jan', valor: 12400 },
          { label: 'Fev', valor: 15800 },
          { label: 'Mar', valor: 14200 },
          { label: 'Abr', valor: 18900 },
        ];
    const genUiDashboard = buildExcelGenUiDashboard('Dashboard Analítico', sampleRows, 'label', 'valor');
    res.json({
      route,
      reply: `Dashboard gerado pelo Especialista em Dados (${genUiDashboard.rowCount} registros, total ${genUiDashboard.kpis[0]?.value}).`,
      genUiDashboard,
    });
    return;
  }

  if (route.actionKind === 'alexa_app') {
    const appCheck = resolveAllowedAppLaunch(safePrompt);
    if (appCheck.allowed && appCheck.target) {
      res.json({
        route,
        reply: `Abrindo ${appCheck.target}...`,
        electronAction: { type: 'openApp', target: appCheck.target },
      });
      return;
    }
  }

  if (route.actionKind === 'alexa_volume') {
    const lowerVol = safePrompt.toLowerCase();
    const direction =
      lowerVol.includes('silenc') || lowerVol.includes('mudo')
        ? 'mute'
        : lowerVol.includes('aument') || lowerVol.includes('subir')
          ? 'up'
          : 'down';
    res.json({
      route,
      reply:
        direction === 'mute'
          ? 'Silenciando o áudio do computador.'
          : direction === 'up'
            ? 'Aumentando o volume do computador.'
            : 'Diminuindo o volume do computador.',
      electronAction: { type: 'volume', direction },
    });
    return;
  }

  if (route.requiresApproval) {
    const isLock = /\bbloquear\b/i.test(safePrompt);
    const isWinget = /\b(instalar|winget)\b/i.test(safePrompt);
    const pkgMatch = /(?:instalar|winget)\s+(?:o\s+programa\s+)?([A-Za-z0-9._-]{2,60})/i.exec(safePrompt);
    const safePkg = pkgMatch ? sanitizeWingetPackageId(pkgMatch[1]) : null;
    const isUacRepair = /\b(driver|windows update)\b/i.test(safePrompt);
    const parsedRule = route.actionKind === 'automacao_rascunho' ? parseAutomationRule(safePrompt) : null;
    const electronAction = isLock
      ? { type: 'lockWorkstation' as const }
      : isWinget && safePkg
        ? { type: 'wingetInstall' as const, target: safePkg }
        : isUacRepair
          ? { type: 'uacRepair' as const, target: 'windows_update' }
          : undefined;
    res.json({
      route,
      cascadeTier,
      reply: isLock
        ? 'Bloqueio do computador pronto. Confirme para executar agora.'
        : parsedRule?.dryRunPreviewPt || route.dryRunPreviewPt || 'Ação aguardando sua autorização.',
      pendingApproval: {
        id: `apr_${Date.now()}`,
        titlePt: route.specialistLabelPt,
        dryRunPreviewPt: parsedRule?.dryRunPreviewPt || route.dryRunPreviewPt || safePrompt,
        actionKind: route.actionKind,
        status: 'pending',
        ...(parsedRule ? { rule: parsedRule } : {}),
      },
      ...(electronAction ? { electronAction } : {}),
    });
    return;
  }

  if (route.actionKind === 'gerar_midia') {
    const nb = new NotebookEngine(db);
    const folders = nb.listFolders(userId);
    const targetFolder = folders[0] || nb.createFolder(userId, { name: 'Mídia Gerada', color_hex: '#8b5cf6' });
    let imageUrl = '';
    let sourceProvider = 'Estúdio Visual Calmon';
    if (process.env.OPENAI_API_KEY) {
      try {
        const imgResp = await fetch('https://api.openai.com/v1/images/generations', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ model: 'gpt-image-1', prompt: safePrompt, size: '1024x1024' }),
          signal: AbortSignal.timeout(15_000),
        });
        if (imgResp.ok) {
          const imgData = (await imgResp.json()) as { data?: Array<{ url?: string; b64_json?: string }> };
          const first = imgData.data?.[0];
          if (first?.url) imageUrl = first.url;
          else if (first?.b64_json) imageUrl = `data:image/png;base64,${first.b64_json}`;
          sourceProvider = 'OpenAI Image Gen';
        }
      } catch {
        // fallback SVG abaixo
      }
    }
    if (!imageUrl) {
      const safeLabel = safePrompt.replace(/[<>&"]/g, '').slice(0, 42);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="220" viewBox="0 0 480 220"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e1b4b"/></linearGradient></defs><rect width="480" height="220" rx="16" fill="url(#g)"/><circle cx="240" cy="95" r="44" fill="none" stroke="#38bdf8" stroke-width="3"/><text x="240" y="175" text-anchor="middle" fill="#e2e8f0" font-size="14" font-family="sans-serif">${safeLabel}</text></svg>`;
      imageUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
    }
    nb.addSource(userId, targetFolder.id, {
      title: `Mídia: ${safePrompt.slice(0, 40)}`,
      source_type: 'texto',
      content: `Mídia gerada para "${safePrompt}" via ${sourceProvider}.`,
    });
    res.json({
      route,
      cascadeTier,
      reply: `Mídia gerada e salva na pasta "${targetFolder.name}".`,
      card: {
        id: `media_${Date.now()}`,
        kind: 'midia',
        title: 'Mídia Gerada',
        badge: 'Mídia',
        summary: `Salva automaticamente na pasta "${targetFolder.name}".`,
        imageUrl,
        sourceLabel: sourceProvider,
        timestampLabel: 'Agora',
      },
    });
    return;
  }

  if (route.actionKind === 'criar_workspace') {
    const nameMatch = /(?:chamado|nome|projeto|workspace|pasta)\s+["']?([A-Za-zÀ-ÿ0-9 _-]{2,50})["']?/i.exec(
      safePrompt
    );
    const projectName = (nameMatch?.[1] || 'Novo Projeto').trim();
    const nb = new NotebookEngine(db);
    const folder = nb.createFolder(userId, { name: projectName, color_hex: '#38bdf8' });
    res.json({
      route,
      reply: `Projeto/pasta "${folder.name}" criado no Studio pela equipe de Arquitetura & Coding.`,
      card: {
        id: `ws_${Date.now()}`,
        kind: 'observacoes',
        title: `Workspace: ${folder.name}`,
        badge: 'Arquitetura',
        summary: `Pasta inteligente criada e pronta para fontes, código e entregas.`,
        sourceLabel: 'Maestro Calmon',
        timestampLabel: 'Agora',
      },
    });
    return;
  }

  if (route.actionKind === 'alexa_calculo') {
    const calcReply = evaluateQuickMathOrConversion(safePrompt);
    if (calcReply) {
      res.json({ route, cascadeTier, reply: calcReply });
      return;
    }
  }

  if (route.actionKind === 'alexa_lista') {
    const id = `lst_${Date.now()}`;
    db.prepare('INSERT INTO assistant_lists (id, user_id, text, created_at) VALUES (?, ?, ?, ?)').run(
      id,
      userId,
      safePrompt,
      new Date().toISOString()
    );
    res.json({
      route,
      reply: `Anotado na sua lista: "${safePrompt}".`,
    });
    return;
  }

  // 1. Economia real (AwesomeAPI Dólar/Euro, BCB Selic e IBGE IPCA)
  if (route.actionKind === 'economia') {
    try {
      const useCambio = /\b(dolar|euro|cambio|cotacao)\b/i.test(safePrompt);
      const useIbge = /\b(ipca|inflacao|ibge)\b/i.test(safePrompt);
      const card = useCambio
        ? await fetchAwesomeApiRates()
        : useIbge
          ? await fetchIbgeIpcaSnapshot()
          : await fetchBcbSelicSnapshot();
      const reflected = reflectBeforeDelivery('economia', card.summary);
      offlineBrain.storeSemanticCache(userId, safePrompt, reflected.refinedText, card.source);
      res.json({
        route,
        reply: reflected.refinedText,
        card: {
          id: `eco_${Date.now()}`,
          kind: 'observacoes',
          title: 'Panorama Econômico',
          badge: 'Economia',
          summary: reflected.refinedText,
          deltaText: card.items[0]?.delta,
          sourceLabel: card.source,
          timestampLabel: card.timestamp,
        },
      });
      return;
    } catch (err) {
      const adapted = adaptMaestroPlanOnFailure(
        'Economia',
        err instanceof Error ? err.message : 'network'
      );
      const cached = offlineBrain.querySemanticCache(userId, safePrompt);
      if (cached) {
        res.json({
          route,
          reply: `${cached.answer} (${adapted.notePt})`,
          offlineCacheHit: true,
        });
        return;
      }
    }
  }

  // 2. Ciência real (arXiv, PubMed e OpenAlex)
  if (route.actionKind === 'ciencia') {
    try {
      const card = /\barxiv\b/i.test(safePrompt)
        ? await fetchArxivPapers(safePrompt, 3)
        : /\bpubmed\b/i.test(safePrompt)
          ? await fetchPubMedSummary(safePrompt, 3)
          : await fetchOpenAlexWorks(safePrompt, 3);
      offlineBrain.storeSemanticCache(userId, safePrompt, card.summary, card.source);
      res.json({
        route,
        reply: card.summary,
        card: {
          id: `sci_${Date.now()}`,
          kind: 'noticias',
          title: 'Pesquisa Científica',
          badge: 'Ciência',
          summary: card.items.map((i) => `${i.label}: ${i.value}`).join(' • ') || card.summary,
          sourceLabel: card.source,
          timestampLabel: 'Agora',
        },
      });
      return;
    } catch {
      // fallback abaixo
    }
  }

  // 3. Saúde & Nutrição (Open Food Facts + Disclaimer)
  if (route.actionKind === 'saude') {
    const barcodeMatch = /\b\d{8,14}\b/.exec(safePrompt);
    if (barcodeMatch) {
      try {
        const card = await fetchOpenFoodFactsProduct(barcodeMatch[0]);
        res.json({
          route,
          reply: `${card.summary} ${HEALTH_INFO_DISCLAIMER_PT}`,
          card: {
            id: `health_${Date.now()}`,
            kind: 'observacoes',
            title: 'Nutrição & Bem-Estar',
            badge: 'Saúde',
            summary: `${card.summary}\n${HEALTH_INFO_DISCLAIMER_PT}`,
            sourceLabel: card.source,
            timestampLabel: 'Agora',
          },
        });
        return;
      } catch {
        // fallback
      }
    }
  }

  // 4. Notícias reais (RSS G1 Tecnologia/Economia fallback)
  if (route.actionKind === 'noticias_voz') {
    try {
      const rssResp = await fetch('https://g1.globo.com/rss/g1/tecnologia/', {
        signal: AbortSignal.timeout(5000),
      });
      if (rssResp.ok) {
        const xml = await rssResp.text();
        const headlines = parseRssHeadlines(xml, 4);
        if (headlines.length > 0) {
          const spoken =
            'Aqui estão as principais notícias de hoje: ' +
            headlines.map((h, i) => `${i + 1}: ${h.title}`).join('. ');
          res.json({
            route,
            reply: spoken,
            card: {
              id: `news_${Date.now()}`,
              kind: 'noticias',
              title: 'Notícias em Voz Alta',
              badge: 'Notícias',
              summary: headlines.map((h) => `• ${h.title}`).join('\n'),
              sourceLabel: 'RSS G1 Tecnologia',
              timestampLabel: 'Agora',
            },
          });
          return;
        }
      }
    } catch {
      // fallback para cache offline abaixo
    }
  }

  // 4.2 Clima ao vivo (Open-Meteo)
  // Mesma fonte e localização do widget do HUD (Serpins, Portugal), para o card
  // do assistente nunca contradizer o que aparece no Modo Live.
  if (route.actionKind === 'clima') {
    try {
      const wResp = await fetch(
        'https://api.open-meteo.com/v1/forecast?latitude=40.15&longitude=-8.2' +
          '&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code' +
          '&timezone=Europe%2FLisbon',
        { signal: AbortSignal.timeout(4500) }
      );
      if (wResp.ok) {
        const wData = (await wResp.json()) as {
          current?: {
            temperature_2m?: number;
            relative_humidity_2m?: number;
            wind_speed_10m?: number;
            weather_code?: number;
          };
        };
        const now = wData.current || {};
        const labels: Record<number, string> = {
          0: 'Céu limpo',
          1: 'Quase limpo',
          2: 'Parcialmente nublado',
          3: 'Nublado',
          45: 'Nevoeiro',
          48: 'Nevoeiro com geada',
          51: 'Chuvisco',
          53: 'Chuvisco',
          55: 'Chuvisco forte',
          61: 'Chuva leve',
          63: 'Chuva',
          65: 'Chuva forte',
          71: 'Neve',
          73: 'Neve',
          75: 'Neve forte',
          80: 'Aguaceiros',
          81: 'Aguaceiros',
          82: 'Aguaceiros fortes',
          95: 'Trovoada',
          96: 'Trovoada com granizo',
          99: 'Trovoada forte',
        };
        const condition = labels[Number(now.weather_code)] || '';
        const temp = now.temperature_2m;
        const summary =
          temp !== undefined
            ? `Temperatura atual: ${Math.round(temp)}°C${condition ? ` (${condition})` : ''}, umidade ${Math.round(now.relative_humidity_2m ?? 0)}% e vento ${Math.round(now.wind_speed_10m ?? 0)} km/h em Serpins, Portugal.`
            : 'Previsão do tempo sincronizada.';
        res.json({
          route,
          cascadeTier,
          reply: summary,
          card: {
            id: `clima_${Date.now()}`,
            kind: 'clima',
            title: 'Clima Agora',
            badge: 'Clima',
            summary,
            sourceLabel: 'Open-Meteo · Serpins',
            timestampLabel: 'Agora',
            // Dados estruturados: o HUD do Modo Live desenha o widget de clima
            // em vez de um card de texto.
            data:
              temp !== undefined
                ? {
                    location: 'Serpins, Portugal',
                    temperature: Math.round(temp),
                    condition,
                    humidity: Math.round(now.relative_humidity_2m ?? 0),
                    wind: Math.round(now.wind_speed_10m ?? 0),
                  }
                : undefined,
          },
        });
        return;
      }
    } catch {
      // fallback abaixo
    }
  }

  // 4.3 Casa Inteligente (Home Assistant)
  if (route.actionKind === 'iot_casa') {
    const haUrl = process.env.HOME_ASSISTANT_URL || '';
    const haToken = process.env.HOME_ASSISTANT_TOKEN || '';
    if (haUrl && haToken) {
      const isOff = /\b(apaga|desliga)\b/i.test(safePrompt);
      try {
        await callHomeAssistantService(haUrl, haToken, 'light', isOff ? 'turn_off' : 'turn_on', 'light.sala');
        res.json({
          route,
          cascadeTier,
          reply: isOff ? 'Luzes desligadas via Home Assistant.' : 'Luzes ligadas via Home Assistant.',
        });
        return;
      } catch {
        // fallback abaixo
      }
    }
    res.json({
      route,
      cascadeTier,
      reply: 'Conector Home Assistant pronto. Configure HOME_ASSISTANT_URL e HOME_ASSISTANT_TOKEN ou use /assistant/connectors/home-assistant.',
    });
    return;
  }

  if (route.actionKind === 'alexa_midia') {
    await handleAssistantMediaCommand({ req, res, route, cascadeTier, safePrompt });
    return;
  }

  // 5. Fallback para Cache Semântico Offline (sem LLM)
  const cached = offlineBrain.querySemanticCache(userId, safePrompt);
  if (cached) {
    res.json({
      route,
      reply: `${cached.answer}`,
      offlineCacheHit: true,
      sourceLabel: cached.sourceLabel,
    });
    return;
  }

  // Modo determinístico (ponte do live.text no frontdoor): navegação falada
  // responde na hora; pedidos informacionais tentam a busca web real. Sem nada
  // disso, o chamador decide (runtime de IA do Rust). Nunca chama o LLM aqui.
  if (options.deterministicOnly) {
    const navAction = resolveVoiceNavigationAction(safePrompt);
    if (navAction) {
      res.json({
        route,
        reply: `Abrindo ${navAction.label}.`,
        action: { type: 'navigate', tab: navAction.tab },
      });
      return;
    }
    if (isInformationalRequest(safePrompt)) {
      const webCard = await runAgentWebSearchFallback(safePrompt).catch(() => null);
      if (webCard) {
        res.json({
          route,
          reply: webCard.summary,
          card: {
            id: `web_${Date.now()}`,
            kind: 'noticias',
            title: 'Resposta',
            badge: 'Busca web',
            summary: webCard.summary,
            sourceLabel: webCard.source,
            timestampLabel: 'Agora',
            linkUrl: webCard.items?.[0]?.url,
          },
        });
        return;
      }
    }
    res.json({ handled: false });
    return;
  }

  // Contexto pessoal (lembretes, tarefas, notificações não lidas, fatos guardados).
  // Injeta no system prompt para o LLM responder "o que eu tenho hoje?" corretamente.
  const personalCtx = buildPersonalContext(db, userId, {
    maxMemory: 30,
    maxNotifications: 5,
    maxReminders: 5,
    maxTasks: 5,
  });

  // 5b. Resposta conversacional real via LLM configurado (A1).
  // Respeita o modo Air-Gapped (nunca sai da máquina) e cai de volta para as
  // regras determinísticas se não houver provedor ou se ele falhar.
  const llmReply = await generateAssistantReply({
    req,
    store: store,
    userId,
    prompt: safePrompt,
    history: parsed.history,
    assistantName: parsed.assistantName,
    specialistLabelPt: route.specialistLabelPt,
    privacyMode: gov.privacyMode,
    orchestration: orchestrationPlan,
    toolContext,
    memorySummary: assistantSessionId ? buildMemoryContext(userId, assistantSessionId) : undefined,
    systemPromptExtra: personalCtx,
    onToolStep: options.onToolStep,
    onToken: options.onToken,
  });
  if (llmReply) {
    try {
      offlineBrain.storeSemanticCache(
        userId,
        safePrompt,
        llmReply.text,
        `LLM: ${llmReply.provider}`
      );
    } catch {
      // Cache é otimização; nunca bloqueia a resposta.
    }
    res.json({
      route,
      cascadeTier,
      entityContext,
      reply: llmReply.text,
      llm: {
        provider: llmReply.provider,
        model: llmReply.modelUsed,
        latencyMs: llmReply.latencyMs,
        ...(llmReply.toolCalls?.length ? { toolCalls: llmReply.toolCalls } : {}),
        // F6-A: o HUD avisa quando o provedor ativo não executa ferramentas.
        ...(llmReply.toolsEnabled === false && llmReply.toolsUnavailableReason
          ? {
              toolsUnavailable: true,
              toolsUnavailableReason: llmReply.toolsUnavailableReason,
            }
          : {}),
      },
    });
    return;
  }

  // 6. Web Search Fallback automático (Wikipedia PT-BR + DuckDuckGo) quando não há evidência local
  if (safePrompt.length >= 6) {
    const webCard = await runAgentWebSearchFallback(safePrompt);
    if (webCard) {
      const topItem = webCard.items[0];
      db.prepare(
        'INSERT OR REPLACE INTO assistant_entity_graph (id, user_id, subject, relation, object, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(
        `ent_${Date.now()}`,
        userId,
        topItem?.label || safePrompt.slice(0, 40),
        'pesquisado_em',
        webCard.source,
        new Date().toISOString()
      );
      offlineBrain.storeSemanticCache(userId, safePrompt, webCard.summary, webCard.source);
      res.json({
        route,
        reply: `${webCard.summary} (Fonte: ${webCard.source})`,
        card: {
          id: `web_${Date.now()}`,
          kind: 'noticias',
          title: topItem?.label || 'Pesquisa Web',
          badge: 'Busca Web',
          summary: webCard.summary,
          linkUrl: topItem?.url,
          sourceLabel: webCard.source,
          timestampLabel: 'Agora',
        },
      });
      return;
    }
  }

  res.json({
    route,
    reply:
      route.dryRunPreviewPt ||
      `Especialista ativo: ${route.specialistLabelPt}. Comando encaminhado ao Maestro.`,
  });
}
