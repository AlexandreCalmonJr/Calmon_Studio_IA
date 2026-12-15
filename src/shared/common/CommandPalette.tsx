import React, { useState, useEffect, useRef } from 'react';
import {
  Search,
  MessageSquare,
  FolderOpen,
  CheckSquare,
  Bot,
  Zap,
  Database,
  Cpu,
  Activity,
  Shield,
  Code2,
  Terminal,
  Settings,
  Sparkles,
  ArrowRight,
  X,
  Server,
  BarChart3,
  Building2,
  Store,
  Workflow,
  Wand2,
  AppWindow,
  GitBranch,
  Smartphone,
  LayoutGrid,
  PanelLeft,
} from 'lucide-react';
import { openWorkspaceRoot, savePonytailLevel } from '../../api';
import { notify } from './Toast';
import { useFocusTrap } from './useFocusTrap';
import styles from './CommandPalette.module.css';

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (tab: string) => void;
  onOpenProfile?: () => void;
  permissions?: string[];
  role?: string;
  principalKind?: string;
  permissionsLoaded?: boolean;
}

interface CommandItem {
  id: string;
  category: 'Navegação' | 'Ações Rápidas' | 'Modo Ponytail' | 'Segurança';
  title: string;
  subtitle?: string;
  icon: React.ElementType;
  iconColor: string;
  badge?: string;
  action: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  onNavigate,
  onOpenProfile,
  permissions = [],
  role,
  principalKind,
  permissionsLoaded = false,
}) => {
  const [search, setSearch] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap({
    isOpen,
    containerRef: panelRef,
    onClose,
    lockBodyScroll: true,
    restoreFocus: true,
  });

  useEffect(() => {
    if (isOpen) {
      setSearch('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [isOpen]);

  const handleOpenExplorer = async () => {
    try {
      notify('A solicitar a abertura da pasta geral no servidor calmon...', 'info');
      await openWorkspaceRoot();
      notify('Pasta geral do workspace aberta no computador do servidor.', 'success');
      onClose();
    } catch (e: any) {
      notify(`Não foi possível abrir a pasta do servidor: ${e.message}`, 'error');
    }
  };

  const handleSetPonytail = async (level: string) => {
    try {
      await savePonytailLevel(level);
      notify(`Modo Ponytail ajustado para '${level.toUpperCase()}'!`, 'success');
      onClose();
    } catch (e: any) {
      notify(`Erro ao alterar Modo Ponytail: ${e.message}`, 'error');
    }
  };

  const commands: CommandItem[] = [
    // 1. Navegação Principal Clean One
    {
      id: 'nav-chat',
      category: 'Navegação',
      title: 'Chat Calmon IA · Maestro',
      subtitle: 'Converse com o Maestro e utilize os agentes e ferramentas disponíveis',
      icon: MessageSquare,
      iconColor: 'var(--accent-color)',
      badge: 'Maestro',
      action: () => {
        onNavigate('chat');
        onClose();
      },
    },
    {
      id: 'nav-overview',
      category: 'Navegação',
      title: 'Visão Geral',
      subtitle: 'Resumo operacional e saúde do sistema',
      icon: Activity,
      iconColor: 'var(--accent-color)',
      action: () => { onNavigate('overview'); onClose(); },
    },
    {
      id: 'nav-creative-studio',
      category: 'Navegação',
      title: 'Estúdio Criativo (Excel, Imagens & Vídeos)',
      subtitle: 'Gerar planilhas .xlsx reais, criar/editar imagens e produzir vídeos curtos',
      icon: Wand2,
      iconColor: 'var(--accent-color)',
      badge: 'Novo',
      action: () => { onNavigate('creative_studio'); onClose(); },
    },
    {
      id: 'nav-app-builder',
      category: 'Navegação',
      title: 'Construtor de Apps (Android & Windows)',
      subtitle: 'Criar aplicativos prontos com prévia ao vivo e pacote .zip (.apk / .exe)',
      icon: AppWindow,
      iconColor: 'var(--accent-color)',
      badge: 'APK/EXE',
      action: () => { onNavigate('app_builder'); onClose(); },
    },
    {
      id: 'nav-github-import',
      category: 'Navegação',
      title: 'Importar Repositório do GitHub',
      subtitle: 'Ler projetos públicos do GitHub e incorporar como Habilidade, Agente ou Conhecimento',
      icon: GitBranch,
      iconColor: 'var(--accent-color)',
      badge: 'GitHub',
      action: () => { onNavigate('github_import'); onClose(); },
    },
    {
      id: 'nav-android-app',
      category: 'Navegação',
      title: 'App Mobile Android (QR Code, APK & Play Store)',
      subtitle: 'Parear celular por QR Code, gerir dispositivos e baixar projeto Android (.zip)',
      icon: Smartphone,
      iconColor: 'var(--accent-color)',
      badge: 'Android',
      action: () => { onNavigate('android_app'); onClose(); },
    },
    {
      id: 'nav-brain-server',
      category: 'Navegação',
      title: 'Cérebros & Servidor Dual-Mode (Local SQLite / Docker)',
      subtitle: 'Alternar entre múltiplos cérebros, exportar .calmon-pack e baixar Docker Compose + SQLite (.zip)',
      icon: Server,
      iconColor: 'var(--accent-color)',
      badge: 'Multi-Brain',
      action: () => { onNavigate('brain_server'); onClose(); },
    },
    {
      id: 'nav-approvals',
      category: 'Navegação',
      title: 'Central de Aprovações',
      subtitle: 'Revise operações que aguardam autorização',
      icon: CheckSquare,
      iconColor: 'var(--warning-color)',
      action: () => { onNavigate('approvals'); onClose(); },
    },
    {
      id: 'nav-design',
      category: 'Navegação',
      title: 'Design Studio',
      subtitle: 'Criação e revisão de interfaces',
      icon: Sparkles,
      iconColor: 'var(--accent-color)',
      action: () => { onNavigate('design'); onClose(); },
    },
    {
      id: 'nav-office',
      category: 'Navegação',
      title: 'Escritório Virtual',
      subtitle: 'Visão 2.5D dos agentes e departamentos registados',
      icon: Building2,
      iconColor: 'var(--warning-color)',
      action: () => {
        onNavigate('office');
        onClose();
      },
    },
    {
      id: 'nav-workspace',
      category: 'Navegação',
      title: 'Projetos (Workspace Físico)',
      subtitle: 'Gerencie pastas e códigos criados fisicamente no disco do seu PC',
      icon: FolderOpen,
      iconColor: 'var(--success-color)',
      action: () => {
        onNavigate('workspace');
        onClose();
      },
    },
    {
      id: 'nav-models',
      category: 'Navegação',
      title: 'Modelos & Cofre de Chaves (KeyVault)',
      subtitle: 'Cadastre múltiplas chaves (Groq, Gemini, DeepSeek, OpenAI) e gerencie modelos',
      icon: Cpu,
      iconColor: 'var(--accent-color)',
      badge: 'KeyVault',
      action: () => {
        onNavigate('models');
        onClose();
      },
    },
    {
      id: 'nav-coding',
      category: 'Navegação',
      title: 'Coding Agent (Terminal & Código)',
      subtitle: 'Agente autônomo com ferramentas de arquivo, busca e execução no terminal',
      icon: Code2,
      iconColor: 'var(--info-color)',
      badge: 'Terminal',
      action: () => {
        onNavigate('coding');
        onClose();
      },
    },
    {
      id: 'nav-agents',
      category: 'Navegação',
      title: 'Centro de Agentes Especialistas',
      subtitle: 'Gerencie seus agentes instalados, habilidades vinculadas e permissões',
      icon: Bot,
      iconColor: 'var(--purple-text)',
      badge: 'Agentes',
      action: () => {
        onNavigate('agents');
        onClose();
      },
    },
    {
      id: 'nav-vault',
      category: 'Navegação',
      title: 'Base de Conhecimento & RAG',
      subtitle: 'Indexe manuais, PDFs e código com busca semântica local',
      icon: Database,
      iconColor: 'var(--accent-color)',
      badge: 'RAG',
      action: () => {
        onNavigate('knowledge');
        onClose();
      },
    },
    {
      id: 'nav-tasks',
      category: 'Navegação',
      title: 'Fila de Tarefas (Tasks)',
      subtitle: 'Fila autônoma de execução e acompanhamento de planos multi-etapas',
      icon: CheckSquare,
      iconColor: 'var(--accent-color)',
      action: () => {
        onNavigate('tasks');
        onClose();
      },
    },
    {
      id: 'nav-backend-studio',
      category: 'Navegação',
      title: 'Backend & APIs Mock',
      subtitle: 'Simulador de endpoints HTTP com latência e playground SQL',
      icon: Server,
      iconColor: 'var(--accent-color)',
      badge: 'Mock',
      action: () => {
        onNavigate('backend_studio');
        onClose();
      },
    },
    {
      id: 'nav-quality',
      category: 'Navegação',
      title: 'Qualidade & QA (Testes)',
      subtitle: 'Execução de testes em sandbox, asserções e prevenção de regressões',
      icon: CheckSquare,
      iconColor: 'var(--success-color)',
      badge: 'QA',
      action: () => {
        onNavigate('quality');
        onClose();
      },
    },
    {
      id: 'nav-skills',
      category: 'Navegação',
      title: 'Habilidades (Skills ECC)',
      subtitle: 'Gerenciador de capacidades e extensões para os agentes',
      icon: Zap,
      iconColor: 'var(--warning-color)',
      badge: 'Skills',
      action: () => {
        onNavigate('skills');
        onClose();
      },
    },
    {
      id: 'nav-store',
      category: 'Navegação',
      title: 'Loja de Integrações',
      subtitle: 'Aplicativos, agentes e habilidades conectados ao hub',
      icon: Store,
      iconColor: 'var(--info-color)',
      badge: 'Loja',
      action: () => {
        onNavigate('store');
        onClose();
      },
    },
    {
      id: 'nav-workflows',
      category: 'Navegação',
      title: 'Fluxos de Trabalho',
      subtitle: 'Canvas visual de orquestração de etapas e agentes',
      icon: Workflow,
      iconColor: 'var(--purple-accent)',
      action: () => {
        onNavigate('workflows');
        onClose();
      },
    },
    {
      id: 'nav-usage',
      category: 'Navegação',
      title: 'Uso & Consumo',
      subtitle: 'Tokens, custo acumulado e telemetria de hardware',
      icon: BarChart3,
      iconColor: 'var(--purple-text)',
      action: () => {
        onNavigate('usage');
        onClose();
      },
    },
    {
      id: 'nav-security',
      category: 'Navegação',
      title: 'Segurança & Kill Switch',
      subtitle: 'Isolamento local 127.0.0.1, políticas de acesso e auditoria OWASP',
      icon: Shield,
      iconColor: 'var(--success-color)',
      action: () => {
        onNavigate('security');
        onClose();
      },
    },
    {
      id: 'nav-advisor',
      category: 'Navegação',
      title: 'Hardware Advisor & Telemetria',
      subtitle: 'Monitoramento de recursos locais e diagnóstico de hardware',
      icon: Activity,
      iconColor: 'var(--success-color)',
      action: () => {
        onNavigate('advisor');
        onClose();
      },
    },
    {
      id: 'nav-logs',
      category: 'Navegação',
      title: 'Logs do Servidor',
      subtitle: 'Terminal de eventos do backend FastAPI em tempo real',
      icon: Terminal,
      iconColor: 'var(--text-secondary)',
      action: () => {
        onNavigate('server_logs');
        onClose();
      },
    },
    {
      id: 'nav-executive',
      category: 'Navegação',
      title: 'Relatório Executivo',
      subtitle: 'Relatório e análise do projeto selecionado; ROI global para administradores',
      icon: BarChart3,
      iconColor: 'var(--warning-color)',
      badge: 'Métricas',
      action: () => {
        onNavigate('executive_report');
        onClose();
      },
    },
    {
      id: 'nav-learning',
      category: 'Navegação',
      title: 'Novidades & Ajuda',
      subtitle: 'Changelog da v3.0.1, guias dos 26 especialistas, FAQs e tutoriais',
      icon: Sparkles,
      iconColor: 'var(--accent-color)',
      badge: 'Ajuda',
      action: () => {
        onNavigate('learning');
        onClose();
      },
    },
    {
      id: 'nav-settings',
      category: 'Navegação',
      title: 'Configurações do Sistema',
      subtitle: 'Aparência, servidor FastAPI, SQLite WAL, atalhos e pareamento mobile',
      icon: Settings,
      iconColor: 'var(--text-muted)',
      badge: 'Ajustes',
      action: () => {
        onNavigate('settings');
        onClose();
      },
    },

    // 2. Ações Rápidas
    {
      id: 'act-explorer',
      category: 'Ações Rápidas',
      title: 'Abrir Pasta Geral do Workspace',
      subtitle: 'Abre a pasta no computador que executa o servidor calmon',
      icon: FolderOpen,
      iconColor: 'var(--success-color)',
      action: handleOpenExplorer,
    },
    {
      id: 'act-debate',
      category: 'Ações Rápidas',
      title: 'Iniciar Mesa Redonda de Consenso',
      subtitle: 'Convoque os especialistas técnicos para deliberar uma arquitetura no chat',
      icon: Bot,
      iconColor: 'var(--warning-color)',
      badge: 'Consenso',
      action: () => {
        onNavigate('chat');
        notify('Mesa Redonda: digite seu desafio no chat!', 'info');
        onClose();
      },
    },
    {
      id: 'act-launchpad',
      category: 'Ações Rápidas',
      title: 'Abrir Launchpad (Grade de Módulos)',
      subtitle: 'Visualizar todos os módulos e personalizar favoritos do Dock (Ctrl+Shift+L)',
      icon: LayoutGrid,
      iconColor: 'var(--accent-color)',
      badge: 'Launchpad',
      action: () => {
        window.dispatchEvent(new CustomEvent('calmon:toggle-launchpad'));
        onClose();
      },
    },
    {
      id: 'act-toggle-sidebar-hidden',
      category: 'Ações Rápidas',
      title: 'Alternar Modo Dock Puro (Mostrar/Ocultar Sidebar)',
      subtitle: 'Oculta ou restaura a barra lateral esquerda flutuante',
      icon: PanelLeft,
      iconColor: 'var(--accent-light)',
      badge: 'Layout',
      action: () => {
        window.dispatchEvent(new CustomEvent('calmon:toggle-sidebar-hidden'));
        onClose();
      },
    },
    {
      id: 'act-settings',
      category: 'Ações Rápidas',
      title: 'Perfil e Preferências',
      subtitle: 'Consulte o perfil e ajuste as preferências locais disponíveis',
      icon: Settings,
      iconColor: 'var(--accent-color)',
      action: () => {
        if (onOpenProfile) onOpenProfile();
        onClose();
      },
    },

    // 3. Modo Ponytail
    {
      id: 'pt-senior',
      category: 'Modo Ponytail',
      title: 'Ativar Modo Ponytail Sênior (Padrão Recomendado)',
      subtitle: 'Aplica a Escada da Preguiça Técnica: YAGNI, DRY e bibliotecas nativas',
      icon: Sparkles,
      iconColor: 'var(--success-color)',
      badge: 'Sênior',
      action: () => handleSetPonytail('senior'),
    },
    {
      id: 'pt-ultra',
      category: 'Modo Ponytail',
      title: 'Ativar Modo Ponytail Ultra (Minimalista Radical)',
      subtitle: 'Zero dependências externas, menor boilerplate possível',
      icon: Code2,
      iconColor: 'var(--success-color)',
      badge: 'Ultra',
      action: () => handleSetPonytail('ultra'),
    },
    {
      id: 'pt-off',
      category: 'Modo Ponytail',
      title: 'Desativar Modo Ponytail (Criação Livre)',
      subtitle: 'Retorna ao comportamento padrão de código sem restrições estritas',
      icon: X,
      iconColor: 'var(--danger-color)',
      badge: 'Off',
      action: () => handleSetPonytail('off'),
    },
  ];

  const hasPermission = (permission: string) =>
    permissionsLoaded && (permissions.includes('*') || permissions.includes(permission));
  const isAdmin = principalKind === 'human' && role === 'admin';
  const commandPermissions: Record<string, string> = {
    'nav-chat': 'chat:read', 'nav-overview': 'system:read', 'nav-approvals': 'approvals:read',
    'nav-design': 'studios:read', 'nav-office': 'agents:read', 'nav-workspace': 'workspace:read',
    'nav-models': 'models:read', 'nav-coding': 'coding:read', 'nav-agents': 'agents:read',
    'nav-vault': 'knowledge:read', 'nav-tasks': 'tasks:read', 'nav-backend-studio': 'studios:read',
    'nav-quality': 'studios:read', 'nav-skills': 'skills:read', 'nav-security': 'security:read',
    'nav-executive': 'studios:read', 'nav-learning': 'profile:read', 'nav-settings': 'profile:read',
    'act-explorer': 'workspace:write', 'act-debate': 'chat:use',
    'act-settings': 'profile:read',
  };
  const adminOnlyCommands = new Set(['nav-advisor', 'nav-logs', 'pt-senior', 'pt-ultra', 'pt-off']);

  // Filtra comandos pela permissão efetiva e pela pesquisa.
  const filtered = commands.filter((cmd) => {
    if (!permissionsLoaded) return false;
    if (adminOnlyCommands.has(cmd.id) && !isAdmin) return false;
    const requiredPermission = commandPermissions[cmd.id];
    if (requiredPermission && !hasPermission(requiredPermission)) return false;
    const q = search.toLowerCase();
    return (
      cmd.title.toLowerCase().includes(q) ||
      (cmd.subtitle && cmd.subtitle.toLowerCase().includes(q)) ||
      cmd.category.toLowerCase().includes(q)
    );
  });

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent?.stopPropagation?.();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev < filtered.length - 1 ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : filtered.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filtered[selectedIndex]) {
        filtered[selectedIndex].action();
      }
    }
  };

  if (!isOpen) return null;

  return (
    <div
      role="presentation"
      className={styles.overlay}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Paleta de comandos"
        tabIndex={-1}
        className={styles.panel}
      >
        {/* Barra de Busca Superior Clean One */}
        <div className={styles.searchBar}>
          <Search size={18} color="var(--accent-color)" className={styles.searchIcon} />
          <input
            ref={inputRef}
            type="text"
            value={search}
            onKeyDown={handleKeyDown}
            onChange={(e) => {
              setSearch(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder="Digite um comando, especialista ou tela (ex: escritório, chat, projetos, chaves)..."
            className={styles.searchInput}
          />
          <kbd className={styles.escKey}>
            ESC
          </kbd>
        </div>

        {/* Lista de Resultados */}
        <div className={styles.list}>
          {filtered.length === 0 ? (
            <div className={styles.empty}>
              <p className={styles.emptyTitle}>Nenhum comando encontrado para &quot;{search}&quot;</p>
              <p className={styles.emptyHint}>Tente termos como &quot;escritório&quot;, &quot;projetos&quot;, &quot;chat&quot; ou &quot;chaves&quot;.</p>
            </div>
          ) : (
            filtered.map((cmd, idx) => {
              const isSelected = idx === selectedIndex;
              const Icon = cmd.icon;

              return (
                <div
                  key={cmd.id}
                  role="button"
                  tabIndex={0}
                  data-selected={isSelected}
                  onClick={() => cmd.action()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      cmd.action();
                    }
                  }}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className={styles.item}
                >
                  <div className={styles.itemMain}>
                    <div
                      className={styles.itemIcon}
                      style={{ color: isSelected ? undefined : cmd.iconColor }}
                    >
                      <Icon size={15} />
                    </div>
                    <div className={styles.itemText}>
                      <div className={styles.itemTitleRow}>
                        <span className={styles.itemTitle}>
                          {cmd.title}
                        </span>
                        {cmd.badge && (
                          <span className={styles.itemBadge}>
                            {cmd.badge}
                          </span>
                        )}
                      </div>
                      {cmd.subtitle && (
                        <p className={styles.itemSubtitle}>
                          {cmd.subtitle}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className={styles.itemMeta}>
                    <span className={styles.itemCategory}>
                      {cmd.category}
                    </span>
                    {isSelected && <ArrowRight size={13} color="var(--accent-color)" />}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Rodapé Clean One com Dicas de Atalhos */}
        <div className={styles.footer}>
          <div className={styles.footerHints}>
            <span>↑↓ Navegar</span>
            <span>↵ Abrir</span>
            <span>ESC Fechar</span>
          </div>
          <span className={styles.footerBrand}>Calmon Studio Spotlight</span>
        </div>
      </div>
    </div>
  );
};
