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
    <section
      data-testid="studios-hub-view"
      aria-label="Hub de Estúdios e Extensões"
      style={{
        maxWidth: '1160px',
        margin: '0 auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '20px',
      }}
    >
      {/* Header & Search */}
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: '16px',
          flexWrap: 'wrap',
          paddingBottom: '14px',
          borderBottom: '1px solid var(--border-color)',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--accent-light)', fontSize: '0.76rem', fontWeight: 600 }}>
            <Layers size={14} />
            <span>Estúdios &amp; Extensões</span>
          </div>
          <h1 style={{ margin: '4px 0 0', fontSize: '1.45rem', fontWeight: 700, color: 'var(--text-primary)', letterSpacing: '-0.02em' }}>
            Hub de Estúdios
          </h1>
          <p style={{ margin: '4px 0 0', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
            Fixe seus estúdios favoritos, acompanhe os mais usados e ative o Modo Foco para reduzir ruído visual.
          </p>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            backgroundColor: 'var(--bg-input)',
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--radius-md)',
            padding: '7px 12px',
            minWidth: '330px',
            maxWidth: '100%',
          }}
        >
          <Search size={14} color="var(--text-muted)" style={{ flexShrink: 0 }} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar estúdio (código, QA, ROI, voz)…"
            aria-label="Filtrar módulos no Hub de Estúdios"
            style={{
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: 'var(--text-primary)',
              fontSize: '0.82rem',
              width: '100%',
            }}
          />
          <span className="tabular-nums" style={{ fontSize: '0.72rem', color: 'var(--text-muted)', flexShrink: 0 }}>
            {totalCount}
          </span>
        </div>
      </div>

      {/* Faixa Mais usados & Favoritos */}
      {quickFocusModules.length > 0 && (
        <div
          data-testid="studios-favorites-strip"
          style={{
            padding: '12px 14px',
            borderRadius: 'var(--radius-lg)',
            backgroundColor: 'var(--bg-secondary)',
            border: '1px solid var(--border-color)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>
              <Star size={14} color="#f59e0b" fill="#f59e0b" />
              <span>Mais usados &amp; Favoritos</span>
            </div>
            <span className="tabular-nums" style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
              {quickFocusModules.length} em destaque
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {quickFocusModules.map(({ mod, pref }) => (
              <button
                key={mod.id}
                type="button"
                onClick={() => handleOpenModule(mod.id)}
                className="btn btn-secondary btn-xs"
                style={{ gap: '7px', padding: '6px 10px' }}
              >
                <NavIcon iconKey={mod.iconKey} size={13} color={mod.color} />
                <span>{mod.label}</span>
                {pref.open_count > 0 && (
                  <span className="tabular-nums" style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                    {pref.open_count}x
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Category Filter Row + Modo Foco */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setSelectedCategory('all')}
            className={`btn btn-xs ${selectedCategory === 'all' ? 'btn-primary' : 'btn-secondary'}`}
          >
            Todos os estúdios
          </button>
          {HUB_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategory(cat.id)}
              className={`btn btn-xs ${selectedCategory === cat.id ? 'btn-primary' : 'btn-secondary'}`}
            >
              {cat.title}
            </button>
          ))}
        </div>

        <button
          type="button"
          aria-pressed={focusMode}
          onClick={() => setFocusMode((prev) => !prev)}
          className={`btn btn-xs ${focusMode ? 'btn-primary' : 'btn-secondary'}`}
        >
          <Focus size={13} />
          <span>{focusMode ? 'Modo Foco ativo' : 'Modo Foco'}</span>
        </button>
      </div>

      {/* Categorized Grid */}
      {visibleCategories.length === 0 ? (
        <div
          style={{
            padding: '36px 20px',
            textAlign: 'center',
            borderRadius: 'var(--radius-lg)',
            border: '1px solid var(--border-color)',
            backgroundColor: 'var(--bg-secondary)',
            color: 'var(--text-muted)',
            fontSize: '0.86rem',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <span>
            {focusMode
              ? 'Nenhum estúdio marcado como favorito ou usado recentemente ainda.'
              : `Nenhum estúdio encontrado para "${query}".`}
          </span>
          {focusMode && (
            <button
              type="button"
              onClick={() => setFocusMode(false)}
              className="btn btn-secondary btn-xs"
            >
              Mostrar todos os estúdios
            </button>
          )}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
          {visibleCategories.map((cat) => (
            <div key={cat.id} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  {cat.title}
                </h2>
                <p style={{ margin: '2px 0 0', fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                  {cat.subtitle}
                </p>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
                  gap: '12px',
                }}
              >
                {cat.items.map((mod) => {
                  const pref = prefMap.get(mod.id);
                  const isFav = Boolean(pref?.is_favorite);
                  const openCount = pref?.open_count || 0;

                  return (
                    <div
                      key={mod.id}
                      style={{
                        position: 'relative',
                        display: 'flex',
                        flexDirection: 'column',
                        borderRadius: 'var(--radius-lg)',
                        backgroundColor: 'var(--bg-secondary)',
                        border: isFav ? '1px solid rgba(245, 158, 11, 0.4)' : '1px solid var(--border-color)',
                        transition: 'border-color 0.15s ease, background-color 0.15s ease',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '8px',
                          padding: '12px 12px 0 14px',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => handleOpenModule(mod.id)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '9px',
                            background: 'transparent',
                            border: 'none',
                            padding: 0,
                            cursor: 'pointer',
                            textAlign: 'left',
                            minWidth: 0,
                            flex: 1,
                          }}
                        >
                          <div
                            style={{
                              width: '30px',
                              height: '30px',
                              borderRadius: '8px',
                              backgroundColor: `${mod.color}1a`,
                              border: `1px solid ${mod.color}40`,
                              display: 'grid',
                              placeItems: 'center',
                              flexShrink: 0,
                            }}
                          >
                            <NavIcon iconKey={mod.iconKey} size={15} color={mod.color} />
                          </div>
                          <span
                            style={{
                              fontSize: '0.88rem',
                              fontWeight: 600,
                              color: 'var(--text-primary)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {mod.label}
                          </span>
                        </button>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                          {openCount > 0 && (
                            <span className="tabular-nums" style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginRight: '2px' }}>
                              {openCount}x
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleToggleFavorite(mod)}
                            aria-label={isFav ? `Remover ${mod.label} dos favoritos` : `Favoritar ${mod.label}`}
                            aria-pressed={isFav}
                            className="btn btn-ghost btn-icon-sm"
                            style={{ color: isFav ? '#f59e0b' : 'var(--text-muted)' }}
                          >
                            <Star size={14} fill={isFav ? '#f59e0b' : 'none'} />
                          </button>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleOpenModule(mod.id)}
                        style={{
                          display: 'flex',
                          alignItems: 'flex-end',
                          justifyContent: 'space-between',
                          gap: '10px',
                          padding: '8px 14px 14px',
                          background: 'transparent',
                          border: 'none',
                          cursor: 'pointer',
                          textAlign: 'left',
                          width: '100%',
                          flex: 1,
                        }}
                      >
                        <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                          {mod.description}
                        </p>
                        <ArrowUpRight size={14} color="var(--text-muted)" style={{ flexShrink: 0 }} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
