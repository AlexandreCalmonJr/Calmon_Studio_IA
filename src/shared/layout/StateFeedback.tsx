import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from '../../components/ui';

/**
 * Aviso de erro com ação de repetir.
 * Estado vazio e carregamento usam `EmptyState` e `Skeleton` de `components/ui`.
 */
export const ErrorBanner: React.FC<{
  message: string;
  onRetry?: () => void;
}> = ({ message, onRetry }) => (
  <div
    role="alert"
    style={{
      padding: '12px 16px',
      borderRadius: 'var(--radius-md)',
      background: 'var(--danger-soft)',
      border: '1px solid rgba(239, 68, 68, 0.3)',
      color: 'var(--danger-text)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '12px',
      flexWrap: 'wrap',
      fontSize: '0.84rem',
    }}
  >
    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
      <AlertTriangle size={16} style={{ flexShrink: 0 }} />
      <span>{message}</span>
    </div>
    {onRetry && (
      <Button type="button"
        variant="secondary"
        size="sm" onClick={onRetry}>
        <RefreshCw size={13} />
        <span>Tentar novamente</span>
      </Button>
    )}
  </div>
);
