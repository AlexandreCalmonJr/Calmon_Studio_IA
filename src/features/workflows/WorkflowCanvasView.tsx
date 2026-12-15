import React, { useState, useRef, useEffect } from 'react';
import { subscribeAppEvent } from '../../shared/state/appBus';
import {
  Zap,
  Plus,
  Play,
  ZoomIn,
  ZoomOut,
  MousePointer2,
  Hand,
  StickyNote,
  ChevronDown,
  Bot,
  Webhook,
  Clock,
  Sparkles,
  Trash2,
  Save,
  Loader2,
  CheckCircle2,
  AlertCircle,
  LayoutTemplate,
  History,
  X,
} from 'lucide-react';
import { notify } from '../../shared/common/Toast';
import {
  fetchAgents,
  fetchWorkflowsHub,
  generateWorkflowFromPrompt,
  saveWorkflowRecord,
  deleteWorkflowRecord,
  executeWorkflowNow,
  subscribecalmonRealtime,
} from '../../api';
import type { AgentInfo } from '../../types';
import type {
  SavedWorkflowRecord,
  WorkflowRunRecord,
  WorkflowTemplateItem,
} from '../../services/api/orchestration';
import { validateCronSchedule } from '../../services/agents/multiOrchestrator';
import { Button, IconButton } from '../../components/ui';
import { FormField, Page, PageHeader, Section, Toolbar } from '../../components/ui/layout';
import styles from './WorkflowCanvasView.module.css';

export interface WorkflowNode {
  id: string;
  type: 'trigger' | 'agent' | 'condition' | 'action' | 'note';
  title: string;
  subtitle: string;
  iconName: 'zap' | 'bot' | 'clock' | 'webhook' | 'sparkles' | 'note';
  x: number;
  y: number;
  status: 'idle' | 'running' | 'success' | 'error';
  agentRole?: string;
  config?: Record<string, any>;
}

export interface WorkflowConnection {
  id: string;
  fromNodeId: string;
  toNodeId: string;
}

const FALLBACK_NODES: WorkflowNode[] = [
  {
    id: 'node-trigger-1',
    type: 'trigger',
    title: 'Gatilho de Entrada',
    subtitle: 'Agendamento Cron ou Comando no Chat',
    iconName: 'clock',
    x: 90,
    y: 160,
    status: 'idle',
  },
  {
    id: 'node-agent-1',
    type: 'agent',
    title: 'Atlas · Arquiteto',
    subtitle: 'Pesquisa profunda e síntese estruturada',
    iconName: 'bot',
    x: 410,
    y: 160,
    status: 'idle',
  },
  {
    id: 'node-action-1',
    type: 'action',
    title: 'Entregar & Salvar no Cérebro',
    subtitle: 'Notificação + registro no Segundo Cérebro',
    iconName: 'sparkles',
    x: 730,
    y: 160,
    status: 'idle',
  },
];

const FALLBACK_CONNECTIONS: WorkflowConnection[] = [
  { id: 'conn-1', fromNodeId: 'node-trigger-1', toNodeId: 'node-agent-1' },
  { id: 'conn-2', fromNodeId: 'node-agent-1', toNodeId: 'node-action-1' },
];

const NODE_STATUS_LABEL: Record<WorkflowNode['status'], string> = {
  idle: '',
  running: 'Executando…',
  success: 'Concluído',
  error: 'Erro',
};

export const WorkflowCanvasView: React.FC = () => {
  const [workflows, setWorkflows] = useState<SavedWorkflowRecord[]>([]);
  const [templates, setTemplates] = useState<WorkflowTemplateItem[]>([]);
  const [runs, setRuns] = useState<WorkflowRunRecord[]>([]);
  const [installedAgents, setInstalledAgents] = useState<AgentInfo[]>([]);
  const [agentSearch, setAgentSearch] = useState('');
  const [activeWorkflowId, setActiveWorkflowId] = useState<string | null>(null);

  const [workflowTitle, setWorkflowTitle] = useState('Rotina Proativa Inteligente');
  const [workflowDescription, setWorkflowDescription] = useState('');
  const [scheduleCron, setScheduleCron] = useState('0 8 * * 1-5');
  const [scheduleLabel, setScheduleLabel] = useState('Seg-Sex às 08:00');
  const [scheduleEnabled, setScheduleEnabled] = useState(true);
  const [nodes, setNodes] = useState<WorkflowNode[]>(FALLBACK_NODES);
  const [connections, setConnections] = useState<WorkflowConnection[]>(FALLBACK_CONNECTIONS);

  // Flow Architect natural-language bar
  const [architectPrompt, setArchitectPrompt] = useState('');
  const [generatingFlow, setGeneratingFlow] = useState(false);
  const [savingFlow, setSavingFlow] = useState(false);
  const [runningFlow, setRunningFlow] = useState(false);
  const [loadingHub, setLoadingHub] = useState(true);

  // Panels
  const [showTemplates, setShowTemplates] = useState(false);
  const [showRunLog, setShowRunLog] = useState(false);
  const [activeRun, setActiveRun] = useState<WorkflowRunRecord | null>(null);

  // Canvas interaction state
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [activeTool, setActiveTool] = useState<'select' | 'pan'>('select');
  const [zoom, setZoom] = useState(100);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [startPan, setStartPan] = useState({ x: 0, y: 0 });
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [titleDropdownOpen, setTitleDropdownOpen] = useState(false);
  const [isRenamingTitle, setIsRenamingTitle] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [addNodeMenuOpen, setAddNodeMenuOpen] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);

  const applyWorkflowToCanvas = (wf: SavedWorkflowRecord) => {
    setActiveWorkflowId(wf.id);
    setWorkflowTitle(wf.title);
    setWorkflowDescription(wf.description || '');
    setScheduleCron(wf.schedule_cron || '0 9 * * *');
    setScheduleLabel(wf.schedule_label || 'Agendamento ativo');
    setScheduleEnabled(wf.schedule_enabled !== false);
    setNodes(
      Array.isArray(wf.nodes) && wf.nodes.length > 0
        ? wf.nodes.map((n) => ({ ...n, status: n.status || 'idle' }))
        : FALLBACK_NODES
    );
    setConnections(Array.isArray(wf.connections) ? wf.connections : FALLBACK_CONNECTIONS);
    setSelectedNodeId(null);
    setPanOffset({ x: 0, y: 0 });
    setZoom(100);
  };

  useEffect(() => {
    let active = true;
    setLoadingHub(true);
    fetchWorkflowsHub()
      .then((hub) => {
        if (!active) return;
        const wfList = Array.isArray(hub.workflows) ? hub.workflows : [];
        setWorkflows(wfList);
        setTemplates(Array.isArray(hub.templates) ? hub.templates : []);
        const runList = Array.isArray(hub.runs) ? hub.runs : [];
        setRuns(runList);
        if (runList.length > 0) setActiveRun(runList[0]);
        if (wfList.length > 0) {
          applyWorkflowToCanvas(wfList[0]);
        }
      })
      .catch((err) => {
        if (active) console.warn('Falha ao carregar Workflows Hub:', err);
      })
      .finally(() => {
        if (active) setLoadingHub(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const loadAgents = () => {
      fetchAgents()
        .then((list) => {
          if (active && Array.isArray(list)) setInstalledAgents(list);
        })
        .catch(() => {});
    };
    loadAgents();
    const unsubAgents = subscribeAppEvent("calmon:agents-updated", loadAgents);
    return () => {
      active = false;
      unsubAgents();
    };
  }, []);

  // Subscribe to real-time execution progress
  useEffect(() => {
    return subscribecalmonRealtime((event) => {
      const data = event.payload || {};
      if (event.type === 'workflow_run_progress' && data.node_id) {
        setNodes((prev) =>
          prev.map((n) =>
            n.id === data.node_id
              ? { ...n, status: (data.status as WorkflowNode['status']) || 'running' }
              : n
          )
        );
      }
    });
  }, []);

  const isCronValid = validateCronSchedule(scheduleCron);

  const handleGenerateFromPrompt = async (promptOverride?: string) => {
    const prompt = (promptOverride ?? architectPrompt).trim();
    if (!prompt) {
      notify('Descreva o fluxo desejado em português para o Flow Architect montar.', 'warning');
      return;
    }
    setGeneratingFlow(true);
    try {
      const created = await generateWorkflowFromPrompt(prompt);
      setWorkflows((prev) => [created, ...prev.filter((w) => w.id !== created.id)]);
      applyWorkflowToCanvas(created);
      setArchitectPrompt('');
      setShowTemplates(false);
      notify(`Flow Architect montou "${created.title}" com ${created.nodes.length} nós.`, 'success');
    } catch (err: any) {
      notify(err?.message || 'Erro ao gerar fluxo com Flow Architect.', 'error');
    } finally {
      setGeneratingFlow(false);
    }
  };

  const handleSaveWorkflow = async () => {
    if (!isCronValid) {
      notify('Expressão Cron inválida. Use 5 campos (ex.: 0 9 * * *).', 'warning');
      return;
    }
    const invalidAgentNodes = nodes.filter(
      (n) => n.type === 'agent' && (!n.agentRole || !installedAgents.some((a) => a.role === n.agentRole))
    );
    if (invalidAgentNodes.length > 0) {
      notify(`Não é possível salvar: etapa de agente inválida (${invalidAgentNodes.map((n) => n.title).join(', ')}).`, 'warning');
      return;
    }
    setSavingFlow(true);
    try {
      const saved = await saveWorkflowRecord({
        id: activeWorkflowId || undefined,
        title: workflowTitle.trim() || 'Fluxo sem título',
        description: workflowDescription,
        schedule_cron: scheduleCron.trim(),
        schedule_label: scheduleLabel.trim() || scheduleCron.trim(),
        schedule_enabled: scheduleEnabled,
        nodes,
        connections,
      });
      setActiveWorkflowId(saved.id);
      setWorkflows((prev) => [saved, ...prev.filter((w) => w.id !== saved.id)]);
      notify(`Fluxo "${saved.title}" salvo com agendamento (${saved.schedule_cron}).`, 'success');
    } catch (err: any) {
      notify(err?.message || 'Erro ao salvar fluxo.', 'error');
    } finally {
      setSavingFlow(false);
    }
  };

  const handleDeleteWorkflow = async () => {
    if (!activeWorkflowId) return;
    try {
      await deleteWorkflowRecord(activeWorkflowId);
      const remaining = workflows.filter((w) => w.id !== activeWorkflowId);
      setWorkflows(remaining);
      if (remaining.length > 0) {
        applyWorkflowToCanvas(remaining[0]);
      } else {
        setActiveWorkflowId(null);
        setWorkflowTitle('Novo Fluxo');
        setNodes(FALLBACK_NODES);
        setConnections(FALLBACK_CONNECTIONS);
      }
      setTitleDropdownOpen(false);
      notify('Fluxo removido.', 'info');
    } catch (err: any) {
      notify(err?.message || 'Erro ao remover fluxo.', 'error');
    }
  };

  const handleRunWorkflow = async () => {
    const invalidAgentNodes = nodes.filter(
      (n) => n.type === 'agent' && (!n.agentRole || !installedAgents.some((a) => a.role === n.agentRole))
    );
    if (invalidAgentNodes.length > 0) {
      notify(`Fluxo contém etapa de agente inválida: ${invalidAgentNodes.map((n) => n.title).join(', ')}.`, 'warning');
      return;
    }
    setRunningFlow(true);
    setShowRunLog(true);
    if (nodes.length >= 4) {
      setZoom(74);
      setPanOffset({ x: -30, y: 10 });
    }
    try {
      // Ensure workflow is persisted first so backend runs exact current nodes
      let targetId = activeWorkflowId;
      const saved = await saveWorkflowRecord({
        id: targetId || undefined,
        title: workflowTitle.trim() || 'Fluxo de Trabalho',
        description: workflowDescription,
        schedule_cron: isCronValid ? scheduleCron.trim() : '0 9 * * *',
        schedule_label: scheduleLabel,
        schedule_enabled: scheduleEnabled,
        nodes,
        connections,
      });
      targetId = saved.id;
      setActiveWorkflowId(saved.id);
      setWorkflows((prev) => [saved, ...prev.filter((w) => w.id !== saved.id)]);

      // Mark nodes running immediately
      setNodes((prev) => prev.map((n, i) => ({ ...n, status: i === 0 ? 'running' : 'idle' })));

      const run = await executeWorkflowNow(targetId);
      setActiveRun(run);
      setRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)].slice(0, 20));
      setNodes((prev) =>
        prev.map((n) => {
          const step = run.steps.find((s) => s.node_id === n.id);
          return { ...n, status: step ? step.status : 'success' };
        })
      );
      setWorkflows((prev) =>
        prev.map((w) =>
          w.id === targetId
            ? { ...w, last_run_at: run.finished_at, last_run_status: run.status }
            : w
        )
      );
      notify(`Fluxo "${saved.title}" executado (${run.steps.length} etapas concluídas).`, 'success');
    } catch (err: any) {
      setNodes((prev) => prev.map((n) => ({ ...n, status: n.status === 'running' ? 'error' : n.status })));
      notify(err?.message || 'Erro durante a execução do fluxo.', 'error');
    } finally {
      setRunningFlow(false);
    }
  };

  const handleZoomIn = () => setZoom((prev) => Math.min(prev + 15, 180));
  const handleZoomOut = () => setZoom((prev) => Math.max(prev - 15, 50));
  const handleResetZoom = () => {
    setZoom(100);
    setPanOffset({ x: 0, y: 0 });
  };

  const handleNodeMouseDown = (e: React.MouseEvent, id: string) => {
    if (activeTool !== 'select') return;
    e.stopPropagation();
    setSelectedNodeId(id);
    setDraggingNodeId(id);
    const node = nodes.find((n) => n.id === id);
    if (node) {
      setDragOffset({
        x: e.clientX / (zoom / 100) - node.x,
        y: e.clientY / (zoom / 100) - node.y,
      });
    }
  };

  const handleCanvasMouseDown = (e: React.MouseEvent) => {
    if (activeTool === 'pan' || e.button === 1 || (e.button === 0 && e.altKey)) {
      setIsPanning(true);
      setStartPan({ x: e.clientX - panOffset.x, y: e.clientY - panOffset.y });
    } else {
      setSelectedNodeId(null);
      setAddNodeMenuOpen(false);
      setTitleDropdownOpen(false);
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isPanning) {
      setPanOffset({ x: e.clientX - startPan.x, y: e.clientY - startPan.y });
    } else if (draggingNodeId) {
      const scale = zoom / 100;
      const newX = Math.round(e.clientX / scale - dragOffset.x);
      const newY = Math.round(e.clientY / scale - dragOffset.y);
      setNodes((prev) => prev.map((n) => (n.id === draggingNodeId ? { ...n, x: newX, y: newY } : n)));
    }
  };

  const handleMouseUp = () => {
    setIsPanning(false);
    setDraggingNodeId(null);
  };

  const handleAddNode = (
    type: WorkflowNode['type'],
    title: string,
    subtitle: string,
    iconName: WorkflowNode['iconName'],
    agentRole?: string
  ) => {
    const id = `node-${Date.now().toString(36)}`;
    const lastNode = nodes[nodes.length - 1];
    const newNode: WorkflowNode = {
      id,
      type,
      title,
      subtitle,
      iconName,
      x: lastNode ? lastNode.x + 310 : 120,
      y: lastNode ? lastNode.y : 180,
      status: 'idle',
      agentRole,
    };
    setNodes((prev) => [...prev, newNode]);
    const connectFrom = selectedNodeId || lastNode?.id;
    if (connectFrom) {
      setConnections((prev) => [...prev, { id: `conn-${Date.now().toString(36)}`, fromNodeId: connectFrom, toNodeId: id }]);
    }
    setSelectedNodeId(id);
    setAddNodeMenuOpen(false);
    notify(`Passo "${title}" adicionado ao fluxo.`, 'info');
  };

  const handleUpdateSelectedNode = (patch: Partial<WorkflowNode>) => {
    if (!selectedNodeId) return;
    setNodes((prev) =>
      prev.map((n) => (n.id === selectedNodeId ? { ...n, ...patch } : n))
    );
  };

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) || null;

  const handleDeleteSelected = () => {
    if (!selectedNodeId) return;
    setNodes((prev) => prev.filter((n) => n.id !== selectedNodeId));
    setConnections((prev) => prev.filter((c) => c.fromNodeId !== selectedNodeId && c.toNodeId !== selectedNodeId));
    setSelectedNodeId(null);
    notify('Passo removido do fluxo.', 'info');
  };

  const getNodeCenter = (id: string) => {
    const node = nodes.find((n) => n.id === id);
    if (!node) return { x: 0, y: 0 };
    return { x: node.x + 130, y: node.y + 46 };
  };

  const renderIcon = (name: WorkflowNode['iconName']) => {
    switch (name) {
      case 'zap':
        return <Zap size={15} aria-hidden="true" />;
      case 'bot':
        return <Bot size={15} aria-hidden="true" />;
      case 'clock':
        return <Clock size={15} aria-hidden="true" />;
      case 'webhook':
        return <Webhook size={15} aria-hidden="true" />;
      case 'note':
        return <StickyNote size={15} aria-hidden="true" />;
      default:
        return <Sparkles size={15} aria-hidden="true" />;
    }
  };

  return (
    <Page width="fluid" className={styles.page}>
      <PageHeader
        icon={<Zap size={18} aria-hidden="true" />}
        title={workflowTitle}
        subtitle={
          workflowDescription ||
          'Monte o fluxo no canvas, conecte os passos, agende a rotina e acompanhe cada execução.'
        }
        meta={[
          `${nodes.length} nós · ${connections.length} conexões`,
          <span key="cron" className={isCronValid ? undefined : styles.metaDanger}>
            {isCronValid ? `Cron ${scheduleCron}` : `Cron inválido: ${scheduleCron}`}
          </span>,
          scheduleEnabled ? 'Agendamento ativo' : 'Execução manual',
          `${runs.length} execução(ões) registradas`,
        ]}
        actions={
          <Toolbar label="Ações do fluxo" align="end">
            <Button
              type="button"
              onClick={() => setShowTemplates((p) => !p)}
              variant={showTemplates ? 'secondary' : 'ghost'}
              size="sm"
              aria-expanded={showTemplates}
              aria-controls={showTemplates ? 'workflow-templates' : undefined}
            >
              <LayoutTemplate size={14} aria-hidden="true" />
              <span>Templates ({templates.length})</span>
            </Button>

            <Button
              type="button"
              onClick={() => setShowRunLog((p) => !p)}
              variant={showRunLog ? 'secondary' : 'ghost'}
              size="sm"
              aria-expanded={showRunLog}
              aria-controls={showRunLog ? 'workflow-run-log' : undefined}
            >
              <History size={14} aria-hidden="true" />
              <span>Execuções ({runs.length})</span>
            </Button>

            {selectedNodeId && (
              <Button
                type="button"
                onClick={handleDeleteSelected}
                variant="danger-ghost"
                size="sm"
                title="Excluir nó selecionado"
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>Excluir Nó</span>
              </Button>
            )}

            <Button
              type="button"
              onClick={handleSaveWorkflow}
              disabled={savingFlow}
              variant="secondary"
              size="sm"
            >
              {savingFlow ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Save size={13} aria-hidden="true" />
              )}
              <span>Salvar</span>
            </Button>

            <Button
              type="button"
              data-testid="run-workflow-now-btn"
              onClick={handleRunWorkflow}
              disabled={runningFlow}
              variant="primary"
              size="sm"
            >
              {runningFlow ? (
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <Play size={13} fill="currentColor" aria-hidden="true" />
              )}
              <span>{runningFlow ? 'Executando...' : 'Executar Agora'}</span>
            </Button>
          </Toolbar>
        }
      />

      <Toolbar label="Configuração do fluxo" align="between" className={styles.flowBar}>
        <div className={styles.titleMenu}>
          <Button
            type="button"
            onClick={() => setTitleDropdownOpen((p) => !p)}
            variant="secondary"
            size="sm"
            aria-expanded={titleDropdownOpen}
            aria-controls={titleDropdownOpen ? 'workflow-switcher-menu' : undefined}
          >
            <span className={styles.titleText}>{workflowTitle}</span>
            <ChevronDown size={14} className={styles.iconMuted} aria-hidden="true" />
          </Button>

          {titleDropdownOpen && (
            <div id="workflow-switcher-menu" className={styles.menu}>
              <div className={styles.menuLabel}>Fluxos salvos ({workflows.length})</div>
              {workflows.map((wf) => (
                <Button
                  key={wf.id}
                  type="button"
                  onClick={() => {
                    applyWorkflowToCanvas(wf);
                    setTitleDropdownOpen(false);
                  }}
                  variant="ghost"
                  size="sm"
                  block
                  aria-current={wf.id === activeWorkflowId ? 'true' : undefined}
                  className={`ds-btn--start ${styles.menuItem}`}
                >
                  <span className={styles.menuItemText}>{wf.title}</span>
                  <span className={styles.menuItemMeta}>{wf.nodes.length} nós</span>
                </Button>
              ))}
              <div className={styles.menuDivider} />

              {isRenamingTitle ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const cleaned = renameDraft.trim();
                    if (cleaned) setWorkflowTitle(cleaned);
                    setIsRenamingTitle(false);
                    setTitleDropdownOpen(false);
                  }}
                  className={styles.renameForm}
                >
                  <input
                    type="text"
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    aria-label="Novo nome do fluxo"
                    className={styles.input}
                  />
                  <div className={styles.renameActions}>
                    <Button type="button" variant="ghost" size="xs" onClick={() => setIsRenamingTitle(false)}>
                      Cancelar
                    </Button>
                    <Button type="submit" variant="primary" size="xs">
                      Aplicar
                    </Button>
                  </div>
                </form>
              ) : (
                <Button
                  type="button"
                  onClick={() => {
                    setRenameDraft(workflowTitle);
                    setIsRenamingTitle(true);
                  }}
                  variant="ghost"
                  size="sm"
                  block
                  className={`ds-btn--start ${styles.menuItem}`}
                >
                  Renomear fluxo atual
                </Button>
              )}

              {activeWorkflowId && (
                <Button
                  type="button"
                  onClick={handleDeleteWorkflow}
                  variant="danger-ghost"
                  size="sm"
                  block
                  className={`ds-btn--start ${styles.menuItem}`}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>Excluir este fluxo</span>
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Cron Schedule Editor inline */}
        <div className={styles.scheduleEditor} data-invalid={!isCronValid} data-enabled={scheduleEnabled}>
          <Clock size={13} className={styles.scheduleIcon} aria-hidden="true" />
          <input
            type="text"
            aria-label="Expressão Cron do fluxo"
            value={scheduleCron}
            onChange={(e) => setScheduleCron(e.target.value)}
            className={styles.cronInput}
            title="Expressão Cron (min hora dia mês semana)"
          />
          <label className={styles.scheduleToggle}>
            <input
              type="checkbox"
              checked={scheduleEnabled}
              onChange={(e) => setScheduleEnabled(e.target.checked)}
            />
            <span>{scheduleEnabled ? 'Agendado' : 'Manual'}</span>
          </label>
        </div>
      </Toolbar>

      {/* Flow Architect (Creation Flow) Natural-Language Prompt Bar */}
      <form
        aria-label="Flow Architect"
        onSubmit={(e) => {
          e.preventDefault();
          void handleGenerateFromPrompt();
        }}
        className={styles.architectBar}
      >
        <div className={styles.architectTitle}>
          <Sparkles size={15} aria-hidden="true" />
          <span>Flow Architect</span>
        </div>
        <input
          type="text"
          data-testid="flow-architect-prompt"
          aria-label="Descreva o fluxo em português"
          value={architectPrompt}
          onChange={(e) => setArchitectPrompt(e.target.value)}
          placeholder="Descreva a rotina em português: ex. Todo dia às 9h chama o Atlas para pesquisar tendências e o Dante para montar slides PowerPoint"
          className={styles.architectInput}
        />
        <Button
          type="submit"
          data-testid="generate-workflow-btn"
          disabled={generatingFlow}
          variant="primary"
          size="sm"
        >
          {generatingFlow ? (
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          ) : (
            <Sparkles size={14} aria-hidden="true" />
          )}
          <span>{generatingFlow ? 'Montando fluxo...' : 'Gerar Fluxo'}</span>
        </Button>
      </form>

      {/* Galeria de Templates (1-Click) */}
      {showTemplates && (
        <Section
          id="workflow-templates"
          title="Templates de fluxo"
          subtitle="Monte um fluxo completo em um clique e ajuste no canvas."
          className={styles.templatesSection}
        >
          <div className={styles.templatesGrid}>
            {templates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => void handleGenerateFromPrompt(tpl.prompt_seed)}
                disabled={generatingFlow}
                className={styles.templateCard}
              >
                <div className={styles.templateHead}>
                  <strong className={styles.templateName}>{tpl.name}</strong>
                  <span className={styles.templateSchedule}>{tpl.schedule_label}</span>
                </div>
                <p className={styles.templateDesc}>{tpl.description}</p>
              </button>
            ))}
          </div>
        </Section>
      )}

      {/* Main Split: Infinite Canvas + Optional Execution Log Drawer */}
      <div className={styles.workspace} role="group" aria-label="Área de trabalho do fluxo">
        <div
          ref={canvasRef}
          role="presentation"
          onMouseDown={handleCanvasMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          data-testid="workflow-canvas"
          data-tool={activeTool}
          data-panning={isPanning}
          className={styles.canvas}
        >
          {loadingHub && (
            <div className={styles.canvasStatus} role="status">
              Carregando fluxos salvos…
            </div>
          )}

          <div
            className={styles.viewport}
            data-instant={Boolean(isPanning || draggingNodeId)}
            style={
              {
                '--pan-x': `${panOffset.x}px`,
                '--pan-y': `${panOffset.y}px`,
                '--zoom': zoom / 100,
              } as React.CSSProperties
            }
          >
            <svg className={styles.connections} aria-hidden="true">
              {connections.map((conn) => {
                const from = getNodeCenter(conn.fromNodeId);
                const to = getNodeCenter(conn.toNodeId);
                const dx = to.x - from.x;
                const controlOffset = Math.max(Math.abs(dx) * 0.45, 55);
                const pathData = `M ${from.x} ${from.y} C ${from.x + controlOffset} ${from.y}, ${to.x - controlOffset} ${to.y}, ${to.x} ${to.y}`;
                const fromNode = nodes.find((n) => n.id === conn.fromNodeId);
                const state =
                  fromNode?.status === 'success'
                    ? 'success'
                    : fromNode?.status === 'running'
                      ? 'running'
                      : 'idle';

                return (
                  <path
                    key={conn.id}
                    d={pathData}
                    data-state={state}
                    className={styles.connection}
                  />
                );
              })}
            </svg>

            {nodes.map((node) => {
              const isSelected = selectedNodeId === node.id;
              const statusLabel = NODE_STATUS_LABEL[node.status];

              return (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  data-testid="workflow-node"
                  data-node-status={node.status}
                  data-selected={isSelected}
                  onMouseDown={(e) => handleNodeMouseDown(e, node.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedNodeId(node.id);
                    }
                  }}
                  className={styles.node}
                  style={
                    {
                      '--node-x': `${node.x}px`,
                      '--node-y': `${node.y}px`,
                    } as React.CSSProperties
                  }
                >
                  <div className={styles.nodeHead}>
                    <div className={styles.nodeIdentity}>
                      <div className={styles.nodeIconBox}>
                        <span className={styles.nodeIcon} data-icon={node.iconName}>
                          {renderIcon(node.iconName)}
                        </span>
                      </div>
                      <span className={styles.nodeType}>{node.type}</span>
                    </div>

                    {statusLabel && (
                      <span className={styles.nodeStatus} data-status={node.status}>
                        {statusLabel}
                      </span>
                    )}
                  </div>

                  <div className={styles.nodeTitle}>{node.title}</div>
                  <div className={styles.nodeSubtitle}>{node.subtitle}</div>

                  <div className={`${styles.port} ${styles.portOut}`} data-state={node.status === 'success' ? 'success' : isSelected ? 'selected' : 'idle'} aria-hidden="true" />
                  <div className={`${styles.port} ${styles.portIn}`} aria-hidden="true" />
                </div>
              );
            })}
          </div>

          {/* Bottom Floating Controls */}
          <div className={styles.canvasControls}>
            <IconButton
              type="button"
              onClick={handleZoomOut}
              variant="ghost"
              size="xs"
              aria-label="Reduzir zoom"
              icon={<ZoomOut size={15} aria-hidden="true" />}
            />
            <Button
              type="button"
              onClick={handleResetZoom}
              variant="ghost"
              size="xs"
              className={styles.zoomValue}
            >
              {zoom}%
            </Button>
            <IconButton
              type="button"
              onClick={handleZoomIn}
              variant="ghost"
              size="xs"
              aria-label="Aumentar zoom"
              icon={<ZoomIn size={15} aria-hidden="true" />}
            />

            <div className={styles.controlDivider} />

            <IconButton
              type="button"
              onClick={() => setActiveTool('select')}
              variant={activeTool === 'select' ? 'secondary' : 'ghost'}
              size="xs"
              aria-label="Ferramenta Seleção"
              aria-pressed={activeTool === 'select'}
              icon={<MousePointer2 size={15} aria-hidden="true" />}
            />
            <IconButton
              type="button"
              onClick={() => setActiveTool('pan')}
              variant={activeTool === 'pan' ? 'secondary' : 'ghost'}
              size="xs"
              aria-label="Ferramenta Arrastar Canvas"
              aria-pressed={activeTool === 'pan'}
              icon={<Hand size={15} aria-hidden="true" />}
            />

            <div className={styles.controlDivider} />

            <div className={styles.addNodeWrap}>
              <Button
                type="button"
                onClick={() => setAddNodeMenuOpen((p) => !p)}
                variant="secondary"
                size="sm"
                aria-expanded={addNodeMenuOpen}
                aria-controls={addNodeMenuOpen ? 'workflow-add-node-menu' : undefined}
              >
                <Plus size={14} aria-hidden="true" />
                <span>Adicionar nó</span>
              </Button>

              {addNodeMenuOpen && (
                <div id="workflow-add-node-menu" className={`${styles.menu} ${styles.addNodeMenu}`}>
                  <div className={styles.menuLabel}>Adicionar ao fluxo</div>
                  <Button
                    type="button"
                    onClick={() => handleAddNode('trigger', 'Agendamento Automático', `Executa conforme agenda (${scheduleCron})`, 'clock')}
                    variant="ghost"
                    size="sm"
                    block
                    className={`ds-btn--start ${styles.menuItem}`}
                  >
                    <Clock size={14} className={styles.iconAccent} aria-hidden="true" />
                    <span>Gatilho: Agendamento</span>
                  </Button>
                  <Button
                    type="button"
                    onClick={() => handleAddNode('action', 'Salvar Resultado & Avisar', 'Gera entregável e salva no seu Cérebro', 'sparkles')}
                    variant="ghost"
                    size="sm"
                    block
                    className={`ds-btn--start ${styles.menuItem}`}
                  >
                    <Sparkles size={14} className={styles.iconWarning} aria-hidden="true" />
                    <span>Ação: Entregável + Notificação</span>
                  </Button>
                  <div className={styles.menuLabel}>Agentes instalados ({installedAgents.length})</div>
                  <input
                    className={`${styles.input} ${styles.menuSearch}`}
                    type="search"
                    placeholder="Buscar agente…"
                    aria-label="Buscar agente instalado"
                    value={agentSearch}
                    onChange={(e) => setAgentSearch(e.target.value)}
                  />
                  {(installedAgents.length > 0
                    ? installedAgents
                        .filter((ag) =>
                          !agentSearch.trim() ||
                          (ag.name || ag.role).toLowerCase().includes(agentSearch.trim().toLowerCase())
                        )
                        .slice(0, 20)
                    : []).map((ag) => (
                    <Button
                      key={ag.role}
                      type="button"
                      onClick={() =>
                        handleAddNode(
                          'agent',
                          ag.name || ag.role,
                          ag.mission || 'Executa a etapa com a especialidade deste agente',
                          'bot',
                          ag.role
                        )
                      }
                      variant="ghost"
                      size="sm"
                      block
                      className={`ds-btn--start ${styles.menuItem}`}
                    >
                      <Bot size={14} className={styles.iconAccent} aria-hidden="true" />
                      <span className={styles.menuItemText}>{ag.name || ag.role}</span>
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Node Editor Drawer (appears when a node is selected and Run Log is closed) */}
        {selectedNode && !showRunLog && (
          <aside
            data-testid="workflow-node-editor"
            aria-label="Editor do Passo Selecionado"
            className={styles.drawer}
          >
            <div className={styles.drawerHeader}>
              <strong className={styles.drawerTitle}>Editar Passo do Fluxo</strong>
              <IconButton
                type="button"
                onClick={() => setSelectedNodeId(null)}
                variant="ghost"
                size="xs"
                aria-label="Fechar editor de passo"
                icon={<X size={15} aria-hidden="true" />}
              />
            </div>

            <div className={styles.drawerBody}>
              <FormField id="wf-node-type" label="Tipo de etapa">
                <select
                  id="wf-node-type"
                  className={styles.select}
                  value={selectedNode.type}
                  onChange={(e) => {
                    const nextType = e.target.value as WorkflowNode['type'];
                    const iconByType: Record<WorkflowNode['type'], WorkflowNode['iconName']> = {
                      trigger: 'clock',
                      agent: 'bot',
                      condition: 'zap',
                      action: 'sparkles',
                      note: 'note',
                    };
                    handleUpdateSelectedNode({ type: nextType, iconName: iconByType[nextType] });
                  }}
                >
                  <option value="trigger">Gatilho (Quando iniciar)</option>
                  <option value="agent">Agente Instalado</option>
                  <option value="action">Ação / Entrega</option>
                  <option value="condition">Condição / Verificação</option>
                  <option value="note">Anotação</option>
                </select>
              </FormField>

              {selectedNode.type === 'agent' && (
                <FormField
                  id="wf-node-agent"
                  label={`Agente responsável (${installedAgents.length} instalados)`}
                >
                  <select
                    id="wf-node-agent"
                    className={styles.select}
                    value={selectedNode.agentRole || ''}
                    onChange={(e) => {
                      const role = e.target.value;
                      const chosen = installedAgents.find((a) => a.role === role);
                      handleUpdateSelectedNode({
                        agentRole: role || undefined,
                        title: chosen ? chosen.name || chosen.role : selectedNode.title,
                      });
                    }}
                  >
                    <option value="">Escolher agente instalado…</option>
                    {installedAgents.map((ag) => (
                      <option key={ag.role} value={ag.role}>
                        {ag.name || ag.role}
                      </option>
                    ))}
                  </select>
                </FormField>
              )}

              <FormField id="wf-node-title" label="Nome do passo">
                <input
                  id="wf-node-title"
                  type="text"
                  className={styles.input}
                  value={selectedNode.title}
                  onChange={(e) => handleUpdateSelectedNode({ title: e.target.value })}
                />
              </FormField>

              <FormField id="wf-node-subtitle" label="O que este passo deve fazer?">
                <textarea
                  id="wf-node-subtitle"
                  rows={4}
                  className={styles.textarea}
                  value={selectedNode.subtitle}
                  onChange={(e) => handleUpdateSelectedNode({ subtitle: e.target.value })}
                  placeholder="Descreva a ação ou instrução desejada..."
                />
              </FormField>

              <div className={styles.drawerActions}>
                <Button
                  type="button"
                  onClick={handleSaveWorkflow}
                  disabled={savingFlow}
                  variant="primary"
                  size="sm"
                  className={styles.grow}
                >
                  <Save size={13} aria-hidden="true" />
                  <span>Salvar Fluxo</span>
                </Button>
                <Button
                  type="button"
                  onClick={handleDeleteSelected}
                  variant="danger-ghost"
                  size="sm"
                  aria-label="Excluir passo selecionado"
                >
                  <Trash2 size={13} aria-hidden="true" />
                </Button>
              </div>
            </div>
          </aside>
        )}

        {/* Right Execution Log Drawer */}
        {showRunLog && (
          <aside
            id="workflow-run-log"
            data-testid="workflow-run-log"
            aria-label="Log de Execução do Fluxo"
            className={`${styles.drawer} ${styles.drawerLog}`}
          >
            <div className={styles.drawerHeader}>
              <strong className={styles.drawerTitle}>Log de Execução Real</strong>
              <IconButton
                type="button"
                onClick={() => setShowRunLog(false)}
                variant="ghost"
                size="xs"
                aria-label="Fechar log de execução"
                icon={<X size={15} aria-hidden="true" />}
              />
            </div>

            <div className={styles.drawerBody}>
              {runningFlow && (
                <div className={styles.runLoading} role="status">
                  <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                  <span>Executando etapas do fluxo em sequência…</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      setRunningFlow(false);
                      setNodes((prev) => prev.map((n) => ({ ...n, status: 'idle' })));
                      notify('Execução cancelada na interface. O backend pode continuar em segundo plano.', 'warning');
                    }}
                  >
                    Cancelar
                  </Button>
                </div>
              )}

              {activeRun ? (
                <>
                  <div className={styles.runCard}>
                    <div className={styles.runHead}>
                      <span className={styles.runTitle}>{activeRun.workflow_title}</span>
                      <span className={styles.runStatus} data-status={activeRun.status === 'success' ? 'success' : 'error'}>
                        {activeRun.status === 'success' ? (
                          <CheckCircle2 size={12} aria-hidden="true" />
                        ) : (
                          <AlertCircle size={12} aria-hidden="true" />
                        )}
                        {activeRun.status === 'success' ? 'Sucesso' : 'Falha'}
                      </span>
                    </div>
                    <p className={styles.runSummary}>{activeRun.summary}</p>
                  </div>

                  <div className={styles.stepList}>
                    {activeRun.steps.map((step, idx) => {
                      const stepNode = nodes.find((n) => n.id === step.node_id);
                      const stepAgent = stepNode?.agentRole
                        ? installedAgents.find((a) => a.role === stepNode.agentRole)
                        : null;
                      return (
                        <div key={`${step.node_id}-${idx}`} className={styles.stepCard}>
                          <div className={styles.stepHead}>
                            <span className={styles.stepTitle}>
                              {idx + 1}. {step.title}
                            </span>
                            <span className={styles.stepStatus} data-status={step.status === 'success' ? 'success' : 'error'}>
                              {step.status === 'success' ? 'OK' : 'Erro'}
                            </span>
                          </div>
                          {stepAgent && (
                            <span className={styles.stepAgent}>
                              Agente: {stepAgent.name || stepAgent.role}
                            </span>
                          )}
                          <p className={styles.stepOutput}>{step.output}</p>
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div className={styles.runEmpty}>
                  Clique em <strong>Executar Agora</strong> para rodar cada etapa do fluxo e registrar o resultado no Segundo Cérebro.
                </div>
              )}

              {runs.length > 1 && (
                <div className={styles.runHistory}>
                  <span className={styles.runHistoryLabel}>Histórico recente</span>
                  {runs.slice(0, 5).map((r) => (
                    <Button
                      key={r.id}
                      type="button"
                      onClick={() => setActiveRun(r)}
                      variant="ghost"
                      size="xs"
                      aria-current={activeRun?.id === r.id ? 'true' : undefined}
                      className={`ds-btn--start ${styles.runHistoryItem}`}
                    >
                      <span className={styles.menuItemText}>{r.workflow_title}</span>
                      <span className={styles.runHistoryMeta}>{r.steps.length} etapas</span>
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </Page>
  );
};
