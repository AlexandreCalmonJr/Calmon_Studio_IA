import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Compass,
  Cpu,
  FolderTree,
  Layers,
  Loader2,
  MessageSquare,
  Package,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  fetchArchitectureAnalysis,
  type ProjectArchitectureReport,
} from '../../services/api/packs';
import { Alert, Badge, Button, type BadgeTone } from '../../components/ui';
import {
  DataTable,
  EmptyState,
  Grid,
  Page,
  PageHeader,
  Section,
  Toolbar,
} from '../../components/ui/layout';
import styles from './ArchitectureAgentView.module.css';

interface ArchitectureAgentViewProps {
  onAskArchitect: (prompt: string) => void;
  onNavigate: (tab: string) => void;
}

type SeverityFilter = 'all' | 'alta' | 'media' | 'baixa';

const CATEGORY_LABELS: Record<string, string> = {
  frontend: 'Frontend',
  backend: 'Backend',
  persistence: 'Persistência',
  agents: 'Agentes & Núcleos',
  security: 'Segurança',
};

const LAYER_BADGE_LABELS: Record<string, string> = {
  backend: 'Backend',
  frontend: 'Frontend',
  modulos_pacotes: 'Módulos & Pacotes',
  poliglota: 'Arquitetura Poliglota',
  testes: 'Testes & QA',
};

const SEVERITY_LABELS: Record<string, string> = {
  alta: 'Prioridade Alta',
  media: 'Prioridade Média',
  baixa: 'Melhoria Contínua',
};

const SEVERITY_TONES: Record<string, BadgeTone> = {
  alta: 'danger',
  media: 'warning',
  baixa: 'neutral',
};

const PILLAR_STATUS_LABELS: Record<string, string> = {
  ativo: 'Ativo em Produção',
  preparado: 'Contrato Preparado',
  planejado: 'Pronto p/ Expansão',
};

const PILLAR_STATUS_TONES: Record<string, BadgeTone> = {
  ativo: 'success',
  preparado: 'warning',
  planejado: 'neutral',
};

const SEVERITY_FILTERS = [
  { id: 'all', label: 'Todas' },
  { id: 'alta', label: 'Alta' },
  { id: 'media', label: 'Média' },
  { id: 'baixa', label: 'Contínua' },
] as const;

export const ArchitectureAgentView: React.FC<ArchitectureAgentViewProps> = ({
  onAskArchitect,
  onNavigate,
}) => {
  const [report, setReport] = useState<ProjectArchitectureReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');
  const [showTree, setShowTree] = useState(false);

  const runAnalysis = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchArchitectureAnalysis();
      setReport(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Falha ao analisar a estrutura real do projeto.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void runAnalysis();
  }, [runAnalysis]);

  const filteredSuggestions = useMemo(() => {
    if (!report) return [];
    if (severityFilter === 'all') return report.suggestions;
    return report.suggestions.filter((s) => s.severity === severityFilter);
  }, [report, severityFilter]);

  const handleDiscussSuggestion = (title: string, rationale: string, paths: string[]) => {
    const prompt = [
      `@arquiteto Analise esta oportunidade arquitetural detectada no projeto:`,
      `• Item: ${title}`,
      `• Contexto: ${rationale}`,
      paths.length > 0 ? `• Arquivos envolvidos: ${paths.join(', ')}` : '',
      `Proponha uma ADR objetiva e um plano de refatoração em passos seguindo a arquitetura poliglota.`,
    ]
      .filter(Boolean)
      .join('\n');
    onAskArchitect(prompt);
  };

  const kpis = report
    ? [
        { label: 'Arquivos Escaneados', value: report.totalFiles },
        { label: 'Arquivos de Código', value: report.totalCodeFiles },
        { label: 'Suítes de Teste', value: report.totalTestFiles },
        { label: 'Linhas Analisadas', value: report.totalLines.toLocaleString('pt-BR') },
      ]
    : [];

  return (
    <Page width="wide" className={styles.view}>
      <PageHeader
        icon={<Compass size={18} />}
        title="Diagnóstico Arquitetural & Plano Poliglota"
        subtitle="Inspeção real da estrutura do projeto, padrões implementados e recomendações de evolução."
        actions={
          <Toolbar label="Ações do diagnóstico arquitetural">
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={loading}
              onClick={() => void runAnalysis()}
            >
              {loading ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : (
                <RefreshCw size={14} aria-hidden="true" />
              )}
              <span>{loading ? 'Analisando...' : 'Reanalisar'}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() =>
                onAskArchitect(
                  '@arquiteto Gere um Blueprint C4 atualizado do repositório atual considerando os módulos instalados e a evolução para arquitetura poliglota.'
                )
              }
            >
              <MessageSquare size={14} aria-hidden="true" />
              <span>Consultar @arquiteto</span>
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => onNavigate('store')}>
              <Package size={14} aria-hidden="true" />
              <span>Loja</span>
            </Button>
          </Toolbar>
        }
      />

      {error && (
        <Alert tone="danger" title="Falha na análise arquitetural">
          {error}
        </Alert>
      )}

      {loading && !report ? (
        <div role="status" className={styles.loading}>
          <Loader2 size={18} className="spin" aria-hidden="true" />
          <span>Escaneando diretórios, camadas e padrões de projeto...</span>
        </div>
      ) : report ? (
        <>
          <section className={styles.kpiStrip} aria-label="Métricas reais do repositório">
            {kpis.map((kpi) => (
              <div key={kpi.label} className={styles.kpi}>
                <span className={styles.kpiLabel}>{kpi.label}</span>
                <strong className={styles.kpiValue}>{kpi.value}</strong>
              </div>
            ))}
          </section>

          <div className={styles.twoCol}>
            <Section
              panel
              title="Distribuição por Camadas"
              subtitle="Proporção real de arquivos e linhas de código por responsabilidade arquitetural."
              icon={<Layers size={16} />}
            >
              <ul className={styles.layerList}>
                {report.layers.map((layer) => (
                  <li key={layer.id} className={styles.layerRow}>
                    <div className={styles.layerMeta}>
                      <strong>{layer.label}</strong>
                      <span className={styles.layerNums}>
                        {layer.fileCount} arq. · {layer.lineCount.toLocaleString('pt-BR')}{' '}
                        linhas · {layer.sharePct}%
                      </span>
                    </div>
                    <p className={styles.layerDesc}>{layer.description}</p>
                    {/* Valor dinâmico exposto como custom property (contrato §2.3). */}
                    <div
                      className={styles.barTrack}
                      role="progressbar"
                      aria-valuenow={layer.sharePct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`Participação da camada ${layer.label}`}
                    >
                      <div
                        className={styles.barFill}
                        style={{ '--layer-share': `${Math.max(4, Math.min(100, layer.sharePct))}%` } as React.CSSProperties}
                      />
                    </div>
                    {layer.samplePaths.length > 0 && (
                      <p className={styles.evidence}>
                        {layer.samplePaths.slice(0, 3).join(' · ')}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </Section>

            <Section
              panel
              title="Plano de Arquitetura Poliglota"
              subtitle="Estado atual dos 4 runtimes do Cérebro Poliglota e fronteiras de acoplamento."
              icon={<Compass size={16} />}
            >
              <ul className={styles.pillarList}>
                {report.polyglotPillars.map((pillar) => (
                  <li key={pillar.id} className={styles.pillarCard}>
                    <div className={styles.pillarTop}>
                      <div>
                        <h3 className={styles.pillarName}>{pillar.name}</h3>
                        <span className={styles.pillarRuntime}>{pillar.runtime}</span>
                      </div>
                      <Badge tone={PILLAR_STATUS_TONES[pillar.status] ?? 'neutral'}>
                        {PILLAR_STATUS_LABELS[pillar.status] || pillar.status}
                      </Badge>
                    </div>
                    <p className={styles.pillarDetail}>{pillar.detail}</p>
                  </li>
                ))}
              </ul>
            </Section>
          </div>

          <Section
            panel
            title={`Padrões de Projeto Identificados (${report.patterns.length})`}
            subtitle="Padrões detectados automaticamente com base nos módulos reais existentes no repositório."
            icon={<ShieldCheck size={16} />}
          >
            <Grid minItemWidth="wide" gap="md">
              {report.patterns.map((pattern) => (
                <article key={pattern.id} className={styles.patternCard}>
                  <p className={styles.kicker}>
                    <span>{CATEGORY_LABELS[pattern.category] || pattern.category}</span>
                    <span aria-hidden="true"> · </span>
                    <span className={styles.successText}>
                      Confiança {pattern.confidence === 'alta' ? 'Alta' : 'Média'}
                    </span>
                  </p>
                  <h3 className={styles.patternTitle}>{pattern.name}</h3>
                  <p className={styles.patternSummary}>{pattern.summary}</p>
                  {pattern.evidencePaths.length > 0 && (
                    <ul className={styles.evidenceList}>
                      {pattern.evidencePaths.map((ev) => (
                        <li key={ev}>{ev}</li>
                      ))}
                    </ul>
                  )}
                </article>
              ))}
            </Grid>
          </Section>

          <Section
            panel
            title={`Sugestões de Organização de Módulos & Pacotes (${filteredSuggestions.length})`}
            subtitle="Recomendações práticas para manter o código desacoplado, testável e pronto para escalar."
            icon={<Sparkles size={16} />}
            actions={
              <Toolbar label="Filtrar sugestões por prioridade">
                {SEVERITY_FILTERS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={styles.filterBtn}
                    aria-pressed={severityFilter === opt.id}
                    onClick={() => setSeverityFilter(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </Toolbar>
            }
          >
            {filteredSuggestions.length === 0 ? (
              <EmptyState
                compact
                title="Nenhuma sugestão nesta prioridade."
                description="Escolha outro filtro para ver as recomendações disponíveis."
              />
            ) : (
              <ul className={styles.suggestionList}>
                {filteredSuggestions.map((sug) => (
                  <li key={sug.id} className={styles.suggestionCard}>
                    <div className={styles.suggestionHead}>
                      <p className={styles.kicker}>
                        <Badge tone={SEVERITY_TONES[sug.severity] ?? 'neutral'}>
                          {SEVERITY_LABELS[sug.severity] || sug.severity}
                        </Badge>
                        <span aria-hidden="true"> · </span>
                        <span>{LAYER_BADGE_LABELS[sug.layer] || sug.layer}</span>
                      </p>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          handleDiscussSuggestion(sug.title, sug.rationale, sug.targetPaths)
                        }
                      >
                        <Cpu size={14} aria-hidden="true" />
                        <span>Discutir com @arquiteto</span>
                        <ArrowRight size={14} aria-hidden="true" />
                      </Button>
                    </div>

                    <h3 className={styles.suggestionTitle}>{sug.title}</h3>
                    <p className={styles.suggestionRationale}>{sug.rationale}</p>

                    {sug.actionSteps.length > 0 && (
                      <ol className={styles.steps}>
                        {sug.actionSteps.map((step, index) => (
                          <li key={index}>{step}</li>
                        ))}
                      </ol>
                    )}

                    {sug.targetPaths.length > 0 && (
                      <p className={styles.targets}>Alvos: {sug.targetPaths.join(' · ')}</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section
            panel
            title="Mapa de Diretórios & Maiores Arquivos"
            subtitle={
              <>
                Raiz inspecionada: <span className={styles.mono}>{report.rootName}</span> ·
                Atualizado em{' '}
                <span className={styles.mono}>
                  {new Date(report.analyzedAt).toLocaleTimeString('pt-BR')}
                </span>
              </>
            }
            icon={<FolderTree size={16} />}
            actions={
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={showTree}
                aria-controls="arch-tree-content"
                onClick={() => setShowTree((prev) => !prev)}
              >
                <span>{showTree ? 'Ocultar mapa detalhado' : 'Expandir mapa detalhado'}</span>
              </Button>
            }
          >
            {showTree && (
              <div id="arch-tree-content" className={styles.twoCol}>
                <div className={styles.treeBlock}>
                  <h3 className={styles.treeTitle}>Diretórios com mais arquivos</h3>
                  <DataTable
                    label="Diretórios com mais arquivos"
                    rows={report.directories.slice(0, 14)}
                    getRowKey={(dir) => dir.path}
                    columns={[
                      {
                        key: 'path',
                        header: 'Diretório',
                        render: (dir) => <span className={styles.mono}>{dir.path}</span>,
                      },
                      {
                        key: 'count',
                        header: 'Arquivos',
                        align: 'end',
                        render: (dir) => (
                          <span className={styles.nums}>
                            {dir.fileCount} arq. ({dir.extensions.slice(0, 3).join(', ')})
                          </span>
                        ),
                      },
                    ]}
                  />
                </div>

                <div className={styles.treeBlock}>
                  <h3 className={styles.treeTitle}>Maiores arquivos (candidatos a fatiamento)</h3>
                  <DataTable
                    label="Maiores arquivos (candidatos a fatiamento)"
                    rows={report.largestFiles.slice(0, 10)}
                    getRowKey={(file) => file.path}
                    columns={[
                      {
                        key: 'path',
                        header: 'Arquivo',
                        render: (file) => <span className={styles.mono}>{file.path}</span>,
                      },
                      {
                        key: 'lines',
                        header: 'Linhas',
                        align: 'end',
                        render: (file) => (
                          <span className={styles.nums}>
                            {file.lines.toLocaleString('pt-BR')} linhas
                          </span>
                        ),
                      },
                    ]}
                  />
                </div>
              </div>
            )}
          </Section>
        </>
      ) : null}
    </Page>
  );
};
