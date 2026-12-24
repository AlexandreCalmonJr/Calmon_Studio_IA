import { useEffect, useState } from 'react';
import { Download, FileText, HardDrive, Lock, ShieldCheck } from 'lucide-react';
import {
  fetchPermissionsMatrix,
  type AgentPermissionRule,
} from '../lib/security';
import { auditLogsToCsv, fetchAuditLogs } from '../lib/audit';
import { downloadPythonArtifact, generatePythonPdf } from '../lib/pythonArtifacts';
import { Alert, Badge, Switch } from './ui';

const CAPABILITY_LABELS: Array<{
  key: keyof AgentPermissionRule['capabilities'];
  label: string;
}> = [
  { key: 'read', label: 'Leitura' },
  { key: 'create', label: 'Criação' },
  { key: 'modify_diff', label: 'Editar (diff)' },
  { key: 'run_terminal', label: 'Terminal' },
  { key: 'network', label: 'Rede' },
  { key: 'integrations', label: 'Integrações' },
];

const MODE_LABEL: Record<string, string> = {
  read_only: 'Somente leitura',
  ask_approval: 'Pede aprovação',
  autonomous: 'Autônomo',
  blocked: 'Bloqueado',
};

interface OfflineControls {
  airGapped: boolean;
  encryptAtRest: boolean;
  zeroTelemetry: boolean;
  autoMemoryCleanup: boolean;
}

const CONTROLS_KEY = 'calmon_new_ui_privacy_controls';
const CONTROLS_DEFAULTS: OfflineControls = {
  airGapped: false,
  encryptAtRest: false,
  zeroTelemetry: false,
  autoMemoryCleanup: false,
};
const OFFLINE_CONTROLS: Array<{ id: keyof OfflineControls; label: string; hint: string }> = [
  {
    id: 'airGapped',
    label: 'Isolamento total offline (Air-Gapped)',
    hint: 'Bloquear toda e qualquer requisição externa de rede',
  },
  {
    id: 'encryptAtRest',
    label: 'Criptografia de repouso local',
    hint: 'Criptografar banco vetorial e chats no disco local',
  },
  {
    id: 'zeroTelemetry',
    label: 'Zero telemetria de uso',
    hint: 'Impedir envio de dados de diagnóstico e uso local',
  },
  {
    id: 'autoMemoryCleanup',
    label: 'Limpeza automática de memória',
    hint: 'Limpar cache de contexto da GPU após inatividade',
  },
];

function loadControls(): OfflineControls {
  try {
    const raw = localStorage.getItem(CONTROLS_KEY);
    return raw
      ? { ...CONTROLS_DEFAULTS, ...(JSON.parse(raw) as Partial<OfflineControls>) }
      : CONTROLS_DEFAULTS;
  } catch {
    return CONTROLS_DEFAULTS;
  }
}

function AccessCell({ allowed, proxy }: { allowed: boolean; proxy?: boolean }) {
  if (!allowed) {
    return (
      <span className="flex items-center gap-1 text-[10.5px] text-[#9A948A]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#D6D0C4]" aria-hidden="true" /> bloqueado
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1 text-[10.5px] text-[#3A7D52]">
      <span className="h-1.5 w-1.5 rounded-full bg-[#3A9B5C]" aria-hidden="true" />
      {proxy ? 'via proxy' : 'permitido'}
    </span>
  );
}

const STAT_CARD = 'rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5';

/** Central de Permissões e Privacidade Local sobre a matriz real do backend. */
export function PermissionsPrivacyPage() {
  const [controls, setControls] = useState<OfflineControls>(loadControls);
  const [rules, setRules] = useState<AgentPermissionRule[]>([]);
  const [vaultLocked, setVaultLocked] = useState(false);
  const [auditTotal, setAuditTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(CONTROLS_KEY, JSON.stringify(controls));
    } catch {
      // storage indisponível: vale só a sessão
    }
  }, [controls]);

  useEffect(() => {
    let active = true;
    Promise.allSettled([fetchPermissionsMatrix(), fetchAuditLogs({ limit: 1 })])
      .then(([matrix, audit]) => {
        if (!active) return;
        if (matrix.status === 'fulfilled') {
          setRules(Array.isArray(matrix.value.rules) ? matrix.value.rules : []);
          setVaultLocked(Boolean(matrix.value.vault_locked));
          setError(null);
        } else {
          setError(
            matrix.reason instanceof Error
              ? matrix.reason.message
              : 'Falha ao carregar a matriz de permissões.'
          );
        }
        if (audit.status === 'fulfilled') setAuditTotal(Number(audit.value.total) || 0);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const download = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const exportAuditCsv = async () => {
    setBusy('audit');
    setError(null);
    try {
      const data = await fetchAuditLogs({ limit: 200, offset: 0 });
      download(
        new Blob([auditLogsToCsv(data.logs || [])], { type: 'text/csv;charset=utf-8' }),
        'auditoria-privacidade.csv'
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Falha ao exportar a auditoria.');
    } finally {
      setBusy(null);
    }
  };

  const exportCompliancePdf = async () => {
    setBusy('pdf');
    setError(null);
    try {
      const file = await generatePythonPdf({
        title: 'Relatório de Conformidade',
        sections: rules.map((rule) => ({
          title: `${rule.proper_name || rule.agent_name || rule.agent_role} (${rule.agent_role})`,
          bullets: [
            `Modo: ${MODE_LABEL[rule.mode] ?? rule.mode}`,
            `Escopo: ${rule.folder_scope || 'sem escopo'}`,
            `Capacidades: ${
              CAPABILITY_LABELS.filter((cap) => Boolean(rule.capabilities?.[cap.key]))
                .map((cap) => cap.label)
                .join(', ') || 'nenhuma'
            }`,
          ],
        })),
      });
      downloadPythonArtifact(file);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Falha ao gerar o relatório PDF.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
              Gerencie o firewall local, isolamento de agentes em sandbox, residência de dados e
              controle de auditoria offline.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void exportAuditCsv()}
              disabled={busy !== null}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" /> Exportar Relatório de Auditoria
            </button>
            <button
              type="button"
              onClick={() => void exportCompliancePdf()}
              disabled={busy !== null || rules.length === 0}
              className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:opacity-50"
            >
              <FileText className="h-3.5 w-3.5" />
              {busy === 'pdf' ? 'Gerando PDF…' : 'Relatório de Conformidade (PDF)'}
            </button>
          </div>
        </div>

        {error ? (
          <Alert tone="danger" title="Permissões & Privacidade">
            {error}
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className={STAT_CARD}>
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <ShieldCheck className="h-3 w-3" aria-hidden="true" /> Matriz de Permissões
            </p>
            <p className="m-0 mt-1 text-[15px] font-semibold text-[#1E1D1B]">
              {loading ? 'Carregando…' : `${rules.length} agente(s)`}
            </p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
              Regras reais de sandbox por agente (GET /security/permissions-matrix)
            </p>
          </div>
          <div className={STAT_CARD}>
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <HardDrive className="h-3 w-3" aria-hidden="true" /> Residência dos Dados
            </p>
            <p className="m-0 mt-1 text-[15px] font-semibold text-[#1E1D1B]">SQLite local</p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
              Cofre {vaultLocked ? 'travado' : 'aberto'} • sem armazenamento em nuvem
            </p>
          </div>
          <div className={STAT_CARD}>
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <Lock className="h-3 w-3" aria-hidden="true" /> Auditoria
            </p>
            <p className="m-0 mt-1 text-[15px] font-semibold text-[#1E1D1B]">
              {auditTotal === null ? 'indisponível' : `${auditTotal} evento(s)`}
            </p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
              Registrados no banco local (GET /audit/logs)
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_380px]">
          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
              Matriz de Permissões por Agente (Sandbox)
            </h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">
              Controle granular de acesso por agente local
            </p>

            <div className="mt-2.5 overflow-x-auto">
              {loading ? (
                <p className="m-0 text-[11.5px] text-[#8C877E]" role="status">
                  Carregando matriz do backend…
                </p>
              ) : rules.length === 0 ? (
                <p className="m-0 text-[11.5px] text-[#8C877E]">
                  Nenhum agente reportado na matriz.
                </p>
              ) : (
                <table className="w-full min-w-[760px] border-collapse text-left">
                  <thead className="bg-[#F6F3EC] text-[10px] font-medium text-[#6E6A63]">
                    <tr className="border-b border-[#EAE6DF]">
                      {['Agente', 'Modo', 'Escopo', ...CAPABILITY_LABELS.map((cap) => cap.label)].map(
                        (label) => (
                          <th key={label} scope="col" className="px-2.5 py-1.5">
                            {label}
                          </th>
                        )
                      )}
                    </tr>
                  </thead>
                  <tbody className="text-[11px]">
                    {rules.map((rule) => (
                      <tr key={rule.agent_role} className="border-b border-[#F0ECE3] last:border-b-0">
                        <td className="px-2.5 py-2">
                          <p className="m-0 font-medium text-[#1E1D1B]">
                            {rule.proper_name || rule.agent_name || rule.agent_role}
                          </p>
                          <p className="m-0 text-[9.5px] text-[#8C877E]">({rule.agent_role})</p>
                        </td>
                        <td className="px-2.5 py-2">
                          <Badge tone={rule.mode === 'blocked' ? 'danger' : rule.mode === 'autonomous' ? 'warning' : 'neutral'}>
                            {MODE_LABEL[rule.mode] ?? rule.mode}
                          </Badge>
                        </td>
                        <td className="px-2.5 py-2 font-mono text-[10px] text-[#6E6A63]">
                          {rule.folder_scope || '—'}
                        </td>
                        {CAPABILITY_LABELS.map((cap) => (
                          <td key={cap.key} className="px-2.5 py-2">
                            <AccessCell allowed={Boolean(rule.capabilities?.[cap.key])} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>

          <div className="flex flex-col gap-3">
            <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
              <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
                Residência de Dados &amp; Controles Offline
              </h2>
              <div className="mt-2.5 flex flex-col gap-3">
                {OFFLINE_CONTROLS.map((control) => (
                  <div key={control.id} className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="m-0 text-[11.5px] text-[#2C2A27]">{control.label}</p>
                      <p className="m-0 mt-0.5 text-[10px] text-[#8C877E]">{control.hint}</p>
                    </div>
                    <Switch
                      checked={controls[control.id]}
                      onChange={(next) => setControls((prev) => ({ ...prev, [control.id]: next }))}
                      label={control.label}
                    />
                  </div>
                ))}
              </div>
              <p className="m-0 mt-2 text-[9.5px] text-[#8C877E]">
                Preferências locais deste navegador; o isolamento de rede real fica em Segurança.
              </p>
            </section>

            <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
              <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">
                Controle de Auditoria &amp; Logs Locais
              </h2>
              <p className="m-0 mt-1 text-[11px] font-medium text-[#4A4640]">
                Logs de Auditoria de Privacidade
              </p>
              <p className="m-0 text-[10.5px] text-[#8C877E]">
                {auditTotal === null
                  ? 'Total indisponível agora'
                  : `${auditTotal} evento(s) registrados no banco local`}
              </p>
              <div className="mt-2 flex flex-col gap-1.5">
                <button
                  type="button"
                  onClick={() => void exportAuditCsv()}
                  disabled={busy !== null}
                  className="flex h-7 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[11px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:opacity-50"
                >
                  <Download className="h-3 w-3" /> Exportar Log de Auditoria Completo (CSV)
                </button>
                <button
                  type="button"
                  onClick={() => void exportCompliancePdf()}
                  disabled={busy !== null || rules.length === 0}
                  className="flex h-7 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[11px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] disabled:opacity-50"
                >
                  <FileText className="h-3 w-3" />
                  {busy === 'pdf' ? 'Gerando PDF…' : 'Gerar Relatório de Conformidade (PDF)'}
                </button>
              </div>
              <p className="m-0 mt-2 text-[9.5px] text-[#8C877E]">
                Gerado pelo worker Python a partir da matriz real; nada é inventado.
              </p>
            </section>
          </div>
        </div>

        <p className="m-0 flex items-center justify-center gap-1 pb-2 text-center text-[10.5] text-[#8C877E]">
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          Local-First: permissões, auditoria e controle de sandbox ficam na sua máquina.
        </p>
      </div>
    </main>
  );
}
