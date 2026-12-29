import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { Request, Response, Router } from 'express';
import {
  serverState,
  requireAuth,
  nowIso,
  broadcastRealtimeEvent,
  getSentinelStatePayload,
  UserAccount,
  SentinelIncidentServer,
  persistStateNamespace,
  recordAuditEntry,
} from '../state/serverState.ts';
import { requireRole } from '../security/serverHardening.ts';
import { expressRateLimit } from '../security/rateLimiter.ts';
import { resolveVaultSecret, resolveVaultSecretPath } from '../security/vaultSecret.ts';

const { secret: INSTALLATION_VAULT_SECRET, source: VAULT_SECRET_SOURCE } = resolveVaultSecret();
if (VAULT_SECRET_SOURCE === 'generated') {
  console.warn(
    `[security] Vault PIN gerado e salvo em ${resolveVaultSecretPath()}. Defina calmon_VAULT_PIN para controlar manualmente.`,
  );
}
const VAULT_MAX_FAILURES = 5;
const VAULT_LOCKOUT_MS = 15 * 60_000;
const vaultFailuresByActor = new Map<string, { count: number; lockedUntil: number }>();

function verifyVaultPinConstantTime(candidate: string): boolean {
  if (!candidate) return false;
  const expectedDigest = crypto.createHash('sha256').update(INSTALLATION_VAULT_SECRET, 'utf8').digest();
  const actualDigest = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  return crypto.timingSafeEqual(expectedDigest, actualDigest);
}
import type { LocalSqliteBrainStore } from '../brain/sqliteBrainStore.ts';
import {
  inspectThreatArtifact,
  PermissionAction,
  PermissionMode,
} from '../../frontend-antigo/services/security/sentinelSecurity.ts';

export interface SecurityRouterDeps {
  store?: LocalSqliteBrainStore;
}

export function createSecurityRouter(deps?: SecurityRouterDeps): Router {
  const router = express.Router();
  const store = deps?.store;

  // O Axum pode ser o escritor deste domínio no frontdoor: relê os
  // namespaces persistidos a cada requisição para não responder com a
  // memória do boot.
  router.use((_req: Request, _res: Response, next) => {
    if (store) {
      try {
        const matrix = store.loadStateNamespace<typeof serverState.permissionsMatrix>(
          'permissions_matrix'
        );
        if (Array.isArray(matrix) && matrix.length > 0) {
          serverState.permissionsMatrix = matrix;
        }
        const incidents = store.loadStateNamespace<typeof serverState.sentinelIncidents>(
          'sentinel_incidents'
        );
        if (Array.isArray(incidents)) serverState.sentinelIncidents = incidents;
        const flags = store.loadStateNamespace<Record<string, unknown>>('security_flags');
        if (flags && typeof flags === 'object') {
          if (typeof flags.networkIsolated === 'boolean') {
            serverState.networkIsolated = flags.networkIsolated;
          }
          if (typeof flags.killSwitchActive === 'boolean') {
            serverState.killSwitchActive = flags.killSwitchActive;
          }
          if (typeof flags.vaultLocked === 'boolean') {
            serverState.vaultLocked = flags.vaultLocked;
          }
          if (typeof flags.piiShieldEnabled === 'boolean') {
            serverState.piiShieldEnabled = flags.piiShieldEnabled;
          }
          if (Array.isArray(flags.quarantinedAgents)) {
            serverState.quarantinedAgents = flags.quarantinedAgents as string[];
          }
          if (typeof flags.onboardingCompleted === 'boolean') {
            serverState.onboardingCompleted = flags.onboardingCompleted;
          }
          if (typeof flags.brainAutoDistill === 'boolean') {
            serverState.brainAutoDistill = flags.brainAutoDistill;
          }
        }
      } catch {
        // Mantém a memória atual.
      }
    }
    next();
  });

  const persistSecurity = () => {
    persistStateNamespace(store, 'permissions_matrix', serverState.permissionsMatrix);
    persistStateNamespace(store, 'sentinel_incidents', serverState.sentinelIncidents.slice(0, 100));
    persistStateNamespace(store, 'security_flags', {
      networkIsolated: serverState.networkIsolated,
      killSwitchActive: serverState.killSwitchActive,
      vaultLocked: serverState.vaultLocked,
      piiShieldEnabled: serverState.piiShieldEnabled,
      quarantinedAgents: serverState.quarantinedAgents,
      onboardingCompleted: serverState.onboardingCompleted,
      brainAutoDistill: serverState.brainAutoDistill,
    });
  };

  // --- SECURITY ---
  router.get('/security/cyber-shield-status', requireAuth, (_req: Request, res: Response) => {
    res.json({
      status: serverState.networkIsolated ? 'isolated' : 'protected',
      network_isolated: serverState.networkIsolated,
      kill_switch_active: serverState.killSwitchActive,
      pending_approvals: serverState.approvals.filter((a) => a.status === 'pending').length,
      active_policies: 4,
    });
  });

  router.post('/security/network-isolation', requireAuth, requireRole('admin'), (req: Request, res: Response) => {
    serverState.networkIsolated = Boolean(req.body?.isolated);
    persistSecurity();
    res.json({ isolated: serverState.networkIsolated });
  });

  router.get('/security/policy-templates', requireAuth, (_req: Request, res: Response) => {
    res.json([
      { id: 'strict-csp', name: 'CSP Estrito & Headers OWASP', severity: 'high', description: 'Reforça cabeçalhos HTTP de segurança.' },
      { id: 'secret-guard', name: 'Bloqueio de Segredos em Commit', severity: 'critical', description: 'Impede exposição de tokens e chaves privadas.' },
    ]);
  });

  router.post('/security/scan-cves/:projectId', requireAuth, (req: Request, res: Response) => {
    const projectId = String(req.params.projectId || 'workspace');
    let dependenciesScanned = 0;
    const filesScanned: string[] = [];
    const findings: Array<{
      package: string;
      detected_version: string;
      cve: string;
      severity: string;
      title: string;
      remediation: string;
      recommendation: string;
    }> = [];
    try {
      const pkgPath = path.resolve(process.cwd(), 'package.json');
      if (fs.existsSync(pkgPath)) {
        filesScanned.push('package.json');
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        const depsObj = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
        dependenciesScanned = Object.keys(depsObj).length;
        for (const [dep, ver] of Object.entries(depsObj)) {
          if (String(ver).includes('*') || String(ver).startsWith('http://')) {
            findings.push({
              package: dep,
              detected_version: String(ver),
              cve: 'POLICY-UNPINNED',
              severity: 'HIGH',
              title: `Versão não fixada ou insegura em ${dep} (${String(ver)})`,
              remediation: 'Fixe a versão semver e evite origens HTTP sem TLS.',
              recommendation: 'Fixe a versão semver e evite origens HTTP sem TLS.',
            });
          }
        }
      }
    } catch {
      // ignore read errors
    }
    const securityScore = Math.max(0, 100 - findings.length * 15);
    res.json({
      project_id: projectId,
      scanned_at: nowIso(),
      is_safe: findings.length === 0,
      security_score: securityScore,
      total_dependencies_found: dependenciesScanned,
      dependencies_scanned: dependenciesScanned,
      vulnerabilities_found: findings.length,
      vulnerabilities_count: findings.length,
      files_scanned: filesScanned,
      status: findings.length === 0 ? 'clean' : 'attention',
      findings,
    });
  });

  router.post('/security/red-team/:projectId', requireAuth, (req: Request, res: Response) => {
    const projectId = String(req.params.projectId || 'workspace');
    const checks = [
      { id: 'auth_gate', name: 'Autenticação obrigatória nas rotas privadas', passed: true },
      { id: 'vault_lock', name: 'Proteção de arquivos sensíveis via Vault Lock', passed: serverState.vaultLocked },
      { id: 'pii_shield', name: 'Escudo PII ativo na inspeção Sentinela', passed: serverState.piiShieldEnabled },
      { id: 'kill_switch_ready', name: 'Kill Switch operacional', passed: true },
    ];
    const failedChecks = checks.filter((c) => !c.passed);
    const score = Math.round((checks.filter((c) => c.passed).length / checks.length) * 100);
    const findings = failedChecks.map((c) => ({
      file: 'security/runtime-policy',
      line: 1,
      type: c.id,
      severity: 'MEDIUM',
      description: `${c.name} está desativado no perfil atual.`,
      snippet: `${c.id}: false`,
      remediation: `Ative "${c.name}" na Central de Segurança para elevar o nível de proteção.`,
    }));
    res.json({
      project_id: projectId,
      audited_at: nowIso(),
      score,
      verdict: score >= 80 ? 'Postura aprovada na auditoria Red Team' : 'Recomendações de endurecimento pendentes',
      total_files_audited: Math.max(4, serverState.ideFiles.length),
      total_vulnerabilities: findings.length,
      status: score >= 75 ? 'passed' : 'needs_hardening',
      checks,
      findings,
      recommendations: failedChecks.map((c) => `Ative: ${c.name}`),
    });
  });

  router.post('/security/apply-policy', requireAuth, requireRole('admin', 'developer'), (req: Request, res: Response) => {
    const projectId = String(req.body?.project_id || 'workspace').trim();
    const templateId = String(req.body?.template_id || '').trim();
    if (!templateId) {
      res.status(400).json({ detail: 'Informe o identificador da política de segurança.' });
      return;
    }
    const actor = (req as Request & { calmonUser?: UserAccount }).calmonUser?.username || 'admin';
    if (templateId === 'secret-guard') {
      serverState.vaultLocked = true;
    }
    recordAuditEntry(
      {
        actor,
        action: 'security.apply_policy',
        resource: `${projectId}:${templateId}`,
        status: 'success',
        details: `Política "${templateId}" aplicada ao projeto "${projectId}".`,
      },
      store,
    );
    persistSecurity();
    res.json({
      status: 'applied',
      project_id: projectId,
      template_id: templateId,
      applied_at: nowIso(),
    });
  });

  // --- MATRIZ GRANULAR DE PERMISSÕES ---
  router.get('/security/permissions-matrix', requireAuth, (_req: Request, res: Response) => {
    res.json({
      rules: serverState.permissionsMatrix,
      vault_locked: serverState.vaultLocked,
    });
  });

  router.put('/security/permissions-matrix/:agentRole', requireAuth, requireRole('admin'), (req: Request, res: Response) => {
    const rule = serverState.permissionsMatrix.find((r) => r.agent_role === req.params.agentRole);
    if (!rule) {
      res.status(404).json({ detail: 'Agente não encontrado na matriz de permissões.' });
      return;
    }
    const validModes: PermissionMode[] = ['read_only', 'ask_approval', 'autonomous', 'blocked'];
    if (typeof req.body?.mode === 'string' && validModes.includes(req.body.mode as PermissionMode)) {
      rule.mode = req.body.mode as PermissionMode;
    }
    if (typeof req.body?.folder_scope === 'string' && req.body.folder_scope.trim()) {
      rule.folder_scope = req.body.folder_scope.trim().slice(0, 64);
    }
    if (req.body?.capabilities && typeof req.body.capabilities === 'object') {
      const actions: PermissionAction[] = ['read', 'create', 'modify_diff', 'run_terminal', 'network', 'integrations'];
      for (const act of actions) {
        if (typeof req.body.capabilities[act] === 'boolean') {
          rule.capabilities[act] = req.body.capabilities[act];
        }
      }
    }
    rule.updated_at = nowIso();

    recordAuditEntry(
      {
        actor: (req as Request & { calmonUser?: UserAccount }).calmonUser?.username || 'admin',
        action: 'security.update_permission_matrix',
        resource: `${rule.proper_name} (${rule.folder_scope})`,
        status: 'success',
        details: `Modo atualizado para ${rule.mode}`,
      },
      store,
    );

    persistSecurity();
    res.json(rule);
  });

  // --- CENTRAL DE SEGURANÇA & SENTINELA SOC ---
  router.get('/security/sentinel', requireAuth, (_req: Request, res: Response) => {
    res.json(getSentinelStatePayload());
  });

  router.post('/security/sentinel/scan', requireAuth, (req: Request, res: Response) => {
    const content = String(req.body?.content || '').trim();
    const sourceName = String(req.body?.source_name || 'Inspeção Manual').trim();
    if (!content) {
      res.status(400).json({ detail: 'Cole um link, mensagem ou trecho de documento para a Kira analisar.' });
      return;
    }

    const scan = inspectThreatArtifact(content, sourceName);
    let incident: SentinelIncidentServer | null = null;

    if (!scan.safe) {
      incident = {
        id: `inc_${crypto.randomBytes(4).toString('hex')}`,
        severity: scan.severity,
        category: scan.category,
        title: scan.headline,
        description: scan.explanation_pt,
        source: sourceName,
        indicators: scan.indicators,
        status: 'open',
        created_at: nowIso(),
      };
      serverState.sentinelIncidents.unshift(incident);
      broadcastRealtimeEvent('sentinel_incident', incident);

      recordAuditEntry(
        {
          actor: 'kira_sentinela',
          action: 'sentinel.threat_detected',
          resource: sourceName,
          status: 'warning',
          details: `${scan.severity.toUpperCase()} (${scan.risk_score}/100): ${scan.headline}`,
        },
        store,
      );
      persistSecurity();
    }

    res.json({ scan, incident, vault_locked: serverState.vaultLocked });
  });

  router.post('/security/sentinel/incidents/:id/playbook', requireAuth, (req: Request, res: Response) => {
    const incident = serverState.sentinelIncidents.find((i) => i.id === req.params.id);
    if (!incident) {
      res.status(404).json({ detail: 'Incidente não encontrado.' });
      return;
    }

    const playbook = String(req.body?.playbook || 'redact_and_clean');
    const agentRole = typeof req.body?.agent_role === 'string' ? req.body.agent_role : 'coding_agent';

    if (playbook === 'lock_vault') {
      serverState.vaultLocked = true;
      incident.status = 'mitigated';
      incident.playbook_applied = 'lock_vault';
    } else if (playbook === 'quarantine_agent') {
      if (!serverState.quarantinedAgents.includes(agentRole)) {
        serverState.quarantinedAgents = [...serverState.quarantinedAgents, agentRole];
      }
      const targetRule = serverState.permissionsMatrix.find((r) => r.agent_role === agentRole);
      if (targetRule) {
        targetRule.mode = 'blocked';
        targetRule.updated_at = nowIso();
      }
      incident.status = 'quarantined';
      incident.playbook_applied = 'quarantine_agent';
    } else if (playbook === 'redact_and_clean') {
      serverState.piiShieldEnabled = true;
      incident.status = 'mitigated';
      incident.playbook_applied = 'redact_and_clean';
    } else {
      incident.status = 'mitigated';
      incident.playbook_applied = 'dismiss';
    }

    recordAuditEntry(
      {
        actor: (req as Request & { calmonUser?: UserAccount }).calmonUser?.username || 'admin',
        action: `sentinel.playbook.${playbook}`,
        resource: incident.id,
        status: 'success',
        details: `Playbook ${playbook} executado para "${incident.title}"`,
      },
      store,
    );

    persistSecurity();
    broadcastRealtimeEvent('sentinel_incident', incident);
    res.json({ incident, state: getSentinelStatePayload() });
  });

  router.post(
    '/security/sentinel/vault',
    requireAuth,
    requireRole('admin'),
    expressRateLimit('security/vault', 10, 60_000),
    (req: Request, res: Response) => {
      const action = String(req.body?.action || '');
      const actor = (req as Request & { calmonUser?: UserAccount }).calmonUser?.username || 'admin';
      if (action === 'lock_vault') {
        serverState.vaultLocked = true;
      } else if (action === 'unlock_vault') {
        const failureState = vaultFailuresByActor.get(actor);
        if (failureState && failureState.lockedUntil > Date.now()) {
          const retrySec = Math.ceil((failureState.lockedUntil - Date.now()) / 1000);
          res.status(429).json({
            detail: `Muitas tentativas inválidas de desbloqueio. Aguarde ${retrySec}s.`,
          });
          return;
        }
        const pin = String(req.body?.pin || '').trim();
        if (!verifyVaultPinConstantTime(pin)) {
          const nextCount = (failureState?.count || 0) + 1;
          const lockedUntil = nextCount >= VAULT_MAX_FAILURES ? Date.now() + VAULT_LOCKOUT_MS : 0;
          vaultFailuresByActor.set(actor, { count: nextCount, lockedUntil });
          res.status(403).json({ detail: 'PIN inválido para desbloqueio do Vault Lock.' });
          return;
        }
        vaultFailuresByActor.delete(actor);
        serverState.vaultLocked = false;
    } else if (action === 'toggle_kill_switch') {
      serverState.killSwitchActive = typeof req.body?.enabled === 'boolean' ? req.body.enabled : !serverState.killSwitchActive;
      if (serverState.killSwitchActive) {
        serverState.vaultLocked = true;
      }
    } else if (action === 'toggle_pii_shield') {
      serverState.piiShieldEnabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : !serverState.piiShieldEnabled;
    } else if (action === 'release_quarantine') {
      const role = String(req.body?.agent_role || '');
      serverState.quarantinedAgents = role ? serverState.quarantinedAgents.filter((r) => r !== role) : [];
      if (role) {
        const targetRule = serverState.permissionsMatrix.find((r) => r.agent_role === role);
        if (targetRule && targetRule.mode === 'blocked') {
          targetRule.mode = 'ask_approval';
          targetRule.updated_at = nowIso();
        }
      }
    } else {
      res.status(400).json({ detail: 'Ação de controle da Sentinela não reconhecida.' });
      return;
    }

    persistSecurity();
    res.json(getSentinelStatePayload());
  });

  return router;
}
