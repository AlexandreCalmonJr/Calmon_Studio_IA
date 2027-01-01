import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  Bot,
  FileText,
  GitBranch,
  Hand,
  History,
  Maximize2,
  Minus,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  SquarePlus,
  StickyNote,
  Trash2,
  X,
  Zap,
  ZoomIn,
  type LucideIcon,
} from 'lucide-react';
import { Alert, Button, Modal, Switch } from './ui';
import { fetchAgents, type AgentSummary } from '../lib/agents';
import { subscribeRealtime } from '../lib/realtime';
import {
  cancelWorkflow,
  createWorkflow,
  deleteWorkflow,
  fetchWorkflowsHub,
  formatWorkflowDate,
  generateWorkflow,
  isValidCron,
  relativeWorkflowTime,
  runWorkflow,
  saveWorkflow,
  describeSchedule,
  scheduleCronFor,
  scheduleLabelFor,
  workflowIsActive,
  type SavedWorkflow,
  type ScheduleSelection,
  type WorkflowNode,
  type WorkflowNodeStatus,
  type WorkflowNodeType,
  type WorkflowTemplate,
  type WorkflowsHub,
} from '../lib/workflows';

type FlowsTab = 'Meus Fluxos' | 'Modelos' | 'Histórico';

type BusyAction = 'create' | 'run' | 'save' | 'delete' | 'generate' | `template:${string}`;

const NODE_WIDTH = 186;
const NODE_HEIGHT = 118;

const NODE_ICON: Record<WorkflowNodeType, LucideIcon> = {
  trigger: Zap,
  agent: Bot,
  condition: GitBranch,
  action: FileText,
  note: StickyNote,
};

const NODE_TYPE_LABEL: Record<WorkflowNodeType, string> = {
  trigger: 'Quando começar',
  agent: 'Agente de IA',
  condition: 'Se',
  action: 'Ação',
  note: 'Nota',
};

const SCHEDULE_WEEKDAY_OPTIONS = [
  'Domingo',
  'Segunda',
  'Terça',
  'Quarta',
  'Quinta',
  'Sexta',
  'Sábado',
];

/** Minutos de 5 em 5; mantém o minuto atual se ele não estiver na lista. */
const minuteOptionsFor = (minute: number): number[] => {
  const base = Array.from({ length: 12 }, (_, index) => index * 5);
  return base.includes(minute) ? base : [...base, minute].sort((a, b) => a - b);
};

const NODE_STATUS_LABEL: Record<WorkflowNodeStatus, string> = {
  idle: '',
  running: 'Executando…',
  success: 'OK',
  warning: 'Aviso',
  error: 'Erro',
};

const NODE_STATUS_BADGE: Record<Exclude<WorkflowNodeStatus, 'idle'>, string> = {
  running: 'bg-[#FAF0D7] text-[#8C6822]',
  success: 'bg-[#E7F4EC] text-[#2F7A4D]',
  warning: 'bg-[#FBF1DF] text-[#8A6A24]',
  error: 'bg-[#F9E7E5] text-[#B4473A]',
};

const RUN_STATUS_LABEL: Record<string, string> = {
  success: 'Sucesso',
  running: 'Executando',
  warning: 'Aviso',
  error: 'Falha',
};

const compactControl =
  'w-full rounded-lg bg-white border border-[#E5E0D6] text-[11.5px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]';

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

const nodeType = (node: WorkflowNode): WorkflowNodeType =>
  node.type in NODE_ICON ? node.type : 'action';

function ConfigRow({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <div className="px-4 py-2.5">
      <div className="text-[10.5px] text-[#8C877E]">{label}</div>
      <div className="mt-0.5 break-words text-[12px] leading-snug text-[#2C2A27]">{value}</div>
    </div>
  );
}

function ConfigField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="px-4 py-2.5">
      <div className="mb-1 text-[10.5px] text-[#8C877E]">{label}</div>
      {children}
    </div>
  );
}

/** Fluxos reais do backend: lista, canvas editável, agendamento e execução. */
export function FlowsPage() {
  const [hub, setHub] = useState<WorkflowsHub | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<FlowsTab>('Meus Fluxos');
  const [search, setSearch] = useState('');
  const [selectedFlowId, setSelectedFlowId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [showNodeConfig, setShowNodeConfig] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [savedNotice, setSavedNotice] = useState(false);
  const [busy, setBusy] = useState<BusyAction | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'warning' | 'danger';
    text: string;
  } | null>(null);
  const [promptDraft, setPromptDraft] = useState('');
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<SavedWorkflow | null>(null);
  const [liveStatuses, setLiveStatuses] = useState<Record<string, WorkflowNodeStatus>>({});
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);
  const [panMode, setPanMode] = useState(false);
  const [panning, setPanning] = useState(false);
  const [customScheduleFlowId, setCustomScheduleFlowId] = useState<string | null>(null);

  const dragRef = useRef<{
    nodeId: string;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const panRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await fetchWorkflowsHub();
      setHub(data);
      setLoadError(null);
    } catch (reason) {
      setLoadError(errorMessage(reason, 'Falha ao carregar os fluxos do backend.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let active = true;
    fetchAgents()
      .then((list) => {
        if (active) setAgents(list);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  // Progresso ao vivo do runner (`workflow_run_progress` no canal /ws).
  useEffect(
    () =>
      subscribeRealtime((event) => {
        if (event.type !== 'workflow_run_progress') return;
        const payload = event.payload as
          | { workflow_id?: string; node_id?: string; status?: string }
          | null;
        if (!payload?.workflow_id || !payload.node_id || !payload.status) return;
        setLiveStatuses((prev) => ({
          ...prev,
          [`${payload.workflow_id}:${payload.node_id}`]: payload.status as WorkflowNodeStatus,
        }));
      }),
    []
  );

  const workflows = useMemo(() => hub?.workflows ?? [], [hub]);
  const templates = useMemo(() => hub?.templates ?? [], [hub]);
  const runs = useMemo(() => hub?.runs ?? [], [hub]);

  const selectedFlow: SavedWorkflow | null =
    workflows.find((flow) => flow.id === selectedFlowId) ?? workflows[0] ?? null;
  const selectedNode = selectedFlow?.nodes.find((node) => node.id === selectedNodeId) ?? null;
  const selectedRun = runs.find((run) => run.id === selectedRunId) ?? null;

  const selectFlow = (flow: SavedWorkflow) => {
    setSelectedFlowId(flow.id);
    setSelectedNodeId(null);
    setSelectedRunId(null);
  };

  const patchWorkflow = (id: string, patch: Partial<SavedWorkflow>) => {
    setHub((prev) =>
      prev
        ? {
            ...prev,
            workflows: prev.workflows.map((flow) =>
              flow.id === id ? { ...flow, ...patch } : flow
            ),
          }
        : prev
    );
  };

  const patchSelectedFlow = (patch: Partial<SavedWorkflow>) => {
    if (selectedFlow) patchWorkflow(selectedFlow.id, patch);
  };

  const patchNode = (nodeId: string, patch: Partial<WorkflowNode>) => {
    if (!selectedFlow) return;
    patchWorkflow(selectedFlow.id, {
      nodes: selectedFlow.nodes.map((node) =>
        node.id === nodeId ? { ...node, ...patch } : node
      ),
    });
  };

  const positionedNodes = useMemo(() => {
    const nodes = selectedFlow?.nodes ?? [];
    return nodes.map((node, index) => ({
      node,
      x: Number.isFinite(node.x) ? Number(node.x) : 80 + index * 300,
      y: Number.isFinite(node.y) ? Number(node.y) : 170,
    }));
  }, [selectedFlow]);

  const nodeById = useMemo(
    () => new Map(positionedNodes.map((item) => [item.node.id, item])),
    [positionedNodes]
  );
  const incomingIds = useMemo(
    () => new Set((selectedFlow?.connections ?? []).map((connection) => connection.toNodeId)),
    [selectedFlow]
  );
  const outgoingIds = useMemo(
    () => new Set((selectedFlow?.connections ?? []).map((connection) => connection.fromNodeId)),
    [selectedFlow]
  );

  const canvasWidth = Math.max(320, ...positionedNodes.map((item) => item.x + NODE_WIDTH + 120));
  const canvasHeight = Math.max(300, ...positionedNodes.map((item) => item.y + NODE_HEIGHT + 60));

  // Status por nó: ao vivo (WS) → execução exibida/mais recente → estado persistido.
  const runStepStatuses = useMemo(() => {
    const map: Record<string, WorkflowNodeStatus> = {};
    const run = selectedRun ?? runs.find((item) => item.workflow_id === selectedFlow?.id);
    run?.steps.forEach((step) => {
      map[step.node_id] = step.status;
    });
    return map;
  }, [selectedRun, runs, selectedFlow]);

  const statusOf = (node: WorkflowNode): WorkflowNodeStatus =>
    (selectedFlow ? liveStatuses[`${selectedFlow.id}:${node.id}`] : undefined) ??
    runStepStatuses[node.id] ??
    node.status ??
    'idle';

  const query = search.trim().toLowerCase();
  const filteredFlows = workflows.filter(
    (flow) => !query || `${flow.title} ${flow.description ?? ''}`.toLowerCase().includes(query)
  );
  const filteredTemplates = templates.filter(
    (template) =>
      !query ||
      `${template.name} ${template.category} ${template.description}`.toLowerCase().includes(query)
  );
  const filteredRuns = runs.filter(
    (run) => !query || `${run.workflow_title} ${run.summary}`.toLowerCase().includes(query)
  );

  const cronInvalid = Boolean(
    selectedFlow?.schedule_enabled && !isValidCron(selectedFlow.schedule_cron ?? '')
  );
  const scheduleSelection = describeSchedule(selectedFlow?.schedule_cron ?? '');
  const scheduleCustom = Boolean(selectedFlow && customScheduleFlowId === selectedFlow.id);
  const scheduleMode = scheduleCustom ? 'custom' : scheduleSelection.mode;
  const applyScheduleSelection = (patch: Partial<ScheduleSelection>) => {
    if (!selectedFlow) return;
    const next: ScheduleSelection = { ...scheduleSelection, ...patch };
    setCustomScheduleFlowId(null);
    patchSelectedFlow({
      schedule_cron: scheduleCronFor(next),
      schedule_label: scheduleLabelFor(next),
    });
  };

  /** Aplica um fluxo recém-gerado (template ou texto livre) na tela. */
  const applyGenerated = async (prompt: string, label: string) => {
    const created = await generateWorkflow(prompt);
    await load();
    setSelectedFlowId(created.id);
    setSelectedNodeId(null);
    setSelectedRunId(null);
    setDrawerTab('Meus Fluxos');
    setShowNodeConfig(true);
    setFeedback({
      tone: 'success',
      text: `${label}: "${created.title}" com ${created.nodes.length} nós.`,
    });
  };

  const handleCreate = async () => {
    if (busy) return;
    setBusy('create');
    try {
      const created = await createWorkflow({ title: 'Novo Fluxo', schedule_enabled: false });
      await load();
      setSelectedFlowId(created.id);
      setSelectedNodeId(null);
      setSelectedRunId(null);
      setDrawerTab('Meus Fluxos');
      setShowNodeConfig(true);
      setFeedback({ tone: 'success', text: `Fluxo "${created.title}" criado.` });
    } catch (reason) {
      setFeedback({ tone: 'danger', text: errorMessage(reason, 'Falha ao criar o fluxo.') });
    } finally {
      setBusy(null);
    }
  };

  const handleGeneratePrompt = async () => {
    const prompt = promptDraft.trim();
    if (!prompt || busy) return;
    setBusy('generate');
    try {
      await applyGenerated(prompt, 'Fluxo montado');
      setPromptDraft('');
    } catch (reason) {
      setFeedback({ tone: 'danger', text: errorMessage(reason, 'Falha ao gerar o fluxo.') });
    } finally {
      setBusy(null);
    }
  };

  const handleGenerateTemplate = async (template: WorkflowTemplate) => {
    if (busy) return;
    setBusy(`template:${template.id}`);
    try {
      await applyGenerated(template.prompt_seed, 'Fluxo montado');
    } catch (reason) {
      setFeedback({ tone: 'danger', text: errorMessage(reason, 'Falha ao gerar o fluxo.') });
    } finally {
      setBusy(null);
    }
  };

  const handleRun = async () => {
    if (!selectedFlow || busy) return;
    if (invalidAgentNodes.length > 0) {
      setFeedback({
        tone: 'danger',
        text: `Há passos de agente sem agente válido: ${invalidAgentNodes
          .map((node) => node.title)
          .join(', ')}.`,
      });
      return;
    }
    setBusy('run');
    setLiveStatuses((prev) => {
      const next = { ...prev };
      for (const key of Object.keys(next)) {
        if (key.startsWith(`${selectedFlow.id}:`)) delete next[key];
      }
      return next;
    });
    try {
      const run = await runWorkflow(selectedFlow.id);
      await load();
      setSelectedRunId(run.id);
      setSelectedNodeId(null);
      setFeedback({
        tone:
          run.status === 'success' ? 'success' : run.status === 'warning' ? 'warning' : 'danger',
        text: run.summary,
      });
    } catch (reason) {
      setFeedback({ tone: 'danger', text: errorMessage(reason, 'Falha ao executar o fluxo.') });
    } finally {
      setBusy(null);
    }
  };

  const handleSave = async () => {
    if (!selectedFlow || busy) return;
    if (cronInvalid) {
      setFeedback({
        tone: 'danger',
        text: 'Expressão cron inválida. Use 5 campos (ex.: 0 8 * * *).',
      });
      return;
    }
    if (invalidAgentNodes.length > 0) {
      setFeedback({
        tone: 'danger',
        text: `Há passos de agente sem agente válido: ${invalidAgentNodes
          .map((node) => node.title)
          .join(', ')}.`,
      });
      return;
    }
    setBusy('save');
    try {
      const saved = await saveWorkflow(selectedFlow.id, {
        title: selectedFlow.title,
        description: selectedFlow.description ?? '',
        schedule_cron: selectedFlow.schedule_cron,
        schedule_label: selectedFlow.schedule_label,
        schedule_enabled: Boolean(selectedFlow.schedule_enabled),
        nodes: selectedFlow.nodes,
        connections: selectedFlow.connections,
      });
      await load();
      setSelectedFlowId(saved.id);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1600);
      setFeedback({ tone: 'success', text: `Fluxo "${saved.title}" salvo.` });
    } catch (reason) {
      setFeedback({ tone: 'danger', text: errorMessage(reason, 'Falha ao salvar o fluxo.') });
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async () => {
    const target = deleteTarget;
    if (!target || busy) return;
    setBusy('delete');
    try {
      await deleteWorkflow(target.id);
      if (selectedFlow?.id === target.id) {
        setSelectedFlowId(null);
        setSelectedNodeId(null);
        setSelectedRunId(null);
      }
      setDeleteTarget(null);
      await load();
      setFeedback({ tone: 'success', text: 'Fluxo removido.' });
    } catch (reason) {
      setFeedback({ tone: 'danger', text: errorMessage(reason, 'Falha ao excluir o fluxo.') });
    } finally {
      setBusy(null);
    }
  };

  const handleAddNode = () => {
    if (!selectedFlow) return;
    const last = selectedFlow.nodes[selectedFlow.nodes.length - 1];
    const id = `node-${Date.now().toString(36)}`;
    const x = last && Number.isFinite(last.x) ? Number(last.x) + 300 : 80;
    const y = last && Number.isFinite(last.y) ? Number(last.y) : 170;
    const node: WorkflowNode = {
      id,
      type: 'action',
      title: 'Novo passo',
      subtitle: 'Descreva o que este passo faz',
      iconName: 'sparkles',
      x,
      y,
      status: 'idle',
      config: {},
    };
    const connections = [...selectedFlow.connections];
    if (last) {
      connections.push({ id: `conn-${last.id}-${id}`, fromNodeId: last.id, toNodeId: id });
    }
    patchWorkflow(selectedFlow.id, {
      nodes: [...selectedFlow.nodes, node],
      connections,
    });
    setSelectedNodeId(id);
    setSelectedRunId(null);
    setShowNodeConfig(true);
  };

  const handleDeleteNode = () => {
    if (!selectedFlow || !selectedNode) return;
    patchWorkflow(selectedFlow.id, {
      nodes: selectedFlow.nodes.filter((node) => node.id !== selectedNode.id),
      connections: selectedFlow.connections.filter(
        (connection) =>
          connection.fromNodeId !== selectedNode.id && connection.toNodeId !== selectedNode.id
      ),
    });
    setSelectedNodeId(null);
  };

  const onNodePointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    node: WorkflowNode,
    x: number,
    y: number
  ) => {
    if (event.button !== 0) return;
    dragRef.current = {
      nodeId: node.id,
      startX: event.clientX,
      startY: event.clientY,
      originX: x,
      originY: y,
      moved: false,
    };
    suppressClickRef.current = false;
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onNodePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const scale = zoom / 100;
    const dx = (event.clientX - drag.startX) / scale;
    const dy = (event.clientY - drag.startY) / scale;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    setDraggingNodeId(drag.nodeId);
    patchNode(drag.nodeId, {
      x: Math.max(0, Math.round(drag.originX + dx)),
      y: Math.max(0, Math.round(drag.originY + dy)),
    });
  };

  const onNodePointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDraggingNodeId(null);
    suppressClickRef.current = Boolean(drag?.moved);
  };

  const onCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!panMode || event.button !== 0 || event.target !== event.currentTarget) return;
    const el = canvasRef.current;
    if (!el) return;
    panRef.current = {
      x: event.clientX,
      y: event.clientY,
      left: el.scrollLeft,
      top: el.scrollTop,
    };
    setPanning(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onCanvasPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    const el = canvasRef.current;
    if (!pan || !el) return;
    el.scrollLeft = pan.left - (event.clientX - pan.x);
    el.scrollTop = pan.top - (event.clientY - pan.y);
  };

  const onCanvasPointerUp = () => {
    panRef.current = null;
    setPanning(false);
  };

  const addConnection = (fromNodeId: string, toNodeId: string) => {
    if (!selectedFlow || fromNodeId === toNodeId) return;
    if (
      selectedFlow.connections.some(
        (connection) => connection.fromNodeId === fromNodeId && connection.toNodeId === toNodeId
      )
    ) {
      return;
    }
    patchSelectedFlow({
      connections: [
        ...selectedFlow.connections,
        {
          id: `conn-${fromNodeId}-${toNodeId}-${Date.now().toString(36)}`,
          fromNodeId,
          toNodeId,
        },
      ],
    });
  };

  const removeConnection = (connectionId: string) => {
    if (!selectedFlow) return;
    patchSelectedFlow({
      connections: selectedFlow.connections.filter(
        (connection) => connection.id !== connectionId
      ),
    });
  };

  const handleCancel = async () => {
    if (!selectedFlow) return;
    try {
      const result = await cancelWorkflow(selectedFlow.id);
      setFeedback({
        tone: 'success',
        text:
          result.detail ||
          (result.cancelled ? 'Cancelamento solicitado.' : 'Nenhuma execução ativa.'),
      });
    } catch (reason) {
      setFeedback({ tone: 'danger', text: errorMessage(reason, 'Falha ao cancelar a execução.') });
    }
  };

  const outgoingConnections =
    selectedFlow && selectedNode
      ? selectedFlow.connections.filter(
          (connection) => connection.fromNodeId === selectedNode.id
        )
      : [];

  const invalidAgentNodes = (selectedFlow?.nodes ?? []).filter(
    (node) =>
      nodeType(node) === 'agent' &&
      (!node.agentRole || (agents.length > 0 && !agents.some((agent) => agent.role === node.agentRole)))
  );

  const active = selectedFlow ? workflowIsActive(selectedFlow) : false;
  const listEmptyMessage =
    drawerTab === 'Meus Fluxos'
      ? 'Nenhum fluxo encontrado.'
      : drawerTab === 'Modelos'
        ? 'Nenhum modelo disponível.'
        : 'Nenhuma execução registrada.';

  return (
    <div className="flex-1 min-w-0 h-full flex overflow-hidden">
      {/* Secondary Flows Drawer */}
      <aside className="w-[248px] shrink-0 h-full bg-[#F8F6F1] border-r border-[#EAE6DF] flex flex-col select-none">
        {/* Search + Plus */}
        <div className="px-3 pt-3 pb-2.5 flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-[#8C877E] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar fluxos..."
              className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
            />
          </div>
          <button
            type="button"
            title="Novo fluxo"
            aria-label="Novo fluxo"
            onClick={() => void handleCreate()}
            disabled={busy !== null}
            className="w-8 h-8 shrink-0 rounded-xl bg-white border border-[#E5E0D6] flex items-center justify-center text-[#57534E] hover:text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {busy === 'create' ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Plus className="w-4 h-4 stroke-[1.75]" />
            )}
          </button>
        </div>

        {/* Segmented Tabs */}
        <div className="px-3 pb-3">
          <div className="grid grid-cols-3 bg-[#EFECE5]/80 p-0.5 rounded-xl border border-[#EAE6DF]">
            {(['Meus Fluxos', 'Modelos', 'Histórico'] as FlowsTab[]).map((tab) => {
              const isActive = drawerTab === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setDrawerTab(tab)}
                  className={`py-1 rounded-lg text-[11px] transition-all cursor-pointer truncate px-1 ${
                    isActive
                      ? 'bg-white text-[#1E1D1B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)]'
                      : 'text-[#6E6A63] hover:text-[#1E1D1B]'
                  }`}
                >
                  {tab}
                </button>
              );
            })}
          </div>
        </div>

        {/* Flow Architect por texto livre (aba Modelos) */}
        {drawerTab === 'Modelos' ? (
          <div className="px-3 pb-3 flex flex-col gap-1.5">
            <textarea
              value={promptDraft}
              onChange={(event) => setPromptDraft(event.target.value)}
              rows={2}
              aria-label="Descreva o fluxo em português"
              placeholder="Descreva a rotina em português: ex. Todo dia às 9h pesquisa tendências e monta slides"
              className="w-full resize-none rounded-xl bg-white border border-[#E5E0D6] px-2.5 py-2 text-[11.5px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:outline-none focus:border-[#C9C2B6]"
            />
            <button
              type="button"
              onClick={() => void handleGeneratePrompt()}
              disabled={!promptDraft.trim() || busy !== null}
              className="h-7 rounded-lg bg-[#1E1D1B] text-white text-[11.5px] font-medium flex items-center justify-center gap-1.5 hover:bg-[#33312D] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {busy === 'generate' ? (
                <RefreshCw className="w-3 h-3 animate-spin" />
              ) : (
                <Zap className="w-3 h-3" />
              )}
              Montar fluxo
            </button>
          </div>
        ) : null}

        {/* Drawer Items */}
        <div className="flex-1 overflow-y-auto thin-scroll px-2.5 pb-4 flex flex-col gap-1">
          {loading ? (
            <p className="px-2.5 py-2 text-[11.5px] text-[#8C877E]">Carregando fluxos…</p>
          ) : loadError ? (
            <div className="px-1 py-1">
              <Alert tone="danger">{loadError}</Alert>
              <button
                type="button"
                onClick={() => void load()}
                className="mt-2 w-full px-2.5 py-2 rounded-xl text-[12px] font-medium text-[#57534E] hover:text-[#1E1D1B] hover:bg-[#EFECE5]/60 transition-colors cursor-pointer"
              >
                Tentar novamente
              </button>
            </div>
          ) : drawerTab === 'Meus Fluxos' ? (
            <>
              {filteredFlows.map((flow) => {
                const isActive = flow.id === selectedFlow?.id;
                const flowActive = workflowIsActive(flow);
                return (
                  <button
                    key={flow.id}
                    type="button"
                    onClick={() => selectFlow(flow)}
                    className={`w-full text-left px-2.5 py-2.5 rounded-xl transition-colors cursor-pointer ${
                      isActive ? 'bg-[#EFECE5]' : 'hover:bg-[#EFECE5]/60'
                    }`}
                  >
                    <div className="text-[12.5px] font-medium text-[#1E1D1B] leading-snug">
                      {flow.title}
                    </div>
                    <div className="text-[11px] text-[#7A756C] mt-0.5">
                      <span
                        className={flowActive ? 'text-[#3A7D52] font-medium' : 'text-[#7A756C]'}
                      >
                        {flowActive ? 'Ativo' : 'Em pausa'}
                      </span>
                      <span className="mx-1">•</span>
                      <span>{relativeWorkflowTime(flow.last_run_at || flow.updated_at)}</span>
                    </div>
                  </button>
                );
              })}
              {filteredFlows.length === 0 ? (
                <p className="px-2.5 py-2 text-[11.5px] text-[#8C877E]">{listEmptyMessage}</p>
              ) : null}
            </>
          ) : drawerTab === 'Modelos' ? (
            <>
              {filteredTemplates.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  onClick={() => void handleGenerateTemplate(template)}
                  disabled={busy !== null}
                  className="w-full text-left px-2.5 py-2.5 rounded-xl transition-colors cursor-pointer hover:bg-[#EFECE5]/60 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-medium text-[#1E1D1B] leading-snug">
                      {template.name}
                    </span>
                    {busy === `template:${template.id}` ? (
                      <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin text-[#8C877E]" />
                    ) : null}
                  </div>
                  <div className="text-[11px] text-[#7A756C] mt-0.5">
                    {template.category} • {template.schedule_label}
                  </div>
                  <p className="m-0 mt-1 text-[10.5px] leading-snug text-[#8C877E] line-clamp-2">
                    {template.description}
                  </p>
                </button>
              ))}
              {filteredTemplates.length === 0 ? (
                <p className="px-2.5 py-2 text-[11.5px] text-[#8C877E]">{listEmptyMessage}</p>
              ) : null}
            </>
          ) : (
            <>
              {filteredRuns.map((run) => (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => {
                    const flow = workflows.find((item) => item.id === run.workflow_id);
                    if (flow) setSelectedFlowId(flow.id);
                    setSelectedRunId(run.id);
                    setSelectedNodeId(null);
                    setShowNodeConfig(true);
                  }}
                  className={`w-full text-left px-2.5 py-2.5 rounded-xl transition-colors cursor-pointer ${
                    run.id === selectedRunId ? 'bg-[#EFECE5]' : 'hover:bg-[#EFECE5]/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] font-medium text-[#1E1D1B] leading-snug truncate">
                      {run.workflow_title}
                    </span>
                    <span
                      className={`shrink-0 text-[10.5px] font-medium ${
                        run.status === 'success'
                          ? 'text-[#3A7D52]'
                          : run.status === 'running' || run.status === 'warning'
                            ? 'text-[#8C6822]'
                            : 'text-[#B4473A]'
                      }`}
                    >
                      {RUN_STATUS_LABEL[run.status] ?? run.status}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#7A756C] mt-0.5">
                    {formatWorkflowDate(run.finished_at || run.started_at)} • {run.steps.length}{' '}
                    etapas
                  </div>
                </button>
              ))}
              {filteredRuns.length === 0 ? (
                <p className="px-2.5 py-2 text-[11.5px] text-[#8C877E]">{listEmptyMessage}</p>
              ) : null}
            </>
          )}

          {drawerTab === 'Meus Fluxos' && !loading && !loadError ? (
            <button
              type="button"
              onClick={() => void handleCreate()}
              disabled={busy !== null}
              className="mt-2 px-2.5 py-2 rounded-xl text-[12.5px] font-medium text-[#57534E] hover:text-[#1E1D1B] hover:bg-[#EFECE5]/60 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Novo Fluxo</span>
            </button>
          ) : null}
        </div>
      </aside>

      {/* Main Canvas Area */}
      <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] flex flex-col overflow-hidden">
        {/* Top Header */}
        <header className="px-6 pt-4 pb-3 border-b border-[#EAE6DF] bg-[#F7F5F0] shrink-0">
          <div className="text-[12px] text-[#8C877E]">
            Fluxos <span className="mx-1.5">/</span>
            <span className="text-[#1E1D1B] font-medium">
              {selectedFlow?.title ?? 'Nenhum fluxo selecionado'}
            </span>
          </div>

          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[#1E1D1B] mt-1 leading-tight">
            {selectedFlow?.title ?? 'Fluxos'}
          </h1>

          <div className="mt-3 flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-medium ${
                  active ? 'bg-[#E7F4EC] text-[#2F7A4D]' : 'bg-[#EFECE5] text-[#6E6A63]'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${active ? 'bg-[#3A8E59]' : 'bg-[#A8A29A]'}`}
                />
                <span>{selectedFlow ? (active ? 'Ativo' : 'Em pausa') : 'Sem fluxo'}</span>
              </span>

              <button
                type="button"
                onClick={() => void (busy === 'run' ? handleCancel() : handleRun())}
                disabled={!selectedFlow || (busy !== null && busy !== 'run')}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {busy === 'run' ? (
                  <X className="w-3.5 h-3.5 text-[#B4473A]" />
                ) : (
                  <Play className="w-3.5 h-3.5 text-[#4A4640] stroke-[1.8]" />
                )}
                <span>{busy === 'run' ? 'Cancelar execução' : 'Executar agora'}</span>
              </button>
            </div>

            <div className="flex items-center gap-3 text-[12px] text-[#4A4640] flex-wrap">
              <button
                type="button"
                onClick={() => setZoom(100)}
                className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[#EFECE5] transition-colors cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5 text-[#6E6A63]" />
                <span>Zoom {zoom}%</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedNodeId(null);
                  setSelectedRunId(null);
                  setShowNodeConfig(true);
                }}
                aria-pressed={showNodeConfig}
                title="Resumo, horário e estrutura do fluxo"
                className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[#EFECE5] transition-colors cursor-pointer"
              >
                <Zap className="w-3.5 h-3.5 text-[#6E6A63]" />
                <span>Detalhes do fluxo</span>
              </button>
              <button
                type="button"
                onClick={() => setDrawerTab('Histórico')}
                title="Execuções anteriores dos fluxos"
                className="flex items-center gap-1.5 px-2 py-1 rounded-lg hover:bg-[#EFECE5] transition-colors cursor-pointer"
              >
                <History className="w-3.5 h-3.5 text-[#6E6A63]" />
                <span>Execuções</span>
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={!selectedFlow || busy !== null || cronInvalid}
                title={cronInvalid ? 'Corrija a expressão cron antes de salvar' : undefined}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {busy === 'save' ? (
                  <RefreshCw className="w-3.5 h-3.5 text-[#57534E] animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5 text-[#57534E]" />
                )}
                <span>{savedNotice ? 'Salvo!' : 'Salvar Fluxo'}</span>
              </button>
              <button
                type="button"
                onClick={() => selectedFlow && setDeleteTarget(selectedFlow)}
                disabled={!selectedFlow || busy !== null}
                title="Excluir fluxo"
                aria-label="Excluir fluxo"
                className="flex items-center justify-center px-2.5 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[#8C877E] hover:text-[#B4473A] hover:border-[#D9BDB8] transition-colors cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.02)] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {feedback ? (
            <div className="relative mt-3">
              <Alert tone={feedback.tone}>{feedback.text}</Alert>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                aria-label="Fechar aviso"
                className="absolute right-2 top-2 text-[#8C877E] hover:text-[#1E1D1B] cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ) : null}
        </header>

        {/* Dotted Canvas + inspetor lateral (o card flutua sobre a faixa reservada) */}
        <div className="flex-1 min-h-0 flex relative">
        <div
          ref={canvasRef}
          className={`flex-1 min-w-0 relative overflow-auto thin-scroll ${
            showNodeConfig ? 'mr-[268px]' : ''
          } ${
            panMode ? (panning ? 'cursor-grabbing' : 'cursor-grab') : ''
          }`}
          onClick={(event) => {
            if (event.target !== event.currentTarget) return;
            setSelectedNodeId(null);
            setSelectedRunId(null);
          }}
          onPointerDown={onCanvasPointerDown}
          onPointerMove={onCanvasPointerMove}
          onPointerUp={onCanvasPointerUp}
          onPointerCancel={onCanvasPointerUp}
          style={{
            backgroundColor: '#F7F5F0',
            backgroundImage: 'radial-gradient(#D8D2C7 1px, transparent 1px)',
            backgroundSize: '16px 16px',
          }}
        >
          {/* Bottom-Left Zoom / Pan Controls */}
          <div className="absolute bottom-5 left-5 z-20 rounded-xl bg-[#FDFBF7] border border-[#E5E0D6] shadow-[0_2px_8px_rgba(30,29,27,0.05)] flex flex-col divide-y divide-[#EFECE5] overflow-hidden">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(150, z + 10))}
              title="Aumentar zoom"
              className="w-8 h-8 flex items-center justify-center text-[#57534E] hover:bg-[#F3F0EA] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(70, z - 10))}
              title="Diminuir zoom"
              className="w-8 h-8 flex items-center justify-center text-[#57534E] hover:bg-[#F3F0EA] cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(100)}
              title="Ajustar à tela"
              className="w-8 h-8 flex items-center justify-center text-[#57534E] hover:bg-[#F3F0EA] cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleAddNode}
              disabled={!selectedFlow}
              title="Adicionar passo"
              aria-label="Adicionar passo ao fluxo"
              className="w-8 h-8 flex items-center justify-center text-[#57534E] hover:bg-[#F3F0EA] cursor-pointer disabled:opacity-50"
            >
              <SquarePlus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setPanMode((prev) => !prev)}
              aria-pressed={panMode}
              title="Mover a tela"
              className={`w-8 h-8 flex items-center justify-center cursor-pointer ${
                panMode ? 'bg-[#F3F0EA] text-[#1E1D1B]' : 'text-[#57534E] hover:bg-[#F3F0EA]'
              }`}
            >
              <Hand className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Workflow Graph */}
          {selectedFlow && selectedFlow.nodes.length > 0 ? (
            <div
              className={`min-h-[520px] h-full flex p-10 origin-center transition-transform ${
                panMode ? 'pointer-events-none' : ''
              }`}
              style={{ transform: `scale(${zoom / 100})` }}
            >
              <div className="relative m-auto shrink-0" style={{ width: canvasWidth, height: canvasHeight }}>
                {/* SVG Connectors */}
                <svg
                  viewBox={`0 0 ${canvasWidth} ${canvasHeight}`}
                  width={canvasWidth}
                  height={canvasHeight}
                  className="absolute inset-0 pointer-events-none"
                >
                  <defs>
                    <marker
                      id="flow-arrow"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 8 5 L 0 9 z" fill="#C4BEB2" />
                    </marker>
                  </defs>

                  {selectedFlow.connections.map((connection) => {
                    const from = nodeById.get(connection.fromNodeId);
                    const to = nodeById.get(connection.toNodeId);
                    if (!from || !to) return null;
                    const x1 = from.x + NODE_WIDTH;
                    const y1 = from.y + NODE_HEIGHT / 2;
                    const x2 = to.x;
                    const y2 = to.y + NODE_HEIGHT / 2;
                    const control = Math.max(48, Math.abs(x2 - x1) * 0.45);
                    const path = `M ${x1} ${y1} C ${x1 + control} ${y1}, ${x2 - control} ${y2}, ${x2} ${y2}`;
                    return (
                      <path
                        key={connection.id}
                        d={path}
                        fill="none"
                        stroke="#C4BEB2"
                        strokeWidth="1.5"
                        markerEnd="url(#flow-arrow)"
                      />
                    );
                  })}
                </svg>

                {positionedNodes.map(({ node, x, y }, index) => {
                  const Icon = NODE_ICON[nodeType(node)];
                  const status = statusOf(node);
                  const isSelected = selectedNode?.id === node.id && !selectedRun;
                  const hasIn =
                    incomingIds.has(node.id) ||
                    (selectedFlow.connections.length === 0 && index > 0);
                  const hasOut =
                    outgoingIds.has(node.id) ||
                    (selectedFlow.connections.length === 0 &&
                      index < selectedFlow.nodes.length - 1);
                  return (
                    <button
                      key={node.id}
                      type="button"
                      onPointerDown={(event) => onNodePointerDown(event, node, x, y)}
                      onPointerMove={onNodePointerMove}
                      onPointerUp={onNodePointerUp}
                      onPointerCancel={onNodePointerUp}
                      onClick={() => {
                        if (suppressClickRef.current) {
                          suppressClickRef.current = false;
                          return;
                        }
                        setSelectedNodeId(node.id);
                        setSelectedRunId(null);
                        setShowNodeConfig(true);
                      }}
                      style={{ left: x, top: y, width: NODE_WIDTH }}
                      className={`absolute text-left rounded-2xl bg-[#FDFBF7] border p-3.5 shadow-[0_2px_10px_rgba(30,29,27,0.04)] transition-colors cursor-pointer touch-none ${
                        draggingNodeId === node.id ? 'cursor-grabbing' : 'cursor-grab'
                      } ${
                        isSelected
                          ? 'border-[#9E978B] ring-1 ring-[#9E978B]/30'
                          : status === 'running'
                            ? 'border-[#D9B36C]'
                            : status === 'error'
                              ? 'border-[#D9BDB8]'
                              : status === 'success'
                                ? 'border-[#BFD8C6]'
                                : 'border-[#E5E0D6] hover:border-[#C9C2B6]'
                      }`}
                    >
                      {hasIn ? (
                        <span className="w-2.5 h-2.5 rounded-full bg-white border border-[#C4BEB2] absolute -left-1.5 top-1/2 -translate-y-1/2" />
                      ) : null}
                      <div className="flex items-center justify-between gap-2">
                        <div className="w-7 h-7 rounded-lg bg-[#EFECE5] flex items-center justify-center">
                          <Icon className="w-3.5 h-3.5 text-[#57534E]" />
                        </div>
                        {status !== 'idle' ? (
                          <span
                            className={`px-1.5 py-0.5 rounded-full text-[9.5px] font-medium ${NODE_STATUS_BADGE[status]}`}
                          >
                            {NODE_STATUS_LABEL[status]}
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-2.5 text-[12px] font-semibold text-[#1E1D1B] leading-snug">
                        {node.title}
                      </div>
                      {node.subtitle ? (
                        <div className="mt-0.5 text-[10.5px] text-[#7A756C] leading-snug line-clamp-2">
                          {node.subtitle}
                        </div>
                      ) : null}
                      <div className="mt-2 inline-block px-2 py-0.5 rounded-full bg-[#EFECE5] text-[10px] text-[#57534E]">
                        {NODE_TYPE_LABEL[nodeType(node)]}
                      </div>
                      {hasOut ? (
                        <span className="w-2.5 h-2.5 rounded-full bg-white border border-[#C4BEB2] absolute -right-1.5 top-1/2 -translate-y-1/2" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="h-full min-h-[420px] flex flex-col items-center justify-center gap-4 p-10 text-center">
              <div className="w-10 h-10 rounded-2xl bg-[#EFECE5] flex items-center justify-center">
                <Zap className="w-5 h-5 text-[#8C877E]" />
              </div>
              {loading ? (
                <p className="m-0 text-[13.5px] font-medium text-[#1E1D1B]">Carregando fluxos…</p>
              ) : loadError ? (
                <>
                  <p className="m-0 text-[13.5px] font-medium text-[#1E1D1B]">
                    Não foi possível falar com o backend.
                  </p>
                  <button
                    type="button"
                    onClick={() => void load()}
                    className="px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
                  >
                    Tentar novamente
                  </button>
                </>
              ) : selectedFlow ? (
                <>
                  <div>
                    <p className="m-0 text-[13.5px] font-medium text-[#1E1D1B]">
                      Este fluxo ainda não tem passos
                    </p>
                    <p className="m-0 mt-1 text-[12px] text-[#7A756C]">
                      Adicione um passo ou use um modelo pronto na aba Modelos.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleAddNode}
                      className="px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
                    >
                      Adicionar passo
                    </button>
                    <button
                      type="button"
                      onClick={() => setDrawerTab('Modelos')}
                      className="px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer"
                    >
                      Ver modelos
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="max-w-[430px]">
                    <p className="m-0 text-[14px] font-semibold text-[#1E1D1B]">
                      Como criar seu primeiro fluxo
                    </p>
                    <ol className="mt-2 mb-0 list-decimal pl-5 text-left text-[12px] leading-relaxed text-[#57534E]">
                      <li>
                        Abra a aba <strong>Modelos</strong> e escolha um fluxo pronto — ou descreva em
                        português o que quer (&quot;Todo dia às 9h quero um resumo das minhas
                        tarefas&quot;).
                      </li>
                      <li>Ajuste o horário e os passos, se quiser.</li>
                      <li>
                        Clique em <strong>Executar agora</strong> para testar.
                      </li>
                    </ol>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDrawerTab('Modelos')}
                      className="px-3 py-1.5 rounded-xl bg-[#1E1D1B] text-white text-[12.5px] font-medium hover:bg-[#33312D] transition-colors cursor-pointer"
                    >
                      Ver modelos prontos
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCreate()}
                      disabled={busy !== null}
                      className="px-3 py-1.5 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Criar do zero
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
{/* Inspetor lateral: absoluto sobre a faixa reservada, fora do canvas rolável */}
          {showNodeConfig && (
            <div className="absolute top-5 right-5 z-20 w-[248px] rounded-2xl bg-[#FDFBF7] border border-[#E5E0D6] shadow-[0_6px_20px_rgba(30,29,27,0.06)] overflow-hidden">
              <div className="px-4 py-3 flex items-center justify-between border-b border-[#EFECE5]">
                <span className="text-[12.5px] font-semibold text-[#1E1D1B]">
                  {selectedRun
                    ? 'Detalhes da Execução'
                    : selectedNode
                      ? 'Configurações do Nó'
                      : 'Configurações do Fluxo'}
                </span>
                <button
                  type="button"
                  onClick={() => setShowNodeConfig(false)}
                  className="text-[#7A756C] hover:text-[#1E1D1B] cursor-pointer"
                  aria-label="Fechar painel de configurações"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="divide-y divide-[#EFECE5] max-h-[440px] overflow-y-auto thin-scroll">
                {selectedRun ? (
                  <>
                    <ConfigRow label="Fluxo" value={selectedRun.workflow_title} />
                    <ConfigRow
                      label="Status"
                      value={RUN_STATUS_LABEL[selectedRun.status] ?? selectedRun.status}
                    />
                    <ConfigRow
                      label="Período"
                      value={`${formatWorkflowDate(selectedRun.started_at)} → ${formatWorkflowDate(selectedRun.finished_at)}`}
                    />
                    <ConfigRow label="Resumo" value={selectedRun.summary} />
                    {selectedRun.steps.map((step, index) => (
                      <div key={`${step.node_id}-${index}`} className="px-4 py-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10.5px] text-[#8C877E]">
                            {index + 1}. {step.title}
                          </span>
                          <span
                            className={`shrink-0 text-[10px] font-medium ${
                              step.status === 'success'
                                ? 'text-[#3A7D52]'
                                : step.status === 'warning'
                                  ? 'text-[#8C6822]'
                                  : 'text-[#B4473A]'
                            }`}
                          >
                            {step.status === 'success'
                              ? 'OK'
                              : step.status === 'warning'
                                ? 'Aviso'
                                : 'Erro'}
                          </span>
                        </div>
                        <p className="m-0 mt-1 text-[11px] leading-snug text-[#2C2A27]">
                          {step.output}
                        </p>
                      </div>
                    ))}
                  </>
                ) : selectedNode && selectedFlow ? (
                  <>
                    <ConfigField label="Tipo de etapa">
                      <select
                        value={nodeType(selectedNode)}
                        onChange={(event) =>
                          patchNode(selectedNode.id, {
                            type: event.target.value as WorkflowNodeType,
                          })
                        }
                        aria-label="Tipo de etapa"
                        className={`${compactControl} h-7 px-2`}
                      >
                        {(Object.keys(NODE_TYPE_LABEL) as WorkflowNodeType[]).map((type) => (
                          <option key={type} value={type}>
                            {NODE_TYPE_LABEL[type]}
                          </option>
                        ))}
                      </select>
                    </ConfigField>
                    {nodeType(selectedNode) === 'agent' ? (
                      <ConfigField label="Agente responsável">
                        <select
                          value={selectedNode.agentRole ?? ''}
                          onChange={(event) =>
                            patchNode(selectedNode.id, {
                              agentRole: event.target.value || undefined,
                            })
                          }
                          aria-label="Agente responsável"
                          className={`${compactControl} h-7 px-2`}
                        >
                          <option value="">Escolher agente…</option>
                          {agents.map((agent) => (
                            <option key={agent.role} value={agent.role}>
                              {agent.proper_name || agent.name || agent.role}
                            </option>
                          ))}
                        </select>
                        {!selectedNode.agentRole ||
                        (agents.length > 0 &&
                          !agents.some((agent) => agent.role === selectedNode.agentRole)) ? (
                          <p className="m-0 mt-1 text-[10px] text-[#B4473A]">
                            Escolha um agente válido para este passo.
                          </p>
                        ) : null}
                      </ConfigField>
                    ) : null}
                    <ConfigField label="Título">
                      <input
                        value={selectedNode.title}
                        onChange={(event) =>
                          patchNode(selectedNode.id, { title: event.target.value })
                        }
                        aria-label="Título do passo"
                        className={`${compactControl} h-7 px-2`}
                      />
                    </ConfigField>
                    <ConfigField label="Descrição">
                      <textarea
                        value={selectedNode.subtitle ?? ''}
                        onChange={(event) =>
                          patchNode(selectedNode.id, { subtitle: event.target.value })
                        }
                        rows={2}
                        aria-label="Descrição do passo"
                        className={`${compactControl} resize-none px-2 py-1.5`}
                      />
                    </ConfigField>
                    {nodeType(selectedNode) === 'agent' ? (
                      <ConfigField label="O que o agente deve fazer">
                        <textarea
                          value={String(selectedNode.config?.prompt ?? '')}
                          onChange={(event) =>
                            patchNode(selectedNode.id, {
                              config: {
                                ...(selectedNode.config ?? {}),
                                prompt: event.target.value,
                              },
                            })
                          }
                          rows={3}
                          placeholder="Instrução dada ao agente neste passo…"
                          aria-label="Prompt do agente no nó"
                          className={`${compactControl} resize-none px-2 py-1.5`}
                        />
                      </ConfigField>
                    ) : null}
                    {nodeType(selectedNode) === 'condition' ? (
                      <>
                        <ConfigField label="Operador da condição">
                          <select
                            value={String(selectedNode.config?.operator ?? 'contains')}
                            onChange={(event) =>
                              patchNode(selectedNode.id, {
                                config: {
                                  ...(selectedNode.config ?? {}),
                                  operator: event.target.value,
                                },
                              })
                            }
                            aria-label="Operador da condição"
                            className={`${compactControl} h-7 px-2`}
                          >
                            <option value="contains">contém</option>
                            <option value="not_contains">não contém</option>
                            <option value="equals">é igual a</option>
                            <option value="not_equals">diferente de</option>
                          </select>
                        </ConfigField>
                        <ConfigField label="Valor da condição">
                          <input
                            value={String(selectedNode.config?.value ?? '')}
                            onChange={(event) =>
                              patchNode(selectedNode.id, {
                                config: {
                                  ...(selectedNode.config ?? {}),
                                  value: event.target.value,
                                },
                              })
                            }
                            placeholder="Texto a comparar…"
                            aria-label="Valor da condição"
                            className={`${compactControl} h-7 px-2`}
                          />
                          <p className="m-0 mt-1 text-[10px] text-[#8C877E]">
                            Avalia a saída do passo anterior; se falso, o fluxo para aqui.
                          </p>
                        </ConfigField>
                      </>
                    ) : null}
                    <ConfigField label="Conexões de saída">
                      {outgoingConnections.length === 0 ? (
                        <p className="m-0 text-[10.5px] text-[#8C877E]">Nenhum próximo passo.</p>
                      ) : (
                        <div className="flex flex-col gap-1">
                          {outgoingConnections.map((connection) => {
                            const target = selectedFlow.nodes.find(
                              (node) => node.id === connection.toNodeId
                            );
                            const label = target?.title || connection.toNodeId;
                            return (
                              <div
                                key={connection.id}
                                className="flex items-center justify-between gap-1 rounded-md border border-[#E5E0D6] bg-white px-2 py-1"
                              >
                                <span className="truncate text-[10.5px] text-[#2C2A27]">{label}</span>
                                <button
                                  type="button"
                                  onClick={() => removeConnection(connection.id)}
                                  aria-label={`Remover conexão para ${label}`}
                                  className="text-[#8C877E] hover:text-[#B4473A] cursor-pointer"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                      <select
                        value=""
                        onChange={(event) => {
                          if (event.target.value) {
                            addConnection(selectedNode.id, event.target.value);
                          }
                        }}
                        aria-label="Conectar a um nó"
                        className={`${compactControl} mt-1 h-7 px-2`}
                      >
                        <option value="">Escolher próximo passo…</option>
                        {selectedFlow.nodes
                          .filter(
                            (node) =>
                              node.id !== selectedNode.id &&
                              !selectedFlow.connections.some(
                                (connection) =>
                                  connection.fromNodeId === selectedNode.id &&
                                  connection.toNodeId === node.id
                              )
                          )
                          .map((node) => (
                            <option key={node.id} value={node.id}>
                              {node.title}
                            </option>
                          ))}
                      </select>
                    </ConfigField>
                    <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                      <span className="text-[10.5px] text-[#8C877E]">
                        Status:{' '}
                        {selectedNode.status === 'running'
                          ? 'Executando…'
                          : selectedNode.status === 'success'
                            ? 'Concluído'
                            : selectedNode.status === 'error'
                              ? 'Erro'
                              : 'Pronto'}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={handleAddNode}
                          title="Adicionar passo após este nó"
                          aria-label="Adicionar passo"
                          className="w-6 h-6 rounded-md border border-[#E5E0D6] bg-white text-[#6E6A63] hover:text-[#1E1D1B] hover:border-[#CFC9BD] flex items-center justify-center cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={handleDeleteNode}
                          title="Excluir passo"
                          aria-label="Excluir passo"
                          className="w-6 h-6 rounded-md border border-[#E5E0D6] bg-white text-[#8C877E] hover:text-[#B4473A] hover:border-[#D9BDB8] flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </>
                ) : selectedFlow ? (
                  <>
                    <ConfigField label="Título">
                      <input
                        value={selectedFlow.title}
                        onChange={(event) => patchSelectedFlow({ title: event.target.value })}
                        aria-label="Título do fluxo"
                        className={`${compactControl} h-7 px-2`}
                      />
                    </ConfigField>
                    <ConfigField label="Descrição">
                      <textarea
                        value={selectedFlow.description ?? ''}
                        onChange={(event) =>
                          patchSelectedFlow({ description: event.target.value })
                        }
                        rows={2}
                        aria-label="Descrição do fluxo"
                        className={`${compactControl} resize-none px-2 py-1.5`}
                      />
                    </ConfigField>
                    <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-[#2C2A27]">Agendamento ativo</span>
                      <Switch
                        checked={Boolean(selectedFlow.schedule_enabled)}
                        onChange={(next) => patchSelectedFlow({ schedule_enabled: next })}
                        label="Agendamento ativo do fluxo"
                      />
                    </div>
                    <ConfigField label="Quando rodar">
                      <select
                        value={scheduleMode}
                        onChange={(event) => {
                          const nextMode = event.target.value as ScheduleSelection['mode'];
                          if (nextMode === 'custom') {
                            if (selectedFlow) setCustomScheduleFlowId(selectedFlow.id);
                          } else {
                            applyScheduleSelection({ mode: nextMode });
                          }
                        }}
                        aria-label="Frequência do agendamento"
                        className={`${compactControl} h-7 px-2`}
                      >
                        <option value="daily">Todo dia</option>
                        <option value="weekdays">Dias úteis (seg a sex)</option>
                        <option value="weekly">Toda semana</option>
                        <option value="custom">Personalizado (avançado)</option>
                      </select>
                    </ConfigField>
                    {scheduleMode === 'weekly' ? (
                      <ConfigField label="Dia da semana">
                        <select
                          value={String(scheduleSelection.weekday)}
                          onChange={(event) =>
                            applyScheduleSelection({ weekday: Number(event.target.value) })
                          }
                          aria-label="Dia da semana do agendamento"
                          className={`${compactControl} h-7 px-2`}
                        >
                          {SCHEDULE_WEEKDAY_OPTIONS.map((label, index) => (
                            <option key={label} value={String(index)}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </ConfigField>
                    ) : null}
                    {scheduleMode === 'custom' ? (
                      <ConfigField label="Expressão cron (avançado)">
                        <input
                          value={selectedFlow.schedule_cron ?? ''}
                          onChange={(event) =>
                            patchSelectedFlow({ schedule_cron: event.target.value })
                          }
                          placeholder="0 8 * * *"
                          aria-label="Expressão cron do fluxo"
                          className={`${compactControl} h-7 px-2 font-mono ${
                            cronInvalid ? 'border-[#D9BDB8]' : ''
                          }`}
                        />
                        {cronInvalid ? (
                          <p className="m-0 mt-1 text-[10px] text-[#B4473A]">
                            Cron inválido: use 5 campos (ex.: 0 8 * * *).
                          </p>
                        ) : (
                          <p className="m-0 mt-1 text-[10px] text-[#8C877E]">
                            5 campos: minuto hora dia mês dia-da-semana.
                          </p>
                        )}
                      </ConfigField>
                    ) : (
                      <div className="grid grid-cols-2 gap-2 px-4 py-2.5">
                        <div>
                          <div className="mb-1 text-[10.5px] text-[#8C877E]">Hora</div>
                          <select
                            value={String(scheduleSelection.hour)}
                            onChange={(event) =>
                              applyScheduleSelection({ hour: Number(event.target.value) })
                            }
                            aria-label="Hora do agendamento"
                            className={`${compactControl} h-7 px-1.5`}
                          >
                            {Array.from({ length: 24 }, (_, hour) => (
                              <option key={hour} value={String(hour)}>
                                {String(hour).padStart(2, '0')}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <div className="mb-1 text-[10.5px] text-[#8C877E]">Minuto</div>
                          <select
                            value={String(scheduleSelection.minute)}
                            onChange={(event) =>
                              applyScheduleSelection({ minute: Number(event.target.value) })
                            }
                            aria-label="Minuto do agendamento"
                            className={`${compactControl} h-7 px-1.5`}
                          >
                            {minuteOptionsFor(scheduleSelection.minute).map((minute) => (
                              <option key={minute} value={String(minute)}>
                                {String(minute).padStart(2, '0')}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                    {scheduleMode !== 'custom' && selectedFlow.schedule_label ? (
                      <p className="m-0 px-4 pb-1 text-[10.5px] text-[#8C877E]">
                        Resumo: {selectedFlow.schedule_label}
                      </p>
                    ) : null}
                    <ConfigField label="Nome do horário (aparece na lista)">
                      <input
                        value={selectedFlow.schedule_label ?? ''}
                        onChange={(event) =>
                          patchSelectedFlow({ schedule_label: event.target.value })
                        }
                        placeholder="Todo dia às 08:00"
                        aria-label="Nome do horário do agendamento"
                        className={`${compactControl} h-7 px-2`}
                      />
                    </ConfigField>
                    <ConfigRow
                      label="Última Execução"
                      value={formatWorkflowDate(selectedFlow.last_run_at, 'Nunca executado')}
                    />
                    <ConfigRow
                      label="Tamanho"
                      value={`${selectedFlow.nodes.length} passos • ${selectedFlow.connections.length} ligações`}
                    />
                  </>
                ) : (
                  <div className="px-4 py-3 text-[11.5px] text-[#8C877E]">
                    Selecione ou crie um fluxo para ver os detalhes.
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </main>

      {deleteTarget ? (
        <Modal
          title="Excluir fluxo?"
          description={deleteTarget.title}
          onClose={() => {
            if (busy !== 'delete') setDeleteTarget(null);
          }}
          footer={
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                onClick={() => setDeleteTarget(null)}
                disabled={busy === 'delete'}
              >
                Cancelar
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => void handleDelete()}
                disabled={busy === 'delete'}
              >
                {busy === 'delete' ? 'Excluindo…' : 'Excluir'}
              </Button>
            </div>
          }
        >
          <p className="m-0 text-[12px] leading-relaxed text-[#57534E]">
            O fluxo e suas conexões serão removidos. O agendamento vinculado no Agendador também é
            excluído; execuções já registradas permanecem no histórico.
          </p>
        </Modal>
      ) : null}
    </div>
  );
}
