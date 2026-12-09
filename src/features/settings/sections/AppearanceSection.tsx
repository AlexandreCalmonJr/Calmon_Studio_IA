import React, { useEffect, useState } from 'react';
import { Palette } from 'lucide-react';
import { PageHeader } from '../../../shared/layout/PageHeader';
import { Button } from '../../../components/ui';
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
import { renderSettingToggle } from './settingsUiHelpers';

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

  return (
    <>
      <PageHeader
        icon={<Palette size={18} />}
        title="Aparência e Tema Dinâmico"
        subtitle="Personalize o tema, a cor de destaque, a densidade e os efeitos visuais em tempo real em todas as páginas."
      />

      <div className="calmon-callout calmon-callout--success" role="status">
        <strong>Tema dinâmico ativo:</strong> todas as alterações abaixo são aplicadas instantaneamente em toda a plataforma e salvas automaticamente neste navegador.
        {themeMode === 'auto' && (
          <span>
            {' '}
            Modo automático detectou{' '}
            <strong>
              {resolveEffectiveTheme('auto', getSystemPrefersDark()) === 'friendly_light'
                ? 'Claro Amigável'
                : 'Obsidian Studio'}
            </strong>{' '}
            pelo seu sistema operacional.
          </span>
        )}
      </div>

      <section className="calmon-settings-section">
        <h3 className="calmon-settings-section__title">Tema do Sistema</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
          {THEME_CATALOG.map((t) => (
            <button
              key={t.id}
              type="button"
              data-theme-choice={t.id}
              onClick={() => updateThemePref({ themeMode: t.id }, `Tema alterado para ${t.shortLabel}.`)}
              className={`calmon-choice-card ${themeMode === t.id ? 'is-active' : ''}`}
              aria-pressed={themeMode === t.id}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: '10px' }}>
                <span style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-primary)' }}>{t.name}</span>
                <span
                  aria-hidden="true"
                  style={{
                    width: '28px',
                    height: '20px',
                    borderRadius: '6px',
                    background: t.previewBg,
                    border: '1px solid var(--border-hover)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <span
                    style={{
                      width: '12px',
                      height: '8px',
                      borderRadius: '3px',
                      backgroundColor: t.previewCard,
                      border: '1px solid rgba(148,163,184,0.35)',
                    }}
                  />
                </span>
              </div>
              <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>{t.desc}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="calmon-settings-section">
        <h3 className="calmon-settings-section__title">Cor de Destaque (Accent)</h3>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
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
                style={{
                  width: '11px',
                  height: '11px',
                  borderRadius: '50%',
                  backgroundColor: c.hex,
                  border: '1.5px solid rgba(255,255,255,0.7)',
                  flexShrink: 0,
                }}
              />
              <span>{c.name}</span>
            </Button>
          ))}
        </div>
      </section>

      <section className="calmon-settings-section">
        <h3 className="calmon-settings-section__title">Superfície, Painéis & Densidade</h3>
        <div className="calmon-settings-card">
          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">Exibir Dynamic Island</div>
              <div className="calmon-setting-row__desc">
                Cápsula superior com estado operacional e telemetria rápida.
              </div>
            </div>
            <div className="calmon-setting-row__control">
              {renderSettingToggle(dynamicIslandEnabled, handleToggleIsland, 'Exibir Dynamic Island')}
            </div>
          </div>

          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">Exibir Dock Flutuante macOS</div>
              <div className="calmon-setting-row__desc">
                Dock centralizado no rodapé com Launchpad, favoritos e atalhos para especialistas.
              </div>
            </div>
            <div className="calmon-setting-row__control">
              {renderSettingToggle(agentDockEnabled, handleToggleDock, 'Exibir Dock Flutuante macOS')}
            </div>
          </div>

          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">Ocultar Barra Lateral (Modo Dock Puro)</div>
              <div className="calmon-setting-row__desc">
                Navegue exclusivamente pelo Dock flutuante e pelo Launchpad sem barra lateral esquerda.
              </div>
            </div>
            <div className="calmon-setting-row__control">
              {renderSettingToggle(sidebarHiddenPref, handleToggleSidebarHiddenPref, 'Ocultar Barra Lateral (Modo Dock Puro)')}
            </div>
          </div>

          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">Especialistas na Barra Lateral do Chat</div>
              <div className="calmon-setting-row__desc">
                Controla como os atalhos dos seus agentes ativos (incluindo os criados por você) aparecem na barra lateral do Chat.
              </div>
            </div>
            <div className="calmon-setting-row__control">
              <select
                aria-label="Especialistas na Barra Lateral do Chat"
                value={railAgentsMode}
                onChange={(e) => handleRailAgentsModeChange(e.target.value as 'auto' | 'always' | 'never')}
                className="calmon-select"
                style={{ width: 'auto', minWidth: '230px' }}
              >
                <option value="auto">Automático (Ocultar ao ter conversas)</option>
                <option value="always">Seção Separada (Abaixo de conversas)</option>
                <option value="never">Modo Limpo (Não exibir especialistas)</option>
              </select>
            </div>
          </div>

          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">Desfoque Glassmorphism</div>
              <div className="calmon-setting-row__desc">
                Aplica translucidez sutil em janelas modais e sobreposições.
              </div>
            </div>
            <div className="calmon-setting-row__control">
              {renderSettingToggle(
                glassmorphism,
                () => updateThemePref({ glassmorphism: !glassmorphism }),
                'Desfoque Glassmorphism',
              )}
            </div>
          </div>

          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">Animações Suaves</div>
              <div className="calmon-setting-row__desc">
                Habilita transições sutis entre painéis e micro-interações (desative para movimento reduzido).
              </div>
            </div>
            <div className="calmon-setting-row__control">
              {renderSettingToggle(
                smoothAnimations,
                () => updateThemePref({ smoothAnimations: !smoothAnimations }),
                'Animações Suaves',
              )}
            </div>
          </div>

          <div className="calmon-setting-row">
            <div className="calmon-setting-row__info">
              <div className="calmon-setting-row__title">Densidade da Interface</div>
              <div className="calmon-setting-row__desc">
                Controla o espaçamento entre cards, tabelas e blocos de todas as páginas.
              </div>
            </div>
            <div className="calmon-setting-row__control">
              <select
                aria-label="Densidade da Interface"
                value={uiDensity}
                onChange={(e) => updateThemePref({ uiDensity: e.target.value as UiDensity }, 'Densidade atualizada.')}
                className="calmon-select"
                style={{ width: 'auto', minWidth: '200px' }}
              >
                <option value="comfortable">Confortável (Amigável)</option>
                <option value="balanced">Equilibrada</option>
                <option value="compact">Compacta (Alta Densidade)</option>
              </select>
            </div>
          </div>
        </div>
      </section>
    </>
  );
};

