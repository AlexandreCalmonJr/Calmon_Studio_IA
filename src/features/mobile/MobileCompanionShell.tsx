import React, { useState, useCallback, useRef, useEffect } from 'react';
import { QrCode, Link2, CheckCircle2, WifiOff, BellRing, Cpu, Camera } from 'lucide-react';
import { AssistantHudView, type MaestroHudResponse } from '../assistant/hud/AssistantHudView';
import { Button } from '../../components/ui';
import {
  hydrateMobileStorageKey,
  readMobileStorageSync,
  removeMobileStorage,
  writeMobileStorage,
} from '../../services/mobile/mobileStorage';

export interface MobileCompanionShellProps {
  onOpenStudio?: (tab?: string) => void;
}

interface ActionableNotificationItem {
  id: string;
  title: string;
  body: string;
  actions: Array<{ id: 'authorize' | 'deny' | 'snooze_15m'; label: string }>;
}

interface PcDiagnosticsSummary {
  networkOnline: boolean;
  diskHealth: string;
  signedDriversNote: string;
  wingetAvailable: boolean;
}

export const MobileCompanionShell: React.FC<MobileCompanionShellProps> = ({ onOpenStudio }) => {
  const defaultHost =
    typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000';

  const [pairedHost, setPairedHost] = useState<string | null>(() =>
    readMobileStorageSync('calmon_mobile_paired_host')
  );
  const [deviceToken, setDeviceToken] = useState<string | null>(() =>
    readMobileStorageSync('calmon_mobile_device_token')
  );
  const [showPairModal, setShowPairModal] = useState(false);
  const [hostInput, setHostInput] = useState(pairedHost || defaultHost);
  const [codeInput, setCodeInput] = useState('');
  const [pairError, setPairError] = useState<string | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [actionAlert, setActionAlert] = useState<ActionableNotificationItem | null>(null);
  const [pcDiag, setPcDiag] = useState<PcDiagnosticsSummary | null>(null);
  const [mobileStatusToast, setMobileStatusToast] = useState<string | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void Promise.all([
      hydrateMobileStorageKey('calmon_mobile_paired_host'),
      hydrateMobileStorageKey('calmon_mobile_device_token'),
    ]).then(([hostVal, tokenVal]) => {
      if (hostVal && !pairedHost) setPairedHost(hostVal);
      if (tokenVal && !deviceToken) setDeviceToken(tokenVal);
    });
  }, [deviceToken, pairedHost]);

  // QR de pareamento gerado no HUD chega como /mobile-companion?code=XXXX-XXXX.
  // Pré-preenche o código e abre o diálogo para o usuário só confirmar.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    if (!code) return;
    const host = params.get('host');
    if (host) setHostInput(host);
    setCodeInput(code.trim());
    if (!readMobileStorageSync('calmon_mobile_device_token')) {
      setShowPairModal(true);
    }
    params.delete('code');
    params.delete('host');
    const query = params.toString();
    window.history.replaceState(
      {},
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}`
    );
  }, []);

  const flushMobileOfflineQueue = useCallback(async (host: string, token: string) => {
    try {
      const raw = await hydrateMobileStorageKey('calmon_mobile_offline_queue');
      const items = raw ? (JSON.parse(raw) as string[]) : [];
      if (items.length === 0) return;
      for (const prompt of items) {
        await fetch(`${host}/api/v1/assistant/command`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-companion-device-token': token,
          },
          body: JSON.stringify({ prompt }),
        });
      }
      await removeMobileStorage('calmon_mobile_offline_queue');
      setMobileStatusToast(`${items.length} comando(s) da fila offline sincronizado(s) com o PC.`);
    } catch {
      // mantém na fila se ainda sem rede
    }
  }, []);

  const handlePair = async (e: React.FormEvent) => {
    e.preventDefault();
    const host = hostInput.trim().replace(/\/+$/, '');
    const token = codeInput.trim();
    if (!host || !token) return;
    setPairingBusy(true);
    setPairError(null);
    try {
      const resp = await fetch(`${host}/api/v1/assistant/mobile/pair/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingToken: token, deviceName: 'Mobile Companion' }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        deviceToken?: string;
        detail?: string;
      };
      if (!resp.ok || !data.deviceToken) {
        setPairError(data.detail || 'Código inválido ou expirado.');
        return;
      }
      await writeMobileStorage('calmon_mobile_paired_host', host);
      await writeMobileStorage('calmon_mobile_device_token', data.deviceToken);
      setPairedHost(host);
      setDeviceToken(data.deviceToken);
      setCodeInput('');
      setShowPairModal(false);
      void flushMobileOfflineQueue(host, data.deviceToken);
    } catch {
      setPairError('Não foi possível conectar ao Calmon Studio informado.');
    } finally {
      setPairingBusy(false);
    }
  };

  const handleMobileMaestroCommand = useCallback(
    async (promptText: string): Promise<string | MaestroHudResponse | void> => {
      if (!pairedHost || !deviceToken) {
        try {
          const raw = readMobileStorageSync('calmon_mobile_offline_queue');
          const items = raw ? (JSON.parse(raw) as string[]) : [];
          items.push(promptText);
          await writeMobileStorage('calmon_mobile_offline_queue', JSON.stringify(items.slice(-20)));
        } catch {}
        return `Modo local mobile: "${promptText}" salvo na fila offline para envio assim que conectar ao Calmon Studio.`;
      }
      const resp = await fetch(`${pairedHost}/api/v1/assistant/command`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-companion-device-token': deviceToken,
        },
        body: JSON.stringify({ prompt: promptText }),
      });
      if (!resp.ok) {
        return 'Falha ao enviar comando ao Calmon Studio. Verifique o pareamento.';
      }
      return (await resp.json()) as MaestroHudResponse;
    },
    [deviceToken, pairedHost]
  );

  const handleFetchPcHealth = async () => {
    if (!pairedHost || !deviceToken) {
      setMobileStatusToast('Pareie com o Calmon Studio para ver a saúde do PC.');
      return;
    }
    try {
      const resp = await fetch(`${pairedHost}/api/v1/assistant/system/diagnostics`, {
        headers: { 'x-companion-device-token': deviceToken },
      });
      if (resp.ok) {
        const data = (await resp.json()) as { report?: PcDiagnosticsSummary };
        if (data.report) setPcDiag(data.report);
      }
    } catch {
      setMobileStatusToast('Não foi possível consultar a saúde do PC.');
    }
  };

  const handleMobileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !pairedHost || !deviceToken) {
      setMobileStatusToast('Conecte-se ao Studio antes de enviar arquivos para a pasta.');
      return;
    }
    try {
      const content = file.type.startsWith('image/')
        ? `Imagem enviada do celular: ${file.name} (${Math.round(file.size / 1024)} KB)`
        : await file.text();
      const resp = await fetch(`${pairedHost}/api/v1/assistant/mobile/upload-to-folder`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-companion-device-token': deviceToken,
        },
        body: JSON.stringify({ filename: file.name, content: content.slice(0, 80_000) }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { folderName?: string };
        setMobileStatusToast(`"${file.name}" salvo na pasta "${data.folderName || 'Principal'}".`);
      }
    } catch {
      setMobileStatusToast('Falha ao enviar arquivo do celular.');
    }
  };

  const handleNotificationAction = async (
    actionId: 'authorize' | 'deny' | 'snooze_15m'
  ) => {
    if (!actionAlert) return;
    if (pairedHost && deviceToken && actionId !== 'snooze_15m') {
      try {
        await fetch(`${pairedHost}/api/v1/assistant/automations/decide`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-companion-device-token': deviceToken,
          },
          body: JSON.stringify({
            id: actionAlert.id,
            decision: actionId === 'authorize' ? 'approve' : 'reject',
          }),
        });
      } catch {
        // fallback silencioso
      }
    }
    setActionAlert(null);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 14px',
          background: '#081022',
          borderBottom: '1px solid rgba(56, 189, 248, 0.2)',
          color: '#e2e8f0',
          fontSize: '0.8rem',
          gap: '8px',
          flexWrap: 'wrap',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          {pairedHost && deviceToken ? (
            <CheckCircle2 size={14} color="#34d399" />
          ) : (
            <WifiOff size={14} color="#94a3b8" />
          )}
          <span>
            {pairedHost && deviceToken
              ? `Conectado ao Studio (${pairedHost})`
              : 'Modo Local (sem pareamento)'}
          </span>
        </span>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*,.pdf,.txt,.md,.csv"
            capture="environment"
            style={{ display: 'none' }}
            onChange={(e) => void handleMobileUpload(e)}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => cameraInputRef.current?.click()}
            title="Enviar foto ou arquivo para pasta do PC"
          >
            <Camera size={14} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void handleFetchPcHealth()}
            title="Saúde do PC remoto"
          >
            <Cpu size={14} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              setActionAlert({
                id: `mob_act_${Date.now()}`,
                title: 'Aprovação Remota de TI',
                body: 'Atualização pendente solicitada no computador. Deseja autorizar?',
                actions: [
                  { id: 'authorize', label: 'Autorizar' },
                  { id: 'deny', label: 'Recusar' },
                  { id: 'snooze_15m', label: 'Adiar 15 min' },
                ],
              })
            }
            title="Simular notificação acionável"
          >
            <BellRing size={14} />
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setShowPairModal(true)}
          >
            <QrCode size={14} />
            <span>{pairedHost && deviceToken ? 'Reconectar' : 'Conectar ao Calmon Studio'}</span>
          </Button>
        </div>
      </div>

      {mobileStatusToast && (
        <div style={{ padding: '6px 14px', background: 'rgba(56, 189, 248, 0.12)', color: '#e2e8f0', fontSize: '0.78rem' }}>
          {mobileStatusToast}
        </div>
      )}

      {pcDiag && (
        <div
          style={{
            margin: '8px 14px 0',
            padding: '8px 12px',
            borderRadius: '8px',
            background: 'rgba(15, 23, 42, 0.85)',
            border: '1px solid rgba(56, 189, 248, 0.25)',
            color: '#e2e8f0',
            fontSize: '0.78rem',
            display: 'flex',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px',
          }}
        >
          <span>Disco: <strong>{pcDiag.diskHealth}</strong></span>
          <span>Drivers: <strong>{pcDiag.signedDriversNote}</strong></span>
          <span>Rede PC: <strong>{pcDiag.networkOnline ? 'Online' : 'Offline'}</strong></span>
        </div>
      )}

      {actionAlert && (
        <div
          role="region"
          aria-label="Notificação acionável"
          style={{
            margin: '8px 14px 0',
            padding: '10px 12px',
            borderRadius: '10px',
            background: 'rgba(245, 158, 11, 0.14)',
            border: '1px solid rgba(245, 158, 11, 0.45)',
            color: '#f8fafc',
            fontSize: '0.82rem',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <div>
            <strong>{actionAlert.title}:</strong> {actionAlert.body}
          </div>
          <div style={{ display: 'flex', gap: '6px' }}>
            {actionAlert.actions.map((act) => (
              <button
                key={act.id}
                type="button"
                className={act.id === 'authorize' ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'}
                onClick={() => void handleNotificationAction(act.id)}
              >
                {act.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0 }}>
        <AssistantHudView
          systemResources={null}
          pendingApprovalsCount={actionAlert ? 1 : 0}
          onSwitchToStudio={(tab) => onOpenStudio?.(tab)}
          onSendToMaestro={handleMobileMaestroCommand}
        />
      </div>

      {showPairModal && (
        <div className="calmon-hud-onboarding-backdrop" role="dialog" aria-modal="true">
          <form className="calmon-hud-onboarding-modal" onSubmit={(e) => void handlePair(e)}>
            <div className="calmon-hud-onboarding-head">
              <h3 style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                <Link2 size={16} />
                <span>Conectar ao Calmon Studio</span>
              </h3>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowPairModal(false)}
              >
                Fechar
              </Button>
            </div>
            <p style={{ fontSize: '0.82rem', color: '#94a3b8', marginTop: 0 }}>
              Leia o QR Code no seu computador ou informe o endereço e o código de pareamento único
              (sem precisar de login ou senha).
            </p>
            {pairError && (
              <p style={{ fontSize: '0.8rem', color: '#f87171', margin: '0 0 8px' }}>{pairError}</p>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <input
                type="text"
                className="calmon-hud-input"
                value={hostInput}
                onChange={(e) => setHostInput(e.target.value)}
                placeholder="Endereço do PC (ex.: http://192.168.1.50:3000)"
                aria-label="Endereço do Calmon Studio"
              />
              <input
                type="text"
                className="calmon-hud-input"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                placeholder="Código de pareamento (ex.: A1B2-C3D4)"
                aria-label="Código de pareamento"
              />
              <Button type="submit"
                variant="primary"
                size="sm" disabled={pairingBusy}>
                {pairingBusy ? 'Pareando...' : 'Parear Dispositivo'}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
