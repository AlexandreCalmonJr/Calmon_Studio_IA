import React, { useEffect, useState } from 'react';
import { Palette } from 'lucide-react';
import { Alert, Button, Select, Switch } from '../../../components/ui';
import { FormField, Grid, PageHeader, Section, Toolbar } from '../../../components/ui/layout';
import { notify } from '../../../shared/common/Toast';
import { getAccountStorageKey } from '../../../services/security/accountScope';
import {
  ACCENT_CATALOG,
  THEME_CATALOG,
  THEME_CHANGED_EVENT,
  loadThemePreferences,
  resolveEffectiveTheme,
  getSystemPrefersDark,
  saveAndApplyThemePreferences,
  type AccentColor,
  type ThemeMode,
  type UiDensity,
} from '../../../services/system/themeEngine';
import {
  SIDEBAR_HIDDEN_UPDATED_EVENT,
  loadSidebarHidden,
  saveSidebarHidden,
} from '../../../services/system/navigationShell';
import styles from './AppearanceSection.module.css';

export const AppearanceSection: React.FC = () => {
  const initialThemePrefs = loadThemePreferences();
  const [themeMode, setThemeMode] = useState<ThemeMode>(initialThemePrefs.themeMode);
  const [accentColor, setAccentColor] = useState<AccentColor>(initialThemePrefs.accentColor);
  const [uiDensity, setUiDensity] = useState<UiDensity>(initialThemePrefs.uiDensity);
  const [glassmorphism, setGlassmorphism] = useState<boolean>(initialThemePrefs.glassmorphism);
  const [smoothAnimations, setSmoothAnimations] = useState<boolean>(initialThemePrefs.smoothAnimations);
  const [railAgentsMode, setRailAgentsMode] = useState<'auto' | 'always' | 'never'>(() => {
    try {
      const saved = localStorage.getItem(getAccountStorageKey('calmon_rail_agents_mode')) as any;
      return saved && ['auto', 'always', 'never'].includes(saved) ? saved : 'auto';
    } catch {
      return 'auto';
    }
  });

  const [dynamicIslandEnabled, setDynamicIslandEnabled] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem(getAccountStorageKey('calmon_pref_dynamic_island'));
      return v !== null ? v !== 'false' : true;
    } catch {
      return true;
    }
  });
  const [agentDockEnabled, setAgentDockEnabled] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem(getAccountStorageKey('calmon_pref_agent_dock'));
      return v !== null ? v !== 'false' : true;
    } catch {
      return true;
    }
  });
  const [sidebarHiddenPref, setSidebarHiddenPref] = useState<boolean>(() => loadSidebarHidden());

  useEffect(() => {
    const syncTheme = () => {
      const latest = loadThemePreferences();
      setThemeMode(latest.themeMode);
      setAccentColor(latest.accentColor);
      setUiDensity(latest.uiDensity);
      setGlassmorphism(latest.glassmorphism);
      setSmoothAnimations(latest.smoothAnimations);
    };
    const syncLayout = () => {
      try {
        const dockVal = localStorage.getItem(getAccountStorageKey('calmon_pref_agent_dock'));
        setAgentDockEnabled(dockVal !== null ? dockVal !== 'false' : true);
      } catch {}
      setSidebarHiddenPref(loadSidebarHidden());
    };
    window.addEventListener(THEME_CHANGED_EVENT, syncTheme);
    window.addEventListener('calmon_ui_preferences_changed', syncLayout);
    window.addEventListener(SIDEBAR_HIDDEN_UPDATED_EVENT, syncLayout);
    return () => {
      window.removeEventListener(THEME_CHANGED_EVENT, syncTheme);
      window.removeEventListener('calmon_ui_preferences_changed', syncLayout);
      window.removeEventListener(SIDEBAR_HIDDEN_UPDATED_EVENT, syncLayout);
    };
  }, []);

  const updateThemePref = (
    patch: Partial<{
      themeMode: ThemeMode;
      accentColor: AccentColor;
      uiDensity: UiDensity;
      glassmorphism: boolean;
      smoothAnimations: boolean;
    }>,
    toastMessage?: string,
  ) => {
    const { preferences } = saveAndApplyThemePreferences(patch);
    setThemeMode(preferences.themeMode);
    setAccentColor(preferences.accentColor);
    setUiDensity(preferences.uiDensity);
    setGlassmorphism(preferences.glassmorphism);
    setSmoothAnimations(preferences.smoothAnimations);
    if (toastMessage) notify(toastMessage, 'success');
  };

  const handleToggleIsland = () => {
    const nextVal = !dynamicIslandEnabled;
    setDynamicIslandEnabled(nextVal);
    try {
      localStorage.setItem(getAccountStorageKey('calmon_pref_dynamic_island'), String(nextVal));
      window.dispatchEvent(new Event('calmon_ui_preferences_changed'));
    } catch {}
    notify(`Dynamic Island ${nextVal ? 'ativada' : 'ocultada'}.`, 'info');
  };

  const handleToggleDock = () => {
    const nextVal = !agentDockEnabled;
    setAgentDockEnabled(nextVal);
    try {
      localStorage.setItem(getAccountStorageKey('calmon_pref_agent_dock'), String(nextVal));
      window.dispatchEvent(new Event('calmon_ui_preferences_changed'));
    } catch {}
    notify(`Dock macOS ${nextVal ? 'ativado' : 'ocultado'}.`, 'info');
  };

  const handleToggleSidebarHiddenPref = () => {
    const nextVal = saveSidebarHidden(!sidebarHiddenPref);
    setSidebarHiddenPref(nextVal);
    notify(
      nextVal
        ? 'Modo Dock Puro ativado (barra lateral oculta).'
        : 'Barra lateral flutuante restaurada.',
      'info',
    );
  };

  const handleRailAgentsModeChange = (mode: 'auto' | 'always' | 'never') => {
    setRailAgentsMode(mode);
    try {
      localStorage.setItem(getAccountStorageKey('calmon_rail_agents_mode'), mode);
      window.dispatchEvent(new Event('calmon_rail_agents_mode_changed'));
    } catch {}
    notify(
      `Modo de especialistas definido para: ${
        mode === 'auto' ? 'Automático' : mode === 'always' ? 'Seção Separada' : 'Modo Limpo'
      }`,
      'info',
    );
  };

  const themePreviewStyle = (previewBg: string, previewCard: string): React.CSSProperties =>
    ({
      '--theme-preview-bg': previewBg,
      '--theme-preview-card': previewCard,
    }) as React.CSSProperties;

  return (
    <>
      <PageHeader
        icon={<Palette size={18} aria-hidden />}
        title="Aparência e Tema Dinâmico"
        subtitle="Personalize o tema, a cor de destaque, a densidade e os efeitos visuais em tempo real em todas as páginas."
      />

      <Alert tone="success" title="Tema dinâmico ativo">
        Todas as alterações abaixo são aplicadas instantaneamente em toda a plataforma e salvas
        automaticamente neste navegador.
        {themeMode === 'auto' && (
          <>
            {' '}
            O modo automático detectou{' '}
            <strong>
              {resolveEffectiveTheme('auto', getSystemPrefersDark()) === 'friendly_light'
                ? 'Claro Amigável'
                : 'Obsidian Studio'}
            </strong>{' '}
            pelo seu sistema operacional.
          </>
        )}
      </Alert>

      <Section title="Tema do Sistema" subtitle="Escolha a identidade visual base da interface.">
        <div className={styles.choiceGrid}>
          {THEME_CATALOG.map((t) => (
            <button
              key={t.id}
              type="button"
              data-theme-choice={t.id}
              onClick={() => updateThemePref({ themeMode: t.id }, `Tema alterado para ${t.shortLabel}.`)}
              className={styles.choiceCard}
              aria-pressed={themeMode === t.id}
              style={themePreviewStyle(t.previewBg, t.previewCard)}
            >
              <span className={styles.choiceTop}>
                <span className={styles.choiceName}>{t.name}</span>
                <span className={styles.previewSwatch} aria-hidden="true">
                  <span className={styles.previewCard} />
                </span>
              </span>
              <span className={styles.choiceDesc}>{t.desc}</span>
            </button>
          ))}
        </div>
      </Section>

      <Section title="Cor de Destaque (Accent)" subtitle="Usada em ações primárias, foco e estados ativos.">
        <Toolbar label="Cor de destaque">
          {ACCENT_CATALOG.map((c) => (
            <Button
              key={c.id}
              type="button"
              data-accent-choice={c.id}
              onClick={() => updateThemePref({ accentColor: c.id }, `Cor de destaque: ${c.name}.`)}
              variant={accentColor === c.id ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={accentColor === c.id}
            >
              <span
                aria-hidden="true"
                className={styles.accentDot}
                style={{ '--accent-swatch': c.hex } as React.CSSProperties}
              />
              <span>{c.name}</span>
            </Button>
          ))}
        </Toolbar>
      </Section>

      <Section title="Superfície, Painéis & Densidade" subtitle="Controles de exibição do shell e do conforto visual.">
        <div className={styles.rows}>
          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Exibir Dynamic Island</span>
              <span className={styles.rowDesc}>
                Cápsula superior com estado operacional e telemetria rápida.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch checked={dynamicIslandEnabled} onChange={handleToggleIsland} aria-label="Exibir Dynamic Island" />
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Exibir Dock Flutuante macOS</span>
              <span className={styles.rowDesc}>
                Dock centralizado no rodapé com Launchpad, favoritos e atalhos para especialistas.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch checked={agentDockEnabled} onChange={handleToggleDock} aria-label="Exibir Dock Flutuante macOS" />
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Ocultar Barra Lateral (Modo Dock Puro)</span>
              <span className={styles.rowDesc}>
                Navegue exclusivamente pelo Dock flutuante e pelo Launchpad sem barra lateral esquerda.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={sidebarHiddenPref}
                onChange={handleToggleSidebarHiddenPref}
                aria-label="Ocultar Barra Lateral (Modo Dock Puro)"
              />
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Desfoque Glassmorphism</span>
              <span className={styles.rowDesc}>
                Aplica translucidez sutil em janelas modais e sobreposições.
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={glassmorphism}
                onChange={(next) => updateThemePref({ glassmorphism: next })}
                aria-label="Desfoque Glassmorphism"
              />
            </div>
          </div>

          <div className={styles.row}>
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>Animações Suaves</span>
              <span className={styles.rowDesc}>
                Habilita transições sutis entre painéis e micro-interações (desative para movimento reduzido).
              </span>
            </div>
            <div className={styles.rowControl}>
              <Switch
                checked={smoothAnimations}
                onChange={(next) => updateThemePref({ smoothAnimations: next })}
                aria-label="Animações Suaves"
              />
            </div>
          </div>
        </div>

        <Grid minItemWidth="panel" gap="md">
          <FormField
            id="appearance-rail-agents"
            label="Especialistas na Barra Lateral do Chat"
            hint="Controla como os atalhos dos seus agentes ativos aparecem na barra lateral do Chat."
          >
            <Select
              id="appearance-rail-agents"
              value={railAgentsMode}
              onChange={(e) => handleRailAgentsModeChange(e.target.value as 'auto' | 'always' | 'never')}
            >
              <option value="auto">Automático (Ocultar ao ter conversas)</option>
              <option value="always">Seção Separada (Abaixo de conversas)</option>
              <option value="never">Modo Limpo (Não exibir especialistas)</option>
            </Select>
          </FormField>

          <FormField
            id="appearance-density"
            label="Densidade da Interface"
            hint="Controla o espaçamento entre cards, tabelas e blocos de todas as páginas."
          >
            <Select
              id="appearance-density"
              value={uiDensity}
              onChange={(e) => updateThemePref({ uiDensity: e.target.value as UiDensity }, 'Densidade atualizada.')}
            >
              <option value="comfortable">Confortável (Amigável)</option>
              <option value="balanced">Equilibrada</option>
              <option value="compact">Compacta (Alta Densidade)</option>
            </Select>
          </FormField>
        </Grid>
      </Section>
    </>
  );
};
