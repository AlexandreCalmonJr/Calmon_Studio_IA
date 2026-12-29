/**
 * Capacidades de Live, memória, contexto, proatividade e métricas.
 *
 * Importado por `../capabilities.ts`; a ordem dos defines compõe o manifesto.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  serverState,
  nowIso,
  recordAgentVersion,
} from '../../state/serverState.ts';
import type { AgentServerRecord } from '../../state/types.ts';
import { STUDIO_MODULES, VALID_STUDIO_MODULE_IDS } from '../studioModules.ts';
import { generateAppBlueprint, packageProjectToZipBuffer } from '../../studios/appBuilderServer.ts';
import { parseWorkflowPromptToGraph } from '../../../frontend-antigo/services/agents/multiOrchestrator.ts';
import {
  controlPlaneState,
  getSessionMemory,
  getProactivityPreferences,
  pushArtifact,
  pushCreativeJob,
} from '../state.ts';
import {
  closeLiveSession,
  getLiveSession,
  interruptLiveSession,
  listLiveSessions,
  openLiveSession,
  setLiveMode,
  setLiveMuted,
} from '../liveSessionManager.ts';
import { describeContext, captureContext, redactPii } from '../contextService.ts';
import { configure as configureProactivity, snooze, status as proactivityStatus, suggest } from '../proactivityService.ts';
import {
  deleteSessionSummary,
  getSessionSummary,
  saveSessionSummary,
  summarizeSession,
} from '../memorySummarizer.ts';
import {
  detectLoops,
  readCostSummary,
  readTrace,
  summarizeMetrics,
} from '../observability.ts';
import {
  listAutonomyOverrides,
  recommendAutonomy,
  setAutonomyOverride,
} from '../autonomyGovernor.ts';
import { evaluatePolicy } from '../policyEngine.ts';
import { undoLatest } from '../undoLedger.ts';
import type { CapabilityDefinition, RiskLevel, ToolContext } from '../types.ts';
import { deepClone, defineCapability, makeId } from '../capabilityRegistry.ts';

// ---------------------------------------------------------------------------
// Live, memória, contexto, proatividade e métricas
// ---------------------------------------------------------------------------

defineCapability({
  id: 'live.open',
  namespace: 'live',
  title: 'Abrir Modo Live',
  description: 'Cria sessão de voz com token efêmero e fallback para texto.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    mode: z.enum(['live', 'discreet', 'focus']).optional(),
    transport: z.enum(['webrtc', 'websocket', 'fallback']).optional(),
    resume_session_id: z.string().max(120).optional(),
  }),
  tags: ['live', 'voice'],
  handler: (input, ctx) => {
    const opened = openLiveSession({
      userId: ctx.userId,
      mode: input.mode,
      transport: input.transport,
      resumeSessionId: input.resume_session_id,
    });
    ctx.registerUndo?.({
      label: 'Encerrar sessão Live',
      run: () => {
        closeLiveSession(opened.session.id);
      },
    });
    return opened;
  },
});

defineCapability({
  id: 'live.close',
  namespace: 'live',
  title: 'Encerrar Modo Live',
  description: 'Fecha a sessão de voz informada.',
  risk: 'write',
  undoable: false,
  scopes: ['studio:write'],
  inputSchema: z.object({ session_id: z.string().min(1).max(120) }),
  tags: ['live'],
  handler: (input) => ({ session: closeLiveSession(input.session_id) }),
});

defineCapability({
  id: 'live.interrupt',
  namespace: 'live',
  title: 'Interromper fala (barge-in)',
  description: 'Registra barge-in e devolve o ponto de truncamento.',
  risk: 'write',
  undoable: false,
  scopes: ['studio:write'],
  inputSchema: z.object({ session_id: z.string().min(1).max(120) }),
  tags: ['live'],
  latencyBudgetMs: 150,
  handler: (input) => {
    const session = interruptLiveSession(input.session_id);
    return {
      session,
      action: 'stop_playback_and_truncate',
      budget_ms: 150,
    };
  },
});

defineCapability({
  id: 'live.mute',
  namespace: 'live',
  title: 'Mutar/desmutar Live',
  description: 'Muda o estado de microfone da sessão.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ session_id: z.string().min(1).max(120), muted: z.boolean() }),
  tags: ['live'],
  handler: (input, ctx) => {
    const previous = getLiveSession(input.session_id)?.status;
    const session = setLiveMuted(input.session_id, input.muted);
    ctx.registerUndo?.({
      label: 'Restaurar mute da sessão',
      run: () => {
        if (previous) setLiveMuted(input.session_id, previous === 'muted');
      },
    });
    return { session };
  },
});

defineCapability({
  id: 'live.set_mode',
  namespace: 'live',
  title: 'Definir modo da sessão',
  description: 'Alterna entre live, discreto e foco.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ session_id: z.string().min(1).max(120), mode: z.enum(['live', 'discreet', 'focus']) }),
  tags: ['live'],
  handler: (input, ctx) => {
    const previous = getLiveSession(input.session_id)?.mode;
    const session = setLiveMode(input.session_id, input.mode);
    ctx.registerUndo?.({
      label: 'Restaurar modo da sessão',
      run: () => {
        if (previous) setLiveMode(input.session_id, previous);
      },
    });
    return { session };
  },
});

defineCapability({
  id: 'live.status',
  namespace: 'live',
  title: 'Status do Modo Live',
  description: 'Lista sessões e o estado da sessão informada.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ session_id: z.string().max(120).optional() }),
  tags: ['live'],
  handler: (input) => ({
    session: input.session_id ? getLiveSession(input.session_id) : null,
    sessions: listLiveSessions(),
  }),
});

defineCapability({
  id: 'memory.read',
  namespace: 'memory',
  title: 'Ler memória de sessão',
  description: 'Retorna as memórias de curto prazo da sessão.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ session_id: z.string().max(120).optional() }),
  tags: ['memory'],
  handler: (input, ctx) => ({
    memories: getSessionMemory(ctx.userId, input.session_id || ctx.sessionId || 'default'),
  }),
});

defineCapability({
  id: 'memory.write',
  namespace: 'memory',
  title: 'Escrever memória de sessão',
  description: 'Guarda um fato curto da sessão com chave e valor.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    key: z.string().min(1).max(120),
    value: z.string().min(1).max(4_000),
    session_id: z.string().max(120).optional(),
  }),
  tags: ['memory'],
  handler: (input, ctx) => {
    const sessionKey = input.session_id || ctx.sessionId || 'default';
    const memories = getSessionMemory(ctx.userId, sessionKey);
    const previous = [...memories];
    const existing = memories.find((item) => item.key === input.key);
    if (existing) {
      existing.value = input.value;
      existing.updated_at = nowIso();
    } else {
      memories.unshift({ key: input.key, value: input.value, updated_at: nowIso() });
    }
    ctx.registerUndo?.({
      label: `Reverter memória ${input.key}`,
      run: () => {
        const current = getSessionMemory(ctx.userId, sessionKey);
        current.length = 0;
        current.push(...previous);
      },
    });
    return { session_id: sessionKey, key: input.key, memories };
  },
});

defineCapability({
  id: 'memory.forget',
  namespace: 'memory',
  title: 'Esquecer memória de sessão',
  description: 'Remove uma chave da memória da sessão.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ key: z.string().min(1).max(120), session_id: z.string().max(120).optional() }),
  tags: ['memory'],
  handler: (input, ctx) => {
    const sessionKey = input.session_id || ctx.sessionId || 'default';
    const memories = getSessionMemory(ctx.userId, sessionKey);
    const previous = [...memories];
    const index = memories.findIndex((item) => item.key === input.key);
    if (index >= 0) memories.splice(index, 1);
    ctx.registerUndo?.({
      label: `Restaurar memória ${input.key}`,
      run: () => {
        const current = getSessionMemory(ctx.userId, sessionKey);
        current.length = 0;
        current.push(...previous);
      },
    });
    return { forgotten: index >= 0, key: input.key };
  },
});

defineCapability({
  id: 'memory.summarize',
  namespace: 'memory',
  title: 'Resumir memória longa',
  description: 'Compacta turnos recentes em um resumo durável por sessão.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    session_id: z.string().max(120).optional(),
    min_turns: z.number().int().min(2).max(50).optional(),
    turns: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          content: z.string().min(1).max(8_000),
        })
      )
      .max(200)
      .optional(),
  }),
  tags: ['memory'],
  handler: (input, ctx) => {
    const sessionKey = input.session_id || ctx.sessionId || 'default';
    const previous = getSessionSummary(ctx.userId, sessionKey);
    const summary = summarizeSession({
      userId: ctx.userId,
      sessionId: sessionKey,
      turns: input.turns || [],
      minTurns: input.min_turns,
      force: true,
    });
    if (summary) {
      ctx.registerUndo?.({
        label: `Reverter resumo da sessão ${sessionKey}`,
        run: () => {
          if (previous) {
            saveSessionSummary({
              userId: previous.userId,
              sessionId: previous.sessionId,
              summary: previous.summary,
              turnCount: previous.turnCount,
              updatedAt: previous.updatedAt,
            });
          } else {
            deleteSessionSummary(ctx.userId, sessionKey);
          }
        },
      });
    }
    return {
      session_id: sessionKey,
      summary: summary?.summary || null,
      turn_count: summary?.turnCount || 0,
      updated_at: summary?.updatedAt || null,
    };
  },
});

defineCapability({
  id: 'context.snapshot',
  namespace: 'context',
  title: 'Capturar contexto de tela',
  description: 'Registra um recorte explícito de tela com PII redigida.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({
    app: z.string().max(120).optional(),
    window_title: z.string().max(240).optional(),
    text: z.string().max(40_000).optional(),
  }),
  tags: ['context', 'privacy'],
  handler: (input, ctx) =>
    captureContext({
      userId: ctx.userId,
      app: input.app,
      windowTitle: input.window_title,
      text: input.text,
    }),
});

defineCapability({
  id: 'context.describe',
  namespace: 'context',
  title: 'Descrever contexto',
  description: 'Resume o último contexto com PII já redigida.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ focus: z.string().max(240).optional() }),
  tags: ['context'],
  handler: (input, ctx) => describeContext(ctx.userId, input.focus),
});

defineCapability({
  id: 'context.redact',
  namespace: 'context',
  title: 'Redigir PII',
  description: 'Remove CPF, e-mail, telefone, cartão e chaves de um texto.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({ text: z.string().min(1).max(60_000) }),
  tags: ['context', 'privacy'],
  handler: (input) => redactPii(input.text),
});

defineCapability({
  id: 'proactivity.suggest',
  namespace: 'proactivity',
  title: 'Sugerir proativamente',
  description: 'Propõe uma sugestão respeitando quiet hours e orçamento.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ title: z.string().min(1).max(200), body: z.string().max(800).optional() }),
  tags: ['proactivity'],
  handler: (input, ctx) => {
    const decision = suggest(ctx.userId, input);
    if (decision.allowed && decision.suggestion) {
      const suggestion = decision.suggestion;
      ctx.registerUndo?.({
        label: 'Remover sugestão proativa',
        run: () => {
          const prefs = getProactivityPreferences(ctx.userId);
          prefs.suggestions = prefs.suggestions.filter((item) => item.id !== suggestion.id);
        },
      });
    }
    return decision;
  },
});

defineCapability({
  id: 'proactivity.snooze',
  namespace: 'proactivity',
  title: 'Silenciar proatividade',
  description: 'Pausa sugestões por N minutos.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({ minutes: z.number().int().min(1).max(1_440) }),
  tags: ['proactivity'],
  handler: (input, ctx) => {
    const previous = getProactivityPreferences(ctx.userId).snoozed_until;
    const result = snooze(ctx.userId, input.minutes);
    ctx.registerUndo?.({
      label: 'Restaurar proatividade',
      run: () => {
        getProactivityPreferences(ctx.userId).snoozed_until = previous;
      },
    });
    return result;
  },
});

defineCapability({
  id: 'proactivity.configure',
  namespace: 'proactivity',
  title: 'Configurar proatividade',
  description: 'Ajusta intervalo, quiet hours e ativação.',
  risk: 'write',
  undoable: true,
  scopes: ['studio:write'],
  inputSchema: z.object({
    enabled: z.boolean().optional(),
    min_interval_minutes: z.number().int().min(1).max(1_440).optional(),
    quiet_hours_start: z.number().int().min(0).max(23).optional(),
    quiet_hours_end: z.number().int().min(0).max(23).optional(),
  }),
  tags: ['proactivity'],
  handler: (input, ctx) => {
    const before = deepClone(getProactivityPreferences(ctx.userId));
    const updated = configureProactivity(ctx.userId, input);
    ctx.registerUndo?.({
      label: 'Restaurar configuração de proatividade',
      run: () => {
        const prefs = getProactivityPreferences(ctx.userId);
        Object.assign(prefs, before);
      },
    });
    return updated;
  },
});

defineCapability({
  id: 'proactivity.status',
  namespace: 'proactivity',
  title: 'Status da proatividade',
  description: 'Mostra preferências e se uma sugestão seria permitida agora.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['proactivity'],
  handler: (_input, ctx) => proactivityStatus(ctx.userId),
});

defineCapability({
  id: 'metrics.read',
  namespace: 'metrics',
  title: 'Ler métricas',
  description: 'Agrega latência, falhas e aprovações pendentes.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({
    capability_id: z.string().max(160).optional(),
    session_id: z.string().max(120).optional(),
    since: z.string().max(40).optional(),
  }),
  tags: ['observability'],
  handler: (input) =>
    summarizeMetrics({
      capabilityId: input.capability_id,
      sessionId: input.session_id,
      since: input.since,
    }),
});

defineCapability({
  id: 'cost.read',
  namespace: 'cost',
  title: 'Ler custo',
  description: 'Estima custo e tokens a partir da telemetria.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['observability', 'cost'],
  handler: () => readCostSummary(),
});

defineCapability({
  id: 'trace.read',
  namespace: 'trace',
  title: 'Ler trace',
  description: 'Retorna as execuções recentes por capacidade/sessão.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({
    capability_id: z.string().max(160).optional(),
    session_id: z.string().max(120).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  tags: ['observability'],
  handler: (input) =>
    readTrace({
      capabilityId: input.capability_id,
      sessionId: input.session_id,
      limit: input.limit,
    }),
});

defineCapability({
  id: 'regression.read',
  namespace: 'regression',
  title: 'Ler regressões',
  description: 'Compara as duas últimas execuções de QA.',
  risk: 'read',
  undoable: false,
  scopes: ['studio:read'],
  inputSchema: z.object({}),
  tags: ['observability', 'qa'],
  handler: () => {
    const runs = controlPlaneState.qaRuns;
    if (runs.length < 2) return { available: false, regressions: [] };
    const [current, baseline] = runs;
    const baselineMap = new Map(baseline.checks.map((check) => [check.name, check.status]));
    return {
      available: true,
      regressions: current.checks
        .filter((check) => baselineMap.get(check.name) === 'passed' && check.status !== 'passed')
        .map((check) => ({ name: check.name, status: check.status, detail: check.detail })),
    };
  },
});

// Injeção de dependências concluída. O registry é a fonte única do manifest.
