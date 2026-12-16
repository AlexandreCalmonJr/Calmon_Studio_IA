import React, { useState, useEffect } from 'react';
import { API_BASE } from '../../services/api/client';
import { apiFetch } from '../../services/chat/sessionTransport';
import {
  Zap,
  CheckCircle2,
  RefreshCw,
  AlertCircle,
  Cpu,
} from 'lucide-react';
import {
  fetchHardwareProfile,
  applyHardwareOptimizations,
  fetchPerformanceMode,
  setPerformanceMode,
} from '../../api';
import { notify } from '../../shared/common/Toast';
import { ConfirmDialog } from '../../shared/common/ConfirmDialog';
import { Alert, Button } from '../../components/ui';
import { EmptyState, Page, PageHeader, Section } from '../../components/ui/layout';
import { HardwareSpecsCards } from './HardwareSpecsCards';
import { OllamaPerformancePanel } from './OllamaPerformancePanel';
import { InstalledModelsEvaluation } from './InstalledModelsEvaluation';
import styles from './HardwareAdvisorView.module.css';

interface HardwareAdvisorViewProps {
  embedded?: boolean;
}

export const HardwareAdvisorView: React.FC<HardwareAdvisorViewProps> = ({ embedded = false }) => {
  const [data, setData] = useState<any>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [performanceError, setPerformanceError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [applying, setApplying] = useState<boolean>(false);
  const [confirmApplyOpen, setConfirmApplyOpen] = useState<boolean>(false);
  const [applySuccess, setApplySuccess] = useState<string | null>(null);

  const [perfProfile, setPerfProfile] = useState<any>(null);
  const [selectedMode, setSelectedMode] = useState<string>('auto');
  const [selectedThreads, setSelectedThreads] = useState<number>(6);
  const [perfSaving, setPerfSaving] = useState<boolean>(false);

  const loadProfile = async () => {
    setLoading(true);
    const [hardwareResult, performanceResult] = await Promise.allSettled([
      fetchHardwareProfile(),
      fetchPerformanceMode(),
    ]);
    if (hardwareResult.status === 'fulfilled') {
      setData(hardwareResult.value);
      setLoadError(null);
    } else {
      setData(null);
      setLoadError((hardwareResult.reason as Error)?.message || 'Falha ao carregar diagnóstico de hardware.');
    }
    if (performanceResult.status === 'fulfilled') {
      const perf = performanceResult.value;
      setPerfProfile(perf);
      setSelectedMode(perf.mode || 'auto');
      const logicalCores = Math.max(1, Number(perf.logical_cores) || 1);
      setSelectedThreads(Math.max(1, Math.min(Number(perf.cpu_threads) || Math.min(6, logicalCores), logicalCores)));
      setPerformanceError(null);
    } else {
      setPerfProfile(null);
      setPerformanceError((performanceResult.reason as Error)?.message || 'Falha ao carregar perfil de desempenho.');
    }
    setLoading(false);
  };

  const handleSavePerformance = async () => {
    if (!isAdmin || !perfProfile) return;
    setPerfSaving(true);
    try {
      const updated = await setPerformanceMode(selectedMode, selectedThreads);
      setPerfProfile(updated);
      notify(
        `Modo ${updated.effective_mode.toUpperCase()} com ${updated.effective_threads} threads salvo com sucesso!`,
        'success'
      );
    } catch (err: any) {
      notify(`Erro ao salvar configurações de desempenho: ${err.message}`, 'error');
    } finally {
      setPerfSaving(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    apiFetch(`${API_BASE}/auth/me`, { credentials: 'include' })
      .then(async (response) => (response.ok ? response.json() : null))
      .then((principal) => {
        if (cancelled) return;
        const admin = principal?.kind === 'human' && principal?.role === 'admin';
        setIsAdmin(admin);
        setRoleLoaded(true);
        if (admin) void loadProfile();
        else setLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setIsAdmin(false);
          setRoleLoaded(true);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleApplyOptimal = () => {
    if (!isAdmin) return;
    setConfirmApplyOpen(true);
  };

  const confirmApplyOptimal = async () => {
    if (!isAdmin) return;
    setApplying(true);
    setApplySuccess(null);
    setActionError(null);
    try {
      const res = await applyHardwareOptimizations();
      setApplySuccess(res.message || 'O servidor confirmou a aplicação das recomendações.');
      setConfirmApplyOpen(false);
      await loadProfile();
    } catch (e: any) {
      setActionError(e?.message || 'Falha ao aplicar otimizações.');
      notify(`Erro ao aplicar otimizações: ${e.message}`, 'error');
    } finally {
      setApplying(false);
    }
  };

  const pageWidth = embedded ? 'fluid' : 'wide';
  const pageClass = embedded ? styles.embedded : styles.view;

  if (!roleLoaded) {
    return (
      <Page width={pageWidth} className={pageClass}>
        <Alert tone="info">Verificando permissões do diagnóstico de hardware…</Alert>
      </Page>
    );
  }

  if (!isAdmin) {
    return (
      <Page width={pageWidth} className={pageClass}>
        {!embedded && (
          <PageHeader
            title="Diagnóstico de Hardware & Modelos"
            subtitle="Análise dos recursos físicos reais da máquina e calibração de modelos para máxima velocidade local."
          />
        )}
        <Alert tone="info">
          O diagnóstico da máquina anfitriã e as alterações globais de desempenho estão disponíveis
          apenas para administradores.
        </Alert>
      </Page>
    );
  }

  if (loading && !data) {
    return (
      <Page width={pageWidth} className={pageClass}>
        {!embedded && (
          <PageHeader
            title="Diagnóstico de Hardware & Modelos"
            subtitle="Análise dos recursos físicos reais da máquina e calibração de modelos para máxima velocidade local."
          />
        )}
        <EmptyState
          role="status"
          icon={<RefreshCw size={24} className="spin" aria-hidden="true" />}
          title="Diagnosticando hardware do computador…"
          description="Identificando processador, memória RAM, aceleradores gráficos e modelos Ollama locais."
        />
      </Page>
    );
  }

  if (!data && !loading) {
    return (
      <Page width={pageWidth} className={pageClass}>
        {!embedded && (
          <PageHeader
            title="Diagnóstico de Hardware & Modelos"
            subtitle="Análise dos recursos físicos reais da máquina e calibração de modelos para máxima velocidade local."
          />
        )}
        <Section panel>
          <Alert tone="danger" icon={<AlertCircle size={16} aria-hidden="true" />}>
            {loadError || 'Diagnóstico de hardware indisponível.'}
          </Alert>
          <p className={styles.hint}>
            O diagnóstico e as configurações globais do equipamento estão disponíveis apenas para
            administradores.
          </p>
          <div>
            <Button type="button" onClick={loadProfile} variant="secondary" size="sm">
              Tentar novamente
            </Button>
          </div>
        </Section>
      </Page>
    );
  }

  const specs = data?.specs || {};
  const recs = data?.recommendations || {};
  const cpu = specs.cpu || {};
  const ram = specs.ram || {};
  const gpu = specs.gpu || {};
  const hwTier = recs.hardware_tier || {};
  const modelsEval = recs.models_evaluation || [];
  const cloudOptions = recs.cloud_acceleration_options || [];

  return (
    <Page width={pageWidth} className={pageClass}>
      {!embedded && (
        <PageHeader
          title="Diagnóstico de Hardware & Modelos"
          subtitle="Análise dos recursos físicos reais da máquina e calibração de modelos para máxima velocidade local."
          meta={[
            <span key="cpu" className={styles.tabular}>
              {cpu.logical_cores || '—'} threads lógicas
            </span>,
            <span key="ram" className={styles.tabular}>
              {ram.total_gb ? `${ram.total_gb} GB RAM` : 'RAM indisponível'}
            </span>,
            gpu.has_dedicated_gpu ? 'GPU Dedicada' : 'Gráficos Integrados',
          ]}
          actions={
            <Button
              type="button"
              onClick={loadProfile}
              disabled={loading}
              variant="secondary"
              size="sm"
            >
              <RefreshCw size={14} className={loading ? 'spin' : ''} aria-hidden="true" />
              <span>{loading ? 'Diagnosticando…' : 'Reescanear Hardware'}</span>
            </Button>
          }
        />
      )}

      {(performanceError || actionError) && (
        <Alert tone="danger">{performanceError || actionError}</Alert>
      )}

      {/* Banner de Diagnóstico e Perfil do Equipamento */}
      <Section panel>
        <div className={styles.tierRow}>
          <div className={styles.tierMain}>
            <p className={styles.tierKicker}>
              <Cpu size={16} aria-hidden="true" />
              <span>Perfil Classificado</span>
            </p>
            <h2 className={styles.tierTitle}>
              {hwTier.title || 'Computador Local com Gráficos Integrados'}
            </h2>
            <p className={styles.tierDescription}>{hwTier.description}</p>

            {applySuccess && (
              <Alert
                tone="success"
                className={styles.applyAlert}
                icon={<CheckCircle2 size={15} aria-hidden="true" />}
              >
                {applySuccess}
              </Alert>
            )}
          </div>

          <div className={styles.tierActions}>
            <Button
              type="button"
              onClick={handleApplyOptimal}
              disabled={applying}
              variant="primary"
              size="sm"
            >
              <Zap size={14} aria-hidden="true" />
              <span>{applying ? 'Aplicando otimização…' : 'Aplicar Otimização Recomendada'}</span>
            </Button>
            <span className={styles.tierHint}>
              Aplica os modelos recomendados pelo diagnóstico e atualiza as configurações globais dos
              agentes.
            </span>
          </div>
        </div>
      </Section>

      {perfProfile ? (
        <OllamaPerformancePanel
          perfProfile={perfProfile}
          selectedMode={selectedMode}
          setSelectedMode={setSelectedMode}
          selectedThreads={selectedThreads}
          setSelectedThreads={setSelectedThreads}
          onSave={handleSavePerformance}
          saving={perfSaving}
        />
      ) : (
        <Alert tone="info">
          O perfil de desempenho não está disponível; não é possível guardar alterações até obter uma
          leitura válida do hardware.
        </Alert>
      )}

      <HardwareSpecsCards cpu={cpu} ram={ram} gpu={gpu} />

      <InstalledModelsEvaluation modelsEval={modelsEval} cloudOptions={cloudOptions} />

      <ConfirmDialog
        isOpen={confirmApplyOpen}
        title="Aplicar otimização recomendada"
        description="Aplicar as recomendações ao perfil global dos agentes? Esta operação altera a configuração de modelos de todo o servidor."
        confirmLabel="Aplicar recomendações"
        tone="warning"
        isLoading={applying}
        onConfirm={confirmApplyOptimal}
        onCancel={() => setConfirmApplyOpen(false)}
      />
    </Page>
  );
};
