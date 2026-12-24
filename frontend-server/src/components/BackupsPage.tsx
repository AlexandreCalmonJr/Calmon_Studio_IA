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
  const SETTINGS_KEY = 'calmon_new_ui_backup_settings';
  const NAS_KEY = 'calmon_new_ui_nas_path';
  const loadSettings = () => {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      return raw
        ? (JSON.parse(raw) as {
            autoBackup?: boolean;
            frequency?: string;
            backupPath?: string;
            retention?: string;
          })
        : {};
    } catch {
      return {};
    }
  };
  const saved = loadSettings();
  const [autoBackup, setAutoBackup] = useState(saved.autoBackup ?? true);
  const [frequency, setFrequency] = useState(saved.frequency ?? 'Diariamente (às 02:00)');
  const [backupPath, setBackupPath] = useState(saved.backupPath ?? '');
  const [retention, setRetention] = useState(
    saved.retention ?? 'Manter últimas 10 cópias (remover antigas)'
  );
  const [settingsNotice, setSettingsNotice] = useState(false);
  const [nasPath, setNasPath] = useState(() => {
    try {
      return localStorage.getItem(NAS_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [nasEditing, setNasEditing] = useState(false);
  const [nasNotice, setNasNotice] = useState<string | null>(null);

  const saveSettings = () => {
    try {
      localStorage.setItem(
        SETTINGS_KEY,
        JSON.stringify({ autoBackup, frequency, backupPath, retention })
      );
    } catch {
      // storage indisponível
    }
    setSettingsNotice(true);
    window.setTimeout(() => setSettingsNotice(false), 1600);
  };

  const chooseFolder = async () => {
    const picker = (
      window as unknown as {
        showDirectoryPicker?: () => Promise<{ name: string }>;
      }
    ).showDirectoryPicker;
    if (typeof picker === 'function') {
      try {
        const handle = await picker.call(window);
        setBackupPath(handle.name);
        return;
      } catch {
        // usuário cancelou: mantém o valor
        return;
      }
    }
    const typed = window.prompt('Caminho da pasta de backup:', backupPath || 'D:/CalmonBackups');
    if (typed) setBackupPath(typed);
  };

  const saveNas = () => {
    try {
      localStorage.setItem(NAS_KEY, nasPath.trim());
    } catch {
      // storage indisponível
    }
    setNasEditing(false);
    setNasNotice(
      nasPath.trim()
        ? `Destino NAS salvo: ${nasPath.trim()}. A replicação roda quando o compartilhamento estiver montado no sistema.`
        : 'Destino NAS removido.'
    );
  };

  return (
    <main className="flex-1 min-w-0 h-full bg-[#F7F5F0] overflow-y-auto thin-scroll flex flex-col">
      <div className="px-4 md:px-7 py-5 max-w-[1260px] w-full mx-auto flex flex-col gap-5">
        <div>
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
                  <Button variant="secondary" size="sm" className="shrink-0" onClick={() => void chooseFolder()}>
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
                <Badge tone={nasPath ? 'success' : 'neutral'}>
                  {nasPath ? nasPath : 'Não configurada'}
                </Badge>
              </div>
              <p className="m-0 text-[11.5px] leading-relaxed text-[#7A756C]">
                Aponte para um compartilhamento da rede local e o estúdio replica cada backup
                criado. Nenhum dado sai da sua rede.
              </p>
              {nasEditing ? (
                <div className="flex flex-wrap items-center gap-2">
                  <TextInput
                    aria-label="Caminho do NAS"
                    value={nasPath}
                    onChange={(event) => setNasPath(event.target.value)}
                    placeholder="\\\\NAS\\Backups\\Calmon"
                    className="h-8 flex-1 min-w-[180px]"
                  />
                  <Button variant="primary" size="sm" onClick={saveNas}>
                    Salvar destino
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setNasEditing(false)}>
                    Cancelar
                  </Button>
                </div>
              ) : (
                <div>
                  <Button variant="secondary" size="sm" onClick={() => setNasEditing(true)}>
                    Configurar sincronização em NAS
                  </Button>
                </div>
              )}
              {nasNotice ? (
                <p className="m-0 text-[11px] text-[#6E6A63]" role="status">
                  {nasNotice}
                </p>
              ) : null}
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
