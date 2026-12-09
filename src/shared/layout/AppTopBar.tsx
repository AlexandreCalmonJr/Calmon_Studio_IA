import React from 'react';
import {
  CircleHelp,
  Monitor,
  Moon,
  PanelBottom,
  PanelLeft,
  Plus,
  Search,
  ShieldAlert,
  Sparkles,
  Sun,
} from 'lucide-react';
import { DynamicIsland } from '../navigation/DynamicIsland';
import { LaunchpadGlyph } from '../navigation/NavIcon';
import type { SystemResourceUsage } from '../../services/api/system';
import type { ThemeMode } from '../../services/system/themeEngine';
import { Button } from '../../components/ui';

export interface AppTopBarProps {
  isSidebarHidden: boolean;
  onToggleSidebar: () => void;
  isSimpleMode: boolean;
  launchpadOpen: boolean;
  onToggleLaunchpad: () => void;
  activeMeta: { section: string; title: string };
  showDynamicIsland: boolean;
  systemResources: SystemResourceUsage | null;
  onOpenVoiceHud: () => void;
  onOpenCommandPalette: () => void;
  pendingApprovalsCount: number;
  onNavigate: (tab: any) => void;
  onNewChat: () => void;
  showAgentDock: boolean;
  onToggleAgentDock: () => void;
  themeMode: ThemeMode;
  themeQuickLabel: string;
  onCycleTheme: () => void;
  avatarText: string;
  onOpenProfileModal: () => void;
}

export const AppTopBar: React.FC<AppTopBarProps> = ({
  isSidebarHidden,
  onToggleSidebar,
  isSimpleMode,
  launchpadOpen,
  onToggleLaunchpad,
  activeMeta,
  showDynamicIsland,
  systemResources,
  onOpenVoiceHud,
  onOpenCommandPalette,
  pendingApprovalsCount,
  onNavigate,
  onNewChat,
  showAgentDock,
  onToggleAgentDock,
  themeMode,
  themeQuickLabel,
  onCycleTheme,
  avatarText,
  onOpenProfileModal,
}) => (
  <header className="calmon-topbar">
    {/* Esquerda: Toggle Sidebar + Launchpad + Breadcrumb Contextual */}
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
      <Button
        type="button"
        onClick={onToggleSidebar}
        variant="ghost"
        size="sm"
        className={`ds-btn--icon ${isSidebarHidden ? 'is-active' : ''}`}
        title={isSidebarHidden ? 'Mostrar barra lateral (Ctrl+B)' : 'Alternar barra lateral (Ctrl+B)'}
        aria-label={isSidebarHidden ? 'Mostrar barra lateral' : 'Alternar barra lateral'}
      >
        <PanelLeft size={16} />
      </Button>

      {(!isSimpleMode || isSidebarHidden) && (
        <Button
          type="button"
          onClick={onToggleLaunchpad}
          variant="ghost"
          size="sm"
          className={`ds-btn--icon ${launchpadOpen ? 'is-active' : ''}`}
          title="Abrir Launchpad de Módulos (Ctrl+Shift+L)"
          aria-label="Abrir Launchpad de Módulos"
          aria-pressed={launchpadOpen}
        >
          <LaunchpadGlyph size={16} />
        </Button>
      )}

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          fontSize: '0.84rem',
          minWidth: 0,
        }}
      >
        <span
          className="hide-mobile ds-badge ds-badge--accent"
          title="Calmon IA — Calmon Core"
        >
          CALMON CORE
        </span>
        <span className="hide-mobile calmon-topbar-hide-narrow" style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
          {activeMeta.section}
        </span>
        <span className="hide-mobile calmon-topbar-hide-narrow" style={{ color: 'var(--border-hover)' }}>
          /
        </span>
        <span
          style={{
            color: 'var(--text-primary)',
            fontWeight: 600,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {activeMeta.title}
        </span>
      </div>
    </div>

    {/* Direita: Telemetria Inline (DynamicIsland), Comando Ctrl+K, Ação Principal, Perfil */}
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
      {showDynamicIsland && !isSimpleMode && (
        <div className="hide-mobile calmon-topbar-hide-tablet">
          <DynamicIsland
            variant="inline"
            activeAgentName="Calmon Studio"
            systemStatus={{
              cpu: systemResources?.cpu_percent ?? null,
              memory: systemResources?.ram_percent ?? null,
            }}
            onOpenVoice={onOpenVoiceHud}
          />
        </div>
      )}

      <Button
        type="button"
        onClick={onOpenCommandPalette}
        variant="secondary"
        size="sm"
        title="Paleta de Comandos (Ctrl+K)"
      >
        <Search size={13} />
        <span className="hide-mobile calmon-topbar-hide-narrow">Buscar...</span>
        <kbd
          className="hide-mobile calmon-topbar-hide-tablet"
          style={{
            marginLeft: '4px',
            backgroundColor: 'var(--bg-secondary)',
            border: '1px solid var(--border-color)',
            padding: '1px 5px',
            borderRadius: '4px',
            fontSize: '0.68rem',
            color: 'var(--text-muted)',
          }}
        >
          Ctrl K
        </kbd>
      </Button>

      {pendingApprovalsCount > 0 && !isSimpleMode && (
        <Button
          type="button"
          onClick={() => onNavigate('approvals')}
          variant="ghost"
          size="sm"
          className="ds-btn--badge-warning tabular-nums"
          title="Aprovações pendentes"
        >
          <ShieldAlert size={13} />
          <span>{pendingApprovalsCount}</span>
        </Button>
      )}

      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="hide-mobile"
        title="Abrir Modo Assistente (Núcleo C)"
        aria-label="Abrir Modo Assistente"
        onClick={() => onNavigate('assistant')}
      >
        <Sparkles size={14} />
        <span className="calmon-topbar-hide-narrow">Assistente</span>
      </Button>

      <Button
        type="button"
        variant="primary"
        size="sm"
        className="hide-mobile"
        title="Novo chat"
        aria-label="Novo chat"
        onClick={onNewChat}
      >
        <Plus size={14} />
        <span className="calmon-topbar-hide-narrow">Novo chat</span>
      </Button>

      {!isSimpleMode && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={`ds-btn--icon hide-mobile ${showAgentDock ? 'is-active' : ''}`}
          onClick={onToggleAgentDock}
          title={showAgentDock ? 'Ocultar Dock macOS' : 'Mostrar Dock macOS'}
          aria-label={showAgentDock ? 'Ocultar Dock macOS' : 'Mostrar Dock macOS'}
          aria-pressed={showAgentDock}
        >
          <PanelBottom size={16} />
        </Button>
      )}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="ds-btn--icon"
        onClick={onCycleTheme}
        data-theme-quick-toggle="true"
        title={themeQuickLabel}
        aria-label={themeQuickLabel}
      >
        {themeMode === 'friendly_light' ? (
          <Sun size={16} />
        ) : themeMode === 'auto' ? (
          <Monitor size={16} />
        ) : (
          <Moon size={16} />
        )}
      </Button>

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="ds-btn--icon"
        onClick={() => onNavigate('learning')}
        title="Ajuda contextual e tutoriais"
        aria-label="Abrir ajuda contextual"
      >
        <CircleHelp size={16} />
      </Button>

      <Button
        type="button"
        onClick={onOpenProfileModal}
        aria-label="Perfil do usuário"
        variant="secondary"
        size="sm"
        className="ds-btn--icon"
        title="Perfil e Configurações"
      >
        {avatarText}
      </Button>
    </div>
  </header>
);
