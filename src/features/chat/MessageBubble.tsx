import React, { useEffect, useRef, useState } from 'react';
import {
  ShieldAlert,
  ChevronDown,
  ChevronRight,
  Users,
  Sparkles,
  Volume2,
  VolumeX,
  Globe,
  FolderOpen,
  Star,
  Loader2,
  Check,
  ExternalLink,
  Brain,
  AlertTriangle,
  Wrench,
  Download,
  Film,
  Copy,
  Pencil,
  RotateCw,
  GitFork,
  ChevronLeft,
  FileText,
  BookOpen,
} from 'lucide-react';
import {
  ChatMessage,
  MessageCitation,
  getAgentLabel,
  getModelLabel,
  humanizeLabel,
} from '../../types';
import { CanvasArtifact } from './ArtifactCanvas';
import { MarkdownMessage } from './MarkdownMessage';
import { openWorkspaceFolder } from '../../services/api/workspace';
import { getUserProfile } from '../../shared/common/UserProfileModal';
import { fetchTaskInferenceTelemetry, submitInferenceFeedback } from '../../services/api/system';
import type { InferenceTelemetryRecord } from '../../services/api/system';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { MascotAvatar } from '../../shared/common/MascotAvatar';
import { getDefaultMascotForRole } from '../../services/assistant/core/mascots';
import { distillToBrain } from '../../services/api/brain';
import { notify } from '../../shared/common/Toast';
import { Button, IconButton } from '../../components/ui';
import { apiFetch } from '../../services/chat/sessionTransport';
import { API_BASE } from '../../services/api/client';
import { getAccountStorageKey } from '../../services/security/accountScope';
import {
  cancelBrowserSpeech,
  extractTtsAudio,
  speakWithBrowserSynthesis,
} from '../../services/voice/browserSpeech';

const INTENT_LABELS: Record<string, string> = {
  conversation: 'Conversação & Assistente',
  code_explanation: 'Consultoria Técnica & Aprendizado',
  project_creation: 'Criação de Projeto Web/Mobile',
  code_modification: 'Modificação de Código',
  architecture_analysis: 'Análise de Arquitetura',
  security_audit: 'Auditoria de Segurança & DevSecOps',
  qa_testing: 'Garantia de Qualidade & Testes',
  general_planning: 'Planejamento Geral',
};

interface MessageBubbleProps {
  message: ChatMessage;
  messageIndex?: number;
  availableModels?: Array<{ id: string; label: string }>;
  onOpenArtifact: (artifact: CanvasArtifact) => void;
  onEditMessage?: (index: number, newText: string) => void;
  onRegenerate?: (index: number, modelOverride?: string) => void;
  onForkConversation?: (messageId?: string) => void;
  onSwitchBranch?: (targetMessageId: string) => void;
  onInspectCitation?: (citation: MessageCitation) => void;
}

function parseJsonPayload(rawText: string): any | null {
  if (!rawText) return null;
  const trimmed = rawText.trim();
  let jsonCandidate = '';
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    jsonCandidate = trimmed;
  } else {
    const match = trimmed.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/);
    if (match) {
      jsonCandidate = match[1];
    }
  }

  if (jsonCandidate) {
    try {
      const parsed = JSON.parse(jsonCandidate);
      return parsed;
    } catch {}
  }
  return null;
}

export const MessageBubble: React.FC<MessageBubbleProps> = React.memo(({
  message,
  messageIndex,
  availableModels,
  onOpenArtifact,
  onEditMessage,
  onRegenerate,
  onForkConversation,
  onSwitchBranch,
  onInspectCitation,
}) => {
  const iscalmon = message.sender === 'calmon';
  const [showReasoning, setShowReasoning] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const speechAudioRef = useRef<HTMLAudioElement | null>(null);
  const speechSessionRef = useRef(0);
  const [copiedMsg, setCopiedMsg] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(message.text);
  const [inferenceRecords, setInferenceRecords] = useState<InferenceTelemetryRecord[]>([]);
  const [feedbackLoadingId, setFeedbackLoadingId] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [savingToBrain, setSavingToBrain] = useState(false);
  const [savedToBrain, setSavedToBrain] = useState(false);
  const task = message.taskData;
  const userProfile = getUserProfile();
  const { assistantName } = useAssistantIdentity();
  const activeAgentMeta = task?.agent_meta;
  const isSpecialistResponse = Boolean(activeAgentMeta && activeAgentMeta.role && activeAgentMeta.role !== 'calmon_master');
  const speakerLabel = isSpecialistResponse
    ? `${activeAgentMeta?.proper_name || activeAgentMeta?.name} · ${activeAgentMeta?.name}`
    : assistantName;
  const speakerMascot =
    activeAgentMeta?.mascot || getDefaultMascotForRole(activeAgentMeta?.role || 'calmon_master');

  useEffect(() => {
    return () => {
      speechSessionRef.current += 1;
      if (speechAudioRef.current) {
        speechAudioRef.current.pause();
        speechAudioRef.current = null;
      }
      cancelBrowserSpeech();
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!iscalmon || !task?.task_id) {
      setInferenceRecords([]);
      return () => { active = false; };
    }
    fetchTaskInferenceTelemetry(task.task_id)
      .then((records) => {
        if (active) setInferenceRecords(records.filter((record) => record.status === 'success'));
      })
      .catch((error) => {
        if (active) console.warn('Não foi possível carregar avaliações da inferência:', error);
      });
    return () => { active = false; };
  }, [iscalmon, task?.task_id]);

  const handleInferenceRating = async (inferenceId: string, rating: number) => {
    setFeedbackLoadingId(inferenceId);
    setFeedbackError(null);
    try {
      await submitInferenceFeedback(inferenceId, rating);
      setInferenceRecords((current) =>
        current.map((record) => record.id === inferenceId ? { ...record, feedback_rating: rating } : record)
      );
    } catch (error) {
      setFeedbackError(error instanceof Error ? error.message : 'Não foi possível registrar a avaliação.');
    } finally {
      setFeedbackLoadingId(null);
    }
  };

  const parsedJson = iscalmon ? parseJsonPayload(message.text) : null;
  const displayText = parsedJson?.chat_response || message.text;
  const agentMode = parsedJson?.active_agent_mode;

  const handleToggleSpeech = async () => {
    if (isSpeaking) {
      speechSessionRef.current += 1;
      if (speechAudioRef.current) {
        speechAudioRef.current.pause();
        speechAudioRef.current.src = '';
        speechAudioRef.current = null;
      }
      cancelBrowserSpeech();
      setIsSpeaking(false);
      return;
    }

    const cleanText = displayText
      .replace(/```[\s\S]*?```/g, 'Bloco de código omitido da leitura.')
      .replace(/[*#_`>]/g, '')
      .trim();
    if (!cleanText) return;

    const session = speechSessionRef.current + 1;
    speechSessionRef.current = session;
    setIsSpeaking(true);

    try {
      const engine =
        localStorage.getItem(getAccountStorageKey('calmon_unified_tts_engine')) || 'google_chirp3';
      const voice =
        localStorage.getItem(getAccountStorageKey('calmon_unified_tts_voice')) ||
        'pt-BR-Chirp3-HD-Aoede';
      const sentences = cleanText
        .slice(0, 1200)
        .split(/(?<=[.!?])\s+/)
        .map((part: string) => part.trim())
        .filter(Boolean);

      for (const sentence of sentences.length > 0 ? sentences : [cleanText]) {
        if (speechSessionRef.current !== session) return;
        let handled = false;
        try {
          const res = await apiFetch(`${API_BASE}/voice/tts`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: engine, voice, text: sentence }),
          });
          if (res.ok) {
            const { audioBase64, mimeType } = extractTtsAudio(await res.json());
            if (audioBase64) {
              handled = true;
              await new Promise<void>((resolve) => {
                const audio = new Audio(`data:${mimeType};base64,${audioBase64}`);
                speechAudioRef.current = audio;
                audio.onended = () => resolve();
                audio.onerror = () => resolve();
                void audio.play().catch(() => resolve());
              });
            }
          }
        } catch {
          handled = false;
        }
        if (speechSessionRef.current !== session) return;
        if (!handled) {
          // Voz nativa do sistema: o Studio nunca fica mudo.
          await speakWithBrowserSynthesis(sentence);
        }
      }
    } finally {
      if (speechSessionRef.current === session) setIsSpeaking(false);
    }
  };

  const handleSaveToBrain = async () => {
    if (!displayText?.trim() || savingToBrain || savedToBrain) return;
    setSavingToBrain(true);
    try {
      await distillToBrain({
        prompt: task?.plan_steps?.[0] || `Insight de ${speakerLabel}`,
        answer: displayText,
        agent_role: activeAgentMeta?.role || 'calmon_master',
        agent_name: activeAgentMeta?.proper_name || assistantName,
        layer: activeAgentMeta?.role && activeAgentMeta.role !== 'calmon_master' ? 'agent' : 'private',
        sources: task?.sources,
      });
      setSavedToBrain(true);
      notify('Resposta destilada e salva no Segundo Cérebro.', 'success');
    } catch (err: any) {
      notify(err?.message || 'Não foi possível salvar no Segundo Cérebro.', 'error');
    } finally {
      setSavingToBrain(false);
    }
  };

  const handleCopyMessage = async () => {
    const contentToCopy = displayText || message.text || '';
    if (!contentToCopy) return;
    try {
      await navigator.clipboard.writeText(contentToCopy);
      setCopiedMsg(true);
      setTimeout(() => setCopiedMsg(false), 1800);
    } catch {
      notify('Não foi possível copiar a mensagem.', 'warning');
    }
  };

  const handleSaveEdit = () => {
    const cleaned = editDraft.trim();
    if (!cleaned || typeof messageIndex !== 'number' || !onEditMessage) {
      setIsEditing(false);
      return;
    }
    setIsEditing(false);
    onEditMessage(messageIndex, cleaned);
  };

  const siblingIds = Array.isArray(message.siblingIds) ? message.siblingIds : [];
  const branchCount = Math.max(message.branchCount || 1, siblingIds.length || 1);
  const activeSiblingIdx = message.id && siblingIds.length > 0
    ? Math.max(0, siblingIds.indexOf(message.id))
    : Math.max(0, (message.branchIndex || 1) - 1);
  const telemetry = message.telemetry || null;
  const citations = Array.isArray(message.citations) ? message.citations : [];
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];

  // Extrai possíveis arquivos, artefatos JSON ou diffs do texto para abrir no Canvas
  const extractArtifactInfo = (): CanvasArtifact | null => {
    if (parsedJson?.artifact_payload && parsedJson.artifact_payload.code) {
      const art = parsedJson.artifact_payload;
      return {
        title: art.title || 'Artefato de Código',
        content: art.code,
        htmlContent: art.language === 'html' ? art.code : undefined,
        mode: agentMode,
        planStatus: parsedJson.ui_layout_instructions?.plan_status,
      };
    }

    const text = message.text;
    const prjMatch = text.match(/workspace[\\/]([a-zA-Z0-9_-]+)/i);
    const projectId = prjMatch ? prjMatch[1] : undefined;
    const diffMatch = text.match(/```diff\n([\s\S]*?)\n```/);
    const diffContent = diffMatch ? diffMatch[1] : undefined;
    const codeMatch = text.match(/```(?:html|dart|javascript|typescript|tsx|jsx)?\n([\s\S]*?)\n```/);
    const codeContent = codeMatch ? codeMatch[1] : undefined;

    const isHtmlOrVisual = codeContent && (
      codeContent.toLowerCase().includes('<html') ||
      codeContent.toLowerCase().includes('<!doctype') ||
      codeContent.toLowerCase().includes('<svg') ||
      codeContent.toLowerCase().includes('<canvas') ||
      codeContent.toLowerCase().includes('<div')
    );

    if (diffContent || codeContent || projectId) {
      return {
        title: projectId ? `Projeto: ${projectId}` : 'Artefato de Código / Canvas',
        projectId,
        content: codeContent,
        diffContent,
        htmlContent: isHtmlOrVisual ? codeContent : undefined,
      };
    }
    return null;
  };

  const artifact = iscalmon ? extractArtifactInfo() : null;

  const extractProjectSlug = (): string | null => {
    if (parsedJson?.project_id) return parsedJson.project_id;
    if (parsedJson?.artifact_payload?.identifier) return parsedJson.artifact_payload.identifier;
    if (task?.project_id) return task.project_id;
    if (artifact?.projectId) return artifact.projectId;
    const match = message.text.match(/workspace[\\/]([a-zA-Z0-9_-]+)/i);
    if (match) return match[1];
    return null;
  };
  const projectSlug = iscalmon ? extractProjectSlug() : null;

  const handleOpenFolder = async (slug: string) => {
    try {
      await openWorkspaceFolder(slug);
    } catch (err) {
      console.warn('Erro ao abrir pasta:', err);
    }
  };

  return (
    <div className={`chat-message ${iscalmon ? 'chat-message--assistant' : 'chat-message--user'}`}>
      {iscalmon && (
        <div className="chat-message__avatar chat-message__avatar--assistant">
          <MascotAvatar mascot={speakerMascot} size={32} />
        </div>
      )}

      <div className="chat-message__content">
        {/* Meta Header */}
        <div className="chat-message__meta">
          {iscalmon ? (
            <>
              <span className="chat-message__speaker">{speakerLabel}</span>
              {task?.execution_mode && (
                <>
                  <span>·</span>
                  <span
                    data-testid="message-execution-mode"
                    className={`chat-message__execution-mode chat-message__execution-mode--${task.execution_mode.toLowerCase()}`}
                  >
                    {task.execution_mode}
                  </span>
                </>
              )}
              {task?.model_used && (
                <>
                  <span>·</span>
                  <span
                    data-testid="message-model-used"
                    className="chat-message__meta-chip chat-message__meta-chip--model"
                  >
                    {task.model_used}
                  </span>
                </>
              )}
              {task?.skills_used && task.skills_used.length > 0 && (
                <>
                  <span>·</span>
                  <span
                    data-testid="message-skills-count"
                    className="chat-message__meta-chip chat-message__meta-chip--accent"
                    title={task.skills_used.map((s) => s.name).join(', ')}
                  >
                    {task.skills_used.length} {task.skills_used.length === 1 ? 'habilidade' : 'habilidades'}
                  </span>
                </>
              )}
              {typeof task?.latency_ms === 'number' && task.latency_ms > 0 && (
                <>
                  <span>·</span>
                  <span className="calmon-tabular">{task.latency_ms} ms</span>
                </>
              )}
              <span>·</span>
              <span className="tabular-nums">{message.timestamp}</span>

              {typeof window !== 'undefined' && 'speechSynthesis' in window && displayText && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={handleToggleSpeech}
                  className={isSpeaking ? 'is-active' : ''}
                  title={isSpeaking ? 'Parar leitura da resposta' : 'Ouvir resposta em voz alta'}
                >
                  {isSpeaking ? <VolumeX size={12} /> : <Volume2 size={12} />}
                  <span>{isSpeaking ? 'Parar' : 'Ouvir'}</span>
                </Button>
              )}

              {displayText && displayText.trim().length > 0 && (
                <Button
                  variant="ghost"
                  size="xs"
                  data-testid="save-to-brain-btn"
                  disabled={savingToBrain || savedToBrain}
                  onClick={handleSaveToBrain}
                  className={savedToBrain ? 'chat-message__save-action--saved' : ''}
                  title="Destilar e salvar esta resposta no Segundo Cérebro"
                >
                  {savingToBrain ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : savedToBrain ? (
                    <Check size={12} />
                  ) : (
                    <Brain size={12} />
                  )}
                  <span>{savedToBrain ? 'Salvo no Cérebro' : 'Salvar no Cérebro'}</span>
                </Button>
              )}
            </>
          ) : (
            <>
              <span className="tabular-nums">{message.timestamp}</span>
              <span>·</span>
              <span className="chat-message__speaker chat-message__speaker--user">Você</span>
            </>
          )}
        </div>

        {/* Message Bubble Card */}
        <div
          className={`chat-message__bubble ${iscalmon ? 'chat-message__bubble--assistant' : 'chat-message__bubble--user'}`}
        >
          {/* Aviso explícito de fallback ou remapeamento de modelo (sempre visível fora da gaveta) */}
          {iscalmon && task && (task.fallback_occurred || task.routing_note) && (
            <div
              data-testid="message-fallback-notice"
              role="status"
              className={`chat-message__notice ${task.fallback_occurred ? 'chat-message__notice--warning' : 'chat-message__notice--info'}`}
            >
              <AlertTriangle
                size={15}
                className="chat-message__notice-icon"
                aria-hidden="true"
              />
              <div className="chat-message__notice-content">
                <strong className="chat-message__notice-title">
                  {task.fallback_occurred ? 'Fallback de modelo aplicado' : 'Nota de roteamento'}
                </strong>
                {task.requested_model &&
                  task.model_used &&
                  task.requested_model !== task.model_used &&
                  (!task.routing_note || !task.routing_note.includes('Solicitado:')) && (
                    <span className="chat-message__notice-detail">
                      Solicitado: <code>{task.requested_model}</code> → Respondido por: <code>{task.model_used}</code>
                    </span>
                  )}
                <span className="chat-message__notice-description">
                  {task.routing_note ||
                    `O modelo solicitado (${task.requested_model}) não estava disponível e a resposta foi atendida por ${task.model_used}.`}
                </span>
              </div>
            </div>
          )}

          {/* Gaveta expansível "Ver raciocínio" (estilo DeepSeek) & Etapas */}
          {iscalmon &&
            task &&
            (task.reasoning ||
              task.routing_note ||
              task.classified_intent ||
              task.requested_model ||
              (task.skills_used && task.skills_used.length > 0) ||
              (task.plan_steps && task.plan_steps.length > 0)) && (
              <div className="chat-message__reasoning">
                <Button
                  variant="ghost"
                  size="xs"
                  data-testid="toggle-reasoning-btn"
                  onClick={() => setShowReasoning(!showReasoning)}
                  className="chat-message__reasoning-toggle"
                >
                  <Brain size={12} color="var(--accent-light)" />
                  <span>{showReasoning ? 'Ocultar raciocínio' : 'Ver raciocínio'}</span>
                  {typeof task.latency_ms === 'number' && task.latency_ms > 0 && (
                    <span className="calmon-tabular tabular-nums chat-message__meta-muted"
                      >· {(task.latency_ms / 1000).toFixed(1)}s</span
                    >
                  )}
                  {task.plan_steps && task.plan_steps.length > 0 && (
                    <span className="calmon-tabular tabular-nums chat-message__meta-muted"
                      >· {task.plan_steps.length} etapas</span
                    >
                  )}
                  {showReasoning ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </Button>

                {showReasoning && (
                  <div data-testid="reasoning-drawer" className="chat-message__drawer">
                    {(task.model_used || task.requested_model) && (
                      <div className="chat-message__drawer-row">
                        <strong className="chat-message__drawer-label">Modelo:</strong>
                        <span className="chat-message__drawer-model">{task.model_used || task.requested_model}</span>
                        {task.requested_model && task.model_used && task.requested_model !== task.model_used && (
                          <span className="chat-message__drawer-model chat-message__drawer-model--requested">(solicitado: {task.requested_model})</span>
                        )}
                        {task.model_source && (
                          <span className="chat-message__drawer-label--muted">· origem: {task.model_source}</span>
                        )}
                      </div>
                    )}

                    {task.skills_used && task.skills_used.length > 0 && (
                      <div data-testid="reasoning-skills-list" className="chat-message__drawer-row">
                        <Wrench size={12} className="chat-message__meta-chip--accent" />
                        <span className="chat-message__drawer-label--muted">Habilidades aplicadas:</span>
                        <span className="chat-message__drawer-label chat-message__meta-chip">{task.skills_used.map((sk) => sk.name).join(' · ')}</span>
                      </div>
                    )}

                    {task.routing_note && (
                      <div className="chat-message__drawer-description">
                        <strong className="chat-message__drawer-label">Roteamento:</strong> {task.routing_note}
                      </div>
                    )}

                    {task.reasoning && (
                      <div className="chat-message__drawer-content">
                        <strong className="chat-message__drawer-label">Cadeia de raciocínio:</strong>
                        <div className="chat-message__drawer-description">
                          <MarkdownMessage content={task.reasoning} />
                        </div>
                      </div>
                    )}

                    {task.classified_intent && (
                      <div className="chat-message__drawer-row">
                        <span className="chat-message__drawer-label--muted">Intenção:</span>
                        <span className="chat-message__drawer-label chat-message__meta-chip">
                          {INTENT_LABELS[task.classified_intent] || humanizeLabel(task.classified_intent)}
                        </span>
                      </div>
                    )}

                    {task.selected_agents && task.selected_agents.length > 0 && (
                      <div className="chat-message__drawer-row">
                        <Users size={12} className="chat-message__drawer-label--muted" />
                        <span className="chat-message__drawer-label--muted">Especialistas:</span>
                        <span>{task.selected_agents.map((ag: string) => getAgentLabel(ag)).join(' · ')}</span>
                      </div>
                    )}

                    {task.selected_agents && task.selected_agents.length > 0 && (
                      <div className="chat-message__drawer-row">
                        <span className="chat-message__drawer-label--muted">Delegação:</span>
                        <span>
                          Maestro → {task.selected_agents.map((ag: string) => getAgentLabel(ag)).join(' → ')} → Resultado
                        </span>
                      </div>
                    )}

                    {task.plan_steps && task.plan_steps.length > 0 && (
                      <div>
                        <span className="chat-message__drawer-label--muted chat-message__drawer-section-label">
                          Etapas planejadas:
                        </span>
                        {task.plan_steps.map((st: string, idx: number) => (
                          <div key={idx} className="chat-message__drawer-row">
                            <ChevronRight size={12} className="chat-message__drawer-label--muted" />
                            <span className="chat-message__drawer-description">{st}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {task.agent_outputs && task.agent_outputs.length > 0 && (
                      <div className="chat-message__drawer-content chat-message__drawer-agent-outputs">
                        <span className="chat-message__drawer-label--muted chat-message__drawer-section-label chat-message__drawer-section-label--strong">
                          Deliberações dos Especialistas:
                        </span>
                        {task.agent_outputs.map((out: any, idx: number) => (
                          <div key={idx} className="chat-message__agent-output">
                            <div className="chat-message__agent-output-header">
                              <span className="chat-message__agent-output-role">
                                {getAgentLabel(out.agent_role || out.role)}
                              </span>
                              <div className="chat-message__agent-output-meta">
                                {out.model_used && (
                                  <span className="chat-message__agent-output-model">
                                    {out.model_used}
                                  </span>
                                )}
                                {out.objective && (
                                  <span className="chat-message__agent-output-objective">
                                    {out.objective}
                                  </span>
                                )}
                              </div>
                            </div>
                            {out.summary && (
                              <p className="chat-message__agent-output-summary">
                                {out.summary.length > 300 ? out.summary.slice(0, 300) + '...' : out.summary}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

          {/* Texto Principal da Mensagem com Detecção de Thinking e Markdown */}
          <div className={`chat-message__text ${iscalmon ? 'chat-message__text--assistant' : 'chat-message__text--user'}`}>
            {iscalmon ? (
              (!displayText || displayText.trim() === '') ? (
                <div className="chat-message__thinking" role="status" aria-live="polite">
                  <div className="chat-message__thinking-dots" aria-hidden="true">
                    <span className="chat-message__thinking-dot chat-message__thinking-dot--one" />
                    <span className="chat-message__thinking-dot chat-message__thinking-dot--two" />
                    <span className="chat-message__thinking-dot chat-message__thinking-dot--three" />
                  </div>
                  <div className="chat-message__thinking-copy">
                    <span className="chat-message__thinking-title">
                      {message.statusMessage || (activeAgentMeta?.proper_name ? `Calmon IA · Maestro delegando para ${activeAgentMeta.proper_name}...` : 'Calmon IA · Maestro delegando ao especialista...')}
                    </span>
                    <span className="chat-message__thinking-description">
                      Aguardando o resultado real do processamento.
                    </span>
                  </div>
                </div>
              ) : (
                <MarkdownMessage content={displayText} />
              )
            ) : (
              <div className="chat-message__text-body">
                {iscalmon ? (
                  (!displayText || displayText.trim() === '') ? (
                    <div className="chat-message__thinking" role="status" aria-live="polite">
                      <div className="chat-message__thinking-dots" aria-hidden="true">
                        <span className="chat-message__thinking-dot chat-message__thinking-dot--one" />
                        <span className="chat-message__thinking-dot chat-message__thinking-dot--two" />
                        <span className="chat-message__thinking-dot chat-message__thinking-dot--three" />
                      </div>
                      <div className="chat-message__thinking-copy">
                        <span className="chat-message__thinking-title">
                          {message.statusMessage || (activeAgentMeta?.proper_name ? `Calmon IA · Maestro delegando para ${activeAgentMeta.proper_name}...` : 'Calmon IA · Maestro delegando ao especialista...')}
                        </span>
                        <span className="chat-message__thinking-description">
                          Aguardando o resultado real do processamento.
                        </span>
                      </div>
                    </div>
                  ) : (
                    <MarkdownMessage content={displayText} />
                  )
                ) : (
                  <div className="chat-message__text-body markdown-content">{displayText}</div>
                )}
              </div>
            )}
          </div>

          {/* Fontes consultadas na Web (Google Search Grounding) */}
          {iscalmon && Array.isArray(task?.sources) && task.sources.length > 0 && (
            <div data-testid="message-web-sources" className="chat-message__web-sources">
              <div className="chat-message__web-sources-header">
                <Globe size={12} className="chat-message__web-sources-icon" />
                <span>Fontes consultadas na web</span>
              </div>
              <div className="chat-message__web-sources-list">
                {task.sources.map((src, sIdx) => (
                  <a
                    key={`${src.url}-${sIdx}`}
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="chat-message__web-source"
                  >
                    <ExternalLink size={11} />
                    <span>{src.title || src.url}</span>
                  </a>
                ))}
              </div>
            </div>
          )}

          {iscalmon && inferenceRecords.length > 0 && (
            <div className="chat-message__feedback">
              <div className="chat-message__feedback-header">
                <Star size={13} className="chat-message__feedback-star" />
                <span className="chat-message__feedback-title">
                  Avalie as inferências que contribuíram para esta resposta
                </span>
              </div>
              <div className="chat-message__feedback-list">
                {inferenceRecords.map((record) => (
                  <div key={record.id} className="chat-message__feedback-row">
                    <div className="chat-message__feedback-record">
                      <span className="chat-message__feedback-agent">
                        {record.agent_role ? getAgentLabel(record.agent_role) : 'Especialista'}
                      </span>
                      <span className="chat-message__feedback-model">
                        {getModelLabel(record.model_name)} · {record.provider}
                      </span>
                    </div>
                    <div className="chat-message__feedback-rating">
                      {record.feedback_rating ? (
                        <span className="chat-message__feedback-rated">
                          <Check size={13} /> Avaliado: {record.feedback_rating}/5
                        </span>
                      ) : (
                        [1, 2, 3, 4, 5].map((rating) => (
                          <Button
                            key={rating}
                            variant="secondary"
                            size="xs"
                            disabled={feedbackLoadingId === record.id}
                            onClick={() => handleInferenceRating(record.id, rating)}
                            title={`Avaliar com ${rating} de 5`}
                            aria-label={`Avaliar ${getModelLabel(record.model_name)} com ${rating} de 5`}
                          >
                            {feedbackLoadingId === record.id ? <Loader2 size={11} className="animate-spin" /> : <Star size={11} />}
                            {rating}
                          </Button>
                        ))
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {feedbackError && (
                <div role="alert" className="chat-message__feedback-error">
                  {feedbackError}
                </div>
              )}
            </div>
          )}

          {/* Mídias Geradas Inline (Imagens, Vídeos e Planilhas) */}
          {iscalmon && Array.isArray(task?.media_assets) && task.media_assets.length > 0 && (
            <div className="chat-message__media">
              {task.media_assets.map((asset) => {
                if (asset.kind === 'image') {
                  return (
                    <div className="chat-message__media-item chat-message__media-item-image">
                      <img
                        src={asset.url}
                        alt={asset.title}
                      />
                      <div className="chat-message__media-item-actions">
                        <a
                          href={asset.url}
                          download={`calmon-studio-${asset.id}.png`}
                          className="ds-btn ds-btn--primary ds-btn--xs"
                        >
                          <Download size={13} />
                          <span>Baixar Imagem</span>
                        </a>
                      </div>
                    </div>
                  );
                }

                if (asset.kind === 'video') {
                  return (
                    <div className="chat-message__media-item chat-message__media-item-video">
                      <div className="chat-media-item-title">
                        <Film size={15} /> {asset.title}
                      </div>
                      {asset.model_used && (
                        <span className="chat-message__media-item-model">
                          {asset.model_used}
                        </span>
                      )}
                      {asset.status === 'completed' ? (
                        <video
                          src={asset.url}
                          controls
                          className="chat-message__media-video-element"
                        >
                          <track kind="captions" />
                        </video>
                      ) : (
                        <div className="chat-message__media-item-video-fallback">
                          Geração de vídeo iniciada em segundo plano. Acompanhe e reproduza no <strong>Estúdio Criativo</strong>.
                        </div>
                      )}
                      <div className="chat-message__media-item-actions">
                        <a
                          href={asset.url}
                          download={`calmon-studio-${asset.id}.mp4`}
                          className="ds-btn ds-btn--primary ds-btn--xs"
                        >
                          <Download size={13} />
                          <span>Baixar Vídeo</span>
                        </a>
                      </div>
                    </div>
                  );
                }

                return (
                  <div className="chat-message__media-item chat-message__media-item-sheet">
                    <div className="chat-message__media-item-info">
                      <div className="chat-message__media-item-sheet-title">{asset.title}</div>
                      <div className="chat-message__media-item-sheet-desc">
                        Planilha pronta para download (.XLSX / .CSV)
                      </div>
                    </div>
                    <div className="chat-message__media-item-actions">
                      <a href={asset.url} download className="ds-btn ds-btn--primary ds-btn--xs">
                        <Download size={13} />
                        <span>.XLSX</span>
                      </a>
                      {asset.secondary_url && (
                        <a href={asset.secondary_url} download className="ds-btn ds-btn--secondary ds-btn--xs">
                          <Download size={13} />
                          <span>.CSV</span>
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Card de Artefato Real Gerado (.PPTX, .PDF, .PNG) */}
          {iscalmon && task?.artifact_payload && (
            <div data-testid="message-deliverable-card" className="chat-message__deliverable-card">
              <div className="chat-message__deliverable-info">
                <div className="calmon-page-header-icon">
                  <Sparkles size={16} />
                </div>
                <div>
                  <div className="chat-message__deliverable-title">
                    {task.artifact_payload.title}
                  </div>
                  <div className="chat-message__deliverable-desc">
                    Entregável pronto em <strong>{task.artifact_payload.kind.toUpperCase()}</strong>
                    {task.artifact_payload.slides ? ` · ${task.artifact_payload.slides.length} slides` : ''}
                    {task.artifact_payload.sections ? ` · ${task.artifact_payload.sections.length} seções` : ''}
                  </div>
                </div>
              </div>
              <Button
                variant="primary"
                size="sm"
                onClick={() =>
                  onOpenArtifact({
                    title: task.artifact_payload!.title,
                    structuredArtifact: task.artifact_payload!,
                    studioMode: true,
                  })
                }
              >
                <Sparkles size={14} />
                <span>Abrir & Baixar .{task.artifact_payload.kind.toUpperCase()}</span>
              </Button>
            </div>
          )}

          {/* Card de Entrega Limpo do Projeto para o Usuário Final */}
          {projectSlug && (
            <div data-testid="message-cards-bar" className="chat-message__project-card">
              <div className="chat-message__project-info">
                <div className="calmon-page-header-icon">
                  <Sparkles size={18} />
                </div>
                <div>
                  <div className="chat-message__project-title">
                    Aplicativo Pronto: {projectSlug}
                  </div>
                  <div className="chat-message__project-desc">
                    Arquivos salvos em <code>workspace/{projectSlug}</code>
                  </div>
                </div>
              </div>

              <div className="chat-message__project-actions">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    onOpenArtifact(
                      artifact || {
                        title: `Projeto: ${projectSlug}`,
                        projectId: projectSlug,
                      }
                    );
                  }}
                >
                  <Globe size={15} />
                  <span>Abrir visualização</span>
                </Button>

                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => handleOpenFolder(projectSlug)}
                  title="Abre o explorador de arquivos na pasta deste projeto"
                >
                  <FolderOpen size={15} color="var(--accent-light)" />
                  <span>Abrir pasta</span>
                </Button>
              </div>
            </div>
          )}

          {/* Anexos multimodais da mensagem do usuário */}
          {!iscalmon && attachments.length > 0 && (
            <div className="chat-message__attachments">
              {attachments.map((att) => {
                const imgSrc =
                  att.kind === 'image'
                    ? att.previewUrl || (att.dataBase64 ? `data:${att.mimeType};base64,${att.dataBase64}` : null)
                    : null;
                return imgSrc ? (
                  <div className="chat-message__attachment-image">
                    <img
                      src={imgSrc}
                      alt={att.name}
                      style={{ display: 'block', width: '100%', maxHeight: '130px', objectFit: 'cover' }}
                    />
                    <div className="chat-message__attachment-image-caption">{att.name}</div>
                  </div>
                ) : (
                  <div className="chat-message__attachment-file">
                    <FileText size={13} /> {att.name}
                  </div>
                );
              })}
            </div>
          )}

          {/* Edição inline da mensagem do usuário */}
          {!iscalmon && isEditing && (
            <div className="chat-message__edit">
              <textarea
                rows={3}
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                aria-label="Editar mensagem enviada"
                className="chat-message__edit-textarea"
              />
              <div className="chat-message__edit-actions">
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => {
                    setEditDraft(message.text);
                    setIsEditing(false);
                  }}
                >
                  Cancelar
                </Button>
                <Button variant="primary" size="xs" onClick={handleSaveEdit}>
                  Salvar e reenviar
                </Button>
              </div>
            </div>
          )}

          {/* Citações clicáveis do Projeto do Estúdio (RAG) */}
          {iscalmon && citations.length > 0 && (
            <div
              data-testid="message-citations-bar"
              style={{
                marginTop: '12px',
                paddingTop: '10px',
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  fontSize: '0.72rem',
                  color: 'var(--text-muted)',
                  fontWeight: 600,
                }}
              >
                <BookOpen size={12} />
                Fontes do projeto:
              </span>
              {citations.map((cit) => (
                <Button
                  key={`${cit.doc_id}-${cit.index}`}
                  variant="secondary"
                  size="xs"
                  onClick={() => onInspectCitation?.(cit)}
                  aria-label={`Inspecionar fonte ${cit.index}: ${cit.title}`}
                  title={cit.excerpt}
                >
                  <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-light)', fontWeight: 700 }}>
                    [{cit.index}]
                  </span>
                  <span style={{ maxWidth: '160px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {cit.title}
                  </span>
                </Button>
              ))}
            </div>
          )}

          {task?.approval_required && (
            <div
              style={{
                backgroundColor: 'var(--warning-soft)',
                border: '1px solid rgba(245, 158, 11, 0.3)',
                padding: '10px 14px',
                borderRadius: 'var(--radius-md)',
                color: '#fbbf24',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                marginTop: '12px',
                fontSize: '0.82rem',
              }}
            >
              <ShieldAlert size={18} />
              <div>
                <strong>Aprovação humana requerida:</strong> A alteração no disco está pendente de autorização na{' '}
                <b>Central de Aprovações</b>.
              </div>
            </div>
          )}
        </div>

        {/* Barra discreta de ações da mensagem + alternador de branches + rodapé de telemetria */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: iscalmon ? 'space-between' : 'flex-end',
            flexWrap: 'wrap',
            gap: '8px',
            width: '100%',
            marginTop: '4px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
            {branchCount > 1 && siblingIds.length > 1 && onSwitchBranch && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '2px',
                  marginRight: '4px',
                  fontSize: '0.72rem',
                  color: 'var(--text-muted)',
                  fontFamily: 'var(--font-mono)',
                }}
              >
                <IconButton
                  variant="ghost"
                  size="xs"
                  disabled={activeSiblingIdx <= 0}
                  onClick={() => onSwitchBranch(siblingIds[activeSiblingIdx - 1])}
                  aria-label="Versão anterior da mensagem"
                  title="Versão anterior"
                  icon={<ChevronLeft size={12} />}
                />
                <span className="tabular-nums">
                  {activeSiblingIdx + 1} / {branchCount}
                </span>
                <IconButton
                  variant="ghost"
                  size="xs"
                  disabled={activeSiblingIdx >= siblingIds.length - 1}
                  onClick={() => onSwitchBranch(siblingIds[activeSiblingIdx + 1])}
                  aria-label="Próxima versão da mensagem"
                  title="Próxima versão"
                  icon={<ChevronRight size={12} />}
                />
              </div>
            )}

            {displayText && displayText.trim().length > 0 && (
              <Button
                variant="ghost"
                size="xs"
                onClick={handleCopyMessage}
                aria-label={iscalmon ? 'Copiar resposta' : 'Copiar mensagem'}
                title="Copiar texto completo"
              >
                {copiedMsg ? <Check size={12} /> : <Copy size={12} />}
                <span>{copiedMsg ? 'Copiado' : 'Copiar'}</span>
              </Button>
            )}

            {!iscalmon && onEditMessage && typeof messageIndex === 'number' && !isEditing && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setEditDraft(message.text);
                  setIsEditing(true);
                }}
                aria-label="Editar mensagem"
                title="Editar e reenviar em nova ramificação"
              >
                <Pencil size={12} />
                <span>Editar</span>
              </Button>
            )}

            {iscalmon && onRegenerate && typeof messageIndex === 'number' && messageIndex > 0 && (
              <>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => onRegenerate(messageIndex)}
                  aria-label="Regenerar resposta"
                  title="Gerar outra resposta para o mesmo prompt"
                >
                  <RotateCw size={12} />
                  <span>Regenerar</span>
                </Button>
                {availableModels && availableModels.length > 0 && (
                  <select
                    aria-label="Regenerar resposta com outro modelo"
                    defaultValue=""
                    onChange={(e) => {
                      const chosen = e.target.value;
                      if (chosen) {
                        onRegenerate(messageIndex, chosen);
                        e.target.value = '';
                      }
                    }}
                  className="chat-message__select"
                  >
                    <option value="">Trocar modelo…</option>
                    {availableModels.slice(0, 12).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}

            {iscalmon && onForkConversation && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => onForkConversation(message.id)}
                aria-label="Ramificar conversa a partir desta mensagem"
                title="Criar nova conversa ramificada até este ponto"
              >
                <GitFork size={12} />
                <span>Ramificar</span>
              </Button>
            )}
          </div>

          {iscalmon && telemetry && (
            <div
              data-testid="message-telemetry-footer"
              className="tabular-nums"
              style={{
                fontSize: '0.7rem',
                color: 'var(--text-muted)',
                fontFamily: 'var(--font-mono)',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                flexWrap: 'wrap',
              }}
            >
              <span>{telemetry.model}</span>
              <span>·</span>
              <span>{telemetry.ttft_ms} ms</span>
              <span>·</span>
              <span>{telemetry.tokens_per_sec} tok/s</span>
              <span>·</span>
              <span>{telemetry.total_tokens} tokens</span>
              {telemetry.estimated_cost_usd > 0 ? (
                <>
                  <span>·</span>
                  <span>~US$ {telemetry.estimated_cost_usd.toFixed(4)}</span>
                </>
              ) : (
                <>
                  <span>·</span>
                  <span>Local / gratuito</span>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {!iscalmon && (
        <div
          style={{
            width: '28px',
            height: '28px',
            borderRadius: '8px',
            backgroundColor: 'var(--bg-surface)',
            border: '1px solid var(--border-color)',
            color: 'var(--text-primary)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            marginTop: '2px',
            fontWeight: 600,
            fontSize: '0.74rem',
          }}
        >
          {userProfile?.displayName ? userProfile.displayName.charAt(0).toUpperCase() : 'V'}
        </div>
      )}
    </div>
  );
});
