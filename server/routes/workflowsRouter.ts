import crypto from 'node:crypto';
import express, { Request, Response, Router } from 'express';
import {
  serverState,
  userProfiles,
  requireAuth,
  nowIso,
  broadcastRealtimeEvent,
  persistStateNamespace,
  UserAccount,
} from '../state/serverState.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  BrainMemoryItem,
  computeTextEmbedding,
} from '../../frontend-antigo/services/brain/secondBrain.ts';
import {
  parseWorkflowPromptToGraph,
  validateCronSchedule,
} from '../../frontend-antigo/services/agents/multiOrchestrator.ts';
import {
  runRoundtableDeliberation,
  generateStructuredArtifact,
} from '../studios/artifactEngine.ts';
import { PersistentSchedulerService } from '../infra/channelsAndScheduler.ts';
import { executeSavedWorkflow, requestWorkflowCancellation, type SavedWorkflowRecord } from '../workflows/workflowRunner.ts';

export interface WorkflowsRouterDeps {
  store?: LocalSqliteBrainStore;
}

const workflowTemplates = [
  {
    id: 'tpl-morning-briefing',
    name: 'Resumo Matinal do Dia',
    category: 'Dia a Dia',
    description: 'Todo dia às 07h30 reúne prioridades, compromissos, lembretes e um resumo rápido para começar o dia.',
    schedule_cron: '30 7 * * 1-5',
    schedule_label: 'Seg-Sex às 07:30',
    prompt_seed: 'Todo dia útil às 7h30 quero um resumo matinal com minhas prioridades, tarefas do dia e lembretes salvo no cérebro',
  },
  {
    id: 'tpl-kira-audit',
    name: 'Verificador de Links & Golpes',
    category: 'Segurança',
    description: 'Kira inspeciona links, boletos e PDFs recentes em busca de golpes, phishing e vazamento de dados pessoais.',
    schedule_cron: '0 18 * * 5',
    schedule_label: 'Toda sexta às 18:00',
    prompt_seed: 'Toda sexta às 18h a Kira verifica links suspeitos, golpes e PDFs recentes e registra o relatório de proteção no cérebro',
  },
  {
    id: 'tpl-spreadsheet-report',
    name: 'Gerador de Relatório em Planilha',
    category: 'Finanças & Planilhas',
    description: 'Iris consolida receitas, despesas e indicadores semanais em uma planilha organizada com totais.',
    schedule_cron: '0 19 * * 0',
    schedule_label: 'Todo domingo às 19:00',
    prompt_seed: 'Todo domingo às 19h a Iris consolida meus gastos e metas em um relatório de planilha organizado e salva no cérebro',
  },
  {
    id: 'tpl-daily-english',
    name: 'Monitor de Estudos & Inglês',
    category: 'Estudos',
    description: 'Clara prepara revisões curtas, 5 expressões práticas de inglês e acompanha sua evolução diária.',
    schedule_cron: '0 8 * * *',
    schedule_label: 'Diariamente às 08:00',
    prompt_seed: 'Todo dia às 8h quero que a Clara prepare um bloco de estudos com 5 expressões práticas de inglês e revisão rápida salvo no cérebro',
  },
  {
    id: 'tpl-research-pptx',
    name: 'Pesquisa Web + Slides PowerPoint',
    category: 'Produtividade',
    description: 'Atlas pesquisa tendências atualizadas e Dante gera uma apresentação executiva .pptx pronta.',
    schedule_cron: '0 9 * * 1',
    schedule_label: 'Toda segunda às 09:00',
    prompt_seed: 'Toda segunda às 9h chama o Atlas para pesquisar tendências de IA e o Dante para montar slides PowerPoint',
  },
];

export function createWorkflowsRouter(deps: WorkflowsRouterDeps = {}): Router {
  const { store } = deps;
  const router = express.Router();
  const schedulerService = store ? new PersistentSchedulerService(store) : null;

  // O Axum pode ser o escritor deste domínio (CALMON_RUST_WRITES=workflows):
  // relê os namespaces compartilhados a cada requisição para não responder
  // com a memória do boot.
  router.use((_req: Request, _res: Response, next) => {
    if (store) {
      try {
        const saved = store.loadStateNamespace<typeof serverState.savedWorkflows>('saved_workflows');
        if (Array.isArray(saved)) serverState.savedWorkflows = saved;
        const runs = store.loadStateNamespace<typeof serverState.workflowRuns>('workflow_runs');
        if (Array.isArray(runs)) serverState.workflowRuns = runs;
      } catch {
        // Banco indisponível: mantém a memória atual.
      }
    }
    next();
  });

  const persistWorkflows = () => {
    persistStateNamespace(store, 'saved_workflows', serverState.savedWorkflows);
    persistStateNamespace(store, 'workflow_runs', serverState.workflowRuns.slice(0, 60));
    if (store) {
      store.syncWorkspaceSnapshot({
        agents: serverState.agentsList,
        skills: serverState.skillsList,
        workflows: serverState.savedWorkflows as any[],
        knowledge: serverState.knowledgeDocs as any[],
      });
    }
  };

  const userIdFromReq = (req: Request): string =>
    (req as Request & { calmonUser?: UserAccount }).calmonUser?.username || 'admin';

  /**
   * Espelha o agendamento do fluxo em uma rotina real do daemon 24/7
   * (`scheduled_jobs`, target_type `workflow`) e remove quando desligado.
   */
  const syncScheduledJob = (workflow: SavedWorkflowRecord, userId: string) => {
    if (!store || !schedulerService || !workflow?.id) return;
    const existing = store
      .listScheduledJobs()
      .find((job) => job.target_type === 'workflow' && job.target_ref === workflow.id);
    if (!workflow.schedule_enabled) {
      if (existing) store.deleteScheduledJob(existing.id, existing.user_id);
      return;
    }
    try {
      schedulerService.createOrUpdateJob({
        id: existing?.id,
        user_id: existing?.user_id || userId,
        name: `Fluxo: ${workflow.title}`.slice(0, 120),
        cron_expr: String(workflow.schedule_cron || '0 8 * * *'),
        target_type: 'workflow',
        target_ref: workflow.id,
        payload: { workflow_id: workflow.id },
        enabled: true,
      });
    } catch {
      // Cron inválido já é validado nas rotas; não derruba o salvamento do fluxo.
    }
  };

  const removeScheduledJobs = (workflowId: string) => {
    if (!store) return;
    store
      .listScheduledJobs()
      .filter((job) => job.target_type === 'workflow' && job.target_ref === workflowId)
      .forEach((job) => store.deleteScheduledJob(job.id, job.user_id));
  };

  // --- FASE 4: ESCRITÓRIO ISOMÉTRICO VIVO, MESA REDONDA, FLOW ARCHITECT & FÁBRICA DE ARTEFATOS ---
  router.get('/office/state', requireAuth, (_req: Request, res: Response) => {
    res.json({
      statuses: Array.from(serverState.officeAgentStatuses.values()),
      active_roundtable: serverState.activeRoundtable,
      recent_roundtables: serverState.recentRoundtables.slice(0, 6),
    });
  });

  router.post('/office/roundtable', requireAuth, async (req: Request, res: Response) => {
    const topic = String(req.body?.topic || '').trim();
    if (!topic) {
      res.status(400).json({ detail: 'Informe um tema para a Mesa Redonda.' });
      return;
    }
    const user = (req as Request & { calmonUser?: UserAccount }).calmonUser;
    const profile = user ? userProfiles.get(user.username) : undefined;
    const assistantName = String(req.body?.assistant_name || profile?.assistantName || 'Calmon IA');
    const requestedRoles: string[] = Array.isArray(req.body?.participant_roles) && req.body.participant_roles.length
      ? req.body.participant_roles.map((r: unknown) => String(r))
      : ['software_architect', 'sentinel_security', 'ux_ui_designer', 'research_analyst'];

    const participants = requestedRoles
      .map((role) => serverState.agentsList.find((a) => a.role === role))
      .filter((a): a is (typeof serverState.agentsList)[number] => Boolean(a))
      .slice(0, 6)
      .map((a) => ({
        role: a.role,
        name: a.name,
        proper_name: a.proper_name || a.name,
        department: a.category || 'engineering',
        mission: a.mission,
      }));

    if (participants.length === 0) {
      participants.push(
        { role: 'software_architect', name: 'Arquiteto de Software', proper_name: 'Atlas', department: 'dev', mission: 'Arquitetura escalável' },
        { role: 'sentinel_security', name: 'Segurança & SOC', proper_name: 'Kira', department: 'security', mission: 'Auditoria de segurança' },
        { role: 'ux_ui_designer', name: 'Designer UX/UI', proper_name: 'Vega', department: 'design', mission: 'Experiência e interface' }
      );
    }

    // Move participants to round table in real time
    participants.forEach((p) => {
      const ev = {
        agent_role: p.role,
        agent_name: p.proper_name,
        zone: 'roundtable' as const,
        activity: `Na Mesa Redonda: ${topic.slice(0, 34)}`,
        mood: 'debating' as const,
        updated_at: nowIso(),
      };
      serverState.officeAgentStatuses.set(p.role, ev);
      broadcastRealtimeEvent('office_agent_event', ev);
    });
    broadcastRealtimeEvent('roundtable_started', { topic, participants });

    try {
      const session = await runRoundtableDeliberation({ topic, participants, assistantName });
      serverState.activeRoundtable = session;
      serverState.recentRoundtables.unshift(session);

      session.turns.forEach((turn) => {
        const ev = {
          agent_role: turn.agent_role,
          agent_name: turn.agent_proper_name,
          zone: 'roundtable' as const,
          activity: turn.stance.slice(0, 44),
          mood: 'debating' as const,
          updated_at: nowIso(),
        };
        serverState.officeAgentStatuses.set(turn.agent_role, ev);
        broadcastRealtimeEvent('roundtable_turn', turn);
        broadcastRealtimeEvent('office_agent_event', ev);
      });

      broadcastRealtimeEvent('roundtable_verdict', session);

      // Save verdict automatically to Segundo Cérebro
      const verdictMem: BrainMemoryItem = {
        id: `mem_rt_${crypto.randomBytes(4).toString('hex')}`,
        title: `Veredito da Mesa Redonda: ${topic.slice(0, 52)}`,
        content: `${session.verdict}\n\nPróximos passos:\n${session.action_items.map((i) => `- ${i}`).join('\n')}`,
        layer: 'household',
        owner_user_id: user?.username || 'admin',
        owner_name: user?.display_name || assistantName,
        agent_role: 'calmon_master',
        agent_name: assistantName,
        source_kind: 'chat_research',
        source_label: `Mesa Redonda · ${participants.map((p) => p.proper_name).join(', ')}`,
        source_url: null,
        tags: ['mesa-redonda', 'conselho', ...participants.map((p) => p.proper_name.toLowerCase()).slice(0, 3)],
        pinned: false,
        confidence: 0.95,
        embedding: computeTextEmbedding(`${topic} ${session.verdict}`),
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      serverState.brainMemories.unshift(verdictMem);
      persistStateNamespace(store, 'brain_memories', serverState.brainMemories.slice(0, 300));
      broadcastRealtimeEvent('brain_memory_updated', { action: 'created', memory: verdictMem });

      res.json(session);
    } catch (err: any) {
      res.status(502).json({ detail: err?.message || 'Falha ao conduzir Mesa Redonda.' });
    }
  });

  // --- WORKFLOWS (FLOW ARCHITECT + RUNNER + CRON) ---
  router.get('/workflows', requireAuth, (req: Request, res: Response) => {
    const requested = Number(req.query.limit);
    const runLimit = Number.isFinite(requested)
      ? Math.min(60, Math.max(1, Math.floor(requested)))
      : 20;
    res.json({
      workflows: serverState.savedWorkflows,
      runs: serverState.workflowRuns.slice(0, runLimit),
      templates: workflowTemplates,
    });
  });

  router.post('/workflows/generate', requireAuth, (req: Request, res: Response) => {
    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt) {
      res.status(400).json({ detail: 'Descreva em português o fluxo que o Flow Architect deve montar.' });
      return;
    }
    const draft = parseWorkflowPromptToGraph(prompt);
    const created = {
      id: `wf_${crypto.randomBytes(5).toString('hex')}`,
      ...draft,
      last_run_at: null as string | null,
      last_run_status: 'idle' as 'idle' | 'running' | 'success' | 'error',
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    serverState.savedWorkflows.unshift(created);
    persistWorkflows();
    syncScheduledJob(created as SavedWorkflowRecord, userIdFromReq(req));
    res.status(201).json(created);
  });

  router.post('/workflows', requireAuth, (req: Request, res: Response) => {
    const title = String(req.body?.title || 'Novo Fluxo').trim();
    const cron = String(req.body?.schedule_cron || '0 8 * * *').trim();
    if (req.body?.schedule_enabled && !validateCronSchedule(cron)) {
      res.status(400).json({ detail: 'Expressão Cron inválida. Use 5 campos (ex.: 0 8 * * *).' });
      return;
    }
    const created = {
      id: `wf_${crypto.randomBytes(5).toString('hex')}`,
      title,
      description: String(req.body?.description || ''),
      schedule_cron: cron,
      schedule_label: String(req.body?.schedule_label || `Cron ${cron}`),
      schedule_enabled: Boolean(req.body?.schedule_enabled),
      nodes: Array.isArray(req.body?.nodes) ? req.body.nodes : [],
      connections: Array.isArray(req.body?.connections) ? req.body.connections : [],
      last_run_at: null as string | null,
      last_run_status: 'idle' as 'idle' | 'running' | 'success' | 'error',
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    serverState.savedWorkflows.unshift(created);
    persistWorkflows();
    syncScheduledJob(created as SavedWorkflowRecord, userIdFromReq(req));
    res.status(201).json(created);
  });

  router.put('/workflows/:id', requireAuth, (req: Request, res: Response) => {
    const wf = serverState.savedWorkflows.find((w: any) => w.id === req.params.id);
    if (!wf) {
      res.status(404).json({ detail: 'Fluxo não encontrado.' });
      return;
    }
    if (typeof req.body?.schedule_cron === 'string') {
      if (req.body?.schedule_enabled && !validateCronSchedule(req.body.schedule_cron)) {
        res.status(400).json({ detail: 'Expressão Cron inválida (ex.: 0 8 * * *).' });
        return;
      }
      wf.schedule_cron = req.body.schedule_cron.trim();
    }
    if (typeof req.body?.title === 'string') wf.title = req.body.title.trim() || wf.title;
    if (typeof req.body?.description === 'string') wf.description = req.body.description;
    if (typeof req.body?.schedule_label === 'string') wf.schedule_label = req.body.schedule_label;
    if (typeof req.body?.schedule_enabled === 'boolean') wf.schedule_enabled = req.body.schedule_enabled;
    if (Array.isArray(req.body?.nodes)) wf.nodes = req.body.nodes;
    if (Array.isArray(req.body?.connections)) wf.connections = req.body.connections;
    wf.updated_at = nowIso();
    persistWorkflows();
    syncScheduledJob(wf as SavedWorkflowRecord, userIdFromReq(req));
    res.json(wf);
  });

  router.delete('/workflows/:id', requireAuth, (req: Request, res: Response) => {
    serverState.savedWorkflows = serverState.savedWorkflows.filter((w: any) => w.id !== req.params.id);
    persistWorkflows();
    removeScheduledJobs(String(req.params.id));
    res.json({ deleted: true });
  });

  router.post('/workflows/:id/run', requireAuth, async (req: Request, res: Response) => {
    const wf = serverState.savedWorkflows.find((w: any) => w.id === req.params.id);
    if (!wf) {
      res.status(404).json({ detail: 'Fluxo não encontrado para execução.' });
      return;
    }
    const runRecord = await executeSavedWorkflow(wf as SavedWorkflowRecord, {
      store,
      user: (req as Request & { calmonUser?: UserAccount }).calmonUser,
    });
    res.json(runRecord);
  });

  router.post('/workflows/:id/cancel', requireAuth, (req: Request, res: Response) => {
    const cancelled = requestWorkflowCancellation(String(req.params.id));
    res.json({
      cancelled,
      detail: cancelled
        ? 'Cancelamento solicitado; a execução para após o passo atual.'
        : 'Nenhuma execução ativa para este fluxo.',
    });
  });

  // --- FÁBRICA DE ARTEFATOS REAIS (PPTX, PDF, PNG) ---
  router.post('/artifacts/generate', requireAuth, async (req: Request, res: Response) => {
    const kind = String(req.body?.kind || 'pptx').toLowerCase();
    if (kind !== 'pptx' && kind !== 'pdf' && kind !== 'png') {
      res.status(400).json({ detail: 'Formato inválido. Escolha pptx, pdf ou png.' });
      return;
    }
    const topic = String(req.body?.topic || '').trim();
    if (!topic) {
      res.status(400).json({ detail: 'Informe o tema do artefato a ser gerado.' });
      return;
    }
    const user = (req as Request & { calmonUser?: UserAccount }).calmonUser;
    const profile = user ? userProfiles.get(user.username) : undefined;
    const assistantName = String(req.body?.assistant_name || profile?.assistantName || 'Calmon IA');
    try {
      const artifact = await generateStructuredArtifact({
        kind,
        topic,
        context: typeof req.body?.context === 'string' ? req.body.context : undefined,
        assistantName,
      });
      res.json(artifact);
    } catch (err: any) {
      res.status(502).json({ detail: err?.message || 'Falha ao gerar artefato.' });
    }
  });

  return router;
}
