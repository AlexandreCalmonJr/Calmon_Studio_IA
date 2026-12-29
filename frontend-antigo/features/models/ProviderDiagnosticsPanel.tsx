import React, { useState } from 'react';
import { Activity, CheckCircle2, AlertTriangle, XCircle, Loader2, Play } from 'lucide-react';
import { runProviderDiagnostics } from '../../api';
import type { ProviderDiagnosticItem, ProviderDiagnosticsReport } from '../../types';
import { notify } from '../../shared/common/Toast';
import { Button } from '../../components/ui';

const STATUS_META: Record<
  ProviderDiagnosticItem['status'],
  { label: string; color: string; Icon: React.FC<{ size?: number; color?: string }> }
> = {
  ok: { label: 'Ativo', color: 'var(--success-color)', Icon: CheckCircle2 },
  degraded: { label: 'Atenção', color: 'var(--warning-color)', Icon: AlertTriangle },
  offline: { label: 'Offline', color: 'var(--text-muted)', Icon: XCircle },
  unconfigured: { label: 'Não configurado', color: 'var(--text-muted)', Icon: AlertTriangle },
};

export const ProviderDiagnosticsPanel: React.FC = () => {
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<ProviderDiagnosticsReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleRunDiagnostics = async () => {
    setRunning(true);
    setError(null);
    try {
      const result = await runProviderDiagnostics();
      setReport(result);
      const okCount = result.providers.filter((p) => p.status === 'ok').length;
      notify(`Diagnóstico concluído: ${okCount} de ${result.providers.length} provedor(es) pronto(s).`, 'success');
    } catch (err: any) {
      const msg = err?.message || 'Falha ao executar diagnóstico de provedores.';
      setError(msg);
      notify(msg, 'error');
    } finally {
      setRunning(false);
    }
  };

  return (
    <section
      className="calmon-settings-card"
      aria-label="Diagnóstico ao Vivo de Provedores"
      data-testid="provider-diagnostics-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', minWidth: 0 }}>
          <Activity size={18} color="var(--accent-light)" style={{ marginTop: '2px', flexShrink: 0 }} />
          <div>
            <h3 style={{ margin: 0, fontSize: '0.94rem', fontWeight: 700, color: 'var(--text-primary)' }}>
              Diagnóstico ao Vivo de Provedores
            </h3>
            <p style={{ margin: '2px 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
              Valida em tempo real latência e disponibilidade de Gemini, Ollama local e chaves do cofre sem expor credenciais.
            </p>
          </div>
        </div>

        <Button
          type="button"
          onClick={() => void handleRunDiagnostics()}
          disabled={running}
          variant="primary"
          size="sm"
        >
          {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
          <span>{running ? 'Testando provedores…' : 'Testar Provedores ao Vivo'}</span>
        </Button>
      </div>

      {error && (
        <div role="alert" className="calmon-error-banner">
          {error}
        </div>
      )}

      {report ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ overflowX: 'auto' }}>
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                fontSize: '0.8rem',
              }}
            >
              <thead>
                <tr
                  style={{
                    borderBottom: '1px solid var(--border-color)',
                    color: 'var(--text-muted)',
                    textAlign: 'left',
                    fontSize: '0.72rem',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                  }}
                >
                  <th style={{ padding: '8px 10px 8px 0', fontWeight: 600 }}>Provedor</th>
                  <th style={{ padding: '8px 10px', fontWeight: 600 }}>Status</th>
                  <th style={{ padding: '8px 10px', fontWeight: 600 }}>Modelo</th>
                  <th style={{ padding: '8px 10px', fontWeight: 600 }}>Latência</th>
                  <th style={{ padding: '8px 0 8px 10px', fontWeight: 600 }}>Detalhe</th>
                </tr>
              </thead>
              <tbody>
                {report.providers.map((item) => {
                  const meta = STATUS_META[item.status] || STATUS_META.offline;
                  const StatusIcon = meta.Icon;
                  return (
                    <tr
                      key={item.id}
                      style={{
                        borderBottom: '1px solid var(--border-subtle)',
                      }}
                    >
                      <td style={{ padding: '9px 10px 9px 0', fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                        {item.name}
                      </td>
                      <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            color: meta.color,
                            fontWeight: 600,
                            fontSize: '0.76rem',
                          }}
                        >
                          <StatusIcon size={13} color={meta.color} />
                          {meta.label}
                        </span>
                      </td>
                      <td style={{ padding: '9px 10px', fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                        {item.model}
                      </td>
                      <td className="calmon-tabular" style={{ padding: '9px 10px', fontFamily: 'var(--font-mono)', fontSize: '0.76rem', color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                        {typeof item.latency_ms === 'number' ? `${item.latency_ms} ms` : '—'}
                      </td>
                      <td style={{ padding: '9px 0 9px 10px', color: 'var(--text-secondary)', lineHeight: 1.45, whiteSpace: 'normal', wordBreak: 'break-word', minWidth: '220px' }}>
                        {item.detail}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div
            className="calmon-tabular"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '8px',
              fontSize: '0.74rem',
              color: 'var(--text-muted)',
            }}
          >
            <span>
              Modelo padrão ativo: <strong style={{ color: 'var(--text-primary)' }}>{report.active_default_model}</strong>
            </span>
            <span>
              Última verificação: {new Date(report.checked_at).toLocaleTimeString('pt-BR')}
            </span>
          </div>
        </div>
      ) : (
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--bg-primary)',
            border: '1px solid var(--border-subtle)',
            fontSize: '0.78rem',
            color: 'var(--text-muted)',
          }}
        >
          Clique em <strong>Testar Provedores ao Vivo</strong> para medir latência real e confirmar quais modelos estão prontos antes de iniciar fluxos no Chat.
        </div>
      )}
    </section>
  );
};
