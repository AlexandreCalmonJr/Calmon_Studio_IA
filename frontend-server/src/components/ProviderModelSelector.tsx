import React, { useMemo } from 'react';
import { Button } from './ui';

interface ProviderModelSelectorProps {
  provider: string;
  discoveredModels: string[];
  enabledModels: string[];
  defaultModel: string;
  onChangeEnabledModels: (next: string[]) => void;
  onSelectDefaultModel: (modelId: string) => void;
}

/** Seletor de modelos para o provedor: permite habilitar/desabilitar modelos descobertos e definir o modelo padrão. */
export const ProviderModelSelector: React.FC<ProviderModelSelectorProps> = ({
  provider,
  discoveredModels,
  enabledModels,
  defaultModel,
  onChangeEnabledModels,
  onSelectDefaultModel,
}) => {
  const uniqueModels = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const m of discoveredModels) {
      const clean = String(m || '').trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      list.push(clean);
    }
    return list;
  }, [discoveredModels]);

  const filteredModels = uniqueModels;

  const enabledSet = useMemo(() => new Set(enabledModels), [enabledModels]);

  if (uniqueModels.length === 0) return null;

  const toggleModel = (modelId: string) => {
    if (enabledSet.has(modelId)) {
      onChangeEnabledModels(enabledModels.filter((m) => m !== modelId));
    } else {
      onChangeEnabledModels([...enabledModels, modelId]);
    }
  };

  return (
    <div
      data-testid={`provider-model-selector-${provider}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '10px 12px',
        borderRadius: '8px',
        background: 'rgba(15, 23, 42, 0.45)',
        border: '1px solid var(--border-subtle)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          flexWrap: 'wrap',
        }}
      >
        <span
          style={{
            fontSize: '0.75rem',
            fontWeight: 600,
            color: 'var(--text-primary)',
          }}
        >
          Modelos detectados
        </span>
        <span
          style={{
            fontSize: '0.75rem',
            color: 'var(--text-muted)',
          }}
        >
          {filteredModels.length} de {uniqueModels.length}
        </span>
      </div>

      <div style={{ marginTop: '8px' }}>
        {filteredModels.map((modelId) => {
          const isEnabled = enabledSet.has(modelId);
          return (
            <div
              key={modelId}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                marginBottom: '4px',
              }}
            >
              <Button
                variant={isEnabled ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => toggleModel(modelId)}
                style={{ padding: '4px 8px' }}
              >
                {isEnabled ? 'Habilitado' : 'Desabilitar'}
              </Button>
              <span
                style={{
                  fontSize: '0.85rem',
                  color: isEnabled ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                {modelId}
              </span>
            </div>
          );
        })}
      </div>

      <div
        style={{
          marginTop: '8px',
          display: 'flex',
          gap: '6px',
          alignItems: 'center',
        }}
      >
        <select
          onChange={(e) => onSelectDefaultModel(e.target.value)}
          style={{
            padding: '4px 8px',
            fontSize: '0.85rem',
          }}
        >
          <option value="">Modelo padrão</option>
          {filteredModels.map((modelId) => (
            <option
              key={modelId}
              value={modelId}
              selected={defaultModel === modelId}
            >
              {modelId}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
};