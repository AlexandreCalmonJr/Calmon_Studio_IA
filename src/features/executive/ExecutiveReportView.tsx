import React, { useState, useEffect } from 'react';
import { API_BASE } from '../../services/api/client';
import { apiFetch } from '../../services/chat/sessionTransport';
import {
  fetchWorkspaceProjects,
  fetchProductivityRoi,
  fetchProjectTechDebt,
  fetchExecutiveReport,
} from '../../api';
import {
  DollarSign,
  Clock,
  Zap,
  ShieldCheck,
  FileText,
  Copy,
  Check,
  Printer,
  Lightbulb,
} from 'lucide-react';
import { Alert, Badge, Button, type BadgeTone } from '../../components/ui';
import {
  EmptyState,
  FormField,
  Grid,
  Page,
  PageHeader,
  Section,
} from '../../components/ui/layout';
import styles from './ExecutiveReportView.module.css';

export const ExecutiveReportView: React.FC = () => {
  const [projects, setProjects] = useState<any[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [roleLoaded, setRoleLoaded] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsError, setProjectsError] = useState<string | null>(null);

  const [roiData, setRoiData] = useState<any | null>(null);
  const [roiLoading, setRoiLoading] = useState(false);
  const [roiError, setRoiError] = useState<string | null>(null);

  const [debtData, setDebtData] = useState<any | null>(null);
  const [debtLoading, setDebtLoading] = useState(false);
  const [debtError, setDebtError] = useState<string | null>(null);

  const [reportMarkdown, setReportMarkdown] = useState<string | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);

  const loadInitial = async (includeGlobalRoi = isAdmin) => {
    setProjectsLoading(true);
    setRoiLoading(true);
    const [projectResult, roiResult] = await Promise.allSettled([
      fetchWorkspaceProjects(),
      includeGlobalRoi ? fetchProductivityRoi() : Promise.resolve(null),
    ]);
    if (projectResult.status === 'fulfilled') {
      const projs = projectResult.value || [];
      setProjects(projs);
      setProjectsError(null);
      if (projs.length > 0 && !projs.some((project) => project.id === selectedProjectId)) {
        setSelectedProjectId(projs[0].id);
      } else if (projs.length === 0) {
        setSelectedProjectId('');
      }
    } else {
      setProjects([]);
      setProjectsError((projectResult.reason as Error)?.message || 'Falha ao carregar projetos.');
    }
    if (roiResult.status === 'fulfilled' && roiResult.value) {
      setRoiData(roiResult.value);
      setRoiError(null);
    } else if (includeGlobalRoi && roiResult.status === 'rejected') {
      setRoiData(null);
      setRoiError((roiResult.reason as Error)?.message || 'Métricas globais indisponíveis. Apenas administradores podem consultá-las.');
    }
    setProjectsLoading(false);
    setRoiLoading(false);
  };

  const loadProjectDebt = async (projId: string, isCancelled: () => boolean = () => false) => {
    if (!projId) {
      if (!isCancelled()) setDebtData(null);
      return;
    }
    if (!isCancelled()) {
      setDebtLoading(true);
      setDebtError(null);
      setDebtData(null);
    }
    try {
      const debt = await fetchProjectTechDebt(projId);
      if (!isCancelled()) setDebtData(debt);
    } catch (e: any) {
      if (!isCancelled()) setDebtError(e?.message || 'Falha ao analisar dívida técnica do projeto.');
    } finally {
      if (!isCancelled()) setDebtLoading(false);
    }
  };

  const generateReport = async (projId?: string, isCancelled: () => boolean = () => false) => {
    if (!isCancelled()) {
      setReportLoading(true);
      setReportError(null);
      setReportMarkdown(null);
    }
    try {
      const rep = await fetchExecutiveReport(projId);
      if (!isCancelled()) setReportMarkdown(rep.markdown || '');
    } catch (e: any) {
      if (!isCancelled()) setReportError(e?.message || 'Falha ao gerar relatório executivo.');
    } finally {
      if (!isCancelled()) setReportLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    apiFetch(`${API_BASE}/auth/me`)
      .then(async (response) => (response.ok ? response.json() : null))
      .then((principal) => {
        if (cancelled) return;
        const admin = principal?.kind === 'human' && principal?.role === 'admin';
        setIsAdmin(admin);
        setRoleLoaded(true);
        void loadInitial(admin);
      })
      .catch(() => {
        if (cancelled) return;
        setIsAdmin(false);
        setRoleLoaded(true);
        void loadInitial(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (selectedProjectId) {
      void loadProjectDebt(selectedProjectId, () => cancelled);
      void generateReport(selectedProjectId, () => cancelled);
    } else {
      setDebtData(null);
      setReportMarkdown(null);
    }
    return () => {
      cancelled = true;
    };
  }, [selectedProjectId]);

  const debtScoreTone: BadgeTone =
    typeof debtData?.score === 'number'
      ? debtData.score >= 80
        ? 'success'
        : debtData.score >= 60
          ? 'warning'
          : 'danger'
      : 'neutral';

  const roiCards = roiData
    ? [
        {
          key: 'savings',
          label: 'Economia Estimada em Nuvem',
          icon: <DollarSign size={15} />,
          tone: 'success' as const,
          value: `US$ ${roiData.cost_saved_usd}`,
          detail: `Aprox. R$ ${roiData.cost_saved_brl}; estimativa com 4.500 tokens por tarefa`,
        },
        {
          key: 'hours',
          label: 'Tempo Potencialmente Poupado',
          icon: <Clock size={15} />,
          tone: 'accent' as const,
          value: `${roiData.engineering_hours_saved}h`,
          detail: 'Estimativa de 0,42h por tarefa concluída',
        },
        {
          key: 'tasks',
          label: 'Tarefas Concluídas',
          icon: <Zap size={15} />,
          tone: 'warning' as const,
          value: roiData.total_tasks_completed,
          detail: 'Tarefas registradas no ambiente',
        },
        {
          key: 'policy',
          label: 'Política de Dados',
          icon: <ShieldCheck size={15} />,
          tone: 'success' as const,
          value: 'Privado por conta',
          detail: 'Isolamento aplicado por proprietário nas áreas homologadas',
          compact: true,
        },
      ]
    : [];

  return (
    <Page width="wide" className={styles.view}>
      <PageHeader
        title="Inteligência de Engenharia & Métricas"
        subtitle="Indicadores executivos de ROI, economia via inferência local e auditoria de dívida técnica."
        meta={[
          <span key="proj-count" className={styles.tabular}>
            {projects.length} projeto{projects.length === 1 ? '' : 's'}
          </span>,
          isAdmin ? 'Visão executiva global' : 'Visão da conta',
        ]}
        actions={
          <FormField id="exec-report-project" label="Projeto" className={styles.projectField}>
            <select
              id="exec-report-project"
              className={styles.select}
              disabled={projectsLoading || projects.length === 0}
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
            >
              {projects.length === 0 ? (
                <option value="">Nenhum projeto disponível</option>
              ) : (
                projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name || p.id}
                  </option>
                ))
              )}
            </select>
          </FormField>
        }
      />

      {!roleLoaded && (
        <Alert tone="info">A verificar permissões dos relatórios…</Alert>
      )}

      {projectsError && <Alert tone="danger">{projectsError}</Alert>}
      {projectsLoading && <Alert tone="info">Carregando projetos…</Alert>}
      {!projectsLoading && !projectsError && projects.length === 0 && (
        <Alert tone="info">Nenhum projeto disponível nesta conta.</Alert>
      )}

      {/* Grid de KPIs de ROI e Produtividade */}
      {isAdmin ? (
        <>
          {roiLoading && <Alert tone="info">A carregar métricas globais…</Alert>}
          {roiError && <Alert tone="danger">Métricas globais: {roiError}</Alert>}
          {roiData && (
            <Grid minItemWidth="panel" gap="md">
              {roiCards.map((card) => (
                <article key={card.key} className={styles.metric} data-tone={card.tone}>
                  <div className={styles.metricTop}>
                    <span className={styles.metricLabel}>{card.label}</span>
                    <span className={styles.metricIcon} aria-hidden="true">
                      {card.icon}
                    </span>
                  </div>
                  <p
                    className={`${styles.metricValue} ${card.compact ? styles.metricValueCompact : ''}`}
                  >
                    {card.value}
                  </p>
                  <p className={styles.metricDetail}>{card.detail}</p>
                </article>
              ))}
            </Grid>
          )}
        </>
      ) : (
        <Alert tone="info">
          Os indicadores globais de ROI e produtividade estão reservados a administradores. Os
          relatórios e a análise técnica do projeto selecionado continuam disponíveis dentro da sua
          conta.
        </Alert>
      )}

      {debtLoading && <Alert tone="info">Analisando dívida técnica do projeto…</Alert>}
      {debtError && <Alert tone="danger">{debtError}</Alert>}

      {/* Dívida Técnica do Projeto */}
      {debtData && (
        <Section
          panel
          title="Saúde Arquitetural & Dívida Técnica"
          icon={<ShieldCheck size={16} />}
          subtitle={
            <span className={styles.tabular}>
              Total de linhas:{' '}
              <strong>{debtData.metrics?.total_lines_of_code ?? '—'}</strong> · Arquivos:{' '}
              <strong>{debtData.metrics?.total_files ?? '—'}</strong> · Densidade de comentários:{' '}
              <strong>{debtData.metrics?.comment_ratio_percent ?? '—'}%</strong>
            </span>
          }
          actions={
            typeof debtData.score === 'number' && (
              <Badge tone={debtScoreTone} className={styles.scoreBadge}>
                Nota: {debtData.grade ?? '—'} ({debtData.score}/100)
              </Badge>
            )
          }
        >
          {debtData.recommendations && debtData.recommendations.length > 0 && (
            <ul className={styles.recommendations}>
              {debtData.recommendations.map((rec: string, idx: number) => (
                <li key={idx} className={styles.recommendation}>
                  <Lightbulb size={14} className={styles.recommendationIcon} aria-hidden="true" />
                  <span>{rec}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {reportLoading && <Alert tone="info">Gerando relatório executivo…</Alert>}
      {reportError && <Alert tone="danger">{reportError}</Alert>}

      {/* Relatório Executivo Consolidado */}
      <Section
        panel
        title="Relatório Executivo Consolidado"
        subtitle="Resumo técnico exportável em Markdown ou impressão direta."
        icon={<FileText size={16} />}
        actions={
          <>
            <Button type="button" onClick={() => window.print()} variant="ghost" size="sm">
              <Printer size={14} aria-hidden="true" />
              <span>Imprimir / PDF</span>
            </Button>
            {reportMarkdown && (
              <Button
                type="button"
                onClick={() => {
                  if (!navigator.clipboard?.writeText) return;
                  navigator.clipboard
                    .writeText(reportMarkdown)
                    .then(() => {
                      setCopiedReport(true);
                      window.setTimeout(() => setCopiedReport(false), 2000);
                    })
                    .catch(() => setReportError('Não foi possível copiar o relatório.'));
                }}
                variant="primary"
                size="sm"
              >
                {copiedReport ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                <span>{copiedReport ? 'Copiado' : 'Copiar Markdown'}</span>
              </Button>
            )}
          </>
        }
      >
        {!reportLoading && !reportError && !reportMarkdown && (
          <EmptyState
            icon={<FileText size={26} />}
            title="Selecione um projeto para gerar o relatório"
            description="Escolha um projeto no seletor superior para consolidar métricas e recomendações técnicas."
          />
        )}

        {reportMarkdown && (
          <pre
            role="region"
            tabIndex={0}
            aria-label="Relatório executivo em texto"
            className={styles.reportText}
          >
            {reportMarkdown}
          </pre>
        )}
      </Section>
    </Page>
  );
};
