import React, { useState, useEffect, useRef } from 'react';
import {
  PanelLeft,
  PanelRight,
  Plus,
  X,
  Cpu,
  FolderKanban,
  Check,
  ChevronDown,
  Sparkles,
  Columns2,
  BookMarked,
  SlidersHorizontal,
} from 'lucide-react';
import { FormattedChatModel } from '../../services/chat/chatModels';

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
  compactHeader?: boolean;
}

const AVAILABLE_MODELS = [
  { id: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen', provider: 'Gemini Online', badge: 'Online + Web' },
  { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite', provider: 'Gemini Online', badge: 'Rápido' },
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

  const modelList =
    availableModels && availableModels.length > 0
      ? availableModels.map((m) => ({
          id: m.id,
          label: m.label,
          provider: m.provider,
          badge: m.effort,
        }))
      : AVAILABLE_MODELS;

  const activeModelObj = modelList.find((m) => m.id === selectedModel);

  return (
    <header
      className="openbot-chat-header"
      style={{
        height: 'calc(var(--topbar-height) - 4px)',
        margin: '10px 16px 0',
        padding: '0 14px',
        background: 'var(--topbar-glass-bg, rgba(18,22,32,0.80))',
        backdropFilter: 'blur(20px) saturate(180%)',
        WebkitBackdropFilter: 'blur(20px) saturate(180%)',
        border: '1px solid var(--topbar-glass-border, rgba(255,255,255,0.09))',
        borderRadius: '16px',
        boxShadow: 'var(--topbar-glass-shadow, 0 4px 28px rgba(0,0,0,0.30))',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexShrink: 0,
        gap: '10px',
        zIndex: 60,
        position: 'relative',
      }}
    >
      {/* Esquerda: Toggle Rail + Abas de Conversa */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
        <button
          type="button"
          onClick={onToggleRail}
          className={`btn btn-ghost btn-icon-sm ${isRailOpen ? 'is-active' : ''}`}
          title={isRailOpen ? 'Ocultar lista de conversas' : 'Mostrar lista de conversas'}
          aria-label="Alternar lista de conversas"
        >
          <PanelLeft size={16} />
        </button>

        <div style={{ width: '1px', height: '18px', backgroundColor: 'var(--border-color)' }} />

        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0, flex: 1 }}>
          <div
            role="tablist"
            aria-label="Abas de conversa"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              overflowX: 'auto',
              minWidth: 0,
              flex: 1,
            }}
          >
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            return (
              <div
                key={tab.id}
                role="tab"
                tabIndex={0}
                aria-selected={isActive}
                onClick={() => onSelectTab(tab.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectTab(tab.id);
                  }
                }}
                className={`openbot-tab-pill ${isActive ? 'is-active' : ''}`}
              >
                <span
                  style={{
                    maxWidth: '140px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {tab.title}
                </span>

                {tabs.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    className="btn btn-ghost btn-icon-sm"
                    title="Fechar aba"
                    aria-label={`Fechar aba ${tab.title}`}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            );
          })}

          </div>
          <button
            type="button"
            onClick={onNewTab}
            className="btn btn-ghost btn-icon-sm"
            title="Nova aba de conversa"
            aria-label="Nova aba de conversa"
          >
            <Plus size={14} />
          </button>
        </div>

        {activeStudioProjectName && (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '3px 8px',
              borderRadius: '6px',
              backgroundColor: 'var(--accent-soft)',
              border: '1px solid var(--border-accent)',
              fontSize: '0.73rem',
              color: 'var(--text-primary)',
              flexShrink: 0,
            }}
          >
            <FolderKanban size={12} color="var(--accent-light)" />
            <span style={{ fontWeight: 600 }}>{activeStudioProjectName}</span>
            {onClearStudioProject && (
              <button
                type="button"
                onClick={onClearStudioProject}
                className="btn btn-ghost btn-icon-sm"
                aria-label="Sair do Projeto do Estúdio ativo"
              >
                <X size={11} />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Direita: Ferramentas enxutas sem duplicação com o menu + do compositor */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
        {onToggleCompare && (
          <button
            type="button"
            data-testid="toggle-compare-models-btn"
            onClick={onToggleCompare}
            aria-pressed={compareMode}
            className={`btn btn-sm ${compareMode ? 'btn-primary' : 'btn-ghost'}`}
            title="Comparar 2 modelos lado a lado"
          >
            <Columns2 size={14} />
            <span className="hide-mobile">Comparar</span>
          </button>
        )}

        {onOpenPromptLibrary && (
          <button
            type="button"
            data-testid="open-prompt-library-btn"
            onClick={onOpenPromptLibrary}
            className="btn btn-ghost btn-sm"
            title="Abrir Biblioteca de Prompts versionada (/prompt)"
          >
            <BookMarked size={14} />
            <span className="hide-mobile">Prompts</span>
          </button>
        )}

        {onOpenArtifactStudio && (
          <button
            type="button"
            data-testid="open-artifact-studio-btn"
            onClick={onOpenArtifactStudio}
            className="btn btn-ghost btn-sm"
            title="Abrir Canvas de Artefatos"
          >
            <Sparkles size={14} color="var(--accent-light)" />
            <span className="hide-mobile">Artefatos</span>
          </button>
        )}

        {onToggleWorkspace && (
          <button
            type="button"
            data-testid="chat-toggle-workspace-btn"
            onClick={onToggleWorkspace}
            aria-pressed={workspaceOpen}
            className={`btn btn-sm ${workspaceOpen ? 'btn-primary' : 'btn-ghost'}`}
            title="Abrir painel ao vivo de execução e checkpoints"
          >
            <PanelRight size={14} />
            <span className="hide-mobile">Workspace</span>
            {(workspaceRunning || workspaceStepCount > 0 || recoverableRunsCount > 0) && (
              <span className="tabular-nums" style={{ fontSize: '0.7rem', fontWeight: 700, opacity: 0.85 }}>
                · {workspaceRunning ? 'Ao vivo' : recoverableRunsCount > 0 ? `${recoverableRunsCount}!` : workspaceStepCount}
              </span>
            )}
          </button>
        )}

        {onToggleSessionSettings && (
          <button
            type="button"
            data-testid="toggle-session-settings-btn"
            onClick={onToggleSessionSettings}
            aria-pressed={sessionSettingsOpen}
            className={`btn btn-icon-sm ${sessionSettingsOpen || hasCustomSettings ? 'btn-secondary is-active' : 'btn-ghost'}`}
            title="Ajustes da sessão (ThinkingLevel, memória e system prompt)"
            aria-label="Ajustes da sessão"
          >
            <SlidersHorizontal size={14} />
          </button>
        )}

        {/* Seletor de Modelo */}
        <div ref={dropdownRef} style={{ position: 'relative' }}>
          <button
            type="button"
            data-testid="chat-header-model-btn"
            onClick={() => setModelDropdownOpen((prev) => !prev)}
            className="openbot-model-pill"
            title="Trocar modelo de inteligência artificial"
          >
            <Cpu size={13} color="var(--accent-light)" />
            <span style={{ fontWeight: 500, maxWidth: '150px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {selectedModel === 'auto'
                ? 'Automático'
                : activeModelObj
                  ? activeModelObj.label
                  : selectedModel}
            </span>
            <ChevronDown size={12} color="var(--text-muted)" />
          </button>

          {modelDropdownOpen && (
            <div
              role="presentation"
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'absolute',
                top: '38px',
                right: 0,
                width: '300px',
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-color)',
                borderRadius: 'var(--radius-lg)',
                boxShadow: 'var(--shadow-lg)',
                padding: '8px',
                zIndex: 100,
                display: 'flex',
                flexDirection: 'column',
                gap: '3px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '4px 8px 6px',
                  fontSize: '0.72rem',
                  color: 'var(--text-muted)',
                  fontWeight: 600,
                }}
              >
                <span>Modelos conectados</span>
                <span className="tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                  {modelList.length} ativos
                </span>
              </div>

              <button
                type="button"
                data-testid="chat-header-model-auto"
                onClick={() => {
                  onSelectModel('auto');
                  setModelDropdownOpen(false);
                }}
                className={`btn btn-ghost btn-sm btn-block btn-between ${selectedModel === 'auto' ? 'is-active' : ''}`}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                  <Sparkles size={14} color={selectedModel === 'auto' ? 'var(--accent-light)' : 'var(--text-muted)'} style={{ flexShrink: 0 }} />
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0 }}>
                    <span style={{ fontWeight: selectedModel === 'auto' ? 600 : 500, fontSize: '0.78rem' }}>
                      Automático (Agente)
                    </span>
                    <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                      Usa o modelo configurado em cada agente
                    </span>
                  </div>
                </div>
                {selectedModel === 'auto' && <Check size={14} color="var(--accent-light)" />}
              </button>

              <div style={{ height: '1px', backgroundColor: 'var(--border-subtle)', margin: '3px 0' }} />

              {modelList.map((m) => {
                const isSelected = selectedModel === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      onSelectModel(m.id);
                      setModelDropdownOpen(false);
                    }}
                    className={`btn btn-ghost btn-sm btn-block btn-between ${isSelected ? 'is-active' : ''}`}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                      <Cpu size={14} color={isSelected ? 'var(--accent-light)' : 'var(--text-muted)'} style={{ flexShrink: 0 }} />
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0 }}>
                        <span
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontWeight: isSelected ? 600 : 500,
                            fontSize: '0.78rem',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {m.label}
                        </span>
                        <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{m.provider}</span>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                      <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{m.badge}</span>
                      {isSelected && <Check size={14} color="var(--accent-light)" />}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
