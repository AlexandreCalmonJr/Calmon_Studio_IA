import React from 'react';
import { Search, X, Download, Check, Box, Wifi, Cpu } from 'lucide-react';
import { Button } from '../../components/ui';

interface Props {
  curatedModels: any[];
  searchResults: any[];
  searchQuery: string;
  isSearching: boolean;
  downloadingModelId: string | null;
  downloadProgress: number;
  downloadStatusText: string;
  agentRecommendations: Record<string, { model: string; reason: string }>;
  canInstall?: boolean;
  hfConnected?: boolean;
  onReconnectHf?: () => void;
  isModelInstalled: (tag: string) => boolean;
  onSearchChange: (value: string) => void;
  onSearchSubmit: (event?: React.FormEvent) => void;
  onClearSearch: () => void;
  onInstallModel: (modelTag: string, displayName: string) => void;
}

const FIT_COLOR_MAP: Record<string, string> = {
  gpu_smooth: '#4ade80',
  cpu_ok: '#fbbf24',
  recommend_online: '#60a5fa',
};

export const HuggingFaceHubSection: React.FC<Props> = (props) => {
  const {
    curatedModels,
    searchResults,
    searchQuery,
    isSearching,
    downloadingModelId,
    downloadProgress,
    downloadStatusText,
    agentRecommendations,
    canInstall = false,
    hfConnected = true,
    onReconnectHf,
    isModelInstalled,
    onSearchChange,
    onSearchSubmit,
    onClearSearch,
    onInstallModel,
  } = props;
  const list = searchQuery.trim() ? searchResults : curatedModels;

  const modelTag = (model: any) => model.model_tag || model.id || model.repo_id || model.name || '';
  const modelName = (model: any) => model.display_name || model.name || model.model_id || modelTag(model);

  return (
    <section className="calmon-settings-card">
      <div className="calmon-settings-card-header">
        <div>
          <h3 className="calmon-settings-card-title">Hugging Face Hub · Compatibilidade de Hardware</h3>
          <p className="calmon-settings-card-desc">
            Pesquise modelos abertos reais no Hugging Face já classificados conforme a GPU e memória RAM do notebook ativo.
          </p>
        </div>
      </div>

      {!hfConnected && (
        <div
          className="calmon-callout calmon-callout--info"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}
        >
          <span>
            <strong>Hugging Face está desconectado.</strong> O Consultor de Hardware redirecionou os agentes para Ollama local + Gemini Online.
          </span>
          {onReconnectHf && (
            <Button type="button"
              variant="primary"
              size="xs" onClick={onReconnectHf}>
              <Wifi size={12} />
              <span>Reconectar Hugging Face</span>
            </Button>
          )}
        </div>
      )}

      <form onSubmit={onSearchSubmit} className="calmon-filter-bar" style={{ padding: 0, border: 'none', background: 'transparent' }}>
        <div className="calmon-search-box" style={{ flex: '1 1 260px' }}>
          <Search size={14} />
          <input
            type="text"
            className="calmon-search-box__input"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Pesquisar modelos GGUF, Qwen, Llama, DeepSeek…"
            aria-label="Pesquisar modelos no Hugging Face Hub"
            disabled={!hfConnected}
          />
          {searchQuery && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="ds-btn--icon"
              onClick={onClearSearch}
              aria-label="Limpar pesquisa"
            >
              <X size={13} />
            </Button>
          )}
        </div>
        <Button
          variant="primary"
          size="sm" type="submit" disabled={isSearching || !hfConnected}>
          {isSearching ? 'A pesquisar…' : 'Pesquisar'}
        </Button>
        {searchQuery && (
          <Button
            variant="ghost"
            size="sm" type="button" onClick={onClearSearch}>
            Limpar
          </Button>
        )}
      </form>

      {downloadingModelId && (
        <div className="calmon-settings-subcard" style={{ gap: '8px' }}>
          <div
            className="calmon-tabular"
            style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', color: 'var(--text-secondary)', fontSize: '0.8rem' }}
          >
            <strong style={{ color: 'var(--text-primary)' }}>{downloadStatusText}</strong>
            <span style={{ fontFamily: 'var(--font-mono)' }}>{downloadProgress}%</span>
          </div>
          <div
            style={{
              height: 6,
              borderRadius: 99,
              backgroundColor: 'var(--bg-primary)',
              border: '1px solid var(--border-subtle)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                height: '100%',
                width: `${downloadProgress}%`,
                backgroundColor: 'var(--accent-color)',
                transition: 'width 0.25s ease',
              }}
            />
          </div>
        </div>
      )}

      {list.length === 0 ? (
        <div className="calmon-empty-state">
          <Box size={26} />
          <div className="calmon-empty-state-title">
            {hfConnected ? 'Nenhum modelo disponível' : 'Catálogo pausado enquanto desconectado'}
          </div>
          <div className="calmon-empty-state-desc">
            {hfConnected
              ? 'Tente outro termo de pesquisa ou limpe o filtro para ver os modelos curados.'
              : 'Reconecte o Hugging Face acima ou na aba Consultor & Provedores para buscar modelos.'}
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 275px), 1fr))', gap: '12px' }}>
          {list.map((model, index) => {
            const tag = modelTag(model);
            const name = modelName(model);
            const installed = isModelInstalled(tag);
            const recommendation = Object.values(agentRecommendations).find((item) => item.model === tag);
            const fitTier: string = model.fit_tier || 'gpu_smooth';
            const fitLabel: string = model.fit_label || 'Compatível com o hardware';
            const vramEst: number | undefined =
              typeof model.required_vram_gb === 'number' ? model.required_vram_gb : undefined;

            return (
              <article
                key={tag || index}
                className="calmon-settings-subcard"
                style={{ gap: '10px', justifyContent: 'space-between' }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <strong style={{ color: 'var(--text-primary)', fontSize: '0.86rem', overflowWrap: 'anywhere' }}>
                      {name}
                    </strong>
                    {installed && (
                      <span
                        style={{
                          color: '#4ade80',
                          fontSize: '0.7rem',
                          fontWeight: 600,
                          whiteSpace: 'nowrap',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '3px',
                        }}
                      >
                        <Check size={11} />
                        Instalado
                      </span>
                    )}
                  </div>
                  <span
                    style={{
                      color: 'var(--text-muted)',
                      fontSize: '0.73rem',
                      fontFamily: 'var(--font-mono)',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {tag}
                  </span>

                  <div
                    className="calmon-tabular"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      flexWrap: 'wrap',
                      fontSize: '0.73rem',
                      color: FIT_COLOR_MAP[fitTier] || 'var(--text-secondary)',
                      fontWeight: 600,
                    }}
                  >
                    <Cpu size={12} />
                    <span>{fitLabel}</span>
                    {vramEst !== undefined && (
                      <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>
                        · ~{vramEst} GB VRAM
                      </span>
                    )}
                  </div>

                  {model.description && (
                    <p style={{ color: 'var(--text-secondary)', fontSize: '0.78rem', margin: 0, lineHeight: 1.45 }}>
                      {model.description}
                    </p>
                  )}
                  {recommendation && (
                    <small style={{ color: 'var(--accent-light)', fontSize: '0.74rem' }}>
                      Recomendado: {recommendation.reason}
                    </small>
                  )}
                </div>

                {canInstall ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    block
                    disabled={installed || Boolean(downloadingModelId) || !tag}
                    onClick={() => onInstallModel(tag, name)}
                  >
                    <Download size={13} />
                    <span>
                      {installed ? 'Já instalado' : downloadingModelId === tag ? 'A instalar…' : 'Instalar no Ollama'}
                    </span>
                  </Button>
                ) : (
                  <small style={{ color: 'var(--text-muted)', fontSize: '0.74rem' }}>
                    Instalação local gerenciada no modo Engenharia / Administrador.
                  </small>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};

