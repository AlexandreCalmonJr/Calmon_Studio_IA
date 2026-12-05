import React, { useRef, useEffect, useState, useMemo } from 'react';
import {
  Square,
  Mic,
  MicOff,
  FolderGit2,
  Plus,
  ChevronDown,
  ArrowUp,
  Paperclip,
  FileText,
  X,
  Upload,
  Sparkles,
  Users,
  ShieldCheck,
  RotateCcw,
  CheckCircle2,
  Cpu,
  Cloud,
  Check,
  AtSign,
  Slash,
  Globe,
  PanelRight,
  Download,
  Eraser,
  HelpCircle,
  SlidersHorizontal,
  BookMarked,
} from 'lucide-react';
import { fetchAgents, fetchModels } from '../../api';
import { FormattedChatModel, parseChatModelOptions } from '../../services/chat/chatModels';
import { notify } from '../../shared/common/Toast';
import { getAccountStorageKey } from '../../services/security/accountScope';
import { ALL_26_AGENTS } from '../../data/agentsCatalog';
import { AgentInfo, ChatAttachmentItem, humanizeLabel } from '../../types';
import { getAgentDisplayColor, getAgentProperName } from '../../services/agents/agentSync';
import { subscribeAppEvent } from '../../shared/state/appBus';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { formatAssistantPlaceholder } from '../../services/assistant/core/assistantIdentity';

export type RealChatModel = FormattedChatModel;

interface ChatInputProps {
  input: string;
  onInputChange: (value: string) => void;
  onSubmit: (overrideText?: string, modelOverride?: string, attachments?: ChatAttachmentItem[]) => void;
  loading: boolean;
  onStopGeneration: () => void;
  isListening: boolean;
  onToggleVoiceInput: () => void;
  activeProjectId: string | null;
  activeProjectName?: string | null;
  onDetachProject: () => void;
  onOpenProjectModal?: () => void;
  onOpenPromptLibrary?: () => void;
  isFloatingCenter?: boolean;
  selectedModelId?: string | null;
  onSelectModelId?: (modelId: string) => void;
  availableModels?: FormattedChatModel[];
  agents?: AgentInfo[];
  webSearchEnabled?: boolean;
  onToggleWebSearch?: () => void;
  workspaceOpen?: boolean;
  onToggleWorkspace?: () => void;
  onExportChat?: () => void;
}

interface SlashCommandItem {
  slug: string;
  insertText: string;
  title: string;
  desc: string;
  icon: React.ComponentType<{ size?: number; color?: string }>;
}

const SLASH_COMMANDS: SlashCommandItem[] = [
  { slug: '/prompt', insertText: '/prompt', title: 'Biblioteca de Prompts', desc: 'Inserir template versionado com variáveis {{...}}', icon: BookMarked },
  { slug: '/debate', insertText: '/debate', title: 'Mesa Redonda Técnica', desc: 'Debate entre Arquiteto, Segurança e Revisor', icon: Users },
  { slug: '/audit', insertText: '/audit', title: 'Auditoria de Segurança', desc: 'Análise OWASP Top 10, inputs e segredos', icon: ShieldCheck },
  { slug: '/test', insertText: '/test', title: 'Gerar Testes QA', desc: 'Suíte unitária, integração e casos de borda', icon: CheckCircle2 },
  { slug: '/doc', insertText: '/doc', title: 'Documentar Arquitetura', desc: 'Especificação técnica e contratos de API', icon: FileText },
  { slug: '/rollback', insertText: '/rollback', title: 'Reverter Alterações Git', desc: 'Desfaz último commit no projeto anexado', icon: RotateCcw },
  { slug: '/ponytail', insertText: '/ponytail senior', title: 'Modo Ponytail (YAGNI)', desc: 'Código enxuto (senior, lite, ultra ou off)', icon: Sparkles },
  { slug: '/model', insertText: '/model', title: 'Trocar Modelo Ativo', desc: 'Define modelo local, nuvem ou auto', icon: SlidersHorizontal },
  { slug: '/export', insertText: '/export', title: 'Exportar Conversa (.md)', desc: 'Baixa o histórico atual em Markdown', icon: Download },
  { slug: '/clear', insertText: '/clear', title: 'Limpar Conversa', desc: 'Reinicia as mensagens desta aba', icon: Eraser },
  { slug: '/help', insertText: '/help', title: 'Listar Comandos', desc: 'Exibe resumo completo de atalhos no chat', icon: HelpCircle },
];

interface MentionAgentOption {
  id: string;
  properName: string;
  roleTitle: string;
  handle: string;
  mentionToken: string;
  categoryLabel: string;
  mission: string;
  color: string;
}

type TriggerMatch =
  | { type: 'mention'; query: string; startIndex: number; endIndex: number }
  | { type: 'slash'; query: string; startIndex: number; endIndex: number }
  | null;

const detectTrigger = (value: string, cursorPos: number): TriggerMatch => {
  const beforeCursor = value.slice(0, cursorPos);
  const mentionMatch = beforeCursor.match(/(?:^|\s)@([^\s@]*)$/);
  if (mentionMatch) {
    const query = mentionMatch[1];
    const startIndex = beforeCursor.length - query.length - 1;
    return { type: 'mention', query, startIndex, endIndex: cursorPos };
  }
  const slashMatch = beforeCursor.match(/(?:^|\s)\/([^\s/]*)$/);
  if (slashMatch) {
    const query = slashMatch[1];
    const startIndex = beforeCursor.length - query.length - 1;
    return { type: 'slash', query, startIndex, endIndex: cursorPos };
  }
  return null;
};

const getInitials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return name.slice(0, 2).toUpperCase();
};

export const ChatInput: React.FC<ChatInputProps> = ({
  input,
  onInputChange,
  onSubmit,
  loading,
  onStopGeneration,
  isListening,
  onToggleVoiceInput,
  activeProjectId,
  activeProjectName,
  onDetachProject,
  onOpenProjectModal,
  onOpenPromptLibrary,
  isFloatingCenter = false,
  selectedModelId,
  onSelectModelId,
  availableModels,
  agents,
  webSearchEnabled = false,
  onToggleWebSearch,
  workspaceOpen = false,
  onToggleWorkspace,
  onExportChat,
}) => {
  const { assistantName, experienceMode } = useAssistantIdentity();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const plusMenuRef = useRef<HTMLDivElement>(null);
  const plusButtonRef = useRef<HTMLButtonElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const inlinePopoverRef = useRef<HTMLDivElement>(null);
  const inlineListRef = useRef<HTMLDivElement>(null);
  const [showPlusMenu, setShowPlusMenu] = useState(false);
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [modelOptions, setModelOptions] = useState<RealChatModel[]>([]);
  const [liveAgents, setLiveAgents] = useState<AgentInfo[]>(() => agents || []);
  const [selectedModel, setSelectedModel] = useState<RealChatModel | null>(null);
  const [attachedFiles, setAttachedFiles] = useState<ChatAttachmentItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [trigger, setTrigger] = useState<TriggerMatch>(null);
  const [highlightIndex, setHighlightIndex] = useState(0);

  // Fecha menus ao clicar fora
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        plusMenuRef.current &&
        !plusMenuRef.current.contains(target) &&
        (!plusButtonRef.current || !plusButtonRef.current.contains(target))
      ) {
        setShowPlusMenu(false);
      }
      if (
        modelMenuRef.current &&
        !modelMenuRef.current.contains(target) &&
        (!modelButtonRef.current || !modelButtonRef.current.contains(target))
      ) {
        setShowModelMenu(false);
      }
      if (
        inlinePopoverRef.current &&
        !inlinePopoverRef.current.contains(target) &&
        textareaRef.current &&
        !textareaRef.current.contains(target)
      ) {
        setTrigger(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Fecha menus com Escape restaurando o foco ao botão disparador (a11y)
  useEffect(() => {
    if (!showPlusMenu && !showModelMenu) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showPlusMenu) {
        e.preventDefault();
        setShowPlusMenu(false);
        plusButtonRef.current?.focus();
      } else if (showModelMenu) {
        e.preventDefault();
        setShowModelMenu(false);
        modelButtonRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [showPlusMenu, showModelMenu]);

  useEffect(() => {
    if (availableModels && availableModels.length > 0) {
      setModelOptions(availableModels);
      return;
    }
    let isMounted = true;
    fetchModels()
      .then((data: any) => {
        if (!isMounted || !data) return;
        const list = parseChatModelOptions(data);
        setModelOptions(list);
      })
      .catch((err) => {
        console.warn('Falha ao carregar modelos reais no ChatInput:', err);
      });

    return () => {
      isMounted = false;
    };
  }, [availableModels]);

  useEffect(() => {
    const targetId =
      selectedModelId !== undefined
        ? selectedModelId
        : localStorage.getItem(getAccountStorageKey('calmon_selected_model'));

    if (!targetId || targetId === 'auto') {
      setSelectedModel(null);
      return;
    }

    const found = modelOptions.find((item) => item.id === targetId);
    if (found) {
      setSelectedModel(found);
    } else {
      setSelectedModel({
        id: targetId,
        name: targetId,
        label: targetId,
        provider: targetId.toLowerCase().includes('gemini') ? 'Gemini' : 'Modelo personalizado',
        effort: 'Selecionado',
        isCloud: targetId.toLowerCase().includes('gemini') || targetId.toLowerCase().includes('gpt') || targetId.toLowerCase().includes('claude'),
      });
    }
  }, [selectedModelId, modelOptions]);

  useEffect(() => {
    if (!input) {
      setTrigger(null);
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
    }
  }, [input]);

  useEffect(() => {
    if (agents && agents.length > 0) {
      setLiveAgents(agents);
      return;
    }
    let mounted = true;
    const syncAgents = () => {
      fetchAgents()
        .then((list) => {
          if (mounted && Array.isArray(list)) setLiveAgents(list);
        })
        .catch(() => {});
    };
    syncAgents();
    const unsub = subscribeAppEvent('calmon:agents-updated', syncAgents);
    return () => {
      mounted = false;
      unsub();
    };
  }, [agents]);

  const mentionCatalog = useMemo<MentionAgentOption[]>(() => {
    if (liveAgents.length > 0) {
      return liveAgents.map((ag) => {
        const properName = getAgentProperName(ag);
        const rawHandle = (ag.handle || '').trim();
        const normalizedHandle = rawHandle
          ? rawHandle.startsWith('@')
            ? rawHandle
            : `@${rawHandle}`
          : `@${properName.toLowerCase().replace(/\s+/g, '')}`;
        return {
          id: ag.role,
          properName,
          roleTitle: ag.name || humanizeLabel(ag.role),
          handle: normalizedHandle,
          mentionToken: normalizedHandle,
          categoryLabel: ag.category ? humanizeLabel(ag.category) : 'Especialista',
          mission: ag.mission || '',
          color: getAgentDisplayColor(ag),
        };
      });
    }
    return ALL_26_AGENTS.map((a) => ({
      id: a.id,
      properName: a.name,
      roleTitle: a.categoryLabel,
      handle: `@${a.id}`,
      mentionToken: `@${a.name}`,
      categoryLabel: a.categoryLabel,
      mission: a.mission,
      color: a.color,
    }));
  }, [liveAgents]);

  const filteredMentions = useMemo(() => {
    if (trigger?.type !== 'mention') return [];
    const q = trigger.query.trim().toLowerCase();
    return mentionCatalog
      .filter(
        (a) =>
          !q ||
          a.properName.toLowerCase().includes(q) ||
          a.roleTitle.toLowerCase().includes(q) ||
          a.handle.toLowerCase().includes(q) ||
          a.id.toLowerCase().includes(q) ||
          a.categoryLabel.toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [trigger, mentionCatalog]);

  const filteredCommands = useMemo(() => {
    if (trigger?.type !== 'slash') return [];
    const q = trigger.query.trim().toLowerCase();
    return SLASH_COMMANDS.filter(
      (c) =>
        !q ||
        c.slug.toLowerCase().includes(q) ||
        c.title.toLowerCase().includes(q) ||
        c.desc.toLowerCase().includes(q)
    );
  }, [trigger]);

  const activeSuggestionsCount =
    trigger?.type === 'mention'
      ? filteredMentions.length
      : trigger?.type === 'slash'
        ? filteredCommands.length
        : 0;

  useEffect(() => {
    setHighlightIndex(0);
  }, [trigger?.type, trigger?.query]);

  useEffect(() => {
    if (!inlineListRef.current || activeSuggestionsCount === 0) return;
    const activeEl = inlineListRef.current.querySelector<HTMLElement>('[aria-selected="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [highlightIndex, activeSuggestionsCount]);

  const applyInlineSelection = (insertedToken: string) => {
    if (!trigger) return;
    if (insertedToken === '/prompt' && onOpenPromptLibrary) {
      const cleaned = `${input.slice(0, trigger.startIndex)}${input.slice(trigger.endIndex)}`.trim();
      onInputChange(cleaned);
      setTrigger(null);
      onOpenPromptLibrary();
      return;
    }
    const nextValue = `${input.slice(0, trigger.startIndex)}${insertedToken} ${input.slice(trigger.endIndex)}`;
    onInputChange(nextValue);
    setTrigger(null);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        const nextCursor = trigger.startIndex + insertedToken.length + 1;
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    const cursor = e.target.selectionStart ?? val.length;
    onInputChange(val);
    setTrigger(detectTrigger(val, cursor));
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 220)}px`;
    }
  };

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const incoming = Array.from(files);
    if (attachedFiles.length + incoming.length > 6) {
      notify('Máximo de 6 anexos por mensagem.', 'warning');
      return;
    }
    incoming.forEach((file) => {
      if (file.size > 10 * 1024 * 1024) {
        notify(`'${file.name}' excede o limite de 10 MB por arquivo.`, 'error');
        return;
      }
      const lowerName = file.name.toLowerCase();
      const mime = (file.type || '').toLowerCase();
      const isImage = ['image/png', 'image/jpeg', 'image/webp'].includes(mime) || /\.(png|jpe?g|webp)$/.test(lowerName);
      const isPdf = mime === 'application/pdf' || lowerName.endsWith('.pdf');

      const reader = new FileReader();
      if (isImage || isPdf) {
        reader.onload = (e) => {
          const dataUrl = String(e.target?.result || '');
          const commaIdx = dataUrl.indexOf(',');
          const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
          const resolvedMime =
            mime ||
            (isPdf
              ? 'application/pdf'
              : lowerName.endsWith('.png')
                ? 'image/png'
                : lowerName.endsWith('.webp')
                  ? 'image/webp'
                  : 'image/jpeg');
          setAttachedFiles((prev) => [
            ...prev,
            {
              name: file.name,
              mimeType: resolvedMime,
              kind: isImage ? 'image' : 'pdf',
              sizeBytes: file.size,
              dataBase64: base64,
              previewUrl: isImage ? dataUrl : undefined,
            },
          ]);
          notify(`${isImage ? 'Imagem' : 'PDF'} '${file.name}' anexado.`, 'success');
        };
        reader.readAsDataURL(file);
      } else {
        reader.onload = (e) => {
          const text = String(e.target?.result || '');
          setAttachedFiles((prev) => [
            ...prev,
            {
              name: file.name,
              mimeType: mime || 'text/plain',
              kind: 'text',
              sizeBytes: file.size,
              textContent: text,
            },
          ]);
          notify(`Arquivo '${file.name}' anexado ao contexto.`, 'success');
        };
        reader.readAsText(file);
      }
    });
  };

  const removeAttachment = (index: number) => {
    setAttachedFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleActualSubmit = (overrideText?: string, modelOverride?: string) => {
    const textToSubmit = overrideText ?? input;
    if (!textToSubmit.trim() && attachedFiles.length === 0) return;

    const payload = textToSubmit.trim();
    const attachmentsToSend = attachedFiles.length > 0 ? [...attachedFiles] : undefined;
    if (attachmentsToSend) {
      setAttachedFiles([]);
    }

    setTrigger(null);
    onSubmit(payload, modelOverride ?? (selectedModel ? selectedModel.id : 'auto'), attachmentsToSend);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (trigger && activeSuggestionsCount > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightIndex((prev) => (prev + 1) % activeSuggestionsCount);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightIndex((prev) => (prev - 1 + activeSuggestionsCount) % activeSuggestionsCount);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setTrigger(null);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        if (trigger.type === 'mention') {
          const agent = filteredMentions[highlightIndex];
          if (agent) applyInlineSelection(agent.mentionToken);
        } else if (trigger.type === 'slash') {
          const cmd = filteredCommands[highlightIndex];
          if (cmd) applyInlineSelection(cmd.insertText);
        }
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if ((input.trim() || attachedFiles.length > 0) && !loading) {
        handleActualSubmit(undefined, selectedModel?.id);
      }
    }
  };

  const insertSlashPrefill = (cmdText: string) => {
    setShowPlusMenu(false);
    const trimmed = input.trim();
    const nextVal = trimmed ? `${trimmed} ${cmdText} ` : `${cmdText} `;
    onInputChange(nextVal);
    setTrigger(null);
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextVal.length, nextVal.length);
      }
    });
  };

  const insertTriggerSymbol = (symbol: '@' | '/') => {
    setShowPlusMenu(false);
    setShowModelMenu(false);
    const trimmedRight = input.replace(/[ \t]+$/, '');
    let nextVal = input;
    if (!trimmedRight.endsWith(symbol)) {
      const needsSpace = input.length > 0 && !/\s$/.test(input);
      nextVal = `${input}${needsSpace ? ' ' : ''}${symbol}`;
      onInputChange(nextVal);
    }
    setTrigger(detectTrigger(nextVal, nextVal.length));
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextVal.length, nextVal.length);
      }
    });
  };

  return (
    <div
      style={{
        width: '100%',
        maxWidth: isFloatingCenter ? '740px' : '820px',
        margin: '0 auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        position: 'relative',
      }}
    >
      {/* Banner de Projeto Ativo no Contexto */}
      {activeProjectId && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 14px',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--accent-soft)',
            border: '1px solid var(--border-accent)',
            fontSize: '0.76rem',
            color: 'var(--text-primary)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <FolderGit2 size={14} color="var(--accent-light)" />
            <span>
              Projeto ativo: <strong>{activeProjectName || humanizeLabel(activeProjectId)}</strong> · ações atuarão neste diretório
            </span>
          </div>
          <button
            type="button"
            onClick={onDetachProject}
            className="btn btn-danger-ghost btn-xs"
          >
            Desanexar
          </button>
        </div>
      )}

      {/* Popover inline de Autocomplete para @especialistas e /comandos */}
      {trigger && activeSuggestionsCount > 0 && (
        <div
          ref={inlinePopoverRef}
          role="listbox"
          aria-label={trigger.type === 'mention' ? 'Selecionar especialista' : 'Selecionar comando rápido'}
          className="calmon-popover"
          style={{
            position: 'absolute',
            ...(isFloatingCenter
              ? { top: 'calc(100% + 8px)' }
              : { bottom: 'calc(100% + 8px)' }),
            left: 0,
            right: 0,
            maxWidth: '460px',
            zIndex: 220,
          }}
        >
          <div className="calmon-popover__label">
            <span>{trigger.type === 'mention' ? 'Chamar especialista (@)' : 'Comandos rápidos (/)'}</span>
            <span className="tabular-nums" style={{ fontWeight: 500 }}>↑↓ · Enter</span>
          </div>
          <div className="calmon-popover__divider" />

          <div ref={inlineListRef} className="calmon-popover__list">
            {trigger.type === 'mention' &&
              filteredMentions.map((agent, idx) => (
                <button
                  key={agent.id}
                  type="button"
                  role="option"
                  aria-selected={idx === highlightIndex}
                  onMouseEnter={() => setHighlightIndex(idx)}
                  onClick={() => applyInlineSelection(agent.mentionToken)}
                  className={`btn btn-ghost btn-sm btn-block btn-start ${idx === highlightIndex ? 'is-active' : ''}`}
                  style={{ width: '100%', padding: '7px 9px' }}
                >
                  <span
                    style={{
                      width: '28px',
                      height: '28px',
                      borderRadius: '7px',
                      backgroundColor: `${agent.color}20`,
                      border: `1px solid ${agent.color}45`,
                      color: agent.color,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '0.7rem',
                      fontWeight: 700,
                      flexShrink: 0,
                    }}
                  >
                    {getInitials(agent.properName)}
                  </span>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, flex: 1, gap: '1px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', width: '100%', minWidth: 0 }}>
                      <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.82rem', whiteSpace: 'nowrap' }}>
                        {agent.properName}
                      </span>
                      <span
                        style={{
                          fontSize: '0.74rem',
                          color: 'var(--text-secondary)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          minWidth: 0,
                          flex: 1,
                          textAlign: 'left',
                        }}
                      >
                        · {agent.roleTitle}
                      </span>
                      <code
                        style={{
                          fontFamily: 'var(--font-mono)',
                          fontSize: '0.7rem',
                          color: 'var(--accent-light)',
                          flexShrink: 0,
                        }}
                      >
                        {agent.handle}
                      </code>
                    </div>
                    <span
                      style={{
                        fontSize: '0.72rem',
                        color: 'var(--text-muted)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        maxWidth: '100%',
                      }}
                    >
                      {agent.mission}
                    </span>
                  </div>
                </button>
              ))}

            {trigger.type === 'slash' &&
              filteredCommands.map((cmd, idx) => {
                const IconComponent = cmd.icon;
                return (
                  <button
                    key={cmd.slug}
                    type="button"
                    role="option"
                    aria-selected={idx === highlightIndex}
                    onMouseEnter={() => setHighlightIndex(idx)}
                    onClick={() => applyInlineSelection(cmd.insertText)}
                    className={`btn btn-ghost btn-sm btn-block btn-start ${idx === highlightIndex ? 'is-active' : ''}`}
                    style={{ width: '100%', padding: '7px 9px' }}
                  >
                    <div
                      style={{
                        width: '28px',
                        height: '28px',
                        borderRadius: '7px',
                        backgroundColor: 'var(--bg-surface)',
                        border: '1px solid var(--border-color)',
                        display: 'grid',
                        placeItems: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <IconComponent size={13} color="var(--accent-light)" />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, flex: 1, gap: '1px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', width: '100%', minWidth: 0 }}>
                        <code style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem', fontWeight: 600, color: 'var(--accent-light)', flexShrink: 0 }}>
                          {cmd.slug}
                        </code>
                        <span
                          style={{
                            fontWeight: 500,
                            color: 'var(--text-primary)',
                            fontSize: '0.82rem',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {cmd.title}
                        </span>
                      </div>
                      <span
                        style={{
                          fontSize: '0.72rem',
                          color: 'var(--text-muted)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          maxWidth: '100%',
                        }}
                      >
                        {cmd.desc}
                      </span>
                    </div>
                  </button>
                );
              })}
          </div>
        </div>
      )}

      {/* Cápsula Flutuante de Entrada (Claude Capsule com Dropzone Universal) */}
      <div
        className="claude-capsule"
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          handleFiles(e.dataTransfer.files);
        }}
        style={{
          padding: '14px 16px 10px 16px',
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          border: isDragging ? '2px dashed var(--accent-color)' : undefined,
          backgroundColor: isDragging ? 'var(--accent-soft)' : undefined,
          transition: 'all 0.2s ease',
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,application/pdf,.txt,.md,.json,.ts,.tsx,.js,.jsx,.py,.sql,.csv,.yaml,.yml,.html,.css,.log"
          style={{ display: 'none' }}
          onChange={(e) => {
            handleFiles(e.target.files);
            if (fileInputRef.current) fileInputRef.current.value = '';
          }}
        />

        {/* Banner de Drag & Drop ativo */}
        {isDragging && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              padding: '8px',
              color: 'var(--accent-color)',
              fontWeight: 600,
              fontSize: '0.85rem',
            }}
          >
            <Upload size={18} />
            <span>Solte imagens (PNG/JPG/WEBP), PDFs ou código aqui (até 10 MB)</span>
          </div>
        )}

        {/* Chips e miniaturas de Anexos Multimodais */}
        {attachedFiles.length > 0 && (
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', paddingBottom: '4px' }}>
            {attachedFiles.map((file, i) => (
              <div
                key={`${file.name}-${i}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: file.kind === 'image' ? '4px 8px 4px 4px' : '4px 10px',
                  borderRadius: '8px',
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-accent)',
                  fontSize: '0.74rem',
                  color: 'var(--text-primary)',
                }}
              >
                {file.kind === 'image' && file.previewUrl ? (
                  <img
                    src={file.previewUrl}
                    alt={file.name}
                    style={{
                      width: '36px',
                      height: '36px',
                      objectFit: 'cover',
                      borderRadius: '5px',
                      flexShrink: 0,
                    }}
                  />
                ) : (
                  <FileText size={14} color="var(--accent-light)" />
                )}
                <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                  <span style={{ maxWidth: '150px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>
                    {file.name}
                  </span>
                  <span className="tabular-nums" style={{ fontSize: '0.67rem', color: 'var(--text-muted)' }}>
                    {file.kind.toUpperCase()} · {((file.sizeBytes || 0) / 1024).toFixed(1)} KB
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => removeAttachment(i)}
                  className="btn btn-ghost btn-icon-sm"
                  title="Remover anexo"
                  aria-label={`Remover anexo ${file.name}`}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Campo de Texto Auto-expansível */}
        <textarea
          ref={textareaRef}
          rows={isFloatingCenter ? 2 : 1}
          value={input}
          onChange={handleTextareaChange}
          onKeyDown={handleKeyDown}
          placeholder={
            isListening
              ? 'Ouvindo... pode falar que o texto será transcrito no chat...'
              : formatAssistantPlaceholder(assistantName, experienceMode)
          }
          aria-label={`Mensagem para ${assistantName}`}
          disabled={loading}
          style={{
            width: '100%',
            backgroundColor: 'transparent',
            border: 'none',
            outline: 'none',
            color: 'var(--text-primary)',
            fontSize: '0.94rem',
            lineHeight: '1.5',
            resize: 'none',
            maxHeight: '220px',
            fontFamily: 'inherit',
          }}
        />

        {/* Linha Inferior com Botão +, Atalhos @ e /, Seletor de Modelo, Microfone e Envio */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            flexWrap: 'wrap',
            paddingTop: '8px',
            borderTop: '1px solid var(--border-subtle)',
            minHeight: '38px',
          }}
        >
          {/* Lado Esquerdo: Botão + e atalhos rápidos @ e / */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <button
              ref={plusButtonRef}
              type="button"
              aria-haspopup="menu"
              aria-expanded={showPlusMenu}
              onClick={() => {
                setShowPlusMenu((prev) => !prev);
                setShowModelMenu(false);
                setTrigger(null);
              }}
              disabled={loading}
              className={`btn btn-secondary btn-icon btn-pill ${showPlusMenu ? 'is-active' : ''}`}
              title="Anexar projetos, arquivos ou acionar comandos rápidos"
              aria-label="Anexar projetos, arquivos ou acionar comandos rápidos"
            >
              <Plus size={15} />
            </button>

            <button
              type="button"
              onClick={() => insertTriggerSymbol('@')}
              disabled={loading}
              className="btn btn-ghost btn-xs hide-mobile"
              title="Chamar um especialista (@)"
            >
              <AtSign size={13} />
              <span>Especialista</span>
            </button>

            <button
              type="button"
              onClick={() => insertTriggerSymbol('/')}
              disabled={loading}
              className="btn btn-ghost btn-xs hide-mobile"
              title="Inserir comando rápido (/)"
            >
              <Slash size={13} />
              <span>Comandos</span>
            </button>
          </div>

          {/* Lado Direito: Seletor de Modelo, Microfone e Botão de Envio */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {/* Seletor de Modelo */}
            <button
              ref={modelButtonRef}
              type="button"
              aria-haspopup="listbox"
              aria-expanded={showModelMenu}
              onClick={() => {
                setShowModelMenu((prev) => !prev);
                setShowPlusMenu(false);
                setTrigger(null);
              }}
              className="openbot-model-pill btn-pill"
              title="Alternar modelo de IA ativo"
            >
              {selectedModel === null ? (
                <Sparkles size={13} color="var(--accent-light)" style={{ flexShrink: 0 }} />
              ) : selectedModel.isCloud ? (
                <Cloud size={13} color="var(--text-muted)" style={{ flexShrink: 0 }} />
              ) : (
                <Cpu size={13} color="var(--text-muted)" style={{ flexShrink: 0 }} />
              )}
              <span
                style={{
                  color: 'var(--text-primary)',
                  fontWeight: 500,
                  maxWidth: '200px',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {selectedModel?.label || 'Automático'}
              </span>
              <span
                className="hide-mobile"
                style={{
                  color: 'var(--text-muted)',
                  fontSize: '0.72rem',
                  whiteSpace: 'nowrap',
                }}
              >
                · {selectedModel?.effort || 'Do agente'}
              </span>
              <ChevronDown size={12} color="var(--text-muted)" style={{ flexShrink: 0 }} />
            </button>

            {/* Indicador de Ditado por Voz */}
            {isListening && (
              <span
                style={{
                  fontSize: '0.74rem',
                  color: 'var(--text-primary)',
                  fontWeight: 500,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: '6px',
                    height: '6px',
                    borderRadius: '50%',
                    backgroundColor: 'var(--danger-color)',
                    display: 'inline-block',
                  }}
                />
                Ouvindo…
              </span>
            )}

            <button
              type="button"
              onClick={onToggleVoiceInput}
              disabled={loading}
              className={`btn btn-icon btn-pill ${isListening ? 'btn-danger' : 'btn-ghost'}`}
              title={isListening ? 'Clique para encerrar ditado' : 'Falar (digitação por voz em tempo real)'}
              aria-label={isListening ? 'Encerrar ditado' : 'Iniciar ditado por voz'}
            >
              {isListening ? <MicOff size={15} /> : <Mic size={15} />}
            </button>

            {/* Botão de Envio ou Parada */}
            {loading ? (
              <button
                type="button"
                onClick={onStopGeneration}
                className="btn btn-danger btn-icon btn-pill"
                title="Interromper geração"
                aria-label="Interromper geração"
              >
                <Square size={13} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleActualSubmit(undefined, selectedModel?.id)}
                disabled={!input.trim() && attachedFiles.length === 0}
                className={`btn btn-icon btn-pill ${
                  input.trim() || attachedFiles.length > 0 ? 'btn-primary' : 'btn-secondary'
                }`}
                title="Enviar mensagem (Enter)"
                aria-label="Enviar mensagem"
              >
                <ArrowUp size={15} />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Menu Popover do Botão + ancorado fora da cápsula para nunca cobrir o texto digitado */}
      {showPlusMenu && (
        <div
          ref={plusMenuRef}
          role="menu"
          aria-label="Contexto e atalhos do chat"
          className="calmon-popover"
          style={{
            position: 'absolute',
            ...(isFloatingCenter
              ? { top: 'calc(100% + 8px)' }
              : { bottom: 'calc(100% + 8px)' }),
            left: 0,
            width: '312px',
            zIndex: 220,
          }}
        >
          <div className="calmon-popover__label">
            <span>Contexto e workspace</span>
          </div>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setShowPlusMenu(false);
              fileInputRef.current?.click();
            }}
            className="btn btn-ghost btn-sm btn-block btn-start"
            style={{ padding: '7px 8px' }}
          >
            <div style={{ width: '26px', height: '26px', borderRadius: '6px', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-color)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
              <Paperclip size={13} color="var(--text-secondary)" />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, flex: 1 }}>
              <span style={{ fontWeight: 500, color: 'var(--text-primary)', fontSize: '0.8rem' }}>Anexar imagem, PDF ou código</span>
              <span style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>PNG, JPG, WEBP, PDF ou texto (até 10 MB)</span>
            </div>
          </button>

          {onOpenPromptLibrary && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setShowPlusMenu(false);
                onOpenPromptLibrary();
              }}
              className="btn btn-ghost btn-sm btn-block btn-start"
              style={{ padding: '7px 8px' }}
            >
              <div style={{ width: '26px', height: '26px', borderRadius: '6px', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-color)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                <BookMarked size={13} color="var(--accent-light)" />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, flex: 1 }}>
                <span style={{ fontWeight: 500, color: 'var(--text-primary)', fontSize: '0.8rem' }}>Biblioteca de Prompts</span>
                <span style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>Templates versionados com {'{{variáveis}}'}</span>
              </div>
            </button>
          )}

          {onOpenProjectModal && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setShowPlusMenu(false);
                onOpenProjectModal();
              }}
              className="btn btn-ghost btn-sm btn-block btn-start"
              style={{ padding: '7px 8px' }}
            >
              <div style={{ width: '26px', height: '26px', borderRadius: '6px', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-color)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                <FolderGit2 size={13} color="var(--text-secondary)" />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, flex: 1 }}>
                <span style={{ fontWeight: 500, color: 'var(--text-primary)', fontSize: '0.8rem' }}>
                  {activeProjectId ? 'Trocar projeto do Workspace' : 'Anexar projeto do Workspace'}
                </span>
                <span style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>Vincular repositório ao contexto</span>
              </div>
            </button>
          )}

          {onToggleWebSearch && (
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={webSearchEnabled}
              onClick={() => {
                onToggleWebSearch();
                setShowPlusMenu(false);
              }}
              className={`btn btn-ghost btn-sm btn-block btn-between ${webSearchEnabled ? 'is-active' : ''}`}
              style={{ padding: '7px 8px' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                <div style={{ width: '26px', height: '26px', borderRadius: '6px', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-color)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                  <Globe size={13} color={webSearchEnabled ? 'var(--accent-light)' : 'var(--text-secondary)'} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0 }}>
                  <span style={{ fontWeight: 500, color: 'var(--text-primary)', fontSize: '0.8rem' }}>Pesquisa Web ao vivo</span>
                  <span style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>
                    {webSearchEnabled ? 'Ativada para esta conversa' : 'Consultar fontes externas'}
                  </span>
                </div>
              </div>
              {webSearchEnabled && <Check size={13} color="var(--accent-light)" />}
            </button>
          )}

          {onToggleWorkspace && (
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={workspaceOpen}
              onClick={() => {
                onToggleWorkspace();
                setShowPlusMenu(false);
              }}
              className={`btn btn-ghost btn-sm btn-block btn-between ${workspaceOpen ? 'is-active' : ''}`}
              style={{ padding: '7px 8px' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                <div style={{ width: '26px', height: '26px', borderRadius: '6px', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-color)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                  <PanelRight size={13} color={workspaceOpen ? 'var(--accent-light)' : 'var(--text-secondary)'} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0 }}>
                  <span style={{ fontWeight: 500, color: 'var(--text-primary)', fontSize: '0.8rem' }}>Workspace e checkpoints</span>
                  <span style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>
                    {workspaceOpen ? 'Painel aberto à direita' : 'Passos, arquivos e retomada'}
                  </span>
                </div>
              </div>
              {workspaceOpen && <Check size={13} color="var(--accent-light)" />}
            </button>
          )}

          <div className="calmon-popover__divider" />

          <div className="calmon-popover__label">
            <span>Atalhos da conversa</span>
          </div>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setShowPlusMenu(false);
              insertTriggerSymbol('@');
            }}
            className="btn btn-ghost btn-sm btn-block btn-start"
            style={{ padding: '7px 8px' }}
          >
            <div style={{ width: '26px', height: '26px', borderRadius: '6px', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-color)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
              <AtSign size={13} color="var(--accent-light)" />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, flex: 1 }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 500, color: 'var(--text-primary)' }}>Chamar especialista</span>
              <span style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>Direciona para Kira, Atlas, Dante…</span>
            </div>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => insertSlashPrefill('/debate')}
            className="btn btn-ghost btn-sm btn-block btn-start"
            style={{ padding: '7px 8px' }}
          >
            <div style={{ width: '26px', height: '26px', borderRadius: '6px', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-color)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
              <Users size={13} color="var(--text-secondary)" />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, flex: 1 }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 500, color: 'var(--text-primary)' }}>Mesa Redonda (/debate)</span>
              <span style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>Debate entre múltiplos especialistas</span>
            </div>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setShowPlusMenu(false);
              insertTriggerSymbol('/');
            }}
            className="btn btn-ghost btn-sm btn-block btn-start"
            style={{ padding: '7px 8px' }}
          >
            <div style={{ width: '26px', height: '26px', borderRadius: '6px', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-color)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
              <Slash size={13} color="var(--text-secondary)" />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, flex: 1 }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 500, color: 'var(--text-primary)' }}>Todos os comandos (/)</span>
              <span style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>/audit, /test, /doc, /ponytail, /model…</span>
            </div>
          </button>

          {onExportChat && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setShowPlusMenu(false);
                onExportChat();
              }}
              className="btn btn-ghost btn-sm btn-block btn-start"
              style={{ padding: '7px 8px' }}
            >
              <div style={{ width: '26px', height: '26px', borderRadius: '6px', backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-color)', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                <Download size={13} color="var(--text-secondary)" />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, flex: 1 }}>
                <span style={{ fontSize: '0.8rem', fontWeight: 500, color: 'var(--text-primary)' }}>Exportar conversa (.md)</span>
                <span style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>Salvar histórico em Markdown</span>
              </div>
            </button>
          )}
        </div>
      )}

      {/* Dropdown de Modelos ancorado fora da cápsula para nunca cobrir o texto digitado */}
      {showModelMenu && (
        <div
          ref={modelMenuRef}
          role="listbox"
          aria-label="Selecionar modelo de IA"
          className="calmon-popover"
          style={{
            position: 'absolute',
            ...(isFloatingCenter
              ? { top: 'calc(100% + 8px)' }
              : { bottom: 'calc(100% + 8px)' }),
            right: 0,
            width: '320px',
            zIndex: 220,
          }}
        >
          <div className="calmon-popover__label">
            <span>Modelos disponíveis</span>
            <span className="tabular-nums">{modelOptions.length + 1} opções</span>
          </div>

          <button
            type="button"
            role="option"
            aria-selected={selectedModel === null}
            onClick={() => {
              setSelectedModel(null);
              if (onSelectModelId) {
                onSelectModelId('auto');
              }
              try {
                localStorage.removeItem(getAccountStorageKey('calmon_selected_model'));
              } catch {}
              setShowModelMenu(false);
            }}
            className={`btn btn-ghost btn-sm btn-block btn-between ${selectedModel === null ? 'is-active' : ''}`}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
              <Sparkles size={14} color="var(--accent-light)" style={{ flexShrink: 0 }} />
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, flex: 1 }}>
                <span style={{ fontSize: '0.8rem', fontWeight: 500, color: 'var(--text-primary)' }}>
                  Automático (Agente)
                </span>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                  Usa o modelo configurado em cada agente
                </span>
              </div>
            </div>
            {selectedModel === null && <Check size={13} color="var(--accent-light)" />}
          </button>

          <div className="calmon-popover__divider" />

          <div className="calmon-popover__list" style={{ maxHeight: '250px' }}>
            {modelOptions.length === 0 && (
              <div style={{ padding: '8px', color: 'var(--text-muted)', fontSize: '0.74rem' }}>
                Nenhum modelo foi confirmado pela API. A seleção automática continua disponível.
              </div>
            )}
            {modelOptions.map((m) => {
              const isSelected = selectedModel?.id === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => {
                    setSelectedModel(m);
                    if (onSelectModelId) {
                      onSelectModelId(m.id);
                    }
                    try {
                      localStorage.setItem(getAccountStorageKey('calmon_selected_model'), m.id);
                    } catch {}
                    setShowModelMenu(false);
                  }}
                  className={`btn btn-ghost btn-sm btn-block btn-between ${isSelected ? 'is-active' : ''}`}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
                    {m.isCloud ? (
                      <Cloud size={13} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
                    ) : (
                      <Cpu size={13} color="var(--text-secondary)" style={{ flexShrink: 0 }} />
                    )}
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, flex: 1 }}>
                      <span style={{ fontSize: '0.8rem', fontWeight: isSelected ? 600 : 500, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
                        {m.label}
                      </span>
                      <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
                        {m.isCloud ? 'Nuvem' : 'Local'} · {m.effort}
                      </span>
                    </div>
                  </div>
                  {isSelected && <Check size={13} color="var(--accent-light)" style={{ flexShrink: 0 }} />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
