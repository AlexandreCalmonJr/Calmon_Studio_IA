import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRightLeft,
  ArrowUpCircle,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  Clock,
  Code2,
  Cpu,
  Database,
  Download,
  HardDrive,
  Layers,
  Loader2,
  Package,
  Plug,
  Plus,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  Upload,
  Wifi,
} from 'lucide-react';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { notify } from '../../shared/common/Toast';
import { Badge, Button, Input, Select, Skeleton } from '../../components/ui';
import {
  EmptyState,
  FormField,
  Grid,
  Page,
  PageHeader,
  Section,
  Toolbar,
} from '../../components/ui/layout';
import { emitAppEvent } from '../../shared/state/appBus';
import { usePollingWhileVisible } from '../../hooks/usePollingWhileVisible';
import {
  buildDualModeServerArtifacts,
  DEFAULT_DEPLOYMENT_OPTIONS,
  UNIFIED_API_ROUTE_MAP,
  type BrainConnectionProfile,
  type BrainDeploymentOptions,
  type BrainMode,
  type GeneratedServerArtifact,
} from '../../services/brain/brainArchitectureEngine';
import { BrainDualModePanel } from './BrainDualModePanel';
import { BrainApiMapPanel, BrainFilesPanel } from './BrainFilesAndApiPanel';
import {
  activateBrainProfileApi,
  addBrainProfileApi,
  createSqliteBackupApi,
  downloadDualModeBundleZipApi,
  exportBrainPackApi,
  fetchBrainInfoApi,
  fetchBrainProfilesApi,
  fetchBrainSchemaApi,
  importBrainPackApi,
  pingBrainProfileApi,
  previewDualModeBundleApi,
  removeBrainProfileApi,
  type BrainInfoResponse,
  type BrainSchemaResponse,
} from '../../services/api/brainServer';
import {
  fetchModulePacks,
  fetchPackageUpdatesStatus,
  PACKS_UPDATED_EVENT,
  PACK_UPDATES_CHANGED_EVENT,
  type ModulePacksPayload,
  type VersionCheckReport,
} from '../../services/api/packs';
import type { ModulePackWithState } from '../../services/store/modulePackEngine';
import {
  evaluateSyncFreshness,
  reconcileLocalPacksWithServerMetadata,
  type SyncFreshnessState,
  type UpdateBadgeState,
} from '../../services/store/packageVersionEngine';

import { BrainMemoryPanel } from './BrainMemoryPanel';
import { BrainPythonLanesPanel } from './BrainPythonLanesPanel';
import { BrainMcpPanel } from './BrainMcpPanel';
import { BrainUpdatesPanel } from './BrainUpdatesPanel';
import { BrainInfraRuntimePanel } from './BrainInfraRuntimePanel';
import { hubStore } from '../../services/store/hubStore';
import styles from './BrainServerHubView.module.css';

type BrainHubTab =
  | 'multi_brain'
  | 'infra_runtime'
  | 'updates'
  | 'memory_hybrid'
  | 'python_lanes'
  | 'mcp_gateway'
  | 'dual_mode'
  | 'files'
  | 'api_map';

interface BrainServerHubViewProps {
  onNavigate?: (tab: string) => void;
  canManagePacks?: boolean;
}

const MODE_BADGE_MAP: Record<
  BrainMode,
  { label: string; tone: 'success' | 'info' | 'warning' }
> = {
  local_sqlite: { label: 'Local · SQLite (Sem Docker)', tone: 'success' },
  docker_postgres: { label: 'Docker · PostgreSQL + pgvector', tone: 'info' },
  cloud: { label: 'Remoto · HTTPS Seguro', tone: 'warning' },
};

const METHOD_COLORS: Record<string, { color: string; bg: string }> = {
  GET: { color: 'var(--success-text)', bg: 'var(--success-soft)' },
  POST: { color: 'var(--warning-text)', bg: 'var(--warning-soft)' },
  PUT: { color: 'var(--info-text)', bg: 'var(--info-soft)' },
  DELETE: { color: 'var(--danger-text)', bg: 'var(--danger-soft)' },
};

export const BrainServerHubView: React.FC<BrainServerHubViewProps> = ({
  onNavigate,
  canManagePacks = false,
}) => {
  const { assistantName } = useAssistantIdentity();
  const [activeTab, setActiveTab] = useState<BrainHubTab>('multi_brain');

  // Estado Multi-Cérebros
  const [brainInfo, setBrainInfo] = useState<BrainInfoResponse | null>(null);
  const [profiles, setProfiles] = useState<BrainConnectionProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>('brain_local_primary');
  const [loadingBrains, setLoadingBrains] = useState<boolean>(true);
  const [busyProfileId, setBusyProfileId] = useState<string | null>(null);

  // Verificação de Versões: compara pacotes locais vs. metadados do servidor
  const [localPacks, setLocalPacks] = useState<ModulePackWithState[]>([]);
  const [serverUpdatesReport, setServerUpdatesReport] = useState<VersionCheckReport | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState<boolean>(true);
  const [lastSuccessfulSyncAt, setLastSuccessfulSyncAt] = useState<string | null>(null);
  const [syncClockMs, setSyncClockMs] = useState<number>(() => Date.now());
  const versionCheckSeqRef = useRef<number>(0);

  // Formulário Novo Cérebro
  const [newName, setNewName] = useState<string>('');
  const [newUrl, setNewUrl] = useState<string>('');
  const [newMode, setNewMode] = useState<BrainMode>('docker_postgres');
  const [newDescription, setNewDescription] = useState<string>('');
  const [addingBrain, setAddingBrain] = useState<boolean>(false);

  // Migração .calmon-pack & Backup SQLite
  const [exportingPack, setExportingPack] = useState<boolean>(false);
  const [importingPack, setImportingPack] = useState<boolean>(false);
  const [creatingBackup, setCreatingBackup] = useState<boolean>(false);
  const [schemaInfo, setSchemaInfo] = useState<BrainSchemaResponse | null>(null);
  const packInputRef = useRef<HTMLInputElement | null>(null);

  // Configurador Dual-Mode & Arquivos do Servidor
  const [deployOpts, setDeployOpts] = useState<BrainDeploymentOptions>({
    ...DEFAULT_DEPLOYMENT_OPTIONS,
    assistantName: assistantName || 'Calmon IA',
  });
  const [serverFiles, setServerFiles] = useState<GeneratedServerArtifact[]>(() =>
    buildDualModeServerArtifacts(DEFAULT_DEPLOYMENT_OPTIONS)
  );
  const [selectedFilePath, setSelectedFilePath] = useState<string>('docker-compose.yml');
  const [zipSizeBytes, setZipSizeBytes] = useState<number>(0);
  const [downloadingZip, setDownloadingZip] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Filtro da Aba Mapa da API
  const [apiSearch, setApiSearch] = useState<string>('');

  const { report: updatesReport, badgeState: updateBadgeState } = useMemo<{
    report: VersionCheckReport | null;
    badgeState: UpdateBadgeState;
  }>(
    () =>
      reconcileLocalPacksWithServerMetadata({
        localPacks,
        serverReport: serverUpdatesReport,
        serverBrainVersion: brainInfo?.version || null,
      }),
    [localPacks, serverUpdatesReport, brainInfo?.version]
  );

  const syncFreshness = useMemo<SyncFreshnessState>(
    () => evaluateSyncFreshness(lastSuccessfulSyncAt, syncClockMs),
    [lastSuccessfulSyncAt, syncClockMs]
  );

  // Atualiza apenas o relógio local a cada 30s para indicar frescor sem disparar novo fetch.
  // Pausa com a página oculta e recalcula ao voltar.
  usePollingWhileVisible(() => setSyncClockMs(Date.now()), 30_000, { refreshOnResume: true });

  const loadUpdatesStatus = async (silent = false) => {
    const seq = ++versionCheckSeqRef.current;
    if (!silent) {
      setCheckingUpdates(true);
    }
    try {
      const [localPayload, serverReport] = await Promise.all([
        fetchModulePacks().catch(() => null),
        fetchPackageUpdatesStatus(),
      ]);
      if (seq !== versionCheckSeqRef.current) return;
      if (localPayload?.packs) {
        setLocalPacks(localPayload.packs);
      }
      setServerUpdatesReport(serverReport);
      const syncedAt = serverReport.summary?.checked_at || new Date().toISOString();
      setLastSuccessfulSyncAt(syncedAt);
      setSyncClockMs(Date.now());
    } catch (err: any) {
      if (seq === versionCheckSeqRef.current && !silent) {
        notify(err?.message || 'Não foi possível verificar versões de pacotes e agentes.', 'error');
      }
    } finally {
      if (seq === versionCheckSeqRef.current) {
        setCheckingUpdates(false);
      }
    }
  };

  const loadAllBrainState = async () => {
    const seq = ++versionCheckSeqRef.current;
    setLoadingBrains(true);
    try {
      const [info, profs, schema, localPayload, serverReport] = await Promise.all([
        hubStore.fetch('brain_info', () => fetchBrainInfoApi(), { ttlMs: 12_000 }),
        hubStore.fetch('brain_profiles', () => fetchBrainProfilesApi(), { ttlMs: 12_000 }),
        fetchBrainSchemaApi().catch(() => null),
        fetchModulePacks().catch(() => null),
        fetchPackageUpdatesStatus().catch(() => null),
      ]);
      if (seq !== versionCheckSeqRef.current) return;
      setBrainInfo(info);
      setProfiles(profs.profiles);
      setActiveProfileId(profs.activeProfileId);
      if (schema) setSchemaInfo(schema);
      if (localPayload?.packs) setLocalPacks(localPayload.packs);
      if (serverReport) {
        setServerUpdatesReport(serverReport);
        setLastSuccessfulSyncAt(serverReport.summary?.checked_at || new Date().toISOString());
        setSyncClockMs(Date.now());
      }
    } catch (err: any) {
      notify(err?.message || 'Não foi possível carregar os Cérebros conectados.', 'error');
    } finally {
      if (seq === versionCheckSeqRef.current) {
        setLoadingBrains(false);
        setCheckingUpdates(false);
      }
    }
  };

  useEffect(() => {
    void loadAllBrainState();
  }, []);

  useEffect(() => {
    const onUpdatesChanged = (event: Event) => {
      const custom = event as CustomEvent<VersionCheckReport>;
      if (custom.detail?.summary) {
        setServerUpdatesReport(custom.detail);
        setLastSuccessfulSyncAt(custom.detail.summary.checked_at || new Date().toISOString());
        setSyncClockMs(Date.now());
      } else {
        void loadUpdatesStatus(true);
      }
    };
    const onPacksUpdated = (event: Event) => {
      const custom = event as CustomEvent<ModulePacksPayload>;
      if (Array.isArray(custom.detail?.packs)) {
        setLocalPacks(custom.detail.packs);
      }
      void loadUpdatesStatus(true);
    };
    window.addEventListener(PACK_UPDATES_CHANGED_EVENT, onUpdatesChanged);
    window.addEventListener(PACKS_UPDATED_EVENT, onPacksUpdated);
    return () => {
      window.removeEventListener(PACK_UPDATES_CHANGED_EVENT, onUpdatesChanged);
      window.removeEventListener(PACKS_UPDATED_EVENT, onPacksUpdated);
    };
  }, []);

  useEffect(() => {
    const generated = buildDualModeServerArtifacts(deployOpts);
    setServerFiles(generated);
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const preview = await previewDualModeBundleApi(deployOpts);
        if (!cancelled) {
          setServerFiles(preview.files);
          setZipSizeBytes(preview.zip_size_bytes);
        }
      } catch {
        // Fallback local já está populado
      }
    }, 240);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [deployOpts]);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) || profiles[0] || null,
    [profiles, activeProfileId]
  );

  const activeFile = useMemo(
    () => serverFiles.find((f) => f.path === selectedFilePath) || serverFiles[0] || null,
    [serverFiles, selectedFilePath]
  );

  const filteredApiRoutes = useMemo(() => {
    const q = apiSearch.trim().toLowerCase();
    if (!q) return UNIFIED_API_ROUTE_MAP;
    return UNIFIED_API_ROUTE_MAP.filter(
      (r) =>
        r.path.toLowerCase().includes(q) ||
        r.summary.toLowerCase().includes(q) ||
        r.group.toLowerCase().includes(q) ||
        r.method.toLowerCase().includes(q)
    );
  }, [apiSearch]);

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      notify('Copiado para a área de transferência.', 'success');
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      notify('Não foi possível copiar automaticamente.', 'error');
    }
  };

  const handleActivateProfile = async (profile: BrainConnectionProfile) => {
    setBusyProfileId(profile.id);
    try {
      const res = await activateBrainProfileApi(profile.id);
      setProfiles(res.profiles);
      setActiveProfileId(res.activeProfileId);
      emitAppEvent('calmon:brain-switched', {
        id: res.active.id,
        name: res.active.name,
        mode: res.active.mode,
      });
      hubStore.invalidate('brain_info');
      hubStore.invalidate('brain_profiles');
      const info = await hubStore.fetch('brain_info', () => fetchBrainInfoApi(), { force: true });
      setBrainInfo(info);
      void loadUpdatesStatus(true);
      notify(`Conectado ao Cérebro "${res.active.name}" com sucesso!`, 'success');
    } catch (err: any) {
      notify(err?.message || 'Falha ao alternar o Cérebro.', 'error');
    } finally {
      setBusyProfileId(null);
    }
  };

  const handlePingProfile = async (profile: BrainConnectionProfile) => {
    setBusyProfileId(profile.id);
    try {
      const res = await pingBrainProfileApi(profile.id);
      setProfiles(res.profiles);
      notify(res.detail, res.profile.status === 'online' ? 'success' : 'info');
    } catch (err: any) {
      notify(err?.message || 'Não foi possível testar a conexão.', 'error');
    } finally {
      setBusyProfileId(null);
    }
  };

  const handleRemoveProfile = async (profile: BrainConnectionProfile) => {
    setBusyProfileId(profile.id);
    try {
      const res = await removeBrainProfileApi(profile.id);
      setProfiles(res.profiles);
      setActiveProfileId(res.activeProfileId);
      notify(`Cérebro "${profile.name}" removido da lista.`, 'info');
    } catch (err: any) {
      notify(err?.message || 'Não foi possível remover este Cérebro.', 'error');
    } finally {
      setBusyProfileId(null);
    }
  };

  const handleAddProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newUrl.trim()) {
      notify('Informe o nome amigável e o endereço do servidor do Cérebro.', 'error');
      return;
    }
    setAddingBrain(true);
    try {
      const res = await addBrainProfileApi({
        name: newName.trim(),
        baseUrl: newUrl.trim(),
        mode: newMode,
        description: newDescription.trim() || undefined,
      });
      setProfiles(res.profiles);
      setActiveProfileId(res.activeProfileId);
      setNewName('');
      setNewUrl('');
      setNewDescription('');
      notify(`Cérebro "${res.created.name}" adicionado ao seu gerenciador!`, 'success');
    } catch (err: any) {
      notify(err?.message || 'Não foi possível cadastrar este Cérebro.', 'error');
    } finally {
      setAddingBrain(false);
    }
  };

  const handleExportPack = async () => {
    setExportingPack(true);
    try {
      const pack = await exportBrainPackApi();
      const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `calmon-brain-pack-${new Date().toISOString().slice(0, 10)}.calmon-pack.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify(
        `Pacote exportado (${pack.agents.length} agentes, ${pack.skills.length} habilidades, ${pack.workflows.length} fluxos e ${pack.knowledge.length} documentos).`,
        'success'
      );
    } catch (err: any) {
      notify(err?.message || 'Falha ao exportar pacote do Cérebro.', 'error');
    } finally {
      setExportingPack(false);
    }
  };

  const handleImportPackFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportingPack(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await importBrainPackApi(parsed);
      notify(res.message, 'success');
      await loadAllBrainState();
    } catch (err: any) {
      notify(err?.message || 'Arquivo .calmon-pack inválido ou corrompido.', 'error');
    } finally {
      setImportingPack(false);
      if (packInputRef.current) {
        packInputRef.current.value = '';
      }
    }
  };

  const handleCreateSqliteBackup = async () => {
    setCreatingBackup(true);
    try {
      const res = await createSqliteBackupApi();
      notify(res.message, 'success');
      await loadAllBrainState();
    } catch (err: any) {
      notify(err?.message || 'Não foi possível criar o backup SQLite.', 'error');
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleDownloadBundleZip = async () => {
    setDownloadingZip(true);
    try {
      await downloadDualModeBundleZipApi(deployOpts);
      notify('Pacote completo do Servidor Dual-Mode (.zip) baixado com sucesso!', 'success');
    } catch (err: any) {
      notify(err?.message || 'Falha ao baixar pacote do servidor.', 'error');
    } finally {
      setDownloadingZip(false);
    }
  };

  return (
    <Page width="wide">
      <PageHeader
        icon={<Server size={18} aria-hidden="true" />}
        title="Cérebro Poliglota & Servidor (Node 22 + Python 3.11 + Go + SQLite Híbrido)"
        subtitle={
          <>
            Rode <strong>local-first em SQLite WAL + FTS5 + vetores</strong> com memória editável em
            Markdown (<code>SOUL.md</code> / <code>MEMORY.md</code>),{' '}
            <strong>Worker Python 3.11 ao vivo</strong>, filas seriais por sessão,{' '}
            <strong>Gateway MCP nativo</strong> e <strong>Serviço Go (Gateway + Crawler)</strong> no
            pacote Docker/VPS.
          </>
        }
        meta={[
          `${serverFiles.length} arquivos reais`,
          zipSizeBytes > 0 ? `${(zipSizeBytes / 1024).toFixed(1)} KB` : 'Node + Python + Go',
          'API /api/v1',
        ]}
        actions={
          <Button
            type="button"
            disabled={downloadingZip}
            onClick={() => void handleDownloadBundleZip()}
            variant="primary"
          >
            {downloadingZip ? (
              <Loader2 size={16} className="spin" aria-hidden="true" />
            ) : (
              <Download size={16} aria-hidden="true" />
            )}
            <span>{downloadingZip ? 'Empacotando...' : 'Baixar Stack Poliglota (.zip)'}</span>
          </Button>
        }
      />

      <Toolbar label="Status do Cérebro e atualizações" className={styles.statusToolbar}>
        <button
          type="button"
          onClick={() => setActiveTab('updates')}
          data-testid="brain-updates-badge"
          data-has-updates={updateBadgeState.hasUpdates}
          className={styles.updateBadge}
        >
          <ArrowUpCircle size={15} aria-hidden="true" />
          <span>
            {checkingUpdates && !updatesReport
              ? 'Verificando versões...'
              : updateBadgeState.hasUpdates
                ? `${updateBadgeState.totalUpdatesAvailable} atualização(ões) disponível(is) (${updateBadgeState.outdatedPackagesCount} pacote · ${updateBadgeState.outdatedAgentsCount} agente)`
                : 'Pacotes e agentes atualizados'}
          </span>
        </button>

        {canManagePacks && onNavigate && updateBadgeState.hasUpdates && (
          <Button
            type="button"
            onClick={() => onNavigate('pack_studio')}
            data-testid="brain-hero-pack-studio-btn"
            variant="secondary"
            size="sm"
          >
            <Package size={13} aria-hidden="true" />
            <span>Aplicar no Estúdio de Pacotes</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </Button>
        )}

        <div
          data-testid="brain-last-sync-indicator"
          data-sync-level={syncFreshness.level}
          title={
            syncFreshness.lastSyncAt
              ? `Última sincronização bem-sucedida em ${new Date(syncFreshness.lastSyncAt).toLocaleString('pt-BR')} (${syncFreshness.statusLabel})`
              : 'Nenhuma sincronização concluída nesta sessão'
          }
          className={styles.syncIndicator}
        >
          <span className={styles.syncDot} aria-hidden="true" />
          <Clock size={13} aria-hidden="true" className={styles.syncClock} />
          <span>
            Última sincronização:{' '}
            <strong className={styles.syncTime}>{syncFreshness.formattedTime}</strong>
          </span>
          <span className={styles.syncSeparator} aria-hidden="true">
            ·
          </span>
          <span>{syncFreshness.relativeLabel}</span>
          {syncFreshness.level === 'stale' && (
            <span className={styles.syncStaleChip}>Desatualizado</span>
          )}
        </div>
      </Toolbar>

      <Toolbar label="Seções de Cérebros e Servidor" className={styles.tabsToolbar}>
        <div role="tablist" aria-label="Seções de Cérebros e Servidor" className={styles.tabs}>
          {[
            { id: 'multi_brain' as const, label: `Meus Cérebros (${profiles.length})`, icon: ArrowRightLeft, badgeCount: 0 },
            { id: 'infra_runtime' as const, label: 'Infra, Sandbox & Canais 24/7', icon: ShieldCheck, badgeCount: 0 },
            {
              id: 'updates' as const,
              label: 'Versões & Updates',
              icon: ArrowUpCircle,
              badgeCount: updateBadgeState.totalUpdatesAvailable,
            },
            { id: 'memory_hybrid' as const, label: 'Memória & Markdown', icon: BookOpen, badgeCount: 0 },
            { id: 'python_lanes' as const, label: 'Worker Python & Filas', icon: Cpu, badgeCount: 0 },
            { id: 'mcp_gateway' as const, label: 'Gateway MCP', icon: Plug, badgeCount: 0 },
            { id: 'dual_mode' as const, label: 'Local vs. Docker Poliglota', icon: Layers, badgeCount: 0 },
            { id: 'files' as const, label: `Arquivos do Servidor (${serverFiles.length})`, icon: Code2, badgeCount: 0 },
            { id: 'api_map' as const, label: 'Mapa da API (/api/v1) & Banco', icon: Database, badgeCount: 0 },
          ].map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`brain-tab-${tab.id}`}
                aria-selected={isActive}
                aria-controls="brain-tabpanel"
                data-active={isActive}
                onClick={() => setActiveTab(tab.id)}
                className={styles.tab}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{tab.label}</span>
                {tab.badgeCount > 0 && (
                  <span data-testid="brain-updates-tab-badge" className={styles.tabBadge}>
                    {tab.badgeCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </Toolbar>

      <div
        id="brain-tabpanel"
        role="tabpanel"
        aria-labelledby={`brain-tab-${activeTab}`}
        className={styles.tabPanel}
      >
        {/* ABA INFRAESTRUTURA PLUGÁVEL, SANDBOX, MCP RUNTIME & CANAIS 24/7 */}
        {activeTab === 'infra_runtime' && <BrainInfraRuntimePanel />}

        {/* ABA DE VERIFICAÇÃO DE VERSÕES E UPDATES */}
        {activeTab === 'updates' && (
          <BrainUpdatesPanel
            report={updatesReport}
            loading={checkingUpdates}
            canManagePacks={canManagePacks}
            syncFreshness={syncFreshness}
            onRefresh={() => void loadUpdatesStatus(false)}
            onOpenPackStudio={onNavigate ? () => onNavigate('pack_studio') : undefined}
          />
        )}

        {/* NOVAS ABAS POLIGLOTAS: MEMÓRIA MARKDOWN/HÍBRIDA, WORKER PYTHON/FILAS & GATEWAY MCP */}
        {activeTab === 'memory_hybrid' && (
          <BrainMemoryPanel onMutated={() => void loadAllBrainState()} />
        )}

        {activeTab === 'python_lanes' && (
          <BrainPythonLanesPanel onWorkspaceChanged={() => void loadAllBrainState()} />
        )}

        {activeTab === 'mcp_gateway' && (
          <BrainMcpPanel onMutated={() => void loadAllBrainState()} />
        )}

        {/* ABA 1: GERENCIADOR MULTI-CÉREBROS + MIGRAÇÃO .calmon-pack */}
        {activeTab === 'multi_brain' && (
          <div className={styles.stack}>
            {/* Resumo do Cérebro Ativo */}
            <Grid minItemWidth="panel" gap="md" className={styles.summaryGrid}>
              <div className={styles.summaryCard}>
                <span className={styles.summaryLabel}>
                  <Activity size={14} aria-hidden="true" className={styles.iconSuccess} />
                  <span>Cérebro Conectado Agora</span>
                </span>
                <span className={styles.summaryValue}>
                  {activeProfile?.name || brainInfo?.name || 'Esta Máquina · Local'}
                </span>
                <span className={`${styles.summaryHint} ${styles.mono}`}>
                  {activeProfile?.baseUrl || 'http://localhost:3000'}
                </span>
              </div>

              <div className={styles.summaryCard}>
                <span className={styles.summaryLabel}>
                  <Database size={14} aria-hidden="true" className={styles.iconAccent} />
                  <span>Motor de Banco &amp; Vetores</span>
                </span>
                <span className={styles.summaryValue}>
                  {brainInfo?.database_engine ||
                    activeProfile?.databaseEngine ||
                    'SQLite WAL (node:sqlite)'}
                </span>
                <span
                  className={`${styles.summaryHint} ${styles.mono} ${styles.truncate}`}
                  title={brainInfo?.storage_path || '~/Calmon-Brain/brain.db'}
                >
                  {brainInfo?.journal_mode
                    ? `${brainInfo.journal_mode.toUpperCase()} ativo`
                    : 'WAL ativo'}
                  {brainInfo?.db_size_bytes
                    ? ` · ${(brainInfo.db_size_bytes / 1024).toFixed(1)} KB em disco`
                    : ''}
                  {typeof brainInfo?.backups_count === 'number'
                    ? ` · ${brainInfo.backups_count} backup(s)`
                    : ''}
                </span>
              </div>

              <div className={styles.summaryCard}>
                <span className={styles.summaryLabel}>
                  <Cpu size={14} aria-hidden="true" className={styles.iconInfo} />
                  <span>Memória Sincronizada</span>
                </span>
                <span className={styles.summaryValue}>
                  {brainInfo
                    ? `${brainInfo.counts.agents} agentes · ${brainInfo.counts.skills} skills`
                    : 'Carregando...'}
                </span>
                <span className={styles.summaryHint}>
                  {brainInfo
                    ? `${brainInfo.counts.workflows} fluxos · ${brainInfo.counts.knowledge} docs · ${brainInfo.counts.paired_devices} celular(es)`
                    : 'Sincronizado em tempo real'}
                </span>
              </div>

              <div className={styles.summaryCard}>
                <span className={styles.summaryLabel}>
                  <Radio size={14} aria-hidden="true" className={styles.iconPurple} />
                  <span>Descoberta Local (mDNS)</span>
                </span>
                <span className={`${styles.summaryValue} ${styles.mono}`}>
                  {brainInfo?.mdns_service || '_calmon-brain._tcp.local'}
                </span>
                <span className={styles.summaryHint}>
                  App Android encontra seu PC ou Docker no Wi-Fi automaticamente
                </span>
              </div>
            </Grid>

            {/* Grid Principal: Lista de Cérebros (Esq) + Adicionar & Migrar (Dir) */}
            <Grid minItemWidth="wide" gap="lg" className={styles.mainGrid}>
              {/* Lista de Cérebros Registrados */}
              <Section
                panel
                title="Cérebros Cadastrados (Troca em 1 Clique)"
                subtitle="Alterne entre seu banco local sem Docker, um servidor Docker em casa ou uma instância remota HTTPS."
                actions={
                  <Button
                    type="button"
                    onClick={() => void loadAllBrainState()}
                    variant="secondary"
                    size="sm"
                    disabled={loadingBrains}
                  >
                    <RefreshCw
                      size={13}
                      className={loadingBrains ? 'spin' : ''}
                      aria-hidden="true"
                    />
                    <span>Atualizar</span>
                  </Button>
                }
              >
                <div className={styles.profileList}>
                  {loadingBrains && profiles.length === 0 && (
                    <div
                      className={styles.skeletonStack}
                      role="status"
                      aria-label="Carregando conteúdo"
                    >
                      {[0, 1].map((row) => (
                        <Skeleton key={row} height={84} />
                      ))}
                    </div>
                  )}
                  {!loadingBrains && profiles.length === 0 && (
                    <EmptyState
                      role="status"
                      aria-live="polite"
                      title="Nenhum Cérebro conectado"
                      description="Conecte um servidor local ou remoto para começar a orquestrar seus agentes."
                    />
                  )}
                  {profiles.map((profile) => {
                    const isCurrent = profile.id === activeProfileId;
                    const modeMeta = MODE_BADGE_MAP[profile.mode];
                    const isBusy = busyProfileId === profile.id;

                    return (
                      <div
                        key={profile.id}
                        className={styles.profileCard}
                        data-current={isCurrent}
                      >
                        <div className={styles.profileMain}>
                          <div className={styles.profileBadges}>
                            <strong className={styles.profileName}>{profile.name}</strong>
                            {isCurrent && <Badge tone="success">Ativo agora</Badge>}
                            <Badge tone={modeMeta.tone}>{modeMeta.label}</Badge>
                          </div>
                          <div className={styles.profileUrl}>
                            {profile.baseUrl}
                            {profile.latencyMs !== null ? ` · ${profile.latencyMs} ms` : ''}
                          </div>
                          <p className={styles.profileDescription}>{profile.description}</p>
                        </div>

                        <div className={styles.profileFooter}>
                          <span
                            className={styles.profileStatus}
                            data-online={profile.status === 'online'}
                          >
                            <Wifi size={13} aria-hidden="true" />
                            <span>
                              {profile.status === 'online'
                                ? 'Respondendo na rede'
                                : 'Aguardando servidor iniciar'}
                            </span>
                          </span>

                          <div className={styles.profileButtons}>
                            {!isCurrent && (
                              <Button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleActivateProfile(profile)}
                                variant="primary"
                                size="sm"
                              >
                                <CheckCircle2 size={13} aria-hidden="true" />
                                <span>Conectar</span>
                              </Button>
                            )}
                            <Button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handlePingProfile(profile)}
                              variant="secondary"
                              size="sm"
                            >
                              {isBusy ? (
                                <Loader2 size={13} className="spin" aria-hidden="true" />
                              ) : (
                                <Activity size={13} aria-hidden="true" />
                              )}
                              <span>Testar</span>
                            </Button>
                            {!profile.isLocalCurrent && (
                              <Button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRemoveProfile(profile)}
                                variant="danger-ghost"
                                size="sm"
                                aria-label={`Remover ${profile.name}`}
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Section>

              {/* Coluna Direita: Conectar Novo Cérebro + Portabilidade .calmon-pack */}
              <div className={styles.sideColumn}>
                <Section
                  panel
                  title="Conectar Novo Cérebro (PC, Docker ou VPS)"
                  subtitle="Subiu o calmon em um Docker na sua máquina, Mini PC ou servidor? Adicione abaixo para alternar quando quiser."
                >
                  <form className={styles.form} onSubmit={handleAddProfile}>
                    <FormField id="brain-new-name" label="Nome amigável">
                      <Input
                        id="brain-new-name"
                        type="text"
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder="Ex.: Meu Docker no Escritório"
                      />
                    </FormField>

                    <FormField
                      id="brain-new-url"
                      label="Endereço do servidor (LAN/mDNS ou HTTPS)"
                    >
                      <Input
                        id="brain-new-url"
                        type="text"
                        value={newUrl}
                        onChange={(e) => setNewUrl(e.target.value)}
                        placeholder="Ex.: http://192.168.1.90:3000 ou https://calmon.meudominio.com"
                      />
                    </FormField>

                    <div className={styles.formRow}>
                      <FormField id="brain-new-mode" label="Tipo de Cérebro">
                        <Select
                          id="brain-new-mode"
                          value={newMode}
                          onChange={(e) => setNewMode(e.target.value as BrainMode)}
                        >
                          <option value="docker_postgres">Docker (PostgreSQL + Redis)</option>
                          <option value="local_sqlite">Local Sem Docker (SQLite)</option>
                          <option value="cloud">Servidor Remoto (HTTPS)</option>
                        </Select>
                      </FormField>

                      <FormField id="brain-new-description" label="Nota opcional">
                        <Input
                          id="brain-new-description"
                          type="text"
                          value={newDescription}
                          onChange={(e) => setNewDescription(e.target.value)}
                          placeholder="Ex.: Com GPU RTX para Ollama"
                        />
                      </FormField>
                    </div>

                    <Button
                      type="submit"
                      disabled={addingBrain}
                      variant="primary"
                      size="sm"
                      className={styles.formSubmit}
                    >
                      {addingBrain ? (
                        <Loader2 size={14} className="spin" aria-hidden="true" />
                      ) : (
                        <Plus size={14} aria-hidden="true" />
                      )}
                      <span>Adicionar Cérebro</span>
                    </Button>
                  </form>
                </Section>

                {/* Portabilidade e Migração .calmon-pack */}
                <Section
                  panel
                  icon={<ShieldCheck size={18} aria-hidden="true" />}
                  title="Migração & Backup Portátil (.calmon-pack)"
                  subtitle="Evoluiu do modo Local (SQLite) para Docker (PostgreSQL)? Leve todos os seus agentes, habilidades, fluxos e documentos sem perder nada — chaves de API nunca são exportadas."
                >
                  <Toolbar label="Ações de migração e backup">
                    <Button
                      type="button"
                      disabled={creatingBackup}
                      onClick={() => void handleCreateSqliteBackup()}
                      variant="primary"
                      size="sm"
                    >
                      {creatingBackup ? (
                        <Loader2 size={14} className="spin" aria-hidden="true" />
                      ) : (
                        <HardDrive size={14} aria-hidden="true" />
                      )}
                      <span>{creatingBackup ? 'Salvando...' : 'Criar Backup SQLite (.db)'}</span>
                    </Button>

                    <Button
                      type="button"
                      disabled={exportingPack}
                      onClick={() => void handleExportPack()}
                      variant="secondary"
                      size="sm"
                    >
                      {exportingPack ? (
                        <Loader2 size={14} className="spin" aria-hidden="true" />
                      ) : (
                        <Download size={14} aria-hidden="true" />
                      )}
                      <span>Exportar .calmon-pack.json</span>
                    </Button>

                    <Button
                      type="button"
                      disabled={importingPack}
                      onClick={() => packInputRef.current?.click()}
                      variant="secondary"
                      size="sm"
                    >
                      {importingPack ? (
                        <Loader2 size={14} className="spin" aria-hidden="true" />
                      ) : (
                        <Upload size={14} aria-hidden="true" />
                      )}
                      <span>Importar .calmon-pack.json</span>
                    </Button>
                    <input
                      ref={packInputRef}
                      type="file"
                      accept=".json,.calmon-pack.json"
                      onChange={(e) => void handleImportPackFile(e)}
                      className={styles.hiddenInput}
                      tabIndex={-1}
                      aria-hidden="true"
                    />
                  </Toolbar>
                </Section>
              </div>
            </Grid>
          </div>
        )}

        {/* ABA 2: MODO LOCAL SEM DOCKER VS. DOCKER + ESCOLHA DA LINGUAGEM */}
        {activeTab === 'dual_mode' && (
          <BrainDualModePanel
            deployOpts={deployOpts}
            setDeployOpts={setDeployOpts}
            downloadingZip={downloadingZip}
            onDownloadBundleZip={handleDownloadBundleZip}
          />
        )}

        {/* ABA 3: EXPLORADOR DOS ARQUIVOS DO SERVIDOR DUAL-MODE */}
        {activeTab === 'files' && (
          <BrainFilesPanel
            serverFiles={serverFiles}
            activeFile={activeFile}
            setSelectedFilePath={setSelectedFilePath}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
        )}

        {/* ABA 4: MAPA COMPLETO DA API /api/v1 & MODELAGEM UNIFICADA */}
        {activeTab === 'api_map' && (
          <BrainApiMapPanel
            apiSearch={apiSearch}
            setApiSearch={setApiSearch}
            filteredApiRoutes={filteredApiRoutes}
            methodColors={METHOD_COLORS}
            schemaInfo={schemaInfo}
          />
        )}
      </div>
    </Page>
  );
};
