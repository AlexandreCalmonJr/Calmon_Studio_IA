import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { Alert, Badge, Button, Card, Switch } from './ui';

interface NotificationPrefs {
  sound: boolean;
  systemNotifications: boolean;
  onlyWhenUnfocused: boolean;
}

const STORAGE_KEY = 'calmon_new_ui_notifications';

const DEFAULTS: NotificationPrefs = {
  sound: true,
  systemNotifications: false,
  onlyWhenUnfocused: true,
};

function loadPrefs(): NotificationPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<NotificationPrefs>) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

type PermissionState = 'granted' | 'denied' | 'default' | 'unsupported';

const PERMISSION_LABEL: Record<PermissionState, string> = {
  granted: 'permitidas',
  denied: 'bloqueadas',
  default: 'não decididas',
  unsupported: 'sem suporte neste navegador',
};

const PERMISSION_TONE: Record<PermissionState, 'success' | 'warning' | 'neutral'> = {
  granted: 'success',
  denied: 'warning',
  default: 'neutral',
  unsupported: 'neutral',
};

function SwitchRow({
  label,
  hint,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="m-0 text-[12.5px] text-[#2C2A27]">{label}</p>
        <p className="m-0 mt-0.5 text-[11px] text-[#8C877E]">{hint}</p>
      </div>
      <Switch checked={checked} onChange={onChange} label={label} disabled={disabled} />
    </div>
  );
}

/**
 * Aba Notificações: canais de entrega (navegador/SO, som). Quais alertas
 * disparam fica em Preferências; webhooks Discord/Telegram, em Integrações.
 */
export function NotificationsPanel() {
  const [prefs, setPrefs] = useState<NotificationPrefs>(loadPrefs);
  const [permission, setPermission] = useState<PermissionState>('unsupported');
  const [requesting, setRequesting] = useState(false);

  useEffect(() => {
    setPermission(
      typeof Notification === 'undefined' ? 'unsupported' : (Notification.permission as PermissionState)
    );
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // storage indisponível
    }
  }, [prefs]);

  const update = <K extends keyof NotificationPrefs>(key: K, value: NotificationPrefs[K]) =>
    setPrefs((prev) => ({ ...prev, [key]: value }));

  const requestPermission = async () => {
    if (typeof Notification === 'undefined') return;
    setRequesting(true);
    try {
      const result = await Notification.requestPermission();
      setPermission(result as PermissionState);
    } finally {
      setRequesting(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <Card
        title="Permissão do navegador"
        description="Necessária para avisar fora da aba do estúdio."
        actions={<Badge tone={PERMISSION_TONE[permission]}>{PERMISSION_LABEL[permission]}</Badge>}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={permission !== 'default' || requesting}
            onClick={() => void requestPermission()}
          >
            <Bell size={13} aria-hidden="true" />
            {requesting ? 'Pedindo…' : 'Pedir permissão'}
          </Button>
          {permission === 'denied' ? (
            <span className="text-[11px] text-[#8C877E]">
              Bloqueadas: reative nas permissões do site no navegador.
            </span>
          ) : null}
        </div>
      </Card>

      <Card title="Canais de entrega" description="Como o aviso chega até você.">
        <div className="flex flex-col gap-3.5">
          <SwitchRow
            label="Notificações do sistema"
            hint="Usa a notificação nativa do sistema operacional."
            checked={prefs.systemNotifications}
            onChange={(next) => update('systemNotifications', next)}
            disabled={permission !== 'granted'}
          />
          <SwitchRow
            label="Só quando a janela estiver em segundo plano"
            hint="Evita notificação duplicada com o aviso dentro do app."
            checked={prefs.onlyWhenUnfocused}
            onChange={(next) => update('onlyWhenUnfocused', next)}
            disabled={!prefs.systemNotifications}
          />
          <SwitchRow
            label="Som de alerta"
            hint="Toca um som curto ao receber um aviso."
            checked={prefs.sound}
            onChange={(next) => update('sound', next)}
          />
        </div>
      </Card>

      <Alert tone="info" title="Onde configurar o quê">
        Quais alertas disparam (aprovações, falhas, tarefas longas) fica em <strong>Preferências</strong>;
        webhooks de Discord/Telegram ficam em <strong>Integrações</strong>.
      </Alert>

      <p className="m-0 text-[11px] text-[#8C877E]" role="status">
        Canais salvos automaticamente neste navegador.
      </p>
    </div>
  );
}
