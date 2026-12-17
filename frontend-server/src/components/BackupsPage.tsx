import { useState } from 'react';
import {
  Check,
  Clock,
  Download,
  HardDrive,
  Lock,
  ShieldCheck,
  Upload,
} from 'lucide-react';

export function BackupsPage() {
  const [autoBackup, setAutoBackup] = useState(true);
  const [frequency, setFrequency] = useState('Diariamente (às 02:00)');
  const [backupPath, setBackupPath] = useState('/Volumes/BackupExterno/CalmonStudio_Backups');
  const [retention, setRetention] = useState('Manter últimas 10 cópias (remover antigas)');
  const [createdNotice, setCreatedNotice] = useState(false);

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
      {/* Breadcrumb */}
      <div className="px-7 py-3.5 border-b border-[#EAE6DF] text-[13px] shrink-0">
        <span className="text-[#7A756C]">Configurações</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="text-[#7A756C]">Sistema</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="font-semibold text-[#1E1D1B]">
          Backups e Sincronização
        </span>
      </div>

      <div className="px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
              Backups e Sincronização Local
            </h1>
            <p className="text-[12.5px] text-[#7A756C] mt-1">
              Gerencie cópias de segurança, criptografia do cofre local e rotinas de sincronização offline.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Exportar Backup</span>
            </button>
            <button
              type="button"
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Importar Backup</span>
            </button>
          </div>
        </div>

        {/* 3 Top Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
                <Lock className="w-3.5 h-3.5" />
                <span>Cofre de Dados Local</span>
              </div>
              <div className="mt-2 text-[16px] font-semibold text-[#1E1D1B]">
                Criptografado • Ativo
              </div>
              <div className="mt-1 text-[11.5px] text-[#7A756C]">
                Algoritmo: AES-256-GCM • Chave local gerada
              </div>
            </div>
            <div className="mt-4 flex items-center gap-1.5 text-[12px] text-[#4B7B5C] font-medium">
              <Check className="w-3.5 h-3.5" />
              <span>100% Protegido no disco local</span>
            </div>
          </div>

          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
                <Clock className="w-3.5 h-3.5" />
                <span>Última Cópia de Segurança</span>
              </div>
              <div className="mt-2 text-[16px] font-semibold text-[#1E1D1B]">
                Hoje, 12:40
              </div>
              <div className="mt-1 text-[11.5px] text-[#7A756C]">
                Tamanho: 4.82 GB • 18 projetos • 24 agentes
              </div>
            </div>
            <button
              type="button"
              className="mt-4 text-left text-[12px] font-medium text-[#1E1D1B] hover:underline cursor-pointer"
            >
              Ver histórico
            </button>
          </div>

          <div className="rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-1.5 text-[11.5px] text-[#7A756C]">
                <HardDrive className="w-3.5 h-3.5" />
                <span>Destino Configurado</span>
              </div>
              <div className="mt-2 text-[16px] font-semibold text-[#1E1D1B]">
                SSD Externo / Disco Local
              </div>
              <div className="mt-1 text-[11.5px] text-[#7A756C]">
                Espaço livre: 320 GB em /Volumes/BackupLocal
              </div>
            </div>
            <button
              type="button"
              className="mt-4 text-left text-[12px] font-medium text-[#1E1D1B] hover:underline cursor-pointer"
            >
              Alterar destino
            </button>
          </div>
        </div>

        {/* 2-Column Controls */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Agendamento Automático */}
          <section className="lg:col-span-6 rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 flex flex-col gap-5">
            <div>
              <h2 className="text-[15px] font-semibold text-[#1E1D1B]">
                Agendamento Automático
              </h2>
              <p className="text-[12px] text-[#7A756C] mt-0.5">
                Configure quando e onde as cópias de segurança devem ser salvas automaticamente.
              </p>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-[12.5px] font-semibold text-[#1E1D1B]">
                  Ativar backup automático
                </div>
                <div className="text-[11.5px] text-[#7A756C]">
                  Salvar cópias periodicamente sem interromper o trabalho
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoBackup}
                onClick={() => setAutoBackup((v) => !v)}
                className={`w-9 h-5 rounded-full p-0.5 transition-colors cursor-pointer shrink-0 ${
                  autoBackup ? 'bg-[#D6B8A5]' : 'bg-[#D6D0C4]'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                    autoBackup ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="text-[12.5px] font-semibold text-[#1E1D1B]">
                Frequência
              </div>
              <select
                value={frequency}
                onChange={(e) => setFrequency(e.target.value)}
                className="h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] focus:outline-none cursor-pointer"
              >
                <option>De hora em hora</option>
                <option>Diariamente (às 02:00)</option>
                <option>Semanalmente</option>
                <option>Manual</option>
              </select>
            </div>

            <div>
              <div className="text-[12.5px] font-semibold text-[#1E1D1B]">
                Destino do Backup
              </div>
              <div className="text-[11.5px] text-[#7A756C] mt-0.5">
                Pasta de destino local ou externa
              </div>
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="text"
                  value={backupPath}
                  onChange={(e) => setBackupPath(e.target.value)}
                  className="flex-1 h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] focus:outline-none"
                />
                <button
                  type="button"
                  className="h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] font-medium text-[#1E1D1B] hover:border-[#CFC9BD] cursor-pointer"
                >
                  Alterar pasta...
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 flex-wrap">
              <div className="text-[12.5px] font-semibold text-[#1E1D1B]">
                Retenção de arquivos
              </div>
              <select
                value={retention}
                onChange={(e) => setRetention(e.target.value)}
                className="h-9 px-3 rounded-xl bg-white border border-[#E5E0D6] text-[12px] text-[#1E1D1B] focus:outline-none cursor-pointer"
              >
                <option>Manter últimas 10 cópias (remover antigas)</option>
                <option>Manter últimas 30 cópias</option>
                <option>Manter todas</option>
              </select>
            </div>
          </section>

          {/* Right: Controles de Backup & Restauração */}
          <section className="lg:col-span-6 rounded-2xl bg-[#FDFBF7] border border-[#EAE6DF] p-5 flex flex-col gap-4">
            <div>
              <h2 className="text-[15px] font-semibold text-[#1E1D1B]">
                Controles de Backup &amp; Restauração
              </h2>
              <p className="text-[12px] text-[#7A756C] mt-0.5">
                Gere backups manuais completos ou restaure seu ambiente local a partir de um arquivo existente.
              </p>
            </div>

            <div className="rounded-xl bg-[#FAF8F4] border border-[#EAE6DF] p-4 flex items-center justify-between gap-4">
              <div>
                <div className="text-[13px] font-semibold text-[#1E1D1B]">
                  Exportar Cópia Completa
                </div>
                <div className="text-[11.5px] text-[#7A756C] mt-0.5 leading-relaxed">
                  Gera um arquivo compacto criptografado (.calmonbackup) contendo projetos, chats, agentes, configurações e bases locais.
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCreatedNotice(true);
                  setTimeout(() => setCreatedNotice(false), 1800);
                }}
                className="px-3.5 py-2 rounded-xl bg-[#1E1D1B] hover:bg-[#33312D] text-white text-[12px] font-medium shrink-0 transition-colors cursor-pointer"
              >
                {createdNotice ? 'Backup Criado ✓' : 'Criar Backup Completo Agora'}
              </button>
            </div>

            <div className="rounded-xl bg-[#FAF8F4] border border-[#EAE6DF] p-4 flex items-center justify-between gap-4">
              <div>
                <div className="text-[13px] font-semibold text-[#1E1D1B]">
                  Importar / Restaurar
                </div>
                <div className="text-[11.5px] text-[#7A756C] mt-0.5 leading-relaxed">
                  Restaure dados a partir de um backup anterior. Isso substituirá as configurações locais atuais.
                </div>
              </div>
              <button
                type="button"
                className="px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] hover:border-[#CFC9BD] text-[12px] font-medium text-[#1E1D1B] shrink-0 cursor-pointer"
              >
                Restaurar de um Arquivo...
              </button>
            </div>

            <div className="rounded-xl bg-[#FAF8F4] border border-[#EAE6DF] p-4 flex items-center justify-between gap-4">
              <div>
                <div className="text-[13px] font-semibold text-[#1E1D1B]">
                  Sincronização Local (NAS / Rede Local)
                </div>
                <div className="text-[11.5px] text-[#7A756C] mt-0.5">
                  Pasta de rede local sincronizada: Não configurada
                </div>
              </div>
              <button
                type="button"
                className="px-3.5 py-2 rounded-xl bg-white border border-[#E5E0D6] hover:border-[#CFC9BD] text-[12px] font-medium text-[#1E1D1B] shrink-0 cursor-pointer"
              >
                Configurar sincronização em NAS
              </button>
            </div>
          </section>
        </div>

        {/* Footer Note */}
        <div className="pb-4 flex items-center justify-center gap-1.5 text-[11.5px] text-[#7A756C]">
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>
            Local-first: Seus backups são armazenados estritamente nos destinos locais indicados e nunca são enviados para a nuvem.
          </span>
        </div>
      </div>
    </main>
  );
}
