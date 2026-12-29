import React, { useEffect, useMemo, useRef, useState } from 'react';
import { emitAppEvent } from '../../shared/state/appBus';
import {
  GitBranch,
  Sparkles,
  ShieldCheck,
  Star,
  GitFork,
  ExternalLink,
  Layers,
  Bot,
  Database,
  CheckCircle2,
  Folder,
  FileCode2,
  Loader2,
  ArrowRight,
  Terminal,
  Package,
  Clock,
} from 'lucide-react';
import {
  CURATED_GITHUB_EXAMPLES,
  CuratedGitHubExample,
  GitHubIncorporationMode,
  GitHubRepoInspection,
} from '../../services/studios/githubImporterEngine';
import {
  fetchGitHubHistoryApi,
  incorporateGitHubRepoApi,
  inspectGitHubRepoApi,
} from '../../services/api/githubImporter';
import { fetchAgents } from '../../api';
import { AgentInfo, getAgentLabel } from '../../types';
import { notify } from '../../shared/common/Toast';
import { Alert, Button, SearchField } from '../../components/ui';
import { FormField, Grid, Page, PageHeader, Section } from '../../components/ui/layout';
import styles from './GitHubImporterView.module.css';

interface GitHubImporterViewProps {
  onNavigate?: (tab: string) => void;
}

const MODE_LABELS: Record<GitHubIncorporationMode, string> = {
  skill: 'Habilidade',
  agent: 'Agente',
  knowledge: 'Conhecimento',
};

export const GitHubImporterView: React.FC<GitHubImporterViewProps> = ({ onNavigate }) => {
  const [examples, setExamples] = useState<CuratedGitHubExample[]>(CURATED_GITHUB_EXAMPLES);
  const [history, setHistory] = useState<GitHubRepoInspection[]>([]);
  const [agents, setAgents] = useState<AgentInfo[]>([]);

  const [repoUrl, setRepoUrl] = useState('');
  const [useAi, setUseAi] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [activeInspectionId, setActiveInspectionId] = useState<string | null>(null);
  const [selectedSkillAgents, setSelectedSkillAgents] = useState<string[]>(['calmon_master']);
  const [customSkillName, setCustomSkillName] = useState('');
  const [customAgentName, setCustomAgentName] = useState('');
  const [incorporatingMode, setIncorporatingMode] = useState<GitHubIncorporationMode | null>(null);
  const [lastResultMessage, setLastResultMessage] = useState<{
    mode: GitHubIncorporationMode;
    text: string;
  } | null>(null);

  const reportSectionRef = useRef<HTMLElement | null>(null);

  const activeInspection = useMemo(
    () => history.find((item) => item.id === activeInspectionId) || history[0] || null,
    [history, activeInspectionId]
  );

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetchGitHubHistoryApi().catch(() => ({ examples: CURATED_GITHUB_EXAMPLES, items: [] })),
      fetchAgents().catch(() => []),
    ]).then(([ghData, agentsData]) => {
      if (cancelled) return;
      if (ghData.examples?.length) setExamples(ghData.examples);
      setHistory(ghData.items || []);
      if (ghData.items?.length) {
        setActiveInspectionId((prev) => prev || ghData.items[0].id);
      }
      setAgents(agentsData);
      if (agentsData.length > 0) {
        setSelectedSkillAgents((prev) => {
          const valid = prev.filter((r) => agentsData.some((a) => a.role === r));
          return valid.length > 0 ? valid : [agentsData[0].role];
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!activeInspection) return;
    setCustomSkillName(activeInspection.suggestedSkillName);
    setCustomAgentName(activeInspection.suggestedAgentName);
    setLastResultMessage(null);
  }, [activeInspection?.id]);

  const scrollToReport = () => {
    requestAnimationFrame(() => {
      reportSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const runInspection = async (urlToInspect: string) => {
    const clean = urlToInspect.trim();
    if (!clean) {
      setErrorMsg('Cole o link de um repositório público do GitHub (ex.: https://github.com/usuario/projeto).');
      return;
    }
    setErrorMsg(null);
    setInspecting(true);
    setLastResultMessage(null);
    try {
      const inspection = await inspectGitHubRepoApi({ url: clean, useAi });
      setHistory((prev) => [inspection, ...prev.filter((item) => item.id !== inspection.id)]);
      setActiveInspectionId(inspection.id);
      notify(`Repositório "${inspection.fullName}" analisado com segurança (somente leitura).`, 'success');
      scrollToReport();
    } catch (err: any) {
      const msg = err?.message || 'Não foi possível ler este repositório do GitHub.';
      setErrorMsg(msg);
      notify(msg, 'error');
    } finally {
      setInspecting(false);
    }
  };

  const handleInspectSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runInspection(repoUrl);
  };

  const toggleAgentForSkill = (role: string) => {
    setSelectedSkillAgents((prev) =>
      prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]
    );
  };

  const handleIncorporate = async (mode: GitHubIncorporationMode) => {
    if (!activeInspection) return;
    setIncorporatingMode(mode);
    setErrorMsg(null);
    try {
      const res = await incorporateGitHubRepoApi({
        inspectionId: activeInspection.id,
        mode,
        approvedByUser: true,
        customName:
          mode === 'skill'
            ? customSkillName.trim() || undefined
            : mode === 'agent'
              ? customAgentName.trim() || undefined
              : undefined,
        assignedAgents: mode === 'skill' ? selectedSkillAgents : undefined,
      });

      setHistory((prev) =>
        prev.map((item) => (item.id === res.inspection.id ? res.inspection : item))
      );
      setLastResultMessage({ mode, text: res.message });
      notify(res.message, 'success');

      if (mode === 'agent' || mode === 'skill') {
        emitAppEvent('calmon:agents-updated');
      }
    } catch (err: any) {
      const msg = err?.message || 'Não foi possível concluir a incorporação.';
      setErrorMsg(msg);
      notify(msg, 'error');
    } finally {
      setIncorporatingMode(null);
    }
  };

  return (
    <Page className={styles.view}>
      <PageHeader
        icon={<GitBranch size={18} aria-hidden="true" />}
        title="Importador de Repositórios do GitHub"
        subtitle="Cole o link de qualquer repositório público do GitHub. O Calmon IA lê a estrutura e a documentação em português e permite incorporar com 1 clique como Habilidade, Novo Agente ou Base de Conhecimento."
        meta={[
          <span key="readonly-pill" className={styles.statusPill}>
            <ShieldCheck size={14} aria-hidden="true" />
            <span>Análise somente leitura · aprovação obrigatória</span>
          </span>,
        ]}
      />

      {/* Formulário de Leitura do Repositório */}
      <Section panel aria-label="Ler repositório do GitHub" className={styles.formSection}>
        <form onSubmit={handleInspectSubmit} className={styles.inspectForm}>
          <FormField id="github-repo-url" label="Link ou nome do repositório público no GitHub">
            <div className={styles.inspectRow}>
              <SearchField
                id="github-repo-url"
                placeholder="https://github.com/usuario/projeto ou usuario/projeto"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                containerClassName={styles.urlField}
              />
              <Button
                type="submit"
                disabled={inspecting}
                variant="primary"
                className={styles.submitBtn}
              >
                {inspecting ? (
                  <>
                    <Loader2 size={15} className="spin" aria-hidden="true" />
                    <span>Analisando repositório...</span>
                  </>
                ) : (
                  <>
                    <GitBranch size={15} aria-hidden="true" />
                    <span>Ler e Analisar</span>
                  </>
                )}
              </Button>
            </div>
          </FormField>

          {/* Exemplos rápidos + opção Gemini */}
          <div className={styles.examplesRow}>
            <div className={styles.examplesGroup}>
              <span className={styles.examplesLabel}>Testar com 1 clique:</span>
              {examples.map((ex) => (
                <Button
                  key={ex.label}
                  type="button"
                  disabled={inspecting}
                  onClick={() => {
                    setRepoUrl(ex.url);
                    void runInspection(ex.url);
                  }}
                  variant="secondary"
                  size="xs"
                  title={ex.hint}
                  className={styles.exampleBtn}
                >
                  {ex.label}
                </Button>
              ))}
            </div>

            <label className={styles.aiToggle}>
              <input
                type="checkbox"
                checked={useAi}
                onChange={(e) => setUseAi(e.target.checked)}
                className={styles.aiCheckbox}
              />
              <Sparkles size={14} aria-hidden="true" />
              <span>Enriquecer resumo com IA (Gemini)</span>
            </label>
          </div>

          {errorMsg && (
            <Alert tone="danger" title="Não foi possível analisar o repositório">
              {errorMsg}
            </Alert>
          )}
        </form>
      </Section>

      {/* Relatório da Análise + Painel de Incorporação */}
      {activeInspection && (
        <section
          ref={reportSectionRef}
          className={styles.reportCard}
          aria-label="Relatório da análise do repositório"
        >
          {/* Cabeçalho do Repositório Analisado */}
          <div className={styles.reportHeader}>
            <div className={styles.reportHeaderMain}>
              <div className={styles.reportTitleRow}>
                <h2 className={styles.reportTitle}>{activeInspection.fullName}</h2>
                <span className={styles.langBadge}>{activeInspection.primaryLanguage}</span>
                <span className={styles.licenseBadge}>{activeInspection.license}</span>
                <span className={styles.stars}>
                  <Star size={13} aria-hidden="true" />
                  {activeInspection.stars.toLocaleString('pt-BR')}
                </span>
                <span className={styles.forks}>
                  <GitFork size={13} aria-hidden="true" />
                  {activeInspection.forks.toLocaleString('pt-BR')}
                </span>
              </div>

              {activeInspection.incorporatedModes.length > 0 && (
                <div className={styles.incorporatedRow}>
                  {activeInspection.incorporatedModes.map((m) => (
                    <span key={m} className={styles.incorporatedBadge}>
                      <CheckCircle2 size={12} aria-hidden="true" />
                      <span>Incorporado como {MODE_LABELS[m]}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <a
              href={activeInspection.canonicalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`ds-btn ds-btn--secondary ds-btn--sm ${styles.githubLink}`}
            >
              <ExternalLink size={14} aria-hidden="true" />
              <span>Abrir no GitHub</span>
            </a>
          </div>

          {/* Corpo da Análise */}
          <div className={styles.reportBody}>
            {/* Resumo + Como turbina o calmon */}
            <Grid minItemWidth="wide">
              <div className={styles.subcard}>
                <div className={styles.eyebrowAccent}>O que este projeto faz</div>
                <p className={styles.summaryText}>{activeInspection.summaryPtBr}</p>
              </div>
              <div className={styles.subcard}>
                <div className={styles.eyebrowInfo}>Como pode turbinar o JARVIS</div>
                <p className={styles.summaryMuted}>{activeInspection.howItBoostscalmon}</p>
              </div>
            </Grid>

            {/* Capacidades Detectadas + Estrutura de Arquivos */}
            <Grid minItemWidth="wide">
              <div className={styles.subcard}>
                <h3 className={styles.subcardTitle}>
                  Funções e capacidades detectadas ({activeInspection.detectedCapabilities.length})
                </h3>
                <div className={styles.capabilityList}>
                  {activeInspection.detectedCapabilities.map((cap) => (
                    <div key={cap.id} className={styles.capabilityItem}>
                      <div className={styles.capabilityTitle}>{cap.title}</div>
                      <div className={styles.capabilityDesc}>{cap.description}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className={styles.subcard}>
                <h3 className={styles.subcardTitle}>Estrutura inspecionada (raiz)</h3>
                <div className={styles.fileList}>
                  {activeInspection.filesPreview.slice(0, 18).map((file) => (
                    <span
                      key={file.path}
                      className={styles.fileChip}
                      data-kind={file.type === 'dir' ? 'dir' : 'file'}
                    >
                      {file.type === 'dir' ? (
                        <Folder size={12} aria-hidden="true" />
                      ) : (
                        <FileCode2 size={12} aria-hidden="true" />
                      )}
                      <span>{file.name}</span>
                    </span>
                  ))}
                </div>

                {activeInspection.detectedScripts.length > 0 && (
                  <div className={styles.metaBlock}>
                    <div className={styles.miniLabel}>
                      <Terminal size={12} aria-hidden="true" />
                      <span>Scripts encontrados no package.json:</span>
                    </div>
                    <div className={styles.scriptList}>
                      {activeInspection.detectedScripts.map((script) => (
                        <code key={script} className={styles.scriptCode}>
                          {script}
                        </code>
                      ))}
                    </div>
                  </div>
                )}

                {activeInspection.topDependencies.length > 0 && (
                  <div className={styles.metaBlock}>
                    <div className={styles.miniLabel}>
                      <Package size={12} aria-hidden="true" />
                      <span>Principais dependências:</span>
                    </div>
                    <div className={styles.depsText}>
                      {activeInspection.topDependencies.slice(0, 10).join(' · ')}
                    </div>
                  </div>
                )}
              </div>
            </Grid>

            {/* Banner de Sucesso após Incorporação com Atalho */}
            {lastResultMessage && (
              <div role="status" className={styles.successBanner}>
                <div className={styles.successBannerText}>
                  <CheckCircle2 size={16} aria-hidden="true" />
                  <span>{lastResultMessage.text}</span>
                </div>
                {onNavigate && (
                  <Button
                    type="button"
                    onClick={() =>
                      onNavigate(
                        lastResultMessage.mode === 'skill'
                          ? 'skills'
                          : lastResultMessage.mode === 'agent'
                            ? 'agents'
                            : 'knowledge'
                      )
                    }
                    variant="secondary"
                    size="xs"
                  >
                    <span>
                      Abrir em{' '}
                      {lastResultMessage.mode === 'skill'
                        ? 'Habilidades'
                        : lastResultMessage.mode === 'agent'
                          ? 'Meus Agentes'
                          : 'Base de Conhecimento'}
                    </span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </Button>
                )}
              </div>
            )}

            {/* 3 Opções de Incorporação com Aprovação Explícita */}
            <div className={styles.incorporateBlock}>
              <div>
                <h3 className={styles.incorporateTitle}>
                  Incorporar à Calmon IA (escolha como deseja usar)
                </h3>
                <p className={styles.incorporateHint}>
                  Nenhuma alteração é aplicada automaticamente — clique abaixo para aprovar e incorporar o modo desejado.
                </p>
              </div>

              <Grid minItemWidth="wide">
                {/* Card 1: Habilidade */}
                <div className={styles.modeCard}>
                  <div className={styles.modeCardStack}>
                    <div className={styles.modeCardHead} data-tone="accent">
                      <Layers size={16} aria-hidden="true" />
                      <strong className={styles.modeTitle}>1. Incorporar como Habilidade</strong>
                    </div>
                    <p className={styles.modeDesc}>
                      Transforma os recursos e instruções deste repositório em uma Habilidade vinculada aos agentes escolhidos.
                    </p>
                    <input
                      type="text"
                      className={`ds-control ${styles.modeInput}`}
                      aria-label="Nome da habilidade"
                      value={customSkillName}
                      onChange={(e) => setCustomSkillName(e.target.value)}
                      placeholder="Nome da habilidade"
                    />
                    <div className={styles.agentPicker}>
                      <span className={styles.agentPickerLabel}>
                        Vincular aos agentes ({selectedSkillAgents.length} selecionado(s)):
                      </span>
                      <div className={styles.agentChips}>
                        {agents.slice(0, 12).map((ag) => {
                          const checked = selectedSkillAgents.includes(ag.role);
                          return (
                            <Button
                              key={ag.role}
                              type="button"
                              onClick={() => toggleAgentForSkill(ag.role)}
                              variant={checked ? 'primary' : 'ghost'}
                              size="xs"
                              aria-pressed={checked}
                              className={styles.agentChip}
                            >
                              {ag.proper_name || getAgentLabel(ag.role)}
                            </Button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  <Button
                    type="button"
                    disabled={incorporatingMode !== null}
                    onClick={() => void handleIncorporate('skill')}
                    variant="primary"
                    size="sm"
                    block
                  >
                    {incorporatingMode === 'skill' ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <Layers size={14} aria-hidden="true" />
                    )}
                    <span>Aprovar e Criar Habilidade</span>
                  </Button>
                </div>

                {/* Card 2: Novo Agente */}
                <div className={styles.modeCard}>
                  <div className={styles.modeCardStack}>
                    <div className={styles.modeCardHead} data-tone="info">
                      <Bot size={16} aria-hidden="true" />
                      <strong className={styles.modeTitle}>2. Incorporar como Novo Agente</strong>
                    </div>
                    <p className={styles.modeDesc}>
                      Cria um especialista dedicado pronto no Dock inferior e no Chat com a documentação deste projeto.
                    </p>
                    <input
                      type="text"
                      className={`ds-control ${styles.modeInput}`}
                      aria-label="Nome do especialista"
                      value={customAgentName}
                      onChange={(e) => setCustomAgentName(e.target.value)}
                      placeholder="Nome do especialista"
                    />
                    <div className={styles.monoNote}>
                      Atalho no chat:{' '}
                      <strong className={styles.monoValue}>
                        {activeInspection.suggestedAgentHandle}
                      </strong>
                    </div>
                  </div>

                  <Button
                    type="button"
                    disabled={incorporatingMode !== null}
                    onClick={() => void handleIncorporate('agent')}
                    variant="secondary"
                    size="sm"
                    block
                  >
                    {incorporatingMode === 'agent' ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <Bot size={14} aria-hidden="true" />
                    )}
                    <span>Aprovar e Criar Agente</span>
                  </Button>
                </div>

                {/* Card 3: Base de Conhecimento */}
                <div className={styles.modeCard}>
                  <div className={styles.modeCardStack}>
                    <div className={styles.modeCardHead} data-tone="success">
                      <Database size={16} aria-hidden="true" />
                      <strong className={styles.modeTitle}>3. Salvar na Base de Conhecimento</strong>
                    </div>
                    <p className={styles.modeDesc}>
                      Indexa o resumo técnico, arquitetura, scripts e trecho do README no Cofre de Conhecimento para qualquer agente consultar.
                    </p>
                    <div className={styles.monoNote}>
                      github-{activeInspection.owner}-{activeInspection.repo}.md
                    </div>
                  </div>

                  <Button
                    type="button"
                    disabled={incorporatingMode !== null}
                    onClick={() => void handleIncorporate('knowledge')}
                    variant="secondary"
                    size="sm"
                    block
                  >
                    {incorporatingMode === 'knowledge' ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <Database size={14} aria-hidden="true" />
                    )}
                    <span>Aprovar e Indexar Conhecimento</span>
                  </Button>
                </div>
              </Grid>
            </div>
          </div>
        </section>
      )}

      {/* Histórico de Repositórios Analisados */}
      {history.length > 0 && (
        <Section
          title={`Repositórios analisados recentemente (${history.length})`}
          aria-label="Histórico de repositórios analisados"
        >
          <Grid minItemWidth="panel">
            {history.map((item) => {
              const selected = activeInspection?.id === item.id;
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setActiveInspectionId(item.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setActiveInspectionId(item.id);
                    }
                  }}
                  className={styles.historyCard}
                  aria-pressed={selected}
                  data-selected={selected || undefined}
                >
                  <div className={styles.historyCardTop}>
                    <strong className={styles.historyName}>{item.fullName}</strong>
                    <span className={styles.historyLang}>{item.primaryLanguage}</span>
                  </div>
                  <div className={styles.historyModes}>
                    {item.incorporatedModes.length === 0 ? (
                      <span className={styles.historyMuted}>
                        <Clock size={11} aria-hidden="true" /> Somente analisado
                      </span>
                    ) : (
                      item.incorporatedModes.map((m) => (
                        <span key={m} className={styles.historyModeBadge}>
                          {MODE_LABELS[m]}
                        </span>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </Grid>
        </Section>
      )}
    </Page>
  );
};
