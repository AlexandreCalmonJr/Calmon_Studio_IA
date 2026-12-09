import React, { useEffect, useState } from 'react';
import { ShieldCheck, Database, Copy, Download, Check, Loader2, AlertTriangle } from 'lucide-react';
import { fetchUserQuotas, updateUserQuotas, fetchPgvectorSchema } from '../../api';
import type { UserQuotaSnapshotPayload } from '../../types';
import { notify } from '../../shared/common/Toast';
import { Button } from '../../components/ui';

export const TeamQuotasSection: React.FC = () => {
  const [snapshot, setSnapshot] = useState<UserQuotaSnapshotPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [copyingSql, setCopyingSql] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);

  const [dailyLimit, setDailyLimit] = useState<string>('250');
  const [monthlyBudget, setMonthlyBudget] = useState<string>('25');
  const [enforcementMode, setEnforcementMode] = useState<'enforce' | 'warn_only'>('enforce');

  const applySnapshot = (data: UserQuotaSnapshotPayload) => {
    setSnapshot(data);
    setDailyLimit(String(data.quota.daily_request_limit));
    setMonthlyBudget(String(data.quota.monthly_cost_limit_usd));
    setEnforcementMode(data.quota.enforcement_mode);
  };

  useEffect(() => {
    let cancelled = false;
    fetchUserQuotas()
      .then((data) => {
        if (!cancelled) applySnapshot(data);
      })
      .catch(() => {
        // Mantém fallback silencioso caso a rota esteja indisponível
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveQuota = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedDaily = Number(dailyLimit);
    const parsedBudget = Number(monthlyBudget);
    if (!Number.isFinite(parsedDaily) || parsedDaily < 1) {
      notify('Informe um limite diário válido (mínimo 1 requisição).', 'warning');
      return;
    }
    if (!Number.isFinite(parsedBudget) || parsedBudget < 0.1) {
      notify('Informe um orçamento mensal válido (mínimo US$ 0,10).', 'warning');
      return;
    }

    setSaving(true);
    try {
      const updated = await updateUserQuotas({
        daily_request_limit: Math.round(parsedDaily),
        monthly_cost_limit_usd: Number(parsedBudget.toFixed(2)),
        enforcement_mode: enforcementMode,
      });
      applySnapshot(updated);
      notify('Cotas de uso atualizadas e aplicadas.', 'success');
    } catch (err: any) {
      notify(err?.message || 'Não foi possível salvar a cota.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyPgvectorSql = async () => {
    setCopyingSql(true);
    try {
      const payload = await fetchPgvectorSchema();
      await navigator.clipboard.writeText(payload.sql);
      setCopiedSql(true);
      notify(`Script SQL pgvector (${payload.version}) copiado.`, 'success');
      window.setTimeout(() => setCopiedSql(false), 2000);
    } catch (err: any) {
      notify(err?.message || 'Falha ao copiar script pgvector.', 'error');
    } finally {
      setCopyingSql(false);
    }
  };

  const handleDownloadPgvectorSql = async () => {
    try {
      const payload = await fetchPgvectorSchema();
      const blob = new Blob([payload.sql], { type: 'text/sql;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `calmon-studio-pgvector-${payload.version}.sql`;
      a.click();
      URL.revokeObjectURL(url);
      notify('Schema SQL pgvector baixado.', 'success');
    } catch (err: any) {
      notify(err?.message || 'Falha ao baixar script pgvector.', 'error');
    }
  };

  const reqPct = Math.min(100, snapshot?.evaluation.requests_percent ?? 0);
  const costPct = Math.min(100, snapshot?.evaluation.cost_percent ?? 0);

  return (
    <section
      className="calmon-settings-section"
      aria-label="Cotas por Usuário e Escala PostgreSQL pgvector"
      data-testid="team-quotas-section"
    >
      <h2 className="calmon-settings-section__title">
        Cotas por Usuário &amp; Escala (PostgreSQL / pgvector)
      </h2>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
          gap: '14px',
        }}
      >
        {/* Cartão de Cotas da Conta */}
        <div className="calmon-settings-card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <ShieldCheck size={16} color="var(--accent-light)" />
              <h3 style={{ margin: 0, fontSize: '0.9rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                Cota Diária &amp; Orçamento Mensal
              </h3>
            </div>
            {snapshot && (
              <span
                className="calmon-tabular"
                style={{
                  fontSize: '0.73rem',
                  fontWeight: 600,
                  color: !snapshot.evaluation.allowed
                    ? '#f87171'
                    : snapshot.evaluation.warning
                      ? '#f59e0b'
                      : '#4ade80',
                }}
              >
                {!snapshot.evaluation.allowed
                  ? 'Limite atingido (HTTP 429)'
                  : snapshot.evaluation.warning
                    ? 'Próximo do limite'
                    : 'Dentro da cota'}
              </span>
            )}
          </div>

          {loading ? (
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Carregando cotas da conta…</div>
          ) : (
            <>
              {/* Barras de consumo */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div>
                  <div
                    className="calmon-tabular"
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '0.76rem',
                      color: 'var(--text-secondary)',
                      marginBottom: '4px',
                    }}
                  >
                    <span>Requisições hoje</span>
                    <span>
                      <strong style={{ color: 'var(--text-primary)' }}>{snapshot?.usage.requests_today ?? 0}</strong> /{' '}
                      {snapshot?.quota.daily_request_limit ?? 250} ({reqPct.toFixed(0)}%)
                    </span>
                  </div>
                  <div
                    style={{
                      height: '6px',
                      borderRadius: '4px',
                      backgroundColor: 'rgba(148, 163, 184, 0.24)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${reqPct}%`,
                        height: '100%',
                        backgroundColor: reqPct >= 100 ? '#ef4444' : reqPct >= 80 ? '#f59e0b' : '#3b82f6',
                        transition: 'width 0.2s ease',
                      }}
                    />
                  </div>
                </div>

                <div>
                  <div
                    className="calmon-tabular"
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '0.76rem',
                      color: 'var(--text-secondary)',
                      marginBottom: '4px',
                    }}
                  >
                    <span>Orçamento mensal de IA</span>
                    <span>
                      <strong style={{ color: 'var(--text-primary)' }}>
                        US$ {(snapshot?.usage.cost_month_usd ?? 0).toFixed(2)}
                      </strong>{' '}
                      / US$ {(snapshot?.quota.monthly_cost_limit_usd ?? 25).toFixed(2)} ({costPct.toFixed(0)}%)
                    </span>
                  </div>
                  <div
                    style={{
                      height: '6px',
                      borderRadius: '4px',
                      backgroundColor: 'rgba(148, 163, 184, 0.24)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${costPct}%`,
                        height: '100%',
                        backgroundColor: costPct >= 100 ? '#ef4444' : costPct >= 80 ? '#f59e0b' : '#10b981',
                        transition: 'width 0.2s ease',
                      }}
                    />
                  </div>
                </div>
              </div>

              {snapshot?.evaluation.reason && (
                <div
                  role="status"
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '7px',
                    padding: '8px 10px',
                    borderRadius: 'var(--radius-md)',
                    backgroundColor: 'var(--warning-soft)',
                    fontSize: '0.76rem',
                    color: 'var(--text-primary)',
                  }}
                >
                  <AlertTriangle size={14} color="#f59e0b" style={{ flexShrink: 0, marginTop: '2px' }} />
                  <span>{snapshot.evaluation.reason}</span>
                </div>
              )}

              {/* Formulário de edição */}
              <form
                onSubmit={(e) => void handleSaveQuota(e)}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                  gap: '10px',
                  paddingTop: '10px',
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                  Limite diário de requisições
                  <input
                    type="number"
                    min={1}
                    max={100000}
                    step={1}
                    value={dailyLimit}
                    onChange={(e) => setDailyLimit(e.target.value)}
                    className="calmon-input calmon-tabular"
                    style={{ padding: '7px 9px', fontSize: '0.82rem' }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                  Orçamento mensal (US$)
                  <input
                    type="number"
                    min={0.1}
                    max={100000}
                    step="0.01"
                    value={monthlyBudget}
                    onChange={(e) => setMonthlyBudget(e.target.value)}
                    className="calmon-input calmon-tabular"
                    style={{ padding: '7px 9px', fontSize: '0.82rem' }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                  Modo de aplicação
                  <select
                    value={enforcementMode}
                    onChange={(e) => setEnforcementMode(e.target.value === 'warn_only' ? 'warn_only' : 'enforce')}
                    className="calmon-input"
                    style={{ padding: '7px 9px', fontSize: '0.8rem' }}
                  >
                    <option value="enforce">Bloquear ao exceder (429)</option>
                    <option value="warn_only">Apenas avisar</option>
                  </select>
                </label>

                <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                  <Button
                    type="submit"
                    disabled={saving}
                    variant="primary"
                    size="sm"
                    style={{ width: '100%', justifyContent: 'center' }}
                  >
                    {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                    <span>{saving ? 'Salvando…' : 'Salvar cota'}</span>
                  </Button>
                </div>
              </form>
            </>
          )}
        </div>

        {/* Cartão de Prontidão PostgreSQL + pgvector */}
        <div className="calmon-settings-card" style={{ display: 'flex', flexDirection: 'column', gap: '12px', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Database size={16} color="var(--accent-light)" />
                <h3 style={{ margin: 0, fontSize: '0.9rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Escala de Banco (PostgreSQL + pgvector)
                </h3>
              </div>
              <span
                style={{
                  fontSize: '0.72rem',
                  fontFamily: 'var(--font-mono)',
                  color: snapshot?.postgres.active_engine === 'postgresql_pgvector' ? '#4ade80' : 'var(--accent-light)',
                  fontWeight: 600,
                }}
              >
                {snapshot?.postgres.active_engine === 'postgresql_pgvector' ? 'PostgreSQL Ativo' : 'SQLite WAL Ativo'}
              </span>
            </div>

            <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              {snapshot?.postgres.recommendation ||
                'Operando em SQLite WAL local-first. Exporte o script idempotente PostgreSQL + pgvector (índice vetorial HNSW) ao escalar para equipes maiores.'}
            </p>

            <div
              className="calmon-tabular"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: '8px',
              }}
            >
              <div className="calmon-settings-subcard">
                <div style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>Versão do schema</div>
                <div style={{ fontSize: '0.82rem', fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)', marginTop: '2px' }}>
                  {snapshot?.postgres.schema_version || '2.3.0-pgvector'}
                </div>
              </div>
              <div className="calmon-settings-subcard">
                <div style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>Estrutura vetorial</div>
                <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)', marginTop: '2px' }}>
                  {snapshot?.postgres.tables_defined ?? 9} tabelas · HNSW
                </div>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', paddingTop: '8px', borderTop: '1px solid var(--border-subtle)' }}>
            <Button
              type="button"
              onClick={() => void handleCopyPgvectorSql()}
              disabled={copyingSql}
              variant="secondary"
              size="xs"
            >
              {copiedSql ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedSql ? 'SQL copiado' : 'Copiar SQL pgvector'}</span>
            </Button>
            <Button
              type="button"
              onClick={() => void handleDownloadPgvectorSql()}
              variant="secondary"
              size="xs"
            >
              <Download size={13} />
              <span>Baixar schema .sql</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Visão de Equipe (Admin) */}
      {snapshot?.team_quotas && snapshot.team_quotas.length > 0 && (
        <div className="calmon-settings-card" style={{ marginTop: '4px' }}>
          <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '8px' }}>
            Cotas registradas da equipe ({snapshot.team_quotas.length})
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)', textAlign: 'left', fontSize: '0.71rem' }}>
                  <th style={{ padding: '6px 8px 6px 0' }}>Usuário</th>
                  <th style={{ padding: '6px 8px' }}>Req. hoje</th>
                  <th style={{ padding: '6px 8px' }}>Gasto mês</th>
                  <th style={{ padding: '6px 0 6px 8px' }}>Política</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.team_quotas.map((row) => (
                  <tr key={row.owner_user_id} style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                    <td style={{ padding: '7px 8px 7px 0', fontWeight: 600, color: 'var(--text-primary)' }}>
                      {row.owner_user_id}
                    </td>
                    <td className="calmon-tabular" style={{ padding: '7px 8px', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                      {row.usage.requests_today} / {row.daily_request_limit}
                    </td>
                    <td className="calmon-tabular" style={{ padding: '7px 8px', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                      US$ {row.usage.cost_month_usd.toFixed(2)} / US$ {row.monthly_cost_limit_usd.toFixed(2)}
                    </td>
                    <td style={{ padding: '7px 0 7px 8px', color: 'var(--text-secondary)' }}>
                      {row.enforcement_mode === 'warn_only' ? 'Apenas avisar' : 'Bloquear (429)'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
};
