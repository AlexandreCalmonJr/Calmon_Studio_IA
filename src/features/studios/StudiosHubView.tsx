import React, { useEffect, useMemo, useState } from 'react';
import { Search, ArrowUpRight, Layers, Star, Focus } from 'lucide-react';
import { NAV_MODULES_CATALOG, type NavigationModuleItem } from '../../services/system/navigationShell';
import { NavIcon } from '../../shared/navigation/NavIcon';
import {
  fetchStudioPreferences,
  recordStudioVisit,
  toggleStudioFavorite,
} from '../../api';
import type { StudioModulePreferenceItem } from '../../types';
import { notify } from '../../shared/common/Toast';
import { Page, PageHeader, Section, Grid, EmptyState, Toolbar } from '../../components/ui/layout';
import { Button, SearchField, Segmented } from '../../components/ui';
import styles from './StudiosHubView.module.css';

interface StudiosHubViewProps {
  onNavigate: (tabId: string) => void;
  canAccessTab?: (tabId: string) => boolean;
}

interface HubCategory {
  id: string;
  title: string;
  subtitle: string;
  moduleIds: string[];
}

const HUB_CATEGORIES: HubCategory[] = [
  {
    id: 'creation',
    title: 'Criação & Mídia',
    subtitle: 'Planilhas, imagens, vídeos, design visual e escritório interativo',
    moduleIds: ['creative_studio', 'design', 'office', 'app_builder'],
  },
  {
    id: 'engineering',
    title: 'Engenharia & Código',
    subtitle: 'IDE assistida, repositórios, arquitetura, backend e QA',
    moduleIds: ['workspace', 'coding', 'architecture', 'backend_studio', 'quality', 'github_import'],
  },
  {
    id: 'governance',
    title: 'Governança & Dados',
    subtitle: 'Aprovações humanas, segurança OWASP, custos, ROI e auditoria',
    moduleIds: ['approvals', 'security', 'usage', 'executive_report', 'server_logs'],
  },
  {
    id: 'ecosystem',
    title: 'Ecossistema & Dispositivos',
    subtitle: 'Multi-cérebro SQLite, Docker, voz contínua, Android e hardware local',
    moduleIds: ['brain_server', 'companion', 'android_app', 'advisor', 'models', 'skills'],
  },
];

export const StudiosHubView: React.FC<StudiosHubViewProps> = ({
  onNavigate,
  canAccessTab,
}) => {
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [focusMode, setFocusMode] = useState(false);
  const [preferences, setPreferences] = useState<StudioModulePreferenceItem[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetchStudioPreferences()
      .then((list) => {
        if (!cancelled) setPreferences(list);
      })
      .catch(() => {
        // Mantém catálogo padrão se preferências não carregarem
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const prefMap = useMemo(() => {
    const map = new Map<string, StudioModulePreferenceItem>();
    preferences.forEach((p) => map.set(p.module_id, p));
    return map;
  }, [preferences]);

  const moduleById = useMemo(() => {
    const map = new Map<string, NavigationModuleItem>();
    NAV_MODULES_CATALOG.forEach((m) => map.set(m.id, m));
    return map;
  }, []);

  const handleOpenModule = (moduleId: string) => {
    setPreferences((prev) => {
      const existing = prev.find((p) => p.module_id === moduleId);
      const now = new Date().toISOString();
      if (existing) {
        return prev.map((p) =>
          p.module_id === moduleId ? { ...p, open_count: p.open_count + 1, last_opened_at: now } : p
        );
      }
      return [{ module_id: moduleId, open_count: 1, is_favorite: false, last_opened_at: now }, ...prev];
    });
    void recordStudioVisit(moduleId);
    onNavigate(moduleId);
  };

  const handleToggleFavorite = async (mod: NavigationModuleItem) => {
    const current = prefMap.get(mod.id)?.is_favorite ?? false;
    const nextVal = !current;
    // Atualização otimista
    setPreferences((prev) => {
      const existing = prev.find((p) => p.module_id === mod.id);
      if (existing) {
        return prev.map((p) => (p.module_id === mod.id ? { ...p, is_favorite: nextVal } : p));
      }
      return [
        { module_id: mod.id, open_count: 0, is_favorite: nextVal, last_opened_at: new Date().toISOString() },
        ...prev,
      ];
    });
    try {
      const saved = await toggleStudioFavorite(mod.id, nextVal);
      setPreferences((prev) => {
        const exists = prev.some((p) => p.module_id === saved.module_id);
        return exists
          ? prev.map((p) => (p.module_id === saved.module_id ? saved : p))
          : [saved, ...prev];
      });
    } catch (err: any) {
      notify(err?.message || 'Não foi possível salvar favorito.', 'error');
    }
  };

  const quickFocusModules = useMemo(() => {
    const ranked = preferences
      .filter((p) => p.is_favorite || p.open_count > 0)
      .sort((a, b) => {
        if (a.is_favorite !== b.is_favorite) return a.is_favorite ? -1 : 1;
        return b.open_count - a.open_count;
      })
      .map((pref) => ({ pref, mod: moduleById.get(pref.module_id) }))
      .filter(
        (entry): entry is { pref: StudioModulePreferenceItem; mod: NavigationModuleItem } =>
          entry.mod !== undefined && (!canAccessTab || canAccessTab(entry.mod.id))
      );
    return ranked.slice(0, 6);
  }, [preferences, moduleById, canAccessTab]);

  const visibleCategories = useMemo(() => {
    const q = query.trim().toLowerCase();
    return HUB_CATEGORIES.filter((cat) => selectedCategory === 'all' || cat.id === selectedCategory)
      .map((cat) => {
        const items = cat.moduleIds
          .map((id) => moduleById.get(id))
          .filter((item): item is NavigationModuleItem => {
            if (!item) return false;
            if (canAccessTab && !canAccessTab(item.id)) return false;
            if (focusMode) {
              const pref = prefMap.get(item.id);
              if (!pref || (!pref.is_favorite && pref.open_count <= 0)) return false;
            }
            if (!q) return true;
            return (
              item.label.toLowerCase().includes(q) ||
              item.description.toLowerCase().includes(q) ||
              item.shortLabel.toLowerCase().includes(q) ||
              cat.title.toLowerCase().includes(q)
            );
          });
        return { ...cat, items };
      })
      .filter((cat) => cat.items.length > 0);
  }, [query, selectedCategory, focusMode, prefMap, moduleById, canAccessTab]);

  const totalCount = visibleCategories.reduce((acc, cat) => acc + cat.items.length, 0);

  return (
    <Page width="catalog" className={styles.view} data-testid="studios-hub-view">
      <PageHeader
        icon={<Layers size={16} aria-hidden="true" />}
        title="Hub de Estúdios"
        subtitle="Fixe seus estúdios favoritos, acompanhe os mais usados e ative o Modo Foco para reduzir ruído visual."
        actions={
          <div className={styles.searchWrap}>
            <SearchField
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onClear={() => setQuery('')}
              placeholder="Buscar estúdio (código, QA, ROI, voz)…"
              aria-label="Filtrar módulos no Hub de Estúdios"
              containerClassName={styles.searchField}
            />
            <span className={styles.searchCount}>{totalCount}</span>
          </div>
        }
      />

      {quickFocusModules.length > 0 && (
        <div data-testid="studios-favorites-strip">
          <Section
            panel
            headingLevel={2}
            className={styles.favorites}
            icon={<Star size={14} aria-hidden="true" />}
            title="Mais usados & Favoritos"
            subtitle={`${quickFocusModules.length} em destaque`}
          >
            <Toolbar label="Estúdios em destaque">
              {quickFocusModules.map(({ mod, pref }) => (
                <Button
                  key={mod.id}
                  type="button"
                  onClick={() => handleOpenModule(mod.id)}
                  variant="secondary"
                  size="xs"
                  className={styles.quickChip}
                >
                  <NavIcon iconKey={mod.iconKey} size={13} color={mod.color} />
                  <span>{mod.label}</span>
                  {pref.open_count > 0 && (
                    <span className={styles.openCount}>{pref.open_count}x</span>
                  )}
                </Button>
              ))}
            </Toolbar>
          </Section>
        </div>
      )}

      <Toolbar label="Filtros do Hub de Estúdios" align="between" className={styles.filters}>
        <Segmented
          options={[
            { id: 'all', label: 'Todos os estúdios' },
            ...HUB_CATEGORIES.map((cat) => ({ id: cat.id, label: cat.title })),
          ]}
          value={selectedCategory}
          onChange={setSelectedCategory}
          aria-label="Filtrar estúdios por categoria"
          size="sm"
        />

        <Button
          type="button"
          aria-pressed={focusMode}
          onClick={() => setFocusMode((prev) => !prev)}
          variant={focusMode ? 'primary' : 'secondary'}
          size="xs"
        >
          <Focus size={13} aria-hidden="true" />
          <span>{focusMode ? 'Modo Foco ativo' : 'Modo Foco'}</span>
        </Button>
      </Toolbar>

      {visibleCategories.length === 0 ? (
        <EmptyState
          icon={<Search size={24} aria-hidden="true" />}
          title={focusMode ? 'Nenhum estúdio em foco' : 'Nenhum estúdio encontrado'}
          description={
            focusMode
              ? 'Nenhum estúdio marcado como favorito ou usado recentemente ainda.'
              : `Nenhum estúdio encontrado para "${query}".`
          }
          actions={
            focusMode ? (
              <Button type="button" onClick={() => setFocusMode(false)} variant="secondary" size="xs">
                Mostrar todos os estúdios
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className={styles.categoryList}>
          {visibleCategories.map((cat) => (
            <Section key={cat.id} headingLevel={2} title={cat.title} subtitle={cat.subtitle}>
              <Grid minItemWidth="card" gap="md">
                {cat.items.map((mod) => {
                  const pref = prefMap.get(mod.id);
                  const isFav = Boolean(pref?.is_favorite);
                  const openCount = pref?.open_count || 0;

                  return (
                    <article
                      key={mod.id}
                      className={styles.studioCard}
                      data-favorite={isFav || undefined}
                    >
                      <div className={styles.cardTop}>
                        <button
                          type="button"
                          onClick={() => handleOpenModule(mod.id)}
                          className={styles.cardOpen}
                        >
                          <span className={styles.iconBox}>
                            <NavIcon iconKey={mod.iconKey} size={15} color={mod.color} />
                          </span>
                          <span className={styles.cardName}>{mod.label}</span>
                        </button>

                        <div className={styles.cardTools}>
                          {openCount > 0 && <span className={styles.openCount}>{openCount}x</span>}
                          <Button
                            type="button"
                            onClick={() => void handleToggleFavorite(mod)}
                            aria-label={
                              isFav ? `Remover ${mod.label} dos favoritos` : `Favoritar ${mod.label}`
                            }
                            aria-pressed={isFav}
                            variant="ghost"
                            size="xs"
                            className={`ds-btn--icon ${styles.favBtn}`}
                          >
                            <Star size={14} fill={isFav ? 'currentColor' : 'none'} aria-hidden="true" />
                          </Button>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleOpenModule(mod.id)}
                        className={styles.cardBody}
                      >
                        <span className={styles.cardDesc}>{mod.description}</span>
                        <ArrowUpRight size={14} aria-hidden="true" className={styles.cardArrow} />
                      </button>
                    </article>
                  );
                })}
              </Grid>
            </Section>
          ))}
        </div>
      )}
    </Page>
  );
};
