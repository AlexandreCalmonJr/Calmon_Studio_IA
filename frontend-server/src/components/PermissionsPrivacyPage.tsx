import { useState } from 'react';
import {
  Check,
  Download,
  FileText,
  HardDrive,
  Lock,
  ShieldCheck,
  X,
} from 'lucide-react';
import { Switch } from './ui';

interface AgentRule {
  agent: string;
  role: string;
  disk: string;
  code: boolean;
  network: boolean;
  web: boolean;
  webProxy?: boolean;
}

const AGENT_MATRIX: AgentRule[] = [
  { agent: 'Orion', role: 'Infraestrutura', disk: 'Apenas Leitura', code: true, network: false, web: false },
  { agent: 'Sentinela', role: 'Segurança', disk: 'Acesso Restrito', code: true, network: false, web: false },
  { agent: 'Dante', role: 'Full-Stack', disk: 'Pasta de Projetos', code: true, network: false, web: false },
  { agent: 'Atlas', role: 'Pesquisador', disk: 'Apenas Leitura', code: false, network: false, web: true, webProxy: true },
  { agent: 'Maya', role: 'Criativa', disk: 'Apenas Leitura', code: false, network: false, web: false },
  { agent: 'Clara', role: 'Idiomas', disk: 'Sem Acesso', code: false, network: false, web: false },
];

interface OfflineControls {
  airGapped: boolean;
  encryptAtRest: boolean;
  zeroTelemetry: boolean;
  autoMemoryCleanup: boolean;
}

const OFFLINE_CONTROLS: Array<{ id: keyof OfflineControls; label: string; hint: string }> = [
  { id: 'airGapped', label: 'Isolamento total offline (Air-Gapped)', hint: 'Bloquear toda e qualquer requisição externa de rede' },
  { id: 'encryptAtRest', label: 'Criptografia de repouso local', hint: 'Criptografar banco vetorial e chats no disco local' },
  { id: 'zeroTelemetry', label: 'Zero telemetria de uso', hint: 'Impedir envio de dados de diagnóstico e uso local' },
  { id: 'autoMemoryCleanup', label: 'Limpeza automática de memória', hint: 'Limpar cache de contexto da GPU após inatividade' },
];

function AccessCell({ allowed, proxy }: { allowed: boolean; proxy?: boolean }) {
  if (!allowed) {
    return (
      <span className="flex items-center gap-1 text-[10.5px] text-[#9A948A]">
        <X className="h-2.5 w-2.5" aria-hidden="true" /> Bloqueado
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1 text-[10.5px] text-[#3A7D52]">
      <Check className="h-2.5 w-2.5" aria-hidden="true" /> Permitido{proxy ? ' (Proxy)' : ''}
    </span>
  );
}

/** Central de Permissões e Privacidade Local. */
export function PermissionsPrivacyPage() {
  const [controls, setControls] = useState<OfflineControls>({
    airGapped: false,
    encryptAtRest: false,
    zeroTelemetry: false,
    autoMemoryCleanup: false,
  });

  return (
    <main className="flex h-full min-w-0 flex-1 flex-col overflow-y-auto bg-[#F7F5F0] thin-scroll">
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 px-6 py-4">
        <div className="text-[12.5px]">
          <span className="text-[#7A756C]">Configurações</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="text-[#7A756C]">Segurança</span>
          <span className="mx-2 text-[#B8B2A6]">/</span>
          <span className="font-semibold text-[#1E1D1B]">Permissões e Privacidade</span>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="m-0 text-[22px] font-semibold tracking-[-0.02em] text-[#1E1D1B]">
              Central de Permissões e Privacidade Local
            </h1>
            <p className="m-0 mt-0.5 text-[12.5px] text-[#7A756C]">
              Gerencie o firewall local, isolamento de agentes em sandbox, residência de dados e
              controle de auditoria offline.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
              <Download className="h-3.5 w-3.5" /> Exportar Relatório de Auditoria
            </button>
            <button type="button" className="flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-3 text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
              <ShieldCheck className="h-3.5 w-3.5" /> Configurações de Segurança
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <ShieldCheck className="h-3 w-3" aria-hidden="true" /> Firewall Local-First
            </p>
            <p className="m-0 mt-1 flex items-center gap-1 text-[15px] font-semibold text-[#1E1D1B]">
              <Check className="h-3.5 w-3.5 text-[#3A7D52]" aria-hidden="true" /> Ativo • Modo Isolado
            </p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
              Bloqueio total de conexões externas não autorizadas • 0 vazamentos
            </p>
            <p className="m-0 mt-1 text-[10px] text-[#8C877E]">Regras do kernel ativas • Rede local isolada</p>
          </div>
          <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <HardDrive className="h-3 w-3" aria-hidden="true" /> Residência dos Dados
            </p>
            <p className="m-0 mt-1 text-[15px] font-semibold text-[#1E1D1B]">100% On-Premise</p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
              Localização: SSD Local (~/CalmonStudio) • Criptografia AES-256
            </p>
            <p className="m-0 mt-1 text-[10px] text-[#8C877E]">Modo 100% Offline • Sem armazenamento em nuvem</p>
          </div>
          <div className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <p className="m-0 flex items-center gap-1.5 text-[11px] text-[#8C877E]">
              <Lock className="h-3 w-3" aria-hidden="true" /> Isolamento de Agentes (Sandbox)
            </p>
            <p className="m-0 mt-1 text-[15px] font-semibold text-[#1E1D1B]">Ativo em todos os Agentes</p>
            <p className="m-0 mt-0.5 text-[10.5px] text-[#8C877E]">
              Processos restritos via namespaces e conteinerização local
            </p>
            <p className="m-0 mt-1 text-[10px] text-[#8C877E]">Ambiente isolado • Acesso a disco controlado</p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_380px]">
          <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
            <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">Matriz de Permissões por Agente (Sandbox)</h2>
            <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">Controle granular de acesso por agente local</p>

            <div className="mt-2.5 overflow-x-auto">
              <table className="w-full min-w-[620px] border-collapse text-left">
                <thead className="bg-[#F6F3EC] text-[10px] font-medium text-[#6E6A63]">
                  <tr className="border-b border-[#EAE6DF]">
                    {['Agente', 'Disco Local', 'Execução de Código', 'Rede Externa', 'Acesso à Web', 'Status Sandbox'].map((label) => (
                      <th key={label} scope="col" className="px-2.5 py-1.5">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="text-[11px]">
                  {AGENT_MATRIX.map((rule) => (
                    <tr key={rule.agent} className="border-b border-[#F0ECE3] last:border-b-0">
                      <td className="px-2.5 py-2">
                        <p className="m-0 font-medium text-[#1E1D1B]">{rule.agent}</p>
                        <p className="m-0 text-[9.5px] text-[#8C877E]">({rule.role})</p>
                      </td>
                      <td className="px-2.5 py-2 text-[#6E6A63]">{rule.disk}</td>
                      <td className="px-2.5 py-2">
                        <AccessCell allowed={rule.code} />
                      </td>
                      <td className="px-2.5 py-2">
                        <AccessCell allowed={rule.network} />
                      </td>
                      <td className="px-2.5 py-2">
                        <AccessCell allowed={rule.web} proxy={rule.webProxy} />
                      </td>
                      <td className="px-2.5 py-2">
                        <span className="rounded-full bg-[#EFECE5] px-1.5 py-0.5 text-[9.5px] text-[#57534E]">
                          Isolado
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button type="button" className="mt-2 text-[10.5px] text-[#8C877E] underline underline-offset-2 hover:text-[#1E1D1B]">
              Editar regras avançadas de sandbox...
            </button>
          </section>

          <div className="flex flex-col gap-3">
            <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
              <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">Residência de Dados &amp; Controles Offline</h2>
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
            </section>

            <section className="rounded-2xl border border-[#EAE6DF] bg-[#FDFBF7] p-3.5">
              <h2 className="m-0 text-[13px] font-semibold text-[#1E1D1B]">Controle de Auditoria &amp; Logs Locais</h2>
              <p className="m-0 mt-1 text-[11px] font-medium text-[#4A4640]">Logs de Auditoria de Privacidade</p>
              <p className="m-0 text-[10.5px] text-[#8C877E]">Período monitorado: Últimos 30 dias • 2.410 eventos</p>
              <div className="mt-2 flex flex-col gap-1.5">
                <button type="button" className="flex h-7 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[11px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
                  <Download className="h-3 w-3" /> Exportar Log de Auditoria Completo (CSV)
                </button>
                <button type="button" className="flex h-7 items-center gap-1.5 rounded-lg border border-[#E5E0D6] bg-white px-2.5 text-[11px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD]">
                  <FileText className="h-3 w-3" /> Gerar Relatório de Conformidade (PDF)
                </button>
              </div>
              <p className="m-0 mt-2 text-[9.5px] text-[#8C877E]">
                Armazenado localmente em ~/CalmonStudio/audit_logs.json
              </p>
            </section>
          </div>
        </div>

        <p className="m-0 flex items-center justify-center gap-1 pb-2 text-center text-[10.5px] text-[#8C877E]">
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          Certificação Local-First: O Calmon Studio opera inteiramente em sua máquina. Nenhuma chave,
          documento ou conversa é compartilhada externamente.
        </p>
      </div>
    </main>
  );
}
