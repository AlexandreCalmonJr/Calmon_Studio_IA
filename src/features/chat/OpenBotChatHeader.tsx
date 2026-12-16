import React, { useState, useEffect, useRef } from 'react';
import {
  PanelLeft,
  PanelRight,
  Plus,
  X,
  FolderKanban,
  Sparkles,
  Columns2,
  BookMarked,
  SlidersHorizontal,
} from 'lucide-react';
import { Button, IconButton } from '../../components/ui';
import { PageHeader, Toolbar } from '../../components/ui/layout';
import { Chip, Presence, StreamingIndicator } from '../../components/ui/ai';
import type { PresenceState } from '../../components/ui/ai';
import { FormattedChatModel } from '../../services/chat/chatModels';
import { ChatModelMenu, type ChatModelOption } from './components/ChatModelMenu';
import styles from './OpenBotChatHeader.module.css';

export interface ChatTabItem {
  id: string;
  title: string;
}

interface OpenBotChatHeaderProps {
  tabs: ChatTabItem[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onNewTab: () => void;
  onToggleRail: () => void;
  isRailOpen: boolean;
  selectedModel: string;
  onSelectModel: (model: string) => void;
  availableModels?: FormattedChatModel[];
  activeStudioProjectName?: string | null;
  onClearStudioProject?: () => void;
  compareMode?: boolean;
  onToggleCompare?: () => void;
  onOpenPromptLibrary?: () => void;
  sessionSettingsOpen?: boolean;
  hasCustomSettings?: boolean;
  onToggleSessionSettings?: () => void;
  onOpenArtifactStudio?: () => void;
  workspaceOpen?: boolean;
  onToggleWorkspace?: () => void;
  workspaceStepCount?: number;
  workspaceRunning?: boolean;
  recoverableRunsCount?: number;
  assistantName?: string;
  assistantState?: PresenceState;
  streaming?: boolean;
  activeAgentName?: string | null;
}

const FALLBACK_MODELS: ChatModelOption[] = [
  { id: 'nvidia/nemotron-3.5-lightning-30b-a3b', label: 'nvidia/nemotron-3.5-lightning-30b-a3b', provider: 'NVIDIA Online', badge: 'Online' },
  { id: 'qwen2.5-coder:7b', label: 'qwen2.5-coder:7b', provider: 'Local Ollama', badge: 'Local Código' },
  { id: 'qwen2.5:7b', label: 'qwen2.5:7b', provider: 'Local Ollama', badge: 'Local Geral' },
  { id: 'llama3.2:3b', label: 'llama3.2:3b', provider: 'Local Ollama', badge: 'Local Leve' },
];

export const OpenBotChatHeader: React.FC<OpenBotChatHeaderProps> = ({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onToggleRail,
  isRailOpen,
  selectedModel,
  onSelectModel,
  availableModels,
  activeStudioProjectName,
  onClearStudioProject,
  compareMode = false,
  onToggleCompare,
  onOpenPromptLibrary,
  sessionSettingsOpen = false,
  hasCustomSettings = false,
  onToggleSessionSettings,
  onOpenArtifactStudio,
  workspaceOpen = false,
  onToggleWorkspace,
  workspaceStepCount = 0,
  workspaceRunning = false,
  recoverableRunsCount = 0,
  assistantName = 'Assistente',
  assistantState = 'idle',
  streaming = false,
  activeAgentName = null,
}) => {
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setModelDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const modelOptions: ChatModelOption[] =
    availableModels && availableModels.length > 0
      ? availableModels.map((model) => ({
          id: model.id,
          label: model.label,
          provider: model.provider,
          badge: model.effort,
          isCloud: /gemini|online|cloud|nuvem/i.test(model.provider),
        }))
      : FALLBACK_MODELS;

  const workspaceBadge = workspaceRunning
    ? 'Ao vivo'
    : recoverableRunsCount > 0
      ? `${recoverableRunsCount}!`
      : workspaceStepCount;

  const activeTab = tabs.find((tab) => tab.id === activeTabId) || tabs[0];
  const activeModelLabel =
    selectedModel === 'auto'
      ? 'Automático (Agente)'
      : modelOptions.find((option) => option.id === selectedModel)?.label || selectedModel;

  return (
    <div className={styles.header}>
      <PageHeader
        headingLevel={2}
        className={styles.pageHeader}
        title={
          <span className={styles.titleRow}>
            <Presence size="sm" state={assistantState} label={assistantName} />
            <span className={styles.titleText}>{activeTab?.title || 'Nova conversa'}</span>
          </span>
        }
        meta={[
          activeStudioProjectName ? (
            <span className={styles.projectChip} key="studio-project">
              <FolderKanban size={12} aria-hidden="true" />
              <span className={styles.projectName}>{activeStudioProjectName}</span>
              {onClearStudioProject && (
                <IconButton
                  size="sm"
                  icon={<X size={11} aria-hidden="true" />}
                  onClick={onClearStudioProject}
                  aria-label="Sair do Projeto do Estúdio ativo"
                />
              )}
            </span>
          ) : null,
          <Chip key="model" tone="neutral" mono className={styles.modelMeta}>
            {activeModelLabel}
          </Chip>,
          activeAgentName ? (
            <Chip key="agent" tone="info" icon={<Sparkles size={11} />}>
              {activeAgentName}
            </Chip>
          ) : null,
          streaming ? (
            <StreamingIndicator key="stream" label="Pensando…" tone="muted" />
          ) : null,
        ]}
        actions={
          <Toolbar label="Ações da conversa" align="end" className={styles.tools}>
            {onToggleCompare && (
              <Button
                size="sm"
                variant={compareMode ? 'primary' : 'ghost'}
                data-testid="toggle-compare-models-btn"
                onClick={onToggleCompare}
                aria-pressed={compareMode}
                title="Comparar 2 modelos lado a lado"
                leftIcon={<Columns2 size={14} aria-hidden="true" />}
              >
                <span className="hide-mobile">Comparar</span>
              </Button>
            )}

            {onOpenPromptLibrary && (
              <Button
                size="sm"
                variant="ghost"
                data-testid="open-prompt-library-btn"
                onClick={onOpenPromptLibrary}
                title="Abrir Biblioteca de Prompts versionada (/prompt)"
                leftIcon={<BookMarked size={14} aria-hidden="true" />}
              >
                <span className="hide-mobile">Prompts</span>
              </Button>
            )}

            {onOpenArtifactStudio && (
              <Button
                size="sm"
                variant="ghost"
                data-testid="open-artifact-studio-btn"
                onClick={onOpenArtifactStudio}
                title="Abrir Canvas de Artefatos"
                leftIcon={<Sparkles size={14} aria-hidden="true" />}
              >
                <span className="hide-mobile">Artefatos</span>
              </Button>
            )}

            {onToggleWorkspace && (
              <Button
                size="sm"
                variant={workspaceOpen ? 'primary' : 'ghost'}
                data-testid="chat-toggle-workspace-btn"
                onClick={onToggleWorkspace}
                aria-pressed={workspaceOpen}
                title="Abrir painel ao vivo de execução e checkpoints"
                leftIcon={<PanelRight size={14} aria-hidden="true" />}
              >
                <span className="hide-mobile">Workspace</span>
                {(workspaceRunning || workspaceStepCount > 0 || recoverableRunsCount > 0) && (
                  <span className={styles.count}>· {workspaceBadge}</span>
                )}
              </Button>
            )}

            {onToggleSessionSettings && (
              <IconButton
                size="sm"
                variant={sessionSettingsOpen || hasCustomSettings ? 'secondary' : 'ghost'}
                data-testid="toggle-session-settings-btn"
                onClick={onToggleSessionSettings}
                aria-pressed={sessionSettingsOpen}
                title="Ajustes da sessão (ThinkingLevel, memória e system prompt)"
                aria-label="Ajustes da sessão"
                icon={<SlidersHorizontal size={14} aria-hidden="true" />}
              />
            )}

            <div ref={dropdownRef}>
              <ChatModelMenu
                options={modelOptions}
                selectedId={selectedModel === 'auto' ? null : selectedModel}
                open={modelDropdownOpen}
                onToggle={() => setModelDropdownOpen((prev) => !prev)}
                onClose={() => setModelDropdownOpen(false)}
                onSelect={(id) => onSelectModel(id ?? 'auto')}
                title="Modelos conectados"
                autoHint="Usa o modelo configurado em cada agente"
              />
            </div>
          </Toolbar>
        }
      />

      <Toolbar label="Abas de conversa" className={styles.tabBar}>
        <IconButton
          size="sm"
          variant={isRailOpen ? 'secondary' : 'ghost'}
          icon={<PanelLeft size={16} aria-hidden="true" />}
          onClick={onToggleRail}
          title={isRailOpen ? 'Ocultar lista de conversas' : 'Mostrar lista de conversas'}
          aria-label="Alternar lista de conversas"
        />

        <div className={styles.tabs} role="tablist" aria-label="Abas de conversa">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            return (
              <div
                key={tab.id}
                className={styles.tab}
                role="tab"
                aria-selected={isActive}
                aria-label={tab.title}
                tabIndex={isActive ? 0 : -1}
                onClick={() => onSelectTab(tab.id)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onSelectTab(tab.id);
                  }
                }}
              >
                <span className={styles.tabPill} data-active={isActive}>
                  <span className={styles.tabLabel}>{tab.title}</span>
                </span>

                {tabs.length > 1 && (
                  <IconButton
                    size="sm"
                    icon={<X size={12} aria-hidden="true" />}
                    onClick={(event) => {
                      event.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    title="Fechar aba"
                    aria-label={`Fechar aba ${tab.title}`}
                  />
                )}
              </div>
            );
          })}
        </div>

        <IconButton
          size="sm"
          icon={<Plus size={14} aria-hidden="true" />}
          onClick={onNewTab}
          title="Nova aba de conversa"
          aria-label="Nova aba de conversa"
        />
      </Toolbar>
    </div>
  );
};
