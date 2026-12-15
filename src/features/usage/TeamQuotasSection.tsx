import React, { useEffect, useState } from 'react';
import { ShieldCheck, Database, Copy, Download, Check, Loader2, AlertTriangle } from 'lucide-react';
import { fetchUserQuotas, updateUserQuotas, fetchPgvectorSchema } from '../../api';
import type { UserQuotaSnapshotPayload } from '../../types';
import { notify } from '../../shared/common/Toast';
import { Alert, Badge, Button, Input, Select } from '../../components/ui';
import { DataTable, FormField, Grid, Section, Toolbar, type DataTableColumn } from '../../components/ui/layout';
import styles from './TeamQuotasSection.module.css';

type TeamQuotaRow = NonNullable<UserQuotaSnapshotPayload['team_quotas']>[number];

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
  const teamQuotas = snapshot?.team_quotas ?? [];

  const teamColumns: Array<DataTableColumn<TeamQuotaRow>> = [
    {
      key: 'user',
      header: 'Usuário',
      render: (row) => <span className={styles.cellStrong}>{row.owner_user_id}</span>,
    },
    {
      key: 'requests',
      header: 'Req. hoje',
      align: 'end',
      render: (row) => (
        <span className={styles.cellMono}>
          {row.usage.requests_today} / {row.daily_request_limit}
        </span>
      ),
    },
    {
      key: 'cost',
      header: 'Gasto mês',
      align: 'end',
      render: (row) => (
        <span className={styles.cellMono}>
          US$ {row.usage.cost_month_usd.toFixed(2)} / US$ {row.monthly_cost_limit_usd.toFixed(2)}
        </span>
      ),
    },
    {
      key: 'policy',
      header: 'Política',
      render: (row) => (
        <span className={styles.cellMuted}>
          {row.enforcement_mode === 'warn_only' ? 'Apenas avisar' : 'Bloquear (429)'}
        </span>
      ),
    },
  ];

  return (
    <Section
      title="Cotas por Usuário & Escala (PostgreSQL / pgvector)"
      subtitle="Limites de uso por conta, orçamento mensal e prontidão do banco vetorial."
      data-testid="team-quotas-section"
    >
      <Grid minItemWidth="wide" gap="md">
        {/* Cartão de Cotas da Conta */}
        <Section
          panel
          headingLevel={3}
          icon={<ShieldCheck size={16} aria-hidden />}
          title="Cota Diária & Orçamento Mensal"
          actions={
            snapshot ? (
              <Badge
                tone={
                  !snapshot.evaluation.allowed
                    ? 'danger'
                    : snapshot.evaluation.warning
                      ? 'warning'
                      : 'success'
                }
              >
                {!snapshot.evaluation.allowed
                  ? 'Limite atingido (HTTP 429)'
                  : snapshot.evaluation.warning
                    ? 'Próximo do limite'
                    : 'Dentro da cota'}
              </Badge>
            ) : undefined
          }
        >
          {loading ? (
            <p className={styles.loading}>Carregando cotas da conta…</p>
          ) : (
            <>
              <div className={styles.progressList}>
                <div className={styles.progressItem}>
                  <div className={styles.progressHeader}>
                    <span>Requisições hoje</span>
                    <span className={styles.tabular}>
                      <strong className={styles.strong}>{snapshot?.usage.requests_today ?? 0}</strong> /{' '}
                      {snapshot?.quota.daily_request_limit ?? 250} ({reqPct.toFixed(0)}%)
                    </span>
                  </div>
                  <progress
                    className={styles.progress}
                    max={100}
                    value={reqPct}
                    data-tone={reqPct >= 100 ? 'danger' : reqPct >= 80 ? 'warning' : 'info'}
                    aria-label="Consumo da cota diária de requisições"
                  />
                </div>

                <div className={styles.progressItem}>
                  <div className={styles.progressHeader}>
                    <span>Orçamento mensal de IA</span>
                    <span className={styles.tabular}>
                      <strong className={styles.strong}>
                        US$ {(snapshot?.usage.cost_month_usd ?? 0).toFixed(2)}
                      </strong>{' '}
                      / US$ {(snapshot?.quota.monthly_cost_limit_usd ?? 25).toFixed(2)} ({costPct.toFixed(0)}%)
                    </span>
                  </div>
                  <progress
                    className={styles.progress}
                    max={100}
                    value={costPct}
                    data-tone={costPct >= 100 ? 'danger' : costPct >= 80 ? 'warning' : 'success'}
                    aria-label="Consumo do orçamento mensal de IA"
                  />
                </div>
              </div>

              {snapshot?.evaluation.reason && (
                <Alert tone="warning" icon={<AlertTriangle size={14} aria-hidden />}>
                  {snapshot.evaluation.reason}
                </Alert>
              )}

              <form onSubmit={(e) => void handleSaveQuota(e)} className={styles.quotaForm}>
                <FormField id="quota-daily-limit" label="Limite diário de requisições">
                  <Input
                    id="quota-daily-limit"
                    type="number"
                    min={1}
                    max={100000}
                    step={1}
                    value={dailyLimit}
                    onChange={(e) => setDailyLimit(e.target.value)}
                    className={styles.tabular}
                  />
                </FormField>

                <FormField id="quota-monthly-budget" label="Orçamento mensal (US$)">
                  <Input
                    id="quota-monthly-budget"
                    type="number"
                    min={0.1}
                    max={100000}
                    step="0.01"
                    value={monthlyBudget}
                    onChange={(e) => setMonthlyBudget(e.target.value)}
                    className={styles.tabular}
                  />
                </FormField>

                <FormField id="quota-enforcement-mode" label="Modo de aplicação">
                  <Select
                    id="quota-enforcement-mode"
                    value={enforcementMode}
                    onChange={(e) =>
                      setEnforcementMode(e.target.value === 'warn_only' ? 'warn_only' : 'enforce')
                    }
                  >
                    <option value="enforce">Bloquear ao exceder (429)</option>
                    <option value="warn_only">Apenas avisar</option>
                  </Select>
                </FormField>

                <div className={styles.submitCell}>
                  <Button type="submit" disabled={saving} variant="primary" size="sm" block>
                    {saving ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                    <span>{saving ? 'Salvando…' : 'Salvar cota'}</span>
                  </Button>
                </div>
              </form>
            </>
          )}
        </Section>

        {/* Cartão de Prontidão PostgreSQL + pgvector */}
        <Section
          panel
          headingLevel={3}
          icon={<Database size={16} aria-hidden />}
          title="Escala de Banco (PostgreSQL + pgvector)"
          actions={
            <span
              className={styles.engineStatus}
              data-tone={snapshot?.postgres.active_engine === 'postgresql_pgvector' ? 'success' : 'accent'}
            >
              {snapshot?.postgres.active_engine === 'postgresql_pgvector'
                ? 'PostgreSQL Ativo'
                : 'SQLite WAL Ativo'}
            </span>
          }
        >
          <p className={styles.description}>
            {snapshot?.postgres.recommendation ||
              'Operando em SQLite WAL local-first. Exporte o script idempotente PostgreSQL + pgvector (índice vetorial HNSW) ao escalar para equipes maiores.'}
          </p>

          <Grid minItemWidth="panel" gap="sm">
            <div className={styles.infoCard}>
              <span className={styles.infoLabel}>Versão do schema</span>
              <span className={styles.infoValue}>
                {snapshot?.postgres.schema_version || '2.3.0-pgvector'}
              </span>
            </div>
            <div className={styles.infoCard}>
              <span className={styles.infoLabel}>Estrutura vetorial</span>
              <span className={styles.infoValue}>
                {snapshot?.postgres.tables_defined ?? 9} tabelas · HNSW
              </span>
            </div>
          </Grid>

          <Toolbar label="Ações do banco pgvector">
            <Button
              type="button"
              onClick={() => void handleCopyPgvectorSql()}
              disabled={copyingSql}
              variant="secondary"
              size="xs"
            >
              {copiedSql ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
              <span>{copiedSql ? 'SQL copiado' : 'Copiar SQL pgvector'}</span>
            </Button>
            <Button
              type="button"
              onClick={() => void handleDownloadPgvectorSql()}
              variant="secondary"
              size="xs"
            >
              <Download size={13} aria-hidden />
              <span>Baixar schema .sql</span>
            </Button>
          </Toolbar>
        </Section>
      </Grid>

      {/* Visão de Equipe (Admin) */}
      {teamQuotas.length > 0 && (
        <Section
          panel
          headingLevel={3}
          title={`Cotas registradas da equipe (${teamQuotas.length})`}
        >
          <DataTable
            label="Cotas registradas da equipe"
            columns={teamColumns}
            rows={teamQuotas}
            getRowKey={(row) => row.owner_user_id}
            dense
          />
        </Section>
      )}
    </Section>
  );
};
