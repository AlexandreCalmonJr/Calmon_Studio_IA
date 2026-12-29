import React, { useRef, useEffect, useState, useMemo, useCallback } from 'react';
import {
  Square,
  Mic,
  MicOff,
  FolderGit2,
  Plus,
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

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}
import { getAccountStorageKey } from '../../services/security/accountScope';
import { ALL_26_AGENTS } from '../../data/agentsCatalog';
import { AgentInfo, ChatAttachmentItem, humanizeLabel } from '../../types';
import { getAgentDisplayColor, getAgentProperName } from '../../services/agents/agentSync';
import { subscribeAppEvent } from '../../shared/state/appBus';
import { useAssistantIdentity } from '../../context/AssistantIdentityContext';
import { formatAssistantPlaceholder } from '../../services/assistant/core/assistantIdentity';
import { Button, IconButton } from '../../components/ui';
import { Toolbar } from '../../components/ui/layout';
import { Chip, Composer, StreamingIndicator } from '../../components/ui/ai';
import { ChatModelMenu } from './components/ChatModelMenu';
import styles from './ChatInput.module.css';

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
  { slug: '/prompt', insertText: '/prompt', title: 'Biblioteca de Prompts', desc: 'Inserir template versionado com variÃ¡veis {{...}}', icon: BookMarked },
  { slug: '/debate', insertText: '/debate', title: 'Mesa Redonda TÃ©cnica', desc: 'Debate entre Arquiteto, SeguranÃ§a e Revisor', icon: Users },
  { slug: '/audit', insertText: '/audit', title: 'Auditoria de SeguranÃ§a', desc: 'AnÃ¡lise OWASP Top 10, inputs e segredos', icon: ShieldCheck },
  { slug: '/test', insertText: '/test', title: 'Gerar Testes QA', desc: 'SuÃ­te unitÃ¡ria, integraÃ§Ã£o e casos de borda', icon: CheckCircle2 },
  { slug: '/doc', insertText: '/doc', title: 'Documentar Arquitetura', desc: 'EspecificaÃ§Ã£o tÃ©cnica e contratos de API', icon: FileText },
  { slug: '/rollback', insertText: '/rollback', title: 'Reverter AlteraÃ§Ãµes Git', desc: 'Desfaz Ãºltimo commit no projeto anexado', icon: RotateCcw },
  { slug: '/ponytail', insertText: '/ponytail senior', title: 'Modo Ponytail (YAGNI)', desc: 'CÃ³digo enxuto (senior, lite, ultra ou off)', icon: Sparkles },
  { slug: '/model', insertText: '/model', title: 'Trocar Modelo Ativo', desc: 'Define modelo local, nuvem ou auto', icon: SlidersHorizontal },
  { slug: '/export', insertText: '/export', title: 'Exportar Conversa (.md)', desc: 'Baixa o histÃ³rico atual em Markdown', icon: Download },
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

/** Cor de identidade do agente exposta como custom property (sem cor literal inline). */
const agentColorStyle = (color: string) =>
  ({ '--agent-color': color }) as React.CSSProperties;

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

  // Fecha menus com Escape restaurando o foco ao botÃ£o disparador (a11y)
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
      notify('MÃ¡ximo de 6 anexos por mensagem.', 'warning');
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

  const validateMentions = useCallback((text: string) => {
    const tokens = Array.from(text.matchAll(/@([A-Za-z0-9_-]+)/g)).map((match) => match[1]);
    const unknown: string[] = [];
    for (const token of tokens) {
      const normalized = token.toLowerCase();
      const known = mentionCatalog.some((agent) => {
        const handle = agent.handle.replace(/^@/, '').toLowerCase();
        return (
          handle === normalized ||
          agent.properName.toLowerCase() === normalized ||
          agent.id.toLowerCase() === normalized
        );
      });
      if (!known) unknown.push(token);
    }
    return unknown;
  }, [mentionCatalog]);

  const handleActualSubmit = (overrideText?: string, modelOverride?: string) => {
    const textToSubmit = overrideText ?? input;
    if (!textToSubmit.trim() && attachedFiles.length === 0) return;

    const unknownMentions = validateMentions(textToSubmit);
    if (unknownMentions.length > 0) {
      const suggestions = unknownMentions
        .map((token) => {
          const normalized = token.toLowerCase();
          let best: { handle: string; score: number } | null = null;
          for (const agent of mentionCatalog) {
            const handle = agent.handle.replace(/^@/, '');
            const name = agent.properName.toLowerCase();
            const score = name.includes(normalized) || handle.toLowerCase().includes(normalized) ? 0 : levenshtein(normalized, name);
            if (!best || score < best.score) best = { handle, score };
          }
          return best && best.score <= 4 ? `@${best.handle}` : null;
        })
        .filter(Boolean) as string[];
      const suffix = suggestions.length > 0 ? ` Talvez você quis dizer ${suggestions.join(', ')}.` : '';
      notify(`Agente não encontrado: ${unknownMentions.map((token) => `@${token}`).join(', ')}.${suffix}`, 'warning');
      return;
    }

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
    <div className={styles.composer} data-floating={isFloatingCenter || undefined}>
      {/* Banner de Projeto Ativo no Contexto */}
      {activeProjectId && (
        <div className={styles.projectBanner}>
          <div className={styles.projectInfo}>
            <FolderGit2 size={14} color="var(--accent-light)" aria-hidden="true" />
            <span>
              Projeto ativo: <strong>{activeProjectName || humanizeLabel(activeProjectId)}</strong> Â· aÃ§Ãµes atuarÃ£o neste diretÃ³rio
            </span>
          </div>
          <Button variant="danger" size="sm" onClick={onDetachProject}>
            Desanexar
          </Button>
        </div>
      )}

      {/* Popover inline de Autocomplete para @especialistas e /comandos */}
      {trigger && activeSuggestionsCount > 0 && (
        <div
          ref={inlinePopoverRef}
          role="listbox"
          aria-label={trigger.type === 'mention' ? 'Selecionar especialista' : 'Selecionar comando rÃ¡pido'}
          className={styles.popover}
          data-variant="inline"
          data-placement={isFloatingCenter ? 'below' : 'above'}
        >
          <div className={styles.popoverHeader}>
            <span>{trigger.type === 'mention' ? 'Chamar especialista (@)' : 'Comandos rÃ¡pidos (/)'}</span>
            <span className={styles.popoverHint}>â†‘â†“ Â· Enter</span>
          </div>
          <div className={styles.popoverDivider} />

          <div ref={inlineListRef} className={styles.popoverList}>
            {trigger.type === 'mention' &&
              filteredMentions.map((agent, idx) => (
                <button
                  key={agent.id}
                  type="button"
                  role="option"
                  aria-selected={idx === highlightIndex}
                  onMouseEnter={() => setHighlightIndex(idx)}
                  onClick={() => applyInlineSelection(agent.mentionToken)}
                  className={styles.suggestion}
                  data-active={idx === highlightIndex || undefined}
                >
                  <span
                    className={styles.suggestionAvatar}
                    style={agentColorStyle(agent.color)}
                    aria-hidden="true"
                  >
                    {getInitials(agent.properName)}
                  </span>
                  <div className={styles.suggestionBody}>
                    <div className={styles.suggestionRow}>
                      <span className={styles.suggestionName}>{agent.properName}</span>
                      <span className={styles.suggestionRole}>Â· {agent.roleTitle}</span>
                      <code className={styles.suggestionHandle}>{agent.handle}</code>
                    </div>
                    <span className={styles.suggestionMeta}>{agent.mission}</span>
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
                    className={styles.suggestion}
                    data-active={idx === highlightIndex || undefined}
                  >
                    <div className={styles.suggestionIcon}>
                      <IconComponent size={13} color="var(--accent-light)" />
                    </div>
                    <div className={styles.suggestionBody}>
                      <div className={styles.suggestionRow}>
                        <code className={styles.suggestionSlug}>{cmd.slug}</code>
                        <span className={styles.suggestionTitle}>{cmd.title}</span>
                      </div>
                      <span className={styles.suggestionMeta}>{cmd.desc}</span>
                    </div>
                  </button>
                );
              })}
          </div>
        </div>
      )}

      {/* Cápsula Flutuante de Entrada (Claude Capsule com Dropzone Universal) */}
      <Composer
        variant={isFloatingCenter ? 'hero' : 'dock'}
        dragging={isDragging}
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
        header={
          isFloatingCenter ? (
            <div className={styles.composerMeta}>
              <Chip tone="accent" icon={<Sparkles size={11} />}>
                {assistantName}
              </Chip>
              <Chip mono tone="neutral">
                {selectedModel?.label ?? 'Automático (Agente)'}
              </Chip>
              <Chip tone="info" icon={<Users size={11} />}>
                {liveAgents.length > 0
                  ? `${liveAgents.length} especialistas`
                  : 'Equipe de especialistas'}
              </Chip>
              {webSearchEnabled && (
                <Chip tone="success" icon={<Globe size={11} />}>
                  Web ao vivo
                </Chip>
              )}
              {isListening && (
                <Chip tone="danger" icon={<Mic size={11} />}>
                  Ouvindo
                </Chip>
              )}
            </div>
          ) : undefined
        }
        footer={loading ? <StreamingIndicator label="Gerando resposta…" /> : undefined}
        toolbar={
          <Toolbar label="Ferramentas do compositor" align="between" className={styles.capsuleToolbar}>
            {/* Lado Esquerdo: Botão + e atalhos rápidos @ e / */}
            <div className={styles.capsuleTools}>
              <IconButton
                ref={plusButtonRef}
                size="sm"
                variant="secondary"
                aria-haspopup="menu"
                aria-expanded={showPlusMenu}
                onClick={() => {
                  setShowPlusMenu((prev) => !prev);
                  setShowModelMenu(false);
                  setTrigger(null);
                }}
                disabled={loading}
                className={showPlusMenu ? 'is-active' : ''}
                icon={<Plus size={15} aria-hidden="true" />}
                title="Anexar projetos, arquivos ou acionar comandos rápidos"
                aria-label="Anexar projetos, arquivos ou acionar comandos rápidos"
              />

              <Button
                size="sm"
                variant="ghost"
                className="hide-mobile"
                onClick={() => insertTriggerSymbol('@')}
                disabled={loading}
                leftIcon={<AtSign size={13} aria-hidden="true" />}
                title="Chamar um especialista (@)"
              >
                <span>Especialista</span>
              </Button>

              <Button
                size="sm"
                variant="ghost"
                className="hide-mobile"
                onClick={() => insertTriggerSymbol('/')}
                disabled={loading}
                leftIcon={<Slash size={13} aria-hidden="true" />}
                title="Inserir comando rápido (/)"
              >
                <span>Comandos</span>
              </Button>
            </div>

            {/* Lado Direito: Seletor de Modelo, Microfone e Botão de Envio */}
            <div className={styles.capsuleActions}>
              {/* Seletor de Modelo */}
              <ChatModelMenu
                options={modelOptions.map((model) => ({
                  id: model.id,
                  label: model.label,
                  badge: model.effort,
                  isCloud: model.isCloud,
                }))}
                selectedId={selectedModel?.id ?? null}
                open={showModelMenu}
                onToggle={() => {
                  setShowModelMenu((prev) => !prev);
                  setShowPlusMenu(false);
                  setTrigger(null);
                }}
                onClose={() => setShowModelMenu(false)}
                onSelect={(id) => {
                  if (id === null) {
                    setSelectedModel(null);
                    onSelectModelId?.('auto');
                    try {
                      localStorage.removeItem(getAccountStorageKey('calmon_selected_model'));
                    } catch {}
                    return;
                  }
                  const next = modelOptions.find((item) => item.id === id) || null;
                  setSelectedModel(next);
                  if (next && onSelectModelId) onSelectModelId(next.id);
                  try {
                    localStorage.setItem(getAccountStorageKey('calmon_selected_model'), id);
                  } catch {}
                }}
                buttonRef={modelButtonRef}
                menuRef={modelMenuRef}
                placement={isFloatingCenter ? 'below' : 'above'}
                showEffortOnTrigger
                title="Modelos disponíveis"
              />

              {/* Indicador de Ditado por Voz */}
              {isListening && (
                <span className={styles.listening}>
                  <span className={styles.listeningDot} aria-hidden="true" />
                  Ouvindo…
                </span>
              )}

              <IconButton
                size="sm"
                variant={isListening ? 'danger' : 'ghost'}
                onClick={onToggleVoiceInput}
                disabled={loading}
                icon={isListening ? <MicOff size={15} aria-hidden="true" /> : <Mic size={15} aria-hidden="true" />}
                title={isListening ? 'Clique para encerrar ditado' : 'Falar (digitação por voz em tempo real)'}
                aria-label={isListening ? 'Encerrar ditado' : 'Iniciar ditado por voz'}
              />

              {/* Botão de Envio ou Parada */}
              {loading ? (
                <IconButton
                  size="sm"
                  variant="danger"
                  onClick={onStopGeneration}
                  icon={<Square size={13} fill="currentColor" aria-hidden="true" />}
                  title="Cancelar execução do agente"
                  aria-label="Cancelar execução do agente"
                />
              ) : (
                <IconButton
                  size="sm"
                  variant={input.trim() || attachedFiles.length > 0 ? 'primary' : 'secondary'}
                  onClick={() => handleActualSubmit(undefined, selectedModel?.id)}
                  disabled={!input.trim() && attachedFiles.length === 0}
                  icon={<ArrowUp size={15} aria-hidden="true" />}
                  title="Enviar mensagem (Enter)"
                  aria-label="Enviar mensagem"
                />
              )}
            </div>
          </Toolbar>
        }
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,application/pdf,.txt,.md,.json,.ts,.tsx,.js,.jsx,.py,.sql,.csv,.yaml,.yml,.html,.css,.log"
          className={styles.fileInput}
          onChange={(e) => {
            handleFiles(e.target.files);
            if (fileInputRef.current) fileInputRef.current.value = '';
          }}
        />

        {/* Banner de Drag & Drop ativo */}
        {isDragging && (
          <div className={styles.dropzone}>
            <Upload size={18} aria-hidden="true" />
            <span>Solte imagens (PNG/JPG/WEBP), PDFs ou código aqui (até 10 MB)</span>
          </div>
        )}

        {/* Chips e miniaturas de Anexos Multimodais */}
        {attachedFiles.length > 0 && (
          <div className={styles.attachments}>
            {attachedFiles.map((file, i) => (
              <div
                key={`${file.name}-${i}`}
                className={styles.attachment}
                data-kind={file.kind}
              >
                {file.kind === 'image' && file.previewUrl ? (
                  <img
                    src={file.previewUrl}
                    alt={file.name}
                    className={styles.attachmentThumb}
                  />
                ) : (
                  <FileText size={14} color="var(--accent-light)" aria-hidden="true" />
                )}
                <div className={styles.attachmentInfo}>
                  <span className={styles.attachmentName}>{file.name}</span>
                  <span className={styles.attachmentMeta}>
                    {file.kind.toUpperCase()} · {((file.sizeBytes || 0) / 1024).toFixed(1)} KB
                  </span>
                </div>
                <IconButton
                  size="sm"
                  icon={<X size={12} aria-hidden="true" />}
                  onClick={() => removeAttachment(i)}
                  title="Remover anexo"
                  aria-label={`Remover anexo ${file.name}`}
                />
              </div>
            ))}
          </div>
        )}

        {/* Campo de Texto Auto-expansível */}
        <textarea
          ref={textareaRef}
          rows={isFloatingCenter ? 3 : 2}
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
          className={styles.capsuleInput}
        />
      </Composer>

      {/* Menu Popover do BotÃ£o + ancorado fora da cÃ¡psula para nunca cobrir o texto digitado */}
      {showPlusMenu && (
        <div
          ref={plusMenuRef}
          role="menu"
          aria-label="Contexto e atalhos do chat"
          className={styles.popover}
          data-variant="plus"
          data-placement={isFloatingCenter ? 'below' : 'above'}
        >
          <div className={styles.popoverHeader}>
            <span>Contexto e workspace</span>
          </div>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setShowPlusMenu(false);
              fileInputRef.current?.click();
            }}
            className={styles.menuItem}
          >
            <div className={styles.menuItemIcon}>
              <Paperclip size={13} color="var(--text-secondary)" aria-hidden="true" />
            </div>
            <div className={styles.menuItemText}>
              <span className={styles.menuItemTitle}>Anexar imagem, PDF ou cÃ³digo</span>
              <span className={styles.menuItemSub}>PNG, JPG, WEBP, PDF ou texto (atÃ© 10 MB)</span>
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
              className={styles.menuItem}
            >
              <div className={styles.menuItemIcon}>
                <BookMarked size={13} color="var(--accent-light)" aria-hidden="true" />
              </div>
              <div className={styles.menuItemText}>
                <span className={styles.menuItemTitle}>Biblioteca de Prompts</span>
                <span className={styles.menuItemSub}>Templates versionados com {'{{variÃ¡veis}}'}</span>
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
              className={styles.menuItem}
            >
              <div className={styles.menuItemIcon}>
                <FolderGit2 size={13} color="var(--text-secondary)" aria-hidden="true" />
              </div>
              <div className={styles.menuItemText}>
                <span className={styles.menuItemTitle}>
                  {activeProjectId ? 'Trocar projeto do Workspace' : 'Anexar projeto do Workspace'}
                </span>
                <span className={styles.menuItemSub}>Vincular repositÃ³rio ao contexto</span>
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
              className={styles.menuItem}
              data-between
              data-active={webSearchEnabled || undefined}
            >
              <div className={styles.menuItemMain}>
                <div className={styles.menuItemIcon}>
                  <Globe size={13} color={webSearchEnabled ? 'var(--accent-light)' : 'var(--text-secondary)'} aria-hidden="true" />
                </div>
                <div className={styles.menuItemText}>
                  <span className={styles.menuItemTitle}>Pesquisa Web ao vivo</span>
                  <span className={styles.menuItemSub}>
                    {webSearchEnabled ? 'Ativada para esta conversa' : 'Consultar fontes externas'}
                  </span>
                </div>
              </div>
              {webSearchEnabled && <Check size={13} color="var(--accent-light)" aria-hidden="true" />}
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
              className={styles.menuItem}
              data-between
              data-active={workspaceOpen || undefined}
            >
              <div className={styles.menuItemMain}>
                <div className={styles.menuItemIcon}>
                  <PanelRight size={13} color={workspaceOpen ? 'var(--accent-light)' : 'var(--text-secondary)'} aria-hidden="true" />
                </div>
                <div className={styles.menuItemText}>
                  <span className={styles.menuItemTitle}>Workspace e checkpoints</span>
                  <span className={styles.menuItemSub}>
                    {workspaceOpen ? 'Painel aberto Ã  direita' : 'Passos, arquivos e retomada'}
                  </span>
                </div>
              </div>
              {workspaceOpen && <Check size={13} color="var(--accent-light)" aria-hidden="true" />}
            </button>
          )}

          <div className={styles.popoverDivider} />

          <div className={styles.popoverHeader}>
            <span>Atalhos da conversa</span>
          </div>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setShowPlusMenu(false);
              insertTriggerSymbol('@');
            }}
            className={styles.menuItem}
          >
            <div className={styles.menuItemIcon}>
              <AtSign size={13} color="var(--accent-light)" aria-hidden="true" />
            </div>
            <div className={styles.menuItemText}>
              <span className={styles.menuItemTitle}>Chamar especialista</span>
              <span className={styles.menuItemSub}>Direciona para Kira, Atlas, Danteâ€¦</span>
            </div>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => insertSlashPrefill('/debate')}
            className={styles.menuItem}
          >
            <div className={styles.menuItemIcon}>
              <Users size={13} color="var(--text-secondary)" aria-hidden="true" />
            </div>
            <div className={styles.menuItemText}>
              <span className={styles.menuItemTitle}>Mesa Redonda (/debate)</span>
              <span className={styles.menuItemSub}>Debate entre mÃºltiplos especialistas</span>
            </div>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setShowPlusMenu(false);
              insertTriggerSymbol('/');
            }}
            className={styles.menuItem}
          >
            <div className={styles.menuItemIcon}>
              <Slash size={13} color="var(--text-secondary)" aria-hidden="true" />
            </div>
            <div className={styles.menuItemText}>
              <span className={styles.menuItemTitle}>Todos os comandos (/)</span>
              <span className={styles.menuItemSub}>/audit, /test, /doc, /ponytail, /modelâ€¦</span>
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
              className={styles.menuItem}
            >
              <div className={styles.menuItemIcon}>
                <Download size={13} color="var(--text-secondary)" aria-hidden="true" />
              </div>
              <div className={styles.menuItemText}>
                <span className={styles.menuItemTitle}>Exportar conversa (.md)</span>
                <span className={styles.menuItemSub}>Salvar histÃ³rico em Markdown</span>
              </div>
            </button>
          )}
        </div>
      )}

    </div>
  );
};
