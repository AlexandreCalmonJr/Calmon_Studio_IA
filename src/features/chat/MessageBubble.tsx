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
  FileSpreadsheet,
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
    <div
      style={{
        display: 'flex',
        gap: '12px',
        alignSelf: iscalmon ? 'flex-start' : 'flex-end',
        maxWidth: iscalmon ? '94%' : '80%',
        width: iscalmon ? '100%' : 'fit-content',
        marginLeft: iscalmon ? '0' : 'auto',
        animation: 'fadeIn 0.25s ease-out',
      }}
    >
      {iscalmon && (
        <div style={{ flexShrink: 0, marginTop: '2px' }}>
          <MascotAvatar mascot={speakerMascot} size={32} />
        </div>
      )}

      <div
        style={{
          flex: iscalmon ? 1 : 'initial',
          display: 'flex',
          flexDirection: 'column',
          alignItems: iscalmon ? 'flex-start' : 'flex-end',
          width: iscalmon ? '100%' : 'fit-content',
        }}
      >
        {/* Meta Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '6px',
            marginBottom: '6px',
            fontSize: '0.74rem',
            color: 'var(--text-muted)',
            justifyContent: iscalmon ? 'flex-start' : 'flex-end',
            width: '100%',
          }}
        >
          {iscalmon ? (
            <>
              <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{speakerLabel}</span>
              {task?.execution_mode && (
                <>
                  <span>·</span>
                  <span
                    data-testid="message-execution-mode"
                    style={{
                      fontWeight: 700,
                      color: task.execution_mode === 'LOCAL' ? '#4ade80' : '#60a5fa',
                    }}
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
                    style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}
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
                    style={{ color: 'var(--accent-light)', fontWeight: 500 }}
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
                <button
                  type="button"
                  onClick={handleToggleSpeech}
                  className={`btn btn-ghost btn-xs ${isSpeaking ? 'is-active' : ''}`}
                  title={isSpeaking ? 'Parar leitura da resposta' : 'Ouvir resposta em voz alta'}
                >
                  {isSpeaking ? <VolumeX size={12} /> : <Volume2 size={12} />}
                  <span>{isSpeaking ? 'Parar' : 'Ouvir'}</span>
                </button>
              )}

              {displayText && displayText.trim().length > 0 && (
                <button
                  type="button"
                  data-testid="save-to-brain-btn"
                  disabled={savingToBrain || savedToBrain}
                  onClick={handleSaveToBrain}
                  className="btn btn-ghost btn-xs"
                  title="Destilar e salvar esta resposta no Segundo Cérebro"
                  style={{ color: savedToBrain ? '#4ade80' : undefined }}
                >
                  {savingToBrain ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : savedToBrain ? (
                    <Check size={12} />
                  ) : (
                    <Brain size={12} />
                  )}
                  <span>{savedToBrain ? 'Salvo no Cérebro' : 'Salvar no Cérebro'}</span>
                </button>
              )}
            </>
          ) : (
            <>
              <span className="tabular-nums">{message.timestamp}</span>
              <span>·</span>
              <span style={{ fontWeight: 500, color: 'var(--text-secondary)' }}>Você</span>
            </>
          )}
        </div>

        {/* Message Bubble Card */}
        <div
          className={!iscalmon ? 'openbot-coral-bubble' : ''}
          style={{
            backgroundColor: iscalmon ? 'transparent' : 'var(--accent-color)',
            color: iscalmon ? 'var(--text-primary)' : '#ffffff',
            padding: iscalmon ? '2px 0 8px 0' : '11px 16px',
            borderRadius: iscalmon ? '0' : '14px 14px 4px 14px',
            width: iscalmon ? '100%' : 'fit-content',
            maxWidth: '100%',
          }}
        >
          {/* Aviso explícito de fallback ou remapeamento de modelo (sempre visível fora da gaveta) */}
          {iscalmon && task && (task.fallback_occurred || task.routing_note) && (
            <div
              data-testid="message-fallback-notice"
              role="status"
              style={{
                marginBottom: '10px',
                padding: '9px 13px',
                borderRadius: '8px',
                backgroundColor: task.fallback_occurred
                  ? 'var(--warning-soft, rgba(245, 158, 11, 0.14))'
                  : 'var(--accent-soft, rgba(59, 130, 246, 0.10))',
                border: task.fallback_occurred
                  ? '1px solid rgba(217, 119, 6, 0.45)'
                  : '1px solid rgba(37, 99, 235, 0.30)',
                borderLeft: task.fallback_occurred
                  ? '3px solid #d97706'
                  : '3px solid #2563eb',
                color: 'var(--text-primary)',
                fontSize: '0.79rem',
                lineHeight: 1.5,
                display: 'flex',
                alignItems: 'flex-start',
                gap: '9px',
              }}
            >
              <AlertTriangle
                size={15}
                color={task.fallback_occurred ? '#d97706' : '#2563eb'}
                style={{ flexShrink: 0, marginTop: '2px' }}
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                <strong style={{ fontSize: '0.78rem', color: 'var(--text-primary)' }}>
                  {task.fallback_occurred ? 'Fallback de modelo aplicado' : 'Nota de roteamento'}
                </strong>
                {task.requested_model &&
                  task.model_used &&
                  task.requested_model !== task.model_used &&
                  (!task.routing_note || !task.routing_note.includes('Solicitado:')) && (
                    <span style={{ fontSize: '0.77rem', color: 'var(--text-primary)' }}>
                      Solicitado: <code>{task.requested_model}</code> → Respondido por: <code>{task.model_used}</code>
                    </span>
                  )}
                <span style={{ color: 'var(--text-secondary)' }}>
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
              <div
                style={{
                  marginBottom: '12px',
                  paddingBottom: '4px',
                }}
              >
                <button
                  type="button"
                  data-testid="toggle-reasoning-btn"
                  onClick={() => setShowReasoning(!showReasoning)}
                  className="btn btn-ghost btn-xs"
                  style={{
                    color: 'var(--text-secondary)',
                    padding: '4px 8px',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <Brain size={12} color="var(--accent-light)" />
                  <span>{showReasoning ? 'Ocultar raciocínio' : 'Ver raciocínio'}</span>
                  {typeof task.latency_ms === 'number' && task.latency_ms > 0 && (
                    <span className="calmon-tabular tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      · {(task.latency_ms / 1000).toFixed(1)}s
                    </span>
                  )}
                  {task.plan_steps && task.plan_steps.length > 0 && (
                    <span className="calmon-tabular tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      · {task.plan_steps.length} etapas
                    </span>
                  )}
                  {showReasoning ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </button>

                {showReasoning && (
                  <div
                    data-testid="reasoning-drawer"
                    style={{
                      marginTop: '8px',
                      padding: '12px 14px',
                      borderRadius: 'var(--radius-md)',
                      backgroundColor: 'var(--bg-secondary)',
                      border: '1px solid var(--border-color)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                      fontSize: '0.77rem',
                    }}
                  >
                    {(task.model_used || task.requested_model) && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', color: 'var(--text-secondary)' }}>
                        <strong style={{ color: 'var(--text-primary)' }}>Modelo:</strong>
                        <span style={{ fontFamily: 'var(--font-mono)' }}>{task.model_used || task.requested_model}</span>
                        {task.requested_model && task.model_used && task.requested_model !== task.model_used && (
                          <span style={{ color: '#fcd34d' }}>(solicitado: {task.requested_model})</span>
                        )}
                        {task.model_source && (
                          <span style={{ color: 'var(--text-muted)' }}>· origem: {task.model_source}</span>
                        )}
                      </div>
                    )}

                    {task.skills_used && task.skills_used.length > 0 && (
                      <div
                        data-testid="reasoning-skills-list"
                        style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}
                      >
                        <Wrench size={12} color="var(--accent-light)" />
                        <span style={{ color: 'var(--text-muted)' }}>Habilidades aplicadas:</span>
                        <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                          {task.skills_used.map((sk) => sk.name).join(' · ')}
                        </span>
                      </div>
                    )}

                    {task.routing_note && (
                      <div style={{ color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                        <strong style={{ color: 'var(--text-primary)' }}>Roteamento:</strong> {task.routing_note}
                      </div>
                    )}

                    {task.reasoning && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <strong style={{ color: 'var(--text-primary)' }}>Cadeia de raciocínio:</strong>
                        <div
                          style={{
                            color: 'var(--text-secondary)',
                            lineHeight: 1.55,
                          }}
                        >
                          <MarkdownMessage content={task.reasoning} />
                        </div>
                      </div>
                    )}

                    {task.classified_intent && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <span style={{ color: 'var(--text-muted)' }}>Intenção:</span>
                        <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                          {INTENT_LABELS[task.classified_intent] || humanizeLabel(task.classified_intent)}
                        </span>
                      </div>
                    )}

                    {task.selected_agents && task.selected_agents.length > 0 && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <Users size={12} color="var(--text-muted)" />
                        <span style={{ color: 'var(--text-muted)' }}>Especialistas:</span>
                        <span style={{ color: 'var(--text-secondary)' }}>
                          {task.selected_agents.map((ag: string) => getAgentLabel(ag)).join(' · ')}
                        </span>
                      </div>
                    )}

                    {task.plan_steps && task.plan_steps.length > 0 && (
                      <div>
                        <span style={{ color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
                          Etapas planejadas:
                        </span>
                        {task.plan_steps.map((st: string, idx: number) => (
                          <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-secondary)' }}>
                            <ChevronRight size={12} color="var(--text-muted)" />
                            <span>{st}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {task.agent_outputs && task.agent_outputs.length > 0 && (
                      <div style={{ marginTop: '4px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                        <span style={{ color: 'var(--text-muted)', display: 'block', fontWeight: 600 }}>
                          Deliberações dos Especialistas:
                        </span>
                        {task.agent_outputs.map((out: any, idx: number) => (
                          <div
                            key={idx}
                            style={{
                              padding: '8px 10px',
                              borderRadius: '6px',
                              backgroundColor: 'var(--bg-primary)',
                              border: '1px solid var(--border-subtle)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '4px',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '4px' }}>
                              <span style={{ fontWeight: 600, color: 'var(--accent-light)' }}>
                                {getAgentLabel(out.agent_role || out.role)}
                              </span>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                {out.model_used && (
                                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.68rem', color: 'var(--text-secondary)' }}>
                                    {out.model_used}
                                  </span>
                                )}
                                {out.objective && (
                                  <span style={{ color: 'var(--text-muted)', fontSize: '0.70rem' }}>
                                    {out.objective}
                                  </span>
                                )}
                              </div>
                            </div>
                            {out.summary && (
                              <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.74rem', whiteSpace: 'pre-wrap' }}>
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
          <div
            style={{
              fontSize: iscalmon ? '0.90rem' : '0.92rem',
              lineHeight: iscalmon ? '1.65' : '1.55',
              wordBreak: 'break-word',
            }}
          >
            {iscalmon ? (
              (!displayText || displayText.trim() === '') ? (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '12px',
                    padding: '10px 14px',
                    borderRadius: '10px',
                    backgroundColor: 'var(--accent-soft)',
                    border: '1px solid var(--border-accent)',
                  }}
                >
                  <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                    <div
                      style={{
                        width: '7px',
                        height: '7px',
                        borderRadius: '50%',
                        backgroundColor: 'var(--accent-color)',
                        animation: 'pulse 1.2s infinite ease-in-out',
                      }}
                    />
                    <div
                      style={{
                        width: '7px',
                        height: '7px',
                        borderRadius: '50%',
                        backgroundColor: 'var(--accent-light)',
                        animation: 'pulse 1.2s infinite ease-in-out 0.2s',
                      }}
                    />
                    <div
                      style={{
                        width: '7px',
                        height: '7px',
                        borderRadius: '50%',
                        backgroundColor: '#93c5fd',
                        animation: 'pulse 1.2s infinite ease-in-out 0.4s',
                      }}
                    />
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <span style={{ fontSize: '0.84rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                      {message.statusMessage || 'Calmon IA · Maestro processando a solicitação...'}
                    </span>
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                      Aguardando o resultado real do processamento.
                    </span>
                  </div>
                </div>
              ) : (
                <MarkdownMessage content={displayText} />
              )
            ) : (
              <div style={{ whiteSpace: 'pre-wrap' }}>{displayText}</div>
            )}
          </div>

          {/* Fontes consultadas na Web (Google Search Grounding) */}
          {iscalmon && Array.isArray(task?.sources) && task.sources.length > 0 && (
            <div
              data-testid="message-web-sources"
              style={{
                marginTop: '12px',
                paddingTop: '10px',
                borderTop: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: '5px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.73rem', fontWeight: 600, color: 'var(--text-muted)' }}>
                <Globe size={12} color="#60a5fa" />
                <span>Fontes consultadas na web</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {task.sources.map((src, sIdx) => (
                  <a
                    key={`${src.url}-${sIdx}`}
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: '0.76rem',
                      color: 'var(--accent-light)',
                      textDecoration: 'none',
                    }}
                  >
                    <ExternalLink size={11} />
                    <span>{src.title || src.url}</span>
                  </a>
                ))}
              </div>
            </div>
          )}

          {iscalmon && inferenceRecords.length > 0 && (
            <div
              style={{
                width: '100%',
                marginTop: '12px',
                padding: '10px 12px',
                borderRadius: '10px',
                border: '1px solid var(--border-color)',
                backgroundColor: 'var(--bg-secondary, var(--bg-tertiary))',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '7px', marginBottom: '8px' }}>
                <Star size={13} color="var(--accent-color)" />
                <span style={{ fontSize: '0.76rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                  Avalie as inferências que contribuíram para esta resposta
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '9px' }}>
                {inferenceRecords.map((record) => (
                  <div key={record.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' }}>
                      <span style={{ fontSize: '0.73rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                        {record.agent_role ? getAgentLabel(record.agent_role) : 'Especialista'}
                      </span>
                      <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                        {getModelLabel(record.model_name)} · {record.provider}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                      {record.feedback_rating ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', color: 'var(--success-color, #22c55e)', fontSize: '0.70rem' }}>
                          <Check size={13} /> Avaliado: {record.feedback_rating}/5
                        </span>
                      ) : (
                        [1, 2, 3, 4, 5].map((rating) => (
                          <button
                            key={rating}
                            type="button"
                            disabled={feedbackLoadingId === record.id}
                            onClick={() => handleInferenceRating(record.id, rating)}
                            className="btn btn-secondary btn-xs"
                            title={`Avaliar com ${rating} de 5`}
                            aria-label={`Avaliar ${getModelLabel(record.model_name)} com ${rating} de 5`}
                          >
                            {feedbackLoadingId === record.id ? <Loader2 size={11} className="animate-spin" /> : <Star size={11} />}
                            {rating}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {feedbackError && (
                <div role="alert" style={{ marginTop: '8px', fontSize: '0.70rem', color: 'var(--danger-color, #ef4444)' }}>
                  {feedbackError}
                </div>
              )}
            </div>
          )}

          {/* Mídias Geradas Inline (Imagens, Vídeos e Planilhas) */}
          {iscalmon && Array.isArray(task?.media_assets) && task.media_assets.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '14px' }}>
              {task.media_assets.map((asset) => {
                if (asset.kind === 'image') {
                  return (
                    <div
                      key={asset.id}
                      style={{
                        borderRadius: 'var(--radius-lg)',
                        border: '1px solid var(--border-accent)',
                        backgroundColor: 'var(--bg-secondary)',
                        overflow: 'hidden',
                      }}
                    >
                      <img
                        src={asset.url}
                        alt={asset.title}
                        style={{
                          width: '100%',
                          maxHeight: '420px',
                          objectFit: 'contain',
                          display: 'block',
                          backgroundColor: '#07090d',
                        }}
                      />
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '10px',
                          padding: '10px 14px',
                          fontSize: '0.78rem',
                        }}
                      >
                        <span style={{ color: 'var(--text-secondary)' }}>
                          {asset.title}
                          {asset.model_used ? ` · ${asset.model_used}` : ''}
                        </span>
                        <a
                          href={asset.url}
                          download={`calmon-studio-${asset.id}.png`}
                          className="btn btn-primary btn-xs"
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
                    <div
                      key={asset.id}
                      style={{
                        borderRadius: 'var(--radius-lg)',
                        border: '1px solid var(--border-accent)',
                        backgroundColor: 'var(--bg-secondary)',
                        padding: '12px 14px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', fontWeight: 600 }}>
                          <Film size={15} />
                          <span>{asset.title}</span>
                        </div>
                        {asset.model_used && (
                          <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                            {asset.model_used}
                          </span>
                        )}
                      </div>
                      {asset.status === 'completed' ? (
                        <video
                          src={asset.url}
                          controls
                          style={{ width: '100%', maxHeight: '360px', borderRadius: '8px', backgroundColor: '#000' }}
                        >
                          <track kind="captions" />
                        </video>
                      ) : (
                        <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                          Geração de vídeo iniciada em segundo plano. Acompanhe e reproduza no <strong>Estúdio Criativo</strong>.
                        </div>
                      )}
                    </div>
                  );
                }

                return (
                  <div
                    key={asset.id}
                    style={{
                      padding: '12px 16px',
                      borderRadius: 'var(--radius-lg)',
                      backgroundColor: 'var(--bg-secondary)',
                      border: '1px solid var(--border-accent)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '10px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <FileSpreadsheet size={18} />
                      <div>
                        <div style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                          {asset.title}
                        </div>
                        <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                          Planilha pronta para download (.XLSX / .CSV)
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <a href={asset.url} download className="btn btn-primary btn-xs">
                        <Download size={13} />
                        <span>.XLSX</span>
                      </a>
                      {asset.secondary_url && (
                        <a href={asset.secondary_url} download className="btn btn-secondary btn-xs">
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
            <div
              data-testid="message-deliverable-card"
              style={{
                marginTop: '14px',
                padding: '12px 16px',
                borderRadius: 'var(--radius-lg)',
                backgroundColor: 'var(--bg-secondary)',
                border: '1px solid var(--border-accent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                <div className="calmon-page-header-icon">
                  <Sparkles size={16} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                    {task.artifact_payload.title}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    Entregável pronto em <strong style={{ color: 'var(--accent-light)', fontFamily: 'var(--font-mono)' }}>.{task.artifact_payload.kind.toUpperCase()}</strong>
                    {task.artifact_payload.slides ? ` · ${task.artifact_payload.slides.length} slides` : ''}
                    {task.artifact_payload.sections ? ` · ${task.artifact_payload.sections.length} seções` : ''}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  onOpenArtifact({
                    title: task.artifact_payload!.title,
                    structuredArtifact: task.artifact_payload!,
                    studioMode: true,
                  })
                }
                className="btn btn-primary btn-sm"
              >
                <Sparkles size={14} />
                <span>Abrir & Baixar .{task.artifact_payload.kind.toUpperCase()}</span>
              </button>
            </div>
          )}

          {/* Card de Entrega Limpo do Projeto para o Usuário Final */}
          {projectSlug && (
            <div
              style={{
                marginTop: '16px',
                padding: '14px 18px',
                borderRadius: 'var(--radius-lg)',
                backgroundColor: 'var(--bg-secondary)',
                border: '1px solid var(--border-accent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div className="calmon-page-header-icon">
                  <Sparkles size={18} />
                </div>
                <div>
                  <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                    Aplicativo Pronto: {projectSlug}
                  </div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    Arquivos salvos em <code>workspace/{projectSlug}</code>
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => {
                    onOpenArtifact(
                      artifact || {
                        title: `Projeto: ${projectSlug}`,
                        projectId: projectSlug,
                      }
                    );
                  }}
                  className="btn btn-primary btn-sm"
                >
                  <Globe size={15} />
                  <span>Abrir visualização</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleOpenFolder(projectSlug)}
                  className="btn btn-secondary btn-sm"
                  title="Abre o explorador de arquivos na pasta deste projeto"
                >
                  <FolderOpen size={15} color="var(--accent-light)" />
                  <span>Abrir pasta</span>
                </button>
              </div>
            </div>
          )}

          {/* Anexos multimodais da mensagem do usuário */}
          {!iscalmon && attachments.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
              {attachments.map((att, attIdx) => {
                const imgSrc =
                  att.kind === 'image'
                    ? att.previewUrl || (att.dataBase64 ? `data:${att.mimeType};base64,${att.dataBase64}` : null)
                    : null;
                return imgSrc ? (
                  <div
                    key={`${att.name}-${attIdx}`}
                    style={{
                      borderRadius: '8px',
                      overflow: 'hidden',
                      border: '1px solid rgba(255,255,255,0.22)',
                      maxWidth: '180px',
                      backgroundColor: 'rgba(0,0,0,0.2)',
                    }}
                  >
                    <img
                      src={imgSrc}
                      alt={att.name}
                      style={{ display: 'block', width: '100%', maxHeight: '130px', objectFit: 'cover' }}
                    />
                    <div
                      style={{
                        padding: '3px 7px',
                        fontSize: '0.68rem',
                        color: 'rgba(255,255,255,0.9)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {att.name}
                    </div>
                  </div>
                ) : (
                  <div
                    key={`${att.name}-${attIdx}`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '4px 9px',
                      borderRadius: '6px',
                      backgroundColor: 'rgba(255,255,255,0.14)',
                      fontSize: '0.72rem',
                      color: '#ffffff',
                    }}
                  >
                    <FileText size={13} />
                    <span>{att.name}</span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Edição inline da mensagem do usuário */}
          {!iscalmon && isEditing && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', minWidth: '280px', marginTop: '6px' }}>
              <textarea
                rows={3}
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                aria-label="Editar mensagem enviada"
                style={{
                  width: '100%',
                  borderRadius: '8px',
                  border: '1px solid rgba(255,255,255,0.28)',
                  backgroundColor: 'rgba(0,0,0,0.24)',
                  color: '#ffffff',
                  padding: '8px 10px',
                  fontSize: '0.86rem',
                  fontFamily: 'inherit',
                  resize: 'vertical',
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px' }}>
                <button
                  type="button"
                  onClick={() => {
                    setEditDraft(message.text);
                    setIsEditing(false);
                  }}
                  className="btn btn-secondary btn-xs"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleSaveEdit}
                  className="btn btn-primary btn-xs"
                >
                  Salvar e reenviar
                </button>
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
                <button
                  key={`${cit.doc_id}-${cit.index}`}
                  type="button"
                  onClick={() => onInspectCitation?.(cit)}
                  className="btn btn-secondary btn-xs"
                  aria-label={`Inspecionar fonte ${cit.index}: ${cit.title}`}
                  title={cit.excerpt}
                >
                  <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-light)', fontWeight: 700 }}>
                    [{cit.index}]
                  </span>
                  <span style={{ maxWidth: '160px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {cit.title}
                  </span>
                </button>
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
                <button
                  type="button"
                  disabled={activeSiblingIdx <= 0}
                  onClick={() => onSwitchBranch(siblingIds[activeSiblingIdx - 1])}
                  className="btn btn-ghost btn-icon-sm"
                  aria-label="Versão anterior da mensagem"
                  title="Versão anterior"
                >
                  <ChevronLeft size={12} />
                </button>
                <span className="tabular-nums">
                  {activeSiblingIdx + 1} / {branchCount}
                </span>
                <button
                  type="button"
                  disabled={activeSiblingIdx >= siblingIds.length - 1}
                  onClick={() => onSwitchBranch(siblingIds[activeSiblingIdx + 1])}
                  className="btn btn-ghost btn-icon-sm"
                  aria-label="Próxima versão da mensagem"
                  title="Próxima versão"
                >
                  <ChevronRight size={12} />
                </button>
              </div>
            )}

            {displayText && displayText.trim().length > 0 && (
              <button
                type="button"
                onClick={handleCopyMessage}
                className="btn btn-ghost btn-xs"
                aria-label={iscalmon ? 'Copiar resposta' : 'Copiar mensagem'}
                title="Copiar texto completo"
              >
                {copiedMsg ? <Check size={12} color="#4ade80" /> : <Copy size={12} />}
                <span>{copiedMsg ? 'Copiado' : 'Copiar'}</span>
              </button>
            )}

            {!iscalmon && onEditMessage && typeof messageIndex === 'number' && !isEditing && (
              <button
                type="button"
                onClick={() => {
                  setEditDraft(message.text);
                  setIsEditing(true);
                }}
                className="btn btn-ghost btn-xs"
                aria-label="Editar mensagem"
                title="Editar e reenviar em nova ramificação"
              >
                <Pencil size={12} />
                <span>Editar</span>
              </button>
            )}

            {iscalmon && onRegenerate && typeof messageIndex === 'number' && messageIndex > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => onRegenerate(messageIndex)}
                  className="btn btn-ghost btn-xs"
                  aria-label="Regenerar resposta"
                  title="Gerar outra resposta para o mesmo prompt"
                >
                  <RotateCw size={12} />
                  <span>Regenerar</span>
                </button>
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
                    style={{
                      backgroundColor: 'transparent',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: '6px',
                      color: 'var(--text-muted)',
                      fontSize: '0.7rem',
                      padding: '2px 6px',
                      cursor: 'pointer',
                    }}
                  >
                    <option value="">Trocar modelo…</option>
                    {availableModels.slice(0, 12).map((m) => (
                      <option key={m.id} value={m.id} style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                )}
              </>
            )}

            {iscalmon && onForkConversation && (
              <button
                type="button"
                onClick={() => onForkConversation(message.id)}
                className="btn btn-ghost btn-xs"
                aria-label="Ramificar conversa a partir desta mensagem"
                title="Criar nova conversa ramificada até este ponto"
              >
                <GitFork size={12} />
                <span>Ramificar</span>
              </button>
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
