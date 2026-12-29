import crypto from 'node:crypto';
import express, { Request, Response, Router } from 'express';
import JSZip from 'jszip';
import {
  serverState,
  requireAuth,
  getOwnerUserId,
  recordAgentVersion,
  getActiveHardwareProfile,
  resolveExternalCredentialForRequest,
  persistStateNamespace,
  nowIso,
  AgentServerRecord,
  getAgentMemoriesForOwner,
  setAgentMemoriesForOwner,
} from '../state/serverState.ts';
import { isGeminiApiConfigured, isGeminiModelId, runHybridInference } from '../providers/hybridAiEngine.ts';
import { inferExternalProviderFromModel, normalizeProviderId } from '../providers/providerEngine.ts';
import {
  buildAgentRuntimeContext,
  resolveActiveSkillsForAgent,
  type AgentRouteEntry,
} from '../agents/agentRuntime.ts';
import { buildAgentToolPolicy, type AgentUserRole } from '../agents/agentToolPolicy.ts';
import { buildAgentPackagePrompt } from '../agents/agentPackagePrompt.ts';
import {
  buildGeminiFunctionDeclarations,
  buildOpenAiToolDeclarations,
  executeNativeToolCall,
  toNeutralToolDeclarations,
  type NeutralToolSpec,
} from '../agents/nativeToolCalling.ts';
import { searchBrainMemories } from '../../frontend-antigo/services/brain/secondBrain.ts';
import { canAgentAccessResource } from '../../frontend-antigo/services/store/integrationsCatalog.ts';
import {
  evaluateAgentCoreReadiness,
  isValidAgentRoleSlug,
  normalizeAgentRoleSlug,
} from '../../frontend-antigo/services/agents/agentCoreEngine.ts';
import { getModulePackById } from '../../frontend-antigo/services/store/modulePackEngine.ts';
import { getAgentBlueprint } from '../agents/agentBlueprints.generated.ts';
import {
  findAgentRouteForOwner,
  listAgentRoutesForOwner,
  normalizeOwnerUserId,
  removeAgentRouteForOwner,
  upsertAgentRouteForOwner,
} from '../agents/agentOwnerScope.ts';
import {
  MAX_REFERENCE_BYTES,
  detectSecrets,
  normalizeReferencePath,
  parseSkillPackage,
  sha256Hex,
  validateSkillPackage,
} from '../agents/skillPackage.ts';
import { capabilityManifest } from '../control-plane/capabilities.ts';
import { containmentForAgent, respondIfContained } from '../agents/killSwitchGuard.ts';
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import { normalizePersistedAgentMemoryEntries } from '../agents/agentOwnerScope.ts';

export interface AgentsRouterDeps {
  store: LocalSqliteBrainStore;
}

/** Papel do solicitante; ausente = menor privilégio (auditor). */
function requestUserRole(req: Request): AgentUserRole {
  const role = (req as Request & { calmonUser?: { role?: string } }).calmonUser?.role;
  if (role === 'admin' || role === 'developer' || role === 'auditor') return role;
  return 'auditor';
}

// Limites do pacote expostos nas rotas (fonte: `skillPackage.ts` + contrato do plano).
const MAX_SOUL_CHARS = 24_000;
const MAX_MEMORY_CHARS = 24_000;
const MAX_SKILL_CHARS = 32_000;
const MAX_PACKAGE_BYTES = 8 * 1024 * 1024;
const MAX_REFERENCES_BYTES = 4 * 1024 * 1024;
const PACKAGE_WRITE_LIMIT = 30;
const PACKAGE_WRITE_WINDOW_MS = 60_000;
const PACKAGE_MANIFEST_FORMAT = 'calmon-agent-package';
const PACKAGE_MANIFEST_VERSION = 1;
const PACKAGE_CORE_FILES = ['SOUL.md', 'MEMORY.md', 'SKILL.md'] as const;

type AgentPackageSection = 'soul' | 'memory' | 'skill' | 'references';

export function createAgentsRouter(deps: AgentsRouterDeps): Router {
  const router = express.Router();
  const { store } = deps;

  // O Axum pode ser o escritor deste domínio (CALMON_RUST_WRITES=agents):
  // relê os namespaces compartilhados a cada requisição para não responder
  // com a memória do boot.
  router.use((_req: Request, _res: Response, next) => {
    if (store) {
      try {
        const agentsList = store.loadStateNamespace<AgentServerRecord[]>('agents_list');
        if (Array.isArray(agentsList) && agentsList.length > 0) {
          serverState.agentsList = agentsList;
        }
        const agentRoutes = store.loadStateNamespace<typeof serverState.agentRoutes>('agent_routes');
        if (Array.isArray(agentRoutes)) serverState.agentRoutes = agentRoutes;
        type AgentVersionEntry = {
          version: number;
          saved_at: string;
          summary: string;
          snapshot: Record<string, unknown>;
        };
        const agentVersions =
          store.loadStateNamespace<Array<[string, AgentVersionEntry[]]>>('agent_versions');
        if (Array.isArray(agentVersions)) {
          serverState.agentVersions.clear();
          for (const [key, value] of agentVersions) {
            if (key && Array.isArray(value)) serverState.agentVersions.set(key, value);
          }
        }
        const persistedMemories = store.loadStateNamespace<unknown>('agent_memories');
        if (Array.isArray(persistedMemories)) {
          serverState.agentMemories.clear();
          for (const [key, value] of normalizePersistedAgentMemoryEntries(persistedMemories)) {
            serverState.agentMemories.set(key, value);
          }
        }
      } catch {
        // Banco indisponível: mantém a memória atual.
      }
    }
    next();
  });

  // Guard comum das rotas que executam inferência: Kill Switch Global,
  // quarentena e pausa do agente. Nunca usado em leitura de status/config.
  const guardAgentExecution = (req: Request, res: Response, agent: AgentServerRecord): boolean =>
    respondIfContained(
      res,
      containmentForAgent(store, getOwnerUserId(req), agent.role, 'agent_inference')
    );

  /**
   * Resolve o papel pedido na URL sem nunca cair no primeiro agente da lista.
   * Papel desconhecido responde 404 (mesmo envelope de `GET /agents/:role`) e
   * a rota encerra antes de abrir SSE, executar inferência ou gravar histórico.
   */
  const findRequestedAgent = (req: Request, res: Response): AgentServerRecord | null => {
    const role = String(req.params.role || '');
    const agent = serverState.agentsList.find((a) => a.role === role);
    if (!agent) {
      res.status(404).json({
        error_code: 'agent_not_found',
        detail: `Especialista "${role}" não encontrado.`,
        agent_role: role,
      });
      return null;
    }
    return agent;
  };

  // Semeadura de pacotes (SOUL/MEMORY/SKILL/referências) com cache curto por dono.
  const packageSeedCache = new Map<string, number>();
  const PACKAGE_SEED_TTL_MS = 60_000;
  const ensureAgentPackages = (ownerUserId: string, force = false) => {
    const last = packageSeedCache.get(ownerUserId) || 0;
    if (!force && Date.now() - last < PACKAGE_SEED_TTL_MS) return;
    packageSeedCache.set(ownerUserId, Date.now());
    try {
      store.seedAgentPackagesForOwner(ownerUserId);
    } catch (err) {
      console.warn('[agent-packages] semeadura falhou:', String(err));
    }
  };

  const persistAgentsAndSkills = () => {
    persistStateNamespace(store, 'agents_list', serverState.agentsList);
    persistStateNamespace(store, 'skills_list', serverState.skillsList);
    persistStateNamespace(store, 'agent_versions', Array.from(serverState.agentVersions.entries()));
  };

  const buildContextForAgentRequest = (
    req: Request,
    agent: AgentServerRecord,
    prompt: string,
    opts?: { sessionId?: string; projectId?: string; mode?: string; explicitModel?: string }
  ) => {
    const ownerUserId = getOwnerUserId(req);
    const agentCore = store.getAgentCore(ownerUserId, agent.role, {
      name: agent.name,
      proper_name: agent.proper_name,
      handle: agent.handle,
      mission: agent.mission,
      preferred_model: agent.preferred_model,
      pack_id: agent.template_id?.startsWith('pack:') ? agent.template_id.slice(5) : null,
    });
    const agentRoute =
      (findAgentRouteForOwner(serverState.agentRoutes, ownerUserId, agent.role) as AgentRouteEntry | undefined) ||
      null;
    const historyMessages = opts?.sessionId
      ? store.listAgentHistoryMessages(agent.role, opts.sessionId, ownerUserId)
      : [];
    const workspaceProject = opts?.projectId
      ? serverState.workspaceProjects.find((p) => p.id === opts.projectId) || null
      : null;
    const projectMemories = opts?.projectId ? serverState.projectMemories.get(opts.projectId) || [] : [];
    const relevantBrain = searchBrainMemories(serverState.brainMemories, prompt, {
      username: ownerUserId,
      limit: 3,
    });
    const allowedContextPacks = serverState.contextSets.filter((cs) =>
      canAgentAccessResource(cs.allowed_agents, agent.role)
    );

    const agentReferences = store
      .listAgentReferences(ownerUserId, agent.role)
      .map((reference) => ({
        path: reference.path,
        title: reference.title,
        when_to_load: reference.when_to_load,
      }));
    const agentPackage = buildAgentPackagePrompt({
      prompt,
      soul_markdown: agentCore.soul_markdown,
      memory_markdown: agentCore.memory_markdown,
      skill_markdown: agentCore.skill_markdown,
      references: agentReferences,
    });

    const ctx = buildAgentRuntimeContext({
      agent,
      agentCore,
      agentPackage,
      skillsList: serverState.skillsList,
      agentMemories: getAgentMemoriesForOwner(ownerUserId, agent.role),
      brainMemories: relevantBrain,
      contextSets: allowedContextPacks,
      workspaceProject,
      projectMemories,
      historyMessages,
      agentRoute,
      explicitChatOverride: opts?.explicitModel,
      systemDefaultModel: (isGeminiApiConfigured() && serverState.providerConnectivity.gemini_connected !== false)
        ? serverState.hybridConfig.default_model
        : (resolveExternalCredentialForRequest(req, store, ownerUserId)?.model || undefined),
      geminiReady: isGeminiApiConfigured() && serverState.providerConnectivity.gemini_connected !== false,
      executionModeHint: opts?.mode,
    });
    const externalProvider = resolveExternalCredentialForRequest(
      req,
      store,
      ownerUserId,
      ctx.resolvedModel.requestedModel
    );
    // Provedor/modelo reais do fallback declarados no núcleo: a credencial só
    // existe quando o usuário configurou aquele provedor. Sem ela, o motor
    // degrada para Gemini/Ollama e registra a razão no roteamento.
    const fallbackProvider = String(agentCore.fallback_provider || '').trim() || undefined;
    const fallbackProviderId = fallbackProvider ? normalizeProviderId(fallbackProvider) : null;
    const fallbackExternalProvider = ctx.resolvedModel.fallbackModel
      ? resolveExternalCredentialForRequest(
          req,
          store,
          ownerUserId,
          ctx.resolvedModel.fallbackModel,
          fallbackProviderId
        )
      : null;
    return {
      ctx,
      externalProvider,
      ownerUserId,
      agentReferences,
      agentPackage,
      fallbackProvider,
      fallbackExternalProvider,
    };
  };

  /**
   * Ferramenta de leitura de referência para playground/task/stream do agente.
   * Só declara `read_agent_reference`: leitura de arquivos do projeto continua
   * restrita ao chat, que tem workspace explícito.
   */
  const buildAgentReferenceTools = (
    ownerUserId: string,
    agent: AgentServerRecord,
    references: Array<{ path: string; title: string }>,
    userRole: AgentUserRole
  ): {
    toolDeclarations?: ReturnType<typeof buildGeminiFunctionDeclarations>;
    neutralToolDeclarations?: NeutralToolSpec[];
    executeTool?: (
      toolName: string,
      args: Record<string, unknown>
    ) => Promise<{ summary: string; data: Record<string, unknown> }>;
  } => {
    if (references.length === 0) return {};
    const activeSkills = resolveActiveSkillsForAgent(serverState.skillsList, agent.role);
    const agentPolicy = buildAgentToolPolicy(agent, {
      userRole,
      extraAllowedTools: activeSkills.flatMap((skill) =>
        Array.isArray(skill.allowed_tools) ? skill.allowed_tools : []
      ),
    });
    return {
      toolDeclarations: buildGeminiFunctionDeclarations({
        includeWorkspaceTools: false,
        includeAgentReference: true,
        agentPolicy,
      }),
      neutralToolDeclarations: toNeutralToolDeclarations(
        buildOpenAiToolDeclarations({
          includeWorkspaceTools: false,
          includeAgentReference: true,
          agentPolicy,
        })
      ),
      executeTool: async (toolName, args) => {
        const out = await executeNativeToolCall(toolName, args, {
          ownerUserId,
          workspaceRoot: process.cwd(),
          agentPolicy,
          readAgentReference: (referencePath) => {
            const reference = store.getAgentReference(ownerUserId, agent.role, referencePath);
            return reference
              ? { path: reference.path, title: reference.title, content: reference.content_markdown }
              : null;
          },
        });
        return { summary: out.summary, data: out.data };
      },
    };
  };

  const hydrateInstalledPackResourcesForUser = (ownerUserId: string) => {
    const installed = store.listInstalledPacks(ownerUserId);
    const customPacks = store.listCustomPacks();
    for (const rec of installed) {
      const def = getModulePackById(rec.pack_id, customPacks);
      if (def) {
        for (const spec of def.agents) {
          const existing = serverState.agentsList.find((a) => a.role === spec.role);
          if (!existing) {
            const created: AgentServerRecord = {
              role: spec.role,
              name: spec.name,
              proper_name: spec.proper_name,
              handle: spec.handle,
              category: spec.category,
              mission: spec.mission,
              preferred_model: spec.preferred_model,
              routing_policy: 'auto_hybrid',
              autonomy_level: spec.autonomy_level,
              is_read_only: spec.autonomy_level === 'read_only',
              strict_focus: true,
              strict_topic: spec.name,
              delegation_targets: [],
              allowed_tools: [...spec.allowed_tools],
              system_prompt: `Você é ${spec.proper_name} (${spec.name}), especialista do pacote ${def.name}. Missão: ${spec.mission}`,
              mascot: {
                id: 'maestro_slime',
                color: spec.mascot_color || '#f97316',
                accessory: 'none',
                mood: 'idle',
              },
              is_custom: true,
              template_id: `pack:${def.id}`,
              installed_skills: [...spec.installed_skills],
              version: 1,
              updated_at: nowIso(),
            };
            serverState.agentsList.unshift(created);
            recordAgentVersion(created, `Instalado via pacote ${def.name}`);
          }
          store.getAgentCore(ownerUserId, spec.role, {
            name: spec.name,
            proper_name: spec.proper_name,
            handle: spec.handle,
            mission: spec.mission,
            preferred_model: spec.preferred_model,
            pack_id: def.id,
          });
        }
      }
    }
  };

  // --- AGENTS (CRUD + INDIVIDUAL CORES + VERSIONS + ROLLBACK) ---
  router.get('/agents', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    hydrateInstalledPackResourcesForUser(ownerUserId);
    ensureAgentPackages(ownerUserId);
    res.json(serverState.agentsList);
  });

  router.get('/agents/cores', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    hydrateInstalledPackResourcesForUser(ownerUserId);
    const cores = serverState.agentsList.map((agent) => {
      const core = store.getAgentCore(ownerUserId, agent.role, {
        name: agent.name,
        proper_name: agent.proper_name,
        handle: agent.handle,
        mission: agent.mission,
        preferred_model: agent.preferred_model,
        pack_id: agent.template_id?.startsWith('pack:') ? agent.template_id.slice(5) : null,
      });
      return {
        core,
        readiness: {
          ...evaluateAgentCoreReadiness(core),
          referencesCount: store.countAgentReferences(ownerUserId, agent.role),
        },
      };
    });
    // Semear depois de garantir os núcleos: antes disso não há o que preencher.
    ensureAgentPackages(ownerUserId);
    res.json({ cores });
  });

  router.get('/agents/:role/core', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const normalizedRole = normalizeAgentRoleSlug(String(req.params.role || ''));
    if (!isValidAgentRoleSlug(normalizedRole)) {
      res.status(400).json({ detail: 'Identificador de agente inválido.' });
      return;
    }
    hydrateInstalledPackResourcesForUser(ownerUserId);
    const agent = serverState.agentsList.find((a) => a.role === normalizedRole);
    let core = store.getAgentCore(ownerUserId, normalizedRole, {
      name: agent?.name,
      proper_name: agent?.proper_name,
      handle: agent?.handle,
      mission: agent?.mission,
      preferred_model: agent?.preferred_model,
      pack_id: agent?.template_id?.startsWith('pack:') ? agent.template_id.slice(5) : null,
    });
    // Só depois de existir o núcleo a semeadura tem alvo.
    ensureAgentPackages(ownerUserId);
    core = store.getAgentCore(ownerUserId, normalizedRole);
    res.json({
      core,
      readiness: {
        ...evaluateAgentCoreReadiness(core),
        referencesCount: store.countAgentReferences(ownerUserId, normalizedRole),
      },
    });
  });

  router.put('/agents/:role/core', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const normalizedRole = normalizeAgentRoleSlug(String(req.params.role || ''));
    if (!isValidAgentRoleSlug(normalizedRole)) {
      res.status(400).json({ detail: 'Identificador de agente inválido.' });
      return;
    }
    hydrateInstalledPackResourcesForUser(ownerUserId);
    const agent = serverState.agentsList.find((a) => a.role === normalizedRole);
    const updatedCore = store.upsertAgentCore(
      ownerUserId,
      normalizedRole,
      req.body || {},
      {
        name: agent?.name,
        proper_name: agent?.proper_name,
        handle: agent?.handle,
        mission: agent?.mission,
        preferred_model: agent?.preferred_model,
        pack_id: agent?.template_id?.startsWith('pack:') ? agent.template_id.slice(5) : null,
      }
    );

    // Sincroniza modelo principal no cartão do agente quando existir na lista ativa
    // e remove rota legada conflitante para que a alteração no núcleo entre em vigor imediatamente.
    if (req.body?.primary_model || req.body?.primary_provider) {
      serverState.agentRoutes = removeAgentRouteForOwner(
        serverState.agentRoutes,
        ownerUserId,
        normalizedRole
      );
      persistStateNamespace(store, 'agent_routes', serverState.agentRoutes);
    }
    if (agent && updatedCore.primary_model) {
      agent.preferred_model = updatedCore.primary_model;
      agent.updated_at = nowIso();
      persistAgentsAndSkills();
    }

    res.json({
      core: updatedCore,
      readiness: evaluateAgentCoreReadiness(updatedCore),
    });
  });

  router.post('/agents', requireAuth, (req: Request, res: Response) => {
    const properName = String(req.body?.proper_name || '').trim();
    const name = String(req.body?.name || properName || '').trim();
    if (!name || name.length < 2) {
      res.status(400).json({ detail: 'Informe um nome válido para o especialista.' });
      return;
    }
    const rawSlug = String(req.body?.role || properName || name)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const role = serverState.agentsList.some((a) => a.role === rawSlug)
      ? `${rawSlug || 'agente'}_${Date.now().toString(36).slice(-4)}`
      : rawSlug || `agente_${Date.now().toString(36)}`;
    const cleanHandle = String(req.body?.handle || `@${(properName || role).toLowerCase().replace(/[^a-z0-9]/g, '')}`);
    const handle = cleanHandle.startsWith('@') ? cleanHandle : `@${cleanHandle}`;

    const created: AgentServerRecord = {
      role,
      name,
      proper_name: properName || name.split(' ')[0],
      handle,
      category: String(req.body?.category || 'studies'),
      mission: String(req.body?.mission || 'Especialista personalizado criado no seu hub.'),
      preferred_model: String(req.body?.preferred_model || 'auto'),
      routing_policy:
        req.body?.routing_policy === 'local_only' || req.body?.routing_policy === 'online_only'
          ? req.body.routing_policy
          : 'auto_hybrid',
      autonomy_level:
        req.body?.autonomy_level === 'read_only' || req.body?.autonomy_level === 'autonomous'
          ? req.body.autonomy_level
          : 'ask_approval',
      is_read_only: req.body?.autonomy_level === 'read_only' || Boolean(req.body?.is_read_only),
      strict_focus: Boolean(req.body?.strict_focus),
      strict_topic: String(req.body?.strict_topic || ''),
      delegation_targets: Array.isArray(req.body?.delegation_targets) ? req.body.delegation_targets.map(String) : [],
      allowed_tools: Array.isArray(req.body?.allowed_tools) ? req.body.allowed_tools.map(String) : [],
      system_prompt: String(
        req.body?.system_prompt ||
          `Você é ${properName || name}, especialista dedicado à missão: ${req.body?.mission || 'ajudar com excelência'}.`
      ),
      mascot: {
        id: String(req.body?.mascot?.id || 'maestro_slime'),
        color: String(req.body?.mascot?.color || '#f97316'),
        accessory: String(req.body?.mascot?.accessory || 'none'),
        mood: String(req.body?.mascot?.mood || 'idle'),
      },
      is_custom: true,
      template_id: req.body?.template_id ? String(req.body.template_id) : undefined,
      installed_skills: Array.isArray(req.body?.installed_skills)
        ? req.body.installed_skills.map(String)
        : undefined,
      version: 1,
      updated_at: nowIso(),
    };
    serverState.agentsList.unshift(created);

    if (Array.isArray(created.installed_skills) && created.installed_skills.length > 0) {
      created.installed_skills.forEach((skillName, idx) => {
        const cleanName = String(skillName).trim();
        if (!cleanName) return;
        const existing = serverState.skillsList.find((s) => s.name.toLowerCase() === cleanName.toLowerCase());
        if (existing) {
          if (!existing.assigned_agents.includes(created.role)) {
            existing.assigned_agents.push(created.role);
            existing.updated_at = nowIso();
          }
        } else {
          const slug = cleanName
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '');
          serverState.skillsList.unshift({
            id: `skill_${slug || Date.now()}_${idx}`,
            name: cleanName,
            version: '1.0.0',
            origin: 'agent_template',
            license: 'MIT',
            description: `Habilidade ativa instalada junto com ${created.proper_name || created.name}.`,
            domain: created.category || 'general',
            allowed_tools: created.allowed_tools.length > 0 ? [created.allowed_tools[idx] || created.allowed_tools[0]] : ['read_file'],
            required_permissions: ['skills:read'],
            assigned_agents: [created.role],
            content_hash: `sha256:${crypto.randomBytes(6).toString('hex')}`,
            is_approved: true,
            is_revoked: false,
            instructions: `Habilidade "${cleanName}" vinculada ao especialista ${created.proper_name || created.name}.`,
            created_at: nowIso(),
            updated_at: nowIso(),
          });
        }
      });
    }
    recordAgentVersion(created, String(req.body?.change_summary || 'Criação do especialista'));
    persistAgentsAndSkills();
    res.status(201).json(created);
  });

  router.get('/agents/:role', requireAuth, (req: Request, res: Response) => {
    const agent = serverState.agentsList.find((a) => a.role === req.params.role);
    if (!agent) {
      res.status(404).json({ detail: 'Especialista não encontrado.' });
      return;
    }
    res.json(agent);
  });

  router.put('/agents/:role/config', requireAuth, (req: Request, res: Response) => {
    const idx = serverState.agentsList.findIndex((a) => a.role === req.params.role);
    if (idx === -1) {
      res.status(404).json({ detail: 'Especialista não encontrado.' });
      return;
    }
    const prev = serverState.agentsList[idx];
    const nextVersion = (prev.version || 1) + 1;
    const summary = String(req.body?.change_summary || 'Configuração atualizada');
    const updated: AgentServerRecord = {
      ...prev,
      ...req.body,
      role: prev.role,
      mascot: req.body?.mascot ? { ...prev.mascot, ...req.body.mascot } : prev.mascot,
      version: nextVersion,
      updated_at: nowIso(),
    };
    if (req.body?.autonomy_level) {
      updated.is_read_only = req.body.autonomy_level === 'read_only';
    }
    serverState.agentsList[idx] = updated;
    const ownerUserId = getOwnerUserId(req);
    if (req.body?.preferred_model || req.body?.routing_policy) {
      serverState.agentRoutes = removeAgentRouteForOwner(
        serverState.agentRoutes,
        ownerUserId,
        updated.role
      );
      persistStateNamespace(store, 'agent_routes', serverState.agentRoutes);
    }
    if (req.body?.preferred_model) {
      store.upsertAgentCore(ownerUserId, updated.role, { primary_model: String(req.body.preferred_model) }, {
        name: updated.name,
        proper_name: updated.proper_name,
        handle: updated.handle,
        mission: updated.mission,
        preferred_model: updated.preferred_model,
      });
    }
    recordAgentVersion(updated, summary);
    persistAgentsAndSkills();
    res.json(updated);
  });

  router.put('/agents/:role/skills', requireAuth, (req: Request, res: Response) => {
    const idx = serverState.agentsList.findIndex((a) => a.role === req.params.role);
    if (idx === -1) {
      res.status(404).json({ detail: 'Especialista não encontrado.' });
      return;
    }
    const agent = serverState.agentsList[idx];
    const selectedIds = new Set(
      Array.isArray(req.body?.skill_ids) ? req.body.skill_ids.map(String) : []
    );

    const attachedNames: string[] = [];
    const attachedTools = new Set<string>(agent.allowed_tools || []);

    for (const sk of serverState.skillsList) {
      const hasRole = sk.assigned_agents.includes(agent.role);
      const shouldHave = selectedIds.has(sk.id);
      if (shouldHave) {
        if (!hasRole) {
          sk.assigned_agents.push(agent.role);
          sk.updated_at = nowIso();
        }
        attachedNames.push(sk.name);
        (sk.allowed_tools || []).forEach((t: string) => attachedTools.add(t));
      } else if (hasRole) {
        sk.assigned_agents = sk.assigned_agents.filter((r: string) => r !== agent.role);
        sk.updated_at = nowIso();
      }
    }

    const updated: AgentServerRecord = {
      ...agent,
      installed_skills: attachedNames,
      allowed_tools: Array.from(attachedTools),
      version: (agent.version || 1) + 1,
      updated_at: nowIso(),
    };
    serverState.agentsList[idx] = updated;
    recordAgentVersion(updated, `Habilidades atualizadas (${attachedNames.length} vinculadas)`);
    persistAgentsAndSkills();
    res.json({ agent: updated, attached_skill_ids: Array.from(selectedIds) });
  });

  router.delete('/agents/:role', requireAuth, (req: Request, res: Response) => {
    const target = serverState.agentsList.find((a) => a.role === req.params.role);
    if (!target) {
      res.status(404).json({ detail: 'Especialista não encontrado.' });
      return;
    }
    if (target.role === 'calmon_master') {
      res.status(400).json({
        detail: 'O Maestro Orquestrador principal não pode ser desinstalado, pois coordena o hub.',
      });
      return;
    }
    const roleParam = String(req.params.role || '');
    serverState.agentsList = serverState.agentsList.filter((a) => a.role !== roleParam);
    serverState.agentVersions.delete(roleParam);
    for (const sk of serverState.skillsList) {
      if (sk.assigned_agents.includes(target.role)) {
        sk.assigned_agents = sk.assigned_agents.filter((r: string) => r !== target.role);
        sk.updated_at = nowIso();
      }
    }
    persistAgentsAndSkills();
    res.json({ deleted: true, role: target.role, name: target.proper_name || target.name });
  });

  router.get('/agents/:role/versions', requireAuth, (req: Request, res: Response) => {
    res.json(serverState.agentVersions.get(String(req.params.role || '')) || []);
  });

  router.post('/agents/:role/rollback', requireAuth, (req: Request, res: Response) => {
    const roleParam = String(req.params.role || '');
    const idx = serverState.agentsList.findIndex((a) => a.role === roleParam);
    if (idx === -1) {
      res.status(404).json({ detail: 'Especialista não encontrado.' });
      return;
    }
    const targetVersion = Number(req.body?.version);
    const history = serverState.agentVersions.get(roleParam) || [];
    const match = history.find((item) => item.version === targetVersion);
    if (!match) {
      res.status(404).json({ detail: 'Versão solicitada não encontrada no histórico.' });
      return;
    }
    const prev = serverState.agentsList[idx];
    const restored: AgentServerRecord = {
      ...prev,
      ...(match.snapshot as any),
      role: prev.role,
      version: (prev.version || 1) + 1,
      updated_at: nowIso(),
    };
    serverState.agentsList[idx] = restored;
    recordAgentVersion(restored, `Rollback para v${targetVersion}`);
    persistAgentsAndSkills();
    res.json(restored);
  });

  router.get('/agent-routes', requireAuth, (req: Request, res: Response) =>
    res.json({ routes: listAgentRoutesForOwner(serverState.agentRoutes, getOwnerUserId(req)) })
  );
  router.put('/agent-routes/:role', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const role = String(req.params.role || '');
    const targetModel = String(req.body?.model || serverState.hybridConfig.default_model).trim();
    const detectedProvider =
      inferExternalProviderFromModel(targetModel) || (isGeminiModelId(targetModel) ? 'gemini' : 'ollama');
    const entry = {
      owner_user_id: normalizeOwnerUserId(ownerUserId),
      agent_role: role,
      key_id: String(req.body?.key_id || (detectedProvider === 'gemini' ? 'gemini-server-default' : 'local-ollama-default')),
      model: targetModel,
      key_label: 'Roteador Híbrido',
      provider: detectedProvider,
      key_available: true,
      updated_at: nowIso(),
    };
    serverState.agentRoutes = upsertAgentRouteForOwner(serverState.agentRoutes, ownerUserId, entry);
    persistStateNamespace(store, 'agent_routes', serverState.agentRoutes);
    res.json(entry);
  });
  router.delete('/agent-routes/:role', requireAuth, (req: Request, res: Response) => {
    serverState.agentRoutes = removeAgentRouteForOwner(
      serverState.agentRoutes,
      getOwnerUserId(req),
      String(req.params.role || '')
    );
    persistStateNamespace(store, 'agent_routes', serverState.agentRoutes);
    res.json({ deleted: true });
  });

  router.get('/agents/:role/memories', requireAuth, (req: Request, res: Response) => {
    res.json(getAgentMemoriesForOwner(getOwnerUserId(req), String(req.params.role || '')));
  });
  router.post('/agents/:role/memories', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const roleParam = String(req.params.role || '');
    const list = getAgentMemoriesForOwner(ownerUserId, roleParam);
    const item = {
      id: `mem_${Date.now()}`,
      agent_role: roleParam,
      owner_user_id: normalizeOwnerUserId(ownerUserId),
      ...req.body,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    list.unshift(item);
    setAgentMemoriesForOwner(ownerUserId, roleParam, list);
    persistStateNamespace(store, 'agent_memories', Array.from(serverState.agentMemories.entries()));
    res.status(201).json(item);
  });
  router.delete('/agents/:role/memories/:memoryId', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const roleParam = String(req.params.role || '');
    const memoryId = String(req.params.memoryId || '');
    const list = getAgentMemoriesForOwner(ownerUserId, roleParam).filter((m) => m.id !== memoryId);
    setAgentMemoriesForOwner(ownerUserId, roleParam, list);
    persistStateNamespace(store, 'agent_memories', Array.from(serverState.agentMemories.entries()));
    res.json({ deleted: true });
  });

  // --- PACOTE DO AGENTE (SOUL/MEMORY/SKILL), REFERÊNCIAS E IMPORT/EXPORT ---

  type AgentCoreView = ReturnType<typeof store.getAgentCore>;
  type AgentBlueprintView = ReturnType<typeof getAgentBlueprint>;

  const resolveSeedMeta = (
    agent: AgentServerRecord | undefined,
    blueprintName?: string
  ): Parameters<typeof store.getAgentCore>[2] => {
    if (agent) {
      return {
        name: agent.name,
        proper_name: agent.proper_name,
        handle: agent.handle,
        mission: agent.mission,
        preferred_model: agent.preferred_model,
        pack_id: agent.template_id?.startsWith('pack:') ? agent.template_id.slice(5) : null,
      };
    }
    if (blueprintName) return { name: blueprintName, proper_name: blueprintName };
    return undefined;
  };

  const readReferencePathParam = (raw: unknown): string | null => {
    let decoded = String(raw ?? '');
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      return null;
    }
    return normalizeReferencePath(decoded);
  };

  /** Janela deslizante de escrita por dono: 30 operações por minuto. */
  const writeBuckets = new Map<string, number[]>();
  const hasWriteBudget = (ownerUserId: string): boolean => {
    const now = Date.now();
    const recent = (writeBuckets.get(ownerUserId) || []).filter((at) => now - at < PACKAGE_WRITE_WINDOW_MS);
    if (recent.length >= PACKAGE_WRITE_LIMIT) {
      writeBuckets.set(ownerUserId, recent);
      return false;
    }
    recent.push(now);
    writeBuckets.set(ownerUserId, recent);
    return true;
  };

  const loadAgentPackage = (ownerUserId: string, role: string) => {
    const agent = serverState.agentsList.find((item) => item.role === role) || null;
    const blueprint = getAgentBlueprint(role);
    const seedMeta = resolveSeedMeta(agent ?? undefined, blueprint?.name);
    store.getAgentCore(ownerUserId, role, seedMeta);
    // Semeadura atrasada: o núcleo é criado antes de existir referência.
    if (blueprint && blueprint.references.length > 0 && store.countAgentReferences(ownerUserId, role) === 0) {
      ensureAgentPackages(ownerUserId, true);
    }
    return { agent, blueprint, core: store.getAgentCore(ownerUserId, role) };
  };

  const referenceSummary = (reference: NonNullable<ReturnType<typeof store.getAgentReference>>) => ({
    path: reference.path,
    title: reference.title,
    when_to_load: reference.when_to_load,
    size_bytes: reference.size_bytes,
    content_hash: reference.content_hash,
    updated_at: reference.updated_at,
  });

  /** Valida o papel da rota. Responde 400 e devolve `null` quando inválido. */
  const readPackageRole = (req: Request, res: Response): string | null => {
    const role = normalizeAgentRoleSlug(String(req.params.role || ''));
    if (!isValidAgentRoleSlug(role)) {
      res.status(400).json({ detail: 'Identificador de agente inválido.' });
      return null;
    }
    return role;
  };

  /** Lê `references/<slug>.md` da rota. Responde 400 e devolve `null` quando inválido. */
  const readPackageReferencePath = (req: Request, res: Response): string | null => {
    const referencePath = readReferencePathParam(req.params.referencePath);
    if (!referencePath) {
      res.status(400).json({ detail: 'Caminho inválido: use references/<slug>.md.' });
      return null;
    }
    return referencePath;
  };

  /** Aplica a cota de escrita. Responde 429 e devolve `false` quando estourou. */
  const ensureWriteBudget = (ownerUserId: string, res: Response, detail: string): boolean => {
    if (hasWriteBudget(ownerUserId)) return true;
    res.status(429).json({ detail });
    return false;
  };

  /** Responde 422 quando houver segredo. Devolve `true` quando bloqueou. */
  const rejectSecrets = (
    res: Response,
    entries: Array<{ label: string; content: string }>,
    detail: string
  ): boolean => {
    const findings = detectPackageSecrets(entries);
    if (findings.length === 0) return false;
    res.status(422).json({ detail, findings });
    return true;
  };

  /** Responde 413 quando SOUL/MEMORY/SKILL passam dos limites. Devolve `true` quando bloqueou. */
  const rejectOversizedCore = (
    res: Response,
    parts: { soul?: string | null; memory?: string | null; skill?: string | null }
  ): boolean => {
    if ((parts.soul?.length ?? 0) > MAX_SOUL_CHARS || (parts.memory?.length ?? 0) > MAX_MEMORY_CHARS) {
      res.status(413).json({ detail: 'SOUL/MEMORY excede 24.000 caracteres.' });
      return true;
    }
    if ((parts.skill?.length ?? 0) > MAX_SKILL_CHARS) {
      res.status(413).json({ detail: 'SKILL excede 32.000 caracteres.' });
      return true;
    }
    return false;
  };

  /** Valida o SKILL.md do mesmo jeito no PUT e no import. Responde 400 e devolve `true` quando inválido. */
  const rejectInvalidSkill = (res: Response, skill: string): boolean => {
    const validation = validateSkillPackage(parseSkillPackage(skill));
    if (validation.ok) return false;
    res.status(400).json({ detail: 'SKILL.md inválido.', errors: validation.errors });
    return true;
  };

  const buildAgentPackageView = (
    ownerUserId: string,
    role: string,
    agent: AgentServerRecord | null,
    core: AgentCoreView,
    blueprint: AgentBlueprintView
  ) => {
    const references = store.listAgentReferences(ownerUserId, role).map(referenceSummary);
    return {
      agent: {
        role,
        proper_name: agent?.proper_name || blueprint?.name || role,
        name: agent?.name || blueprint?.name || role,
      },
      soul_markdown: core.soul_markdown,
      memory_markdown: core.memory_markdown,
      skill_markdown: core.skill_markdown,
      references,
      readiness: {
        ...evaluateAgentCoreReadiness(core),
        referencesCount: references.length,
        outdated: Boolean(blueprint && (Number(core.blueprint_version) || 0) < blueprint.version),
      },
      blueprint: blueprint
        ? { id: blueprint.id, version: blueprint.version, appliedVersion: Number(core.blueprint_version) || 0 }
        : null,
    };
  };

  const detectPackageSecrets = (entries: Array<{ label: string; content: string }>): string[] => {
    const found: string[] = [];
    for (const entry of entries) {
      for (const secret of detectSecrets(entry.content)) {
        found.push(`${entry.label}: ${secret}`);
      }
    }
    return found;
  };

  const referenceTitleFromMarkdown = (content: string): string => {
    const heading = content.match(/^#\s+(.+)$/m);
    return heading ? heading[1].trim().slice(0, 200) : '';
  };

  const referenceWhenToLoadFromMarkdown = (content: string): string => {
    const line = content.match(/\*\*Quando carregar:\*\*\s*(.+)$/m);
    return line ? line[1].trim().slice(0, 500) : '';
  };

  router.get('/agents/:role/package', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const role = readPackageRole(req, res);
    if (!role) return;
    hydrateInstalledPackResourcesForUser(ownerUserId);
    const blueprint = getAgentBlueprint(role);
    if (!blueprint && !serverState.agentsList.some((item) => item.role === role)) {
      res.status(404).json({ detail: 'Especialista não encontrado.' });
      return;
    }
    const { agent, core } = loadAgentPackage(ownerUserId, role);
    res.json(buildAgentPackageView(ownerUserId, role, agent, core, blueprint));
  });

  router.put('/agents/:role/package', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const role = readPackageRole(req, res);
    if (!role) return;
    if (!ensureWriteBudget(ownerUserId, res, 'Muitas alterações de pacote. Tente novamente em 1 minuto.')) return;
    const body = req.body || {};
    const soul = typeof body.soul_markdown === 'string' ? body.soul_markdown : null;
    const memory = typeof body.memory_markdown === 'string' ? body.memory_markdown : null;
    const skill = typeof body.skill_markdown === 'string' ? body.skill_markdown : null;
    if (soul === null && memory === null && skill === null) {
      res.status(400).json({ detail: 'Envie ao menos soul_markdown, memory_markdown ou skill_markdown.' });
      return;
    }
    if (rejectOversizedCore(res, { soul, memory, skill })) return;
    if (skill !== null && rejectInvalidSkill(res, skill)) return;
    if (
      rejectSecrets(
        res,
        [
          ...(soul !== null ? [{ label: 'SOUL.md', content: soul }] : []),
          ...(memory !== null ? [{ label: 'MEMORY.md', content: memory }] : []),
          ...(skill !== null ? [{ label: 'SKILL.md', content: skill }] : []),
        ],
        'Conteúdo com possível segredo.'
      )
    )
      return;

    hydrateInstalledPackResourcesForUser(ownerUserId);
    const blueprint = getAgentBlueprint(role);
    const agent = serverState.agentsList.find((item) => item.role === role);
    if (!blueprint && !agent) {
      res.status(404).json({ detail: 'Especialista não encontrado.' });
      return;
    }
    const patch: Record<string, string> = {};
    if (soul !== null) patch.soul_markdown = soul;
    if (memory !== null) patch.memory_markdown = memory;
    if (skill !== null) patch.skill_markdown = skill;
    store.upsertAgentCore(ownerUserId, role, patch, resolveSeedMeta(agent, blueprint?.name));

    const reloaded = loadAgentPackage(ownerUserId, role);
    res.json(buildAgentPackageView(ownerUserId, role, reloaded.agent, reloaded.core, reloaded.blueprint));
  });

  router.post('/agents/:role/package/restore', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const role = readPackageRole(req, res);
    if (!role) return;
    if (req.body?.confirm !== true) {
      res.status(400).json({ detail: 'Confirmação obrigatória: envie confirm: true.' });
      return;
    }
    if (!ensureWriteBudget(ownerUserId, res, 'Muitas operações de pacote. Tente novamente em 1 minuto.')) return;
    hydrateInstalledPackResourcesForUser(ownerUserId);
    const { agent, blueprint, core } = loadAgentPackage(ownerUserId, role);
    if (!blueprint) {
      res.status(404).json({ detail: 'Agente sem blueprint para restaurar.' });
      return;
    }

    const allowedSections: AgentPackageSection[] = ['soul', 'memory', 'skill', 'references'];
    const requested = Array.isArray(req.body?.sections)
      ? req.body.sections.map((item: unknown) => String(item)).filter((item: string) =>
          allowedSections.includes(item as AgentPackageSection)
        )
      : allowedSections;
    if (requested.length === 0) {
      res.status(400).json({ detail: 'Informe seções válidas: soul, memory, skill ou references.' });
      return;
    }

    const currentReferences = store.listAgentReferences(ownerUserId, role);
    const currentReferenceHashes = new Map(
      currentReferences.map((reference) => [reference.path, reference.content_hash])
    );
    const customizedSections: AgentPackageSection[] = [];
    if (core.soul_markdown !== blueprint.soul_markdown) customizedSections.push('soul');
    if (core.memory_markdown !== blueprint.memory_markdown) customizedSections.push('memory');
    if (core.skill_markdown !== blueprint.skill_markdown) customizedSections.push('skill');
    const referencesDiffer =
      currentReferences.length !== blueprint.references.length ||
      blueprint.references.some(
        (reference) =>
          currentReferenceHashes.get(reference.path) !== `sha256:${sha256Hex(reference.content)}`
      );
    if (referencesDiffer) customizedSections.push('references');

    if (customizedSections.length === 0 && !core.customized_at) {
      res.json(buildAgentPackageView(ownerUserId, role, agent, core, blueprint));
      return;
    }
    if (req.body?.force !== true) {
      res.status(409).json({
        detail: 'O pacote tem edições locais. Reenvie com force: true para restaurar.',
        customized_sections: customizedSections,
      });
      return;
    }

    const patch: Record<string, unknown> = {
      blueprint_id: blueprint.id,
      blueprint_version: blueprint.version,
    };
    if (requested.includes('soul')) patch.soul_markdown = blueprint.soul_markdown;
    if (requested.includes('memory')) patch.memory_markdown = blueprint.memory_markdown;
    if (requested.includes('skill')) patch.skill_markdown = blueprint.skill_markdown;
    store.upsertAgentCore(ownerUserId, role, patch, resolveSeedMeta(agent, blueprint.name), {
      markCustomized: false,
    });

    if (requested.includes('references')) {
      for (const reference of currentReferences) {
        store.deleteAgentReference(ownerUserId, role, reference.path);
      }
      for (const reference of blueprint.references) {
        store.upsertAgentReference(ownerUserId, role, {
          path: reference.path,
          title: reference.title,
          when_to_load: reference.when_to_load,
          content_markdown: reference.content,
          origin: 'blueprint',
        });
      }
    }
    store.clearAgentPackageCustomized(ownerUserId, role);

    const reloaded = loadAgentPackage(ownerUserId, role);
    res.json(buildAgentPackageView(ownerUserId, role, reloaded.agent, reloaded.core, reloaded.blueprint));
  });

  router.get('/agents/:role/references', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const role = readPackageRole(req, res);
    if (!role) return;
    const references = store.listAgentReferences(ownerUserId, role).map(referenceSummary);
    res.json({ agent_role: role, total: references.length, references });
  });

  router.get('/agents/:role/references/:referencePath', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const role = readPackageRole(req, res);
    if (!role) return;
    const referencePath = readPackageReferencePath(req, res);
    if (!referencePath) return;
    const reference = store.getAgentReference(ownerUserId, role, referencePath);
    if (!reference) {
      res.status(404).json({ detail: 'Referência não encontrada.' });
      return;
    }
    res.json({ ...referenceSummary(reference), content_markdown: reference.content_markdown });
  });

  router.put('/agents/:role/references/:referencePath', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const role = readPackageRole(req, res);
    if (!role) return;
    const referencePath = readPackageReferencePath(req, res);
    if (!referencePath) return;
    if (!ensureWriteBudget(ownerUserId, res, 'Muitas alterações de referência. Tente novamente em 1 minuto.')) return;
    const content = req.body?.content_markdown;
    if (typeof content !== 'string' || !content.trim()) {
      res.status(400).json({ detail: 'Envie content_markdown com o conteúdo da referência.' });
      return;
    }
    if (Buffer.byteLength(content, 'utf8') > MAX_REFERENCE_BYTES) {
      res.status(413).json({ detail: 'Referência excede 256 KB.' });
      return;
    }
    if (rejectSecrets(res, [{ label: referencePath, content }], 'Referência com possível segredo.')) return;

    const existing = store.getAgentReference(ownerUserId, role, referencePath);
    if (existing && req.body?.create_only === true) {
      res.status(409).json({ detail: 'Referência já existe.', path: existing.path });
      return;
    }
    try {
      const saved = store.upsertAgentReference(ownerUserId, role, {
        path: referencePath,
        title: String(req.body?.title || existing?.title || referenceTitleFromMarkdown(content)),
        when_to_load: String(
          req.body?.when_to_load || existing?.when_to_load || referenceWhenToLoadFromMarkdown(content)
        ),
        content_markdown: content,
        origin: 'user',
      });
      res.status(existing ? 200 : 201).json(referenceSummary(saved));
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'reference_too_large' || code === 'too_many_references') {
        res.status(413).json({ detail: err instanceof Error ? err.message : 'Limite de referência excedido.' });
        return;
      }
      if (code === 'invalid_reference_path') {
        res.status(400).json({ detail: 'Caminho inválido: use references/<slug>.md.' });
        return;
      }
      res.status(500).json({ detail: 'Falha ao salvar a referência.' });
    }
  });

  router.delete('/agents/:role/references/:referencePath', requireAuth, (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const role = readPackageRole(req, res);
    if (!role) return;
    const referencePath = readPackageReferencePath(req, res);
    if (!referencePath) return;
    if (!ensureWriteBudget(ownerUserId, res, 'Muitas operações de pacote. Tente novamente em 1 minuto.')) return;
    const removed = store.deleteAgentReference(ownerUserId, role, referencePath);
    if (!removed) {
      res.status(404).json({ detail: 'Referência não encontrada.' });
      return;
    }
    res.json({ deleted: true, path: referencePath });
  });

  router.get('/agents/:role/package/export', requireAuth, async (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const role = readPackageRole(req, res);
    if (!role) return;
    hydrateInstalledPackResourcesForUser(ownerUserId);
    const { agent, blueprint, core } = loadAgentPackage(ownerUserId, role);
    const references = store.listAgentReferences(ownerUserId, role);
    const license = parseSkillPackage(core.skill_markdown).frontmatter.license || 'não declarada';

    const entries: Array<{ path: string; content: string }> = [
      { path: 'SOUL.md', content: core.soul_markdown },
      { path: 'MEMORY.md', content: core.memory_markdown },
      { path: 'SKILL.md', content: core.skill_markdown },
      ...references.map((reference) => ({ path: reference.path, content: reference.content_markdown })),
    ];
    const manifest = {
      format: PACKAGE_MANIFEST_FORMAT,
      version: PACKAGE_MANIFEST_VERSION,
      generated_at: nowIso(),
      agent: { role, proper_name: agent?.proper_name || blueprint?.name || role },
      blueprint: blueprint ? { id: blueprint.id, version: blueprint.version } : null,
      license,
      files: entries.map((entry) => ({
        path: entry.path,
        sha256: sha256Hex(entry.content),
        bytes: Buffer.byteLength(entry.content, 'utf8'),
      })),
    };

    const zip = new JSZip();
    zip.file('manifest.json', JSON.stringify(manifest, null, 2));
    for (const entry of entries) {
      zip.file(entry.path, entry.content);
    }
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${role}-package-v${Number(core.blueprint_version) || 1}.zip"`
    );
    res.send(buffer);
  });

  const zipBodyParser = express.raw({
    type: ['application/zip', 'application/octet-stream'],
    limit: MAX_PACKAGE_BYTES,
  });
  const readZipBody = (req: Request, res: Response, next: () => void) => {
    zipBodyParser(req, res, (err: unknown) => {
      if (err) {
        const tooLarge =
          (err as { type?: string }).type === 'entity.too.large' ||
          (err as { status?: number }).status === 413;
        res
          .status(tooLarge ? 413 : 400)
          .json({ detail: tooLarge ? 'Pacote acima de 8 MB.' : 'Corpo inválido: envie um arquivo .zip.' });
        return;
      }
      next();
    });
  };

  router.post('/agents/:role/package/import', requireAuth, readZipBody, async (req: Request, res: Response) => {
    const ownerUserId = getOwnerUserId(req);
    const role = readPackageRole(req, res);
    if (!role) return;
    hydrateInstalledPackResourcesForUser(ownerUserId);
    const blueprint = getAgentBlueprint(role);
    const agent = serverState.agentsList.find((item) => item.role === role);
    if (!blueprint && !agent) {
      res.status(404).json({ detail: 'Especialista não encontrado.' });
      return;
    }
    if (!ensureWriteBudget(ownerUserId, res, 'Muitas importações. Tente novamente em 1 minuto.')) return;
    const raw = req.body;
    if (!Buffer.isBuffer(raw) || raw.length === 0) {
      res.status(400).json({ detail: 'Envie o pacote .zip no corpo da requisição.' });
      return;
    }

    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(raw);
    } catch {
      res.status(400).json({ detail: 'Arquivo .zip inválido ou corrompido.' });
      return;
    }

    const allowedName = (name: string) => {
      if (name === 'manifest.json') return true;
      if ((PACKAGE_CORE_FILES as readonly string[]).includes(name)) return true;
      return Boolean(normalizeReferencePath(name));
    };
    const fileNames = Object.keys(zip.files).filter((name) => !zip.files[name].dir);
    for (const name of fileNames) {
      if (name.includes('..') || name.startsWith('/') || name.includes('\\') || !allowedName(name)) {
        res.status(400).json({ detail: `Arquivo não permitido no pacote: ${name}` });
        return;
      }
    }

    const readText = async (name: string): Promise<string | null> => {
      const entry = zip.file(name);
      return entry ? entry.async('string') : null;
    };

    const manifestText = await readText('manifest.json');
    if (!manifestText) {
      res.status(400).json({ detail: 'manifest.json ausente no pacote.' });
      return;
    }
    let manifest: any;
    try {
      manifest = JSON.parse(manifestText);
    } catch {
      res.status(400).json({ detail: 'manifest.json inválido.' });
      return;
    }
    if (manifest?.format !== PACKAGE_MANIFEST_FORMAT || Number(manifest?.version) !== PACKAGE_MANIFEST_VERSION) {
      res.status(400).json({ detail: 'Formato de pacote não suportado.' });
      return;
    }
    if (!Array.isArray(manifest.files)) {
      res.status(400).json({ detail: 'manifest.json sem lista de arquivos.' });
      return;
    }

    for (const item of manifest.files) {
      const path = String(item?.path || '');
      if (!allowedName(path)) {
        res.status(400).json({ detail: `Caminho inválido no manifesto: ${path || '(vazio)'}` });
        return;
      }
      const entry = zip.file(path);
      if (!entry) {
        res.status(400).json({ detail: `Arquivo do manifesto ausente no pacote: ${path}` });
        return;
      }
      const buffer = await entry.async('nodebuffer');
      if (buffer.byteLength !== Number(item?.bytes) || sha256Hex(buffer.toString('utf8')) !== String(item?.sha256 || '')) {
        res.status(400).json({ detail: `Hash ou tamanho divergente em ${path}.` });
        return;
      }
    }

    const soul = (await readText('SOUL.md')) || '';
    const memory = (await readText('MEMORY.md')) || '';
    const skill = (await readText('SKILL.md')) || '';
    if (!soul.trim() && !memory.trim() && !skill.trim()) {
      res.status(400).json({ detail: 'Pacote sem SOUL.md, MEMORY.md ou SKILL.md.' });
      return;
    }
    if (rejectOversizedCore(res, { soul, memory, skill })) return;
    if (skill.trim() && rejectInvalidSkill(res, skill)) return;

    const referenceNames = fileNames
      .map((name) => normalizeReferencePath(name))
      .filter((name): name is string => Boolean(name));
    let referenceBytes = 0;
    const references: Array<{ path: string; title: string; when_to_load: string; content_markdown: string }> = [];
    for (const path of referenceNames) {
      const content = (await readText(path)) || '';
      const bytes = Buffer.byteLength(content, 'utf8');
      if (bytes > MAX_REFERENCE_BYTES) {
        res.status(413).json({ detail: `Referência acima de 256 KB: ${path}` });
        return;
      }
      referenceBytes += bytes;
      const fromBlueprint = blueprint?.references.find((reference) => reference.path === path);
      references.push({
        path,
        title: fromBlueprint?.title || referenceTitleFromMarkdown(content),
        when_to_load: fromBlueprint?.when_to_load || referenceWhenToLoadFromMarkdown(content),
        content_markdown: content,
      });
    }
    if (referenceBytes > MAX_REFERENCES_BYTES) {
      res.status(413).json({ detail: 'Referências do pacote acima de 4 MB.' });
      return;
    }
    if (references.length > 20) {
      res.status(413).json({ detail: 'Pacote acima de 20 referências.' });
      return;
    }

    if (
      rejectSecrets(
        res,
        [
          { label: 'SOUL.md', content: soul },
          { label: 'MEMORY.md', content: memory },
          { label: 'SKILL.md', content: skill },
          ...references.map((reference) => ({
            label: reference.path,
            content: reference.content_markdown,
          })),
        ],
        'Pacote com possível segredo.'
      )
    )
      return;

    store.upsertAgentCore(
      ownerUserId,
      role,
      { soul_markdown: soul, memory_markdown: memory, skill_markdown: skill },
      resolveSeedMeta(agent, blueprint?.name)
    );
    const importedPaths = new Set(references.map((reference) => reference.path));
    for (const reference of store.listAgentReferences(ownerUserId, role)) {
      if (!importedPaths.has(reference.path)) {
        store.deleteAgentReference(ownerUserId, role, reference.path);
      }
    }
    for (const reference of references) {
      store.upsertAgentReference(ownerUserId, role, { ...reference, origin: 'user' });
    }

    const reloaded = loadAgentPackage(ownerUserId, role);
    res.status(201).json({
      imported: true,
      files: fileNames.length,
      ...buildAgentPackageView(ownerUserId, role, reloaded.agent, reloaded.core, reloaded.blueprint),
    });
  });

  router.post('/agents/:role/playground', requireAuth, async (req: Request, res: Response) => {
    const agent = findRequestedAgent(req, res);
    if (!agent) return;
    if (guardAgentExecution(req, res, agent)) return;
    const prompt = String(req.body?.prompt || '').trim();
    const projectId = req.body?.project_id ? String(req.body.project_id) : undefined;
    const sessionId = req.body?.session_id ? String(req.body.session_id) : undefined;
    const explicitModel = req.body?.model ? String(req.body.model) : undefined;
    const activeHw = getActiveHardwareProfile();
    const {
      ctx,
      externalProvider,
      ownerUserId,
      agentReferences,
      fallbackProvider,
      fallbackExternalProvider,
    } = buildContextForAgentRequest(req, agent, prompt, {
      sessionId,
      projectId,
      explicitModel,
    });
    const agentTools = buildAgentReferenceTools(ownerUserId, agent, agentReferences, requestUserRole(req));
    try {
      const result = await runHybridInference({
        prompt,
        systemInstruction: ctx.systemInstruction,
        history: ctx.history,
        requestedModel: ctx.resolvedModel.requestedModel,
        fallbackModel: ctx.resolvedModel.fallbackModel,
        fallbackProvider,
        fallbackExternalProvider,
        routingPolicy: agent.routing_policy,
        ollamaBaseUrl: activeHw.ollama_url,
        ollamaConnected: serverState.providerConnectivity.ollama_connected,
        geminiConnected: serverState.providerConnectivity.gemini_connected,
        enableWebSearch: agent.role === 'research_analyst',
        agentName: agent.name,
        agentProperName: agent.proper_name,
        strictFocus: agent.strict_focus,
        strictTopic: agent.strict_topic,
        externalProvider,
        ...agentTools,
      });
      res.json({
        agent_role: agent.role,
        agent_name: `${agent.proper_name} · ${agent.name}`,
        response: result.text,
        requested_model: result.requestedModel,
        model_used: result.modelUsed,
        fallback_occurred: result.fallbackOccurred,
        routing_note: result.routingNote,
        skills_used: ctx.skillsUsed,
        execution_mode: result.executionMode,
        latency_ms: result.latencyMs,
        reasoning: result.reasoning,
        sources: result.sources,
        tokens_prompt: Math.max(24, Math.round(prompt.length / 4)),
        tokens_completion: Math.max(40, Math.round(result.text.length / 4)),
      });
    } catch (err: any) {
      res.status(502).json({ detail: err instanceof Error ? err.message : 'Erro ao executar especialista.' });
    }
  });

  router.post('/agents/:role/task', requireAuth, async (req: Request, res: Response) => {
    const agent = findRequestedAgent(req, res);
    if (!agent) return;
    if (guardAgentExecution(req, res, agent)) return;
    const prompt = String(req.body?.prompt || '').trim();
    const sessionId = String(req.body?.session_id || `sess_${Date.now()}`);
    const projectId = req.body?.project_id ? String(req.body.project_id) : undefined;
    const mode = req.body?.mode ? String(req.body.mode) : undefined;
    const explicitModel = req.body?.model ? String(req.body.model) : undefined;
    const activeHw = getActiveHardwareProfile();
    const {
      ctx,
      externalProvider,
      ownerUserId,
      agentReferences,
      fallbackProvider,
      fallbackExternalProvider,
    } = buildContextForAgentRequest(req, agent, prompt, {
      sessionId,
      projectId,
      mode,
      explicitModel,
    });
    const agentTools = buildAgentReferenceTools(ownerUserId, agent, agentReferences, requestUserRole(req));
    try {
      const result = await runHybridInference({
        prompt,
        systemInstruction: ctx.systemInstruction,
        history: ctx.history,
        requestedModel: ctx.resolvedModel.requestedModel,
        fallbackModel: ctx.resolvedModel.fallbackModel,
        fallbackProvider,
        fallbackExternalProvider,
        routingPolicy: agent.routing_policy,
        ollamaBaseUrl: activeHw.ollama_url,
        ollamaConnected: serverState.providerConnectivity.ollama_connected,
        geminiConnected: serverState.providerConnectivity.gemini_connected,
        enableWebSearch: agent.role === 'research_analyst',
        agentName: agent.name,
        agentProperName: agent.proper_name,
        strictFocus: agent.strict_focus,
        strictTopic: agent.strict_topic,
        externalProvider,
        ...agentTools,
      });
      store.appendAgentHistoryMessage(agent.role, sessionId, 'user', prompt, ownerUserId);
      store.appendAgentHistoryMessage(agent.role, sessionId, 'assistant', result.text, ownerUserId);
      const item = {
        task_id: `tsk_${Date.now()}`,
        session_id: sessionId,
        user_prompt: prompt,
        selected_agents: [agent.role],
        status: 'completed',
        is_completed: true,
        final_summary: result.text,
        execution_mode: result.executionMode,
        requested_model: result.requestedModel,
        model_used: result.modelUsed,
        fallback_occurred: result.fallbackOccurred,
        routing_note: result.routingNote,
        skills_used: ctx.skillsUsed,
        latency_ms: result.latencyMs,
        created_at: nowIso(),
      };
      serverState.tasksList.unshift(item);
      store.upsertTaskRecord(item);
      res.json(item);
    } catch (err: any) {
      const rawDetail = err instanceof Error ? err.message : String(err || '');
      const normalized = rawDetail.toLowerCase();
      const llmUnavailable = [
        'fetch failed',
        'econnrefused',
        'etimedout',
        'não foi possível executar no modelo local',
        'ollama',
      ].some((marker) => normalized.includes(marker));
      if (llmUnavailable) {
        console.warn(
          JSON.stringify({
            event: 'agents.task_degraded',
            agent_role: agent.role,
            reason: rawDetail.replace(/\s+/g, ' ').slice(0, 180),
          })
        );
        res.status(200).json({
          status: 'degraded',
          degraded: true,
          error_code: 'llm_unavailable',
          retryable: true,
          agent_role: agent.role,
          agent_name: agent.name,
          detail: `O especialista ${agent.name} não pôde executar a tarefa porque nenhum modelo local (Ollama) ou remoto está online no momento. A tarefa NÃO foi registada.`,
          hint: 'Verifique o provedor em /models ou tente novamente quando o Ollama estiver online.',
        });
        return;
      }
      res.status(502).json({
        error_code: 'agent_task_failed',
        detail: rawDetail || 'Erro na tarefa do especialista.',
      });
    }
  });

  router.post('/agents/:role/stream', requireAuth, async (req: Request, res: Response) => {
    // Valida o papel antes de abrir o SSE: papel desconhecido é 404 JSON e não
    // pode executar/gravar no primeiro agente da lista.
    const agent = findRequestedAgent(req, res);
    if (!agent) return;
    const prompt = String(req.body?.prompt || '').trim();
    const sessionId = String(req.body?.session_id || 'default').trim();
    const projectId = req.body?.project_id ? String(req.body.project_id) : undefined;
    const mode = req.body?.mode ? String(req.body.mode) : undefined;
    const explicitModel = req.body?.model ? String(req.body.model) : undefined;
    if (!prompt) {
      res.status(400).json({ detail: 'Informe um comando ou pergunta para o especialista.' });
      return;
    }
    // Guard antes de abrir o SSE: contido = resposta JSON, sem stream e sem histórico.
    if (guardAgentExecution(req, res, agent)) return;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (payload: Record<string, unknown>) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    const {
      ctx,
      externalProvider,
      ownerUserId,
      agentReferences,
      fallbackProvider,
      fallbackExternalProvider,
    } = buildContextForAgentRequest(req, agent, prompt, {
      sessionId,
      projectId,
      mode,
      explicitModel,
    });
    const agentTools = buildAgentReferenceTools(ownerUserId, agent, agentReferences, requestUserRole(req));

    sendEvent({
      type: 'start',
      agent_role: agent.role,
      agent_name: agent.proper_name || agent.name,
      session_id: sessionId,
      requested_model: ctx.resolvedModel.requestedModel,
      skills_used: ctx.skillsUsed,
    });
    sendEvent({
      type: 'thinking',
      iteration: 1,
      message: `${agent.proper_name || agent.name} analisando em ${ctx.resolvedModel.requestedModel}${ctx.skillsUsed.length > 0 ? ` com ${ctx.skillsUsed.length} habilidade(s)` : ''}...`,
    });

    const activeHw = getActiveHardwareProfile();
    try {
      let accumulated = '';
      const result = await runHybridInference({
        prompt,
        systemInstruction: ctx.systemInstruction,
        history: ctx.history,
        requestedModel: ctx.resolvedModel.requestedModel,
        fallbackModel: ctx.resolvedModel.fallbackModel,
        fallbackProvider,
        fallbackExternalProvider,
        routingPolicy: agent.routing_policy,
        ollamaBaseUrl: activeHw.ollama_url,
        ollamaConnected: serverState.providerConnectivity.ollama_connected,
        geminiConnected: serverState.providerConnectivity.gemini_connected,
        enableWebSearch: agent.role === 'research_analyst',
        agentName: agent.name,
        agentProperName: agent.proper_name,
        strictFocus: agent.strict_focus,
        strictTopic: agent.strict_topic,
        externalProvider,
        ...agentTools,
        ...(agentTools.toolDeclarations
          ? { onToolStep: (ev: { summary: string }) => sendEvent({ type: 'status', message: ev.summary }) }
          : {}),
        onToken: (chunk: string) => {
          if (!chunk) return;
          accumulated += chunk;
          sendEvent({
            type: 'assistant',
            content: accumulated,
            chunk,
          });
        },
      });

      store.appendAgentHistoryMessage(agent.role, sessionId, 'user', prompt, ownerUserId);
      store.appendAgentHistoryMessage(agent.role, sessionId, 'assistant', result.text, ownerUserId);
      const taskItem = {
        task_id: `tsk_${Date.now()}`,
        session_id: sessionId,
        user_prompt: prompt,
        selected_agents: [agent.role],
        status: 'completed',
        is_completed: true,
        final_summary: result.text,
        execution_mode: result.executionMode,
        requested_model: result.requestedModel,
        model_used: result.modelUsed,
        fallback_occurred: result.fallbackOccurred,
        routing_note: result.routingNote,
        skills_used: ctx.skillsUsed,
        latency_ms: result.latencyMs,
        created_at: nowIso(),
      };
      serverState.tasksList.unshift(taskItem);
      store.upsertTaskRecord(taskItem);

      // O texto já saiu nos eventos de chunk. Reenviar só quando nada foi transmitido.
      if (!accumulated) {
        sendEvent({
          type: 'assistant',
          content: result.text,
          requested_model: result.requestedModel,
          model_used: result.modelUsed,
          fallback_occurred: result.fallbackOccurred,
          routing_note: result.routingNote,
          skills_used: ctx.skillsUsed,
          execution_mode: result.executionMode,
          latency_ms: result.latencyMs,
        });
      }
      sendEvent({
        type: 'final',
        summary: result.text,
        model: result.modelUsed,
        model_used: result.modelUsed,
        requested_model: result.requestedModel,
        fallback_occurred: result.fallbackOccurred,
        routing_note: result.routingNote,
        skills_used: ctx.skillsUsed,
        execution_mode: result.executionMode,
        latency_ms: result.latencyMs,
        task: taskItem,
        agent_role: agent.role,
        session_id: sessionId,
      });
      res.end();
    } catch (err: any) {
      sendEvent({
        type: 'error',
        error: err instanceof Error ? err.message : 'Erro ao transmitir execução do especialista.',
      });
      res.end();
    }
  });

  router.post('/agents/apply-model-recommendations', requireAuth, (req: Request, res: Response) => {
    const raw = Array.isArray(req.body?.assignments) ? req.body.assignments : [];
    let updatedCount = 0;
    for (const item of raw) {
      const role = String(item?.role || '').trim();
      const model = String(item?.model || '').trim();
      if (!role || !model) continue;
      const agent = serverState.agentsList.find((a) => a.role === role);
      if (agent) {
        agent.preferred_model = model;
        agent.updated_at = nowIso();
        updatedCount += 1;
      }
    }
    if (updatedCount > 0) {
      persistStateNamespace(store, 'agents_list', serverState.agentsList);
    }
    res.json({ updated_count: updatedCount });
  });

  router.get('/agents/:role/history', requireAuth, (req: Request, res: Response) => {
    const roleParam = String(req.params.role || '');
    const sessionId = String(req.query.session_id || 'default');
    const ownerUserId = getOwnerUserId(req);
    const messages = store.listAgentHistoryMessages(roleParam, sessionId, ownerUserId);
    res.json({ agent_role: roleParam, session_id: sessionId, messages });
  });

  router.get('/tools', requireAuth, (_req: Request, res: Response) => {
    const legacyTools = [
      { id: 'read_file', name: 'Leitura de Arquivo', category: 'filesystem' },
      { id: 'list_directory', name: 'Exploração de Pastas', category: 'filesystem' },
      { id: 'search_code', name: 'Busca em Código', category: 'filesystem' },
      { id: 'propose_patch', name: 'Proposta de Patch', category: 'filesystem' },
      { id: 'run_tests', name: 'Execução de Testes', category: 'execution' },
      { id: 'run_linter', name: 'Linter Estático', category: 'analysis' },
      { id: 'scan_secrets', name: 'Varredura de Segredos', category: 'security' },
      { id: 'delegate_agent', name: 'Delegação Multi-Agente', category: 'multiagent' },
      { id: 'request_approval', name: 'Solicitação de Aprovação', category: 'security' },
    ];
    // O catálogo agora é gerado a partir do CapabilityManifest (fonte única).
    const controlPlaneTools = capabilityManifest().map((capability) => ({
      id: capability.id,
      name: capability.title,
      category: capability.namespace,
      description: capability.description,
      risk: capability.risk,
      requires_approval: capability.requiresApproval,
      undoable: capability.undoable,
      input_schema: capability.inputSchema,
    }));
    res.json([...legacyTools, ...controlPlaneTools]);
  });

  return router;
}
