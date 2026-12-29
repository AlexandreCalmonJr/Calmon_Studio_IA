import React from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';

export const OpsSection: React.FC<{
  title: string;
  description?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, description, actions, children }) => (
  <section
    className="glass-panel"
    style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}
  >
    <header
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: '10px',
        flexWrap: 'wrap',
      }}
    >
      <div>
        <h2 style={{ fontSize: '0.95rem', margin: 0 }}>{title}</h2>
        {description && (
          <p style={{ margin: '2px 0 0', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
            {description}
          </p>
        )}
      </div>
      {actions}
    </header>
    {children}
  </section>
);

export const OpsLoading: React.FC<{ label?: string }> = ({ label = 'Carregando…' }) => (
  <div
    role="status"
    style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8rem', color: 'var(--text-muted)' }}
  >
    <Loader2 size={14} className="spin" />
    <span>{label}</span>
  </div>
);

export const OpsError: React.FC<{ message: string }> = ({ message }) => (
  <div className="calmon-inline-alert is-error" role="alert">
    <AlertTriangle size={14} />
    <span>{message}</span>
  </div>
);

export const OpsEmpty: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{children}</div>
);

export function formatBytes(value?: number): string {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(1)} ${units[unit]}`;
}

export function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('pt-BR');
}

export const OpsKpi: React.FC<{ label: string; value: React.ReactNode; hint?: string }> = ({
  label,
  value,
  hint,
}) => (
  <div
    style={{
      padding: '10px 12px',
      borderRadius: '10px',
      border: '1px solid var(--border-subtle)',
      background: 'var(--surface-elevated, rgba(255,255,255,0.02))',
      minWidth: 0,
    }}
  >
    <div style={{ fontSize: '0.68rem', textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-muted)' }}>
      {label}
    </div>
    <div style={{ fontSize: '1.15rem', fontWeight: 700, fontFamily: 'var(--font-mono)' }}>{value}</div>
    {hint && <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>{hint}</div>}
  </div>
);

export const JsonBlock: React.FC<{ value: unknown }> = ({ value }) => (
  <pre
    style={{
      margin: 0,
      padding: '8px 10px',
      borderRadius: '8px',
      border: '1px solid var(--border-subtle)',
      background: 'var(--surface-code, rgba(0,0,0,0.22))',
      fontSize: '0.7rem',
      lineHeight: 1.45,
      maxHeight: '260px',
      overflow: 'auto',
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
    }}
  >
    {JSON.stringify(value, null, 2)}
  </pre>
);
