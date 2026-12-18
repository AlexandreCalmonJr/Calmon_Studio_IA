import { useState } from 'react';
import { Clock, ShieldCheck, Wifi } from 'lucide-react';
import { BrainPortabilityCard } from './BrainPortabilityCard';
import { BrainSchemaCard } from './BrainSchemaCard';
import { StorageOverviewCard } from './StorageOverviewCard';
import { Badge, Button, Card, Field, SelectInput, Switch, TextInput } from './ui';

/**
 * Armazenamento & Backups: uso real de disco/banco, schema e portabilidade
 * (.calmon-pack), mais o agendamento local e a sincronização em rede.
 */
export function BackupsPage() {
  const [autoBackup, setAutoBackup] = useState(true);
  const [frequency, setFrequency] = useState('Diariamente (às 02:00)');
  const [backupPath, setBackupPath] = useState('');
  const [retention, setRetention] = useState('Manter últimas 10 cópias (remover antigas)');
  const [settingsNotice, setSettingsNotice] = useState(false);

  const saveSettings = () => {
    setSettingsNotice(true);
    window.setTimeout(() => setSettingsNotice(false), 1600);
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
      <div className="px-4 md:px-7 py-3.5 border-b border-[#EAE6DF] text-[13px] shrink-0">
        <span className="text-[#7A756C]">Configurações</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="text-[#7A756C]">Sistema</span>
        <span className="mx-2 text-[#B8B2A6]">/</span>
        <span className="font-semibold text-[#1E1D1B]">Armazenamento e Backups</span>
      </div>

      <div className="px-4 md:px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
        <div>
          <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[#1E1D1B] leading-tight">
            Armazenamento &amp; Backups
          </h1>
          <p className="text-[12.5px] text-[#7A756C] mt-1">
            Uso de disco, banco SQLite, schema, backups, cotas do estúdio e portabilidade dos dados.
          </p>
        </div>

        <StorageOverviewCard />
        <BrainSchemaCard />

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Card
            title="Agendamento automático"
            description="Quando e onde as cópias locais são salvas."
            actions={<Clock size={15} aria-hidden="true" className="text-[#8C877E]" />}
          >
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="m-0 text-[12.5px] font-semibold text-[#1E1D1B]">
                    Ativar backup automático
                  </p>
                  <p className="m-0 text-[11.5px] text-[#7A756C]">
                    Salvar cópias periodicamente sem interromper o trabalho
                  </p>
                </div>
                <Switch
                  checked={autoBackup}
                  onChange={setAutoBackup}
                  label="Ativar backup automático"
                />
              </div>

              <Field label="Frequência" htmlFor="backup-frequency">
                <SelectInput
                  id="backup-frequency"
                  value={frequency}
                  onChange={(event) => setFrequency(event.target.value)}
                >
                  <option>De hora em hora</option>
                  <option>Diariamente (às 02:00)</option>
                  <option>Semanalmente</option>
                  <option>Manual</option>
                </SelectInput>
              </Field>

              <Field
                label="Destino do backup"
                htmlFor="backup-path"
                hint="Pasta local ou externa onde as cópias serão gravadas."
              >
                <div className="flex items-center gap-2">
                  <TextInput
                    id="backup-path"
                    value={backupPath}
                    placeholder="Ex: D:/CalmonBackups"
                    onChange={(event) => setBackupPath(event.target.value)}
                  />
                  <Button variant="secondary" size="sm" className="shrink-0">
                    Escolher…
                  </Button>
                </div>
              </Field>

              <Field label="Retenção de arquivos" htmlFor="backup-retention">
                <SelectInput
                  id="backup-retention"
                  value={retention}
                  onChange={(event) => setRetention(event.target.value)}
                >
                  <option>Manter últimas 10 cópias (remover antigas)</option>
                  <option>Manter últimas 30 cópias</option>
                  <option>Manter todas</option>
                </SelectInput>
              </Field>

              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" onClick={saveSettings}>
                  Salvar agendamento
                </Button>
                {settingsNotice ? (
                  <span className="text-[11px] text-[#3A7D52]" role="status">
                    Preferências salvas.
                  </span>
                ) : null}
              </div>
            </div>
          </Card>

          <Card
            title="Sincronização local (NAS / rede)"
            description="Espelhe os backups em outra máquina da rede local."
            actions={<Wifi size={15} aria-hidden="true" className="text-[#8C877E]" />}
          >
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] text-[#7A756C]">Pasta de rede sincronizada</span>
                <Badge tone="neutral">Não configurada</Badge>
              </div>
              <p className="m-0 text-[11.5px] leading-relaxed text-[#7A756C]">
                Aponte para um compartilhamento da rede local e o estúdio replica cada backup
                criado. Nenhum dado sai da sua rede.
              </p>
              <div>
                <Button variant="secondary" size="sm">
                  Configurar sincronização em NAS
                </Button>
              </div>
            </div>
          </Card>
        </div>

        <BrainPortabilityCard />

        <div className="pb-4 flex items-center justify-center gap-1.5 text-[11.5px] text-[#7A756C]">
          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
          <span>
            Local-first: seus backups ficam estritamente nos destinos locais indicados e nunca são
            enviados para a nuvem.
          </span>
        </div>
      </div>
    </main>
  );
}
