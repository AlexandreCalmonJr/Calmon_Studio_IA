import React, { lazy, Suspense, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, QrCode, Smartphone, Wifi } from 'lucide-react';
import { PageHeader } from '../../../shared/layout/PageHeader';
import { notify } from '../../../shared/common/Toast';
import { emitAppEvent } from '../../../shared/state/appBus';
import { Button } from '../../../components/ui';

const AndroidMobileHubView = lazy(() =>
  import('../../mobile/AndroidMobileHubView').then((m) => ({ default: m.AndroidMobileHubView })),
);

export interface MobileSectionProps {
  mobileSubMode: 'pairing' | 'android_app';
  setMobileSubMode: (mode: 'pairing' | 'android_app') => void;
}

export const MobileSection: React.FC<MobileSectionProps> = ({
  mobileSubMode,
  setMobileSubMode,
}) => {
  const [mobileDiscovery, setMobileDiscovery] = useState<{
    server_url: string;
    local_ip: string;
    api_port: number;
    udp_beacon_port: number;
    status: string;
  } | null>(null);
  const [mobilePairDeviceName, setMobilePairDeviceName] = useState('Meu Celular Android');
  const [mobilePairToken, setMobilePairToken] = useState('');
  const [mobilePairQr, setMobilePairQr] = useState('');
  const [mobilePairLoading, setMobilePairLoading] = useState(false);
  const [mobilePairCopied, setMobilePairCopied] = useState(false);

  useEffect(() => {
    fetch('/api/v1/system/discovery')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.server_url) {
          setMobileDiscovery(data);
        }
      })
      .catch(() => {});
  }, []);

  const handleGenerateMobilePair = async () => {
    setMobilePairLoading(true);
    try {
      const response = await fetch('/api/v1/mobile/pair', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ device_name: mobilePairDeviceName.trim() || 'Android Device' }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.detail || 'Não foi possível gerar o pareamento.');
      }
      if (data.device_token) {
        setMobilePairToken(data.device_token);
        const qrPayload =
          data.pairing_payload ||
          JSON.stringify({
            hub: 'calmon-hub',
            v: '3.0.1',
            url: data.server_url || mobileDiscovery?.server_url || window.location.origin,
            token: data.device_token,
            device_name: mobilePairDeviceName.trim(),
          });
        const qrUrl = await QRCode.toDataURL(qrPayload, {
          width: 240,
          margin: 2,
          color: { dark: '#000000', light: '#ffffff' },
        });
        setMobilePairQr(qrUrl);
        notify('QR Code de pareamento gerado.', 'success');
      }
    } catch (err: any) {
      notify(err.message || 'Falha ao emparelhar dispositivo', 'error');
    } finally {
      setMobilePairLoading(false);
    }
  };

  return (
    <>
      <PageHeader
        icon={<Smartphone size={18} />}
        title="Celular & Mobile"
        subtitle="Conecte seu smartphone via QR Code / rede local (LAN) ou gerencie o aplicativo Android."
      />

      <div className="calmon-settings-tabs" role="tablist" aria-label="Modo de celular e mobile">
        <button
          type="button"
          role="tab"
          aria-selected={mobileSubMode === 'pairing'}
          onClick={() => setMobileSubMode('pairing')}
          className={`calmon-settings-tab-btn ${mobileSubMode === 'pairing' ? 'is-active' : ''}`}
        >
          <QrCode size={14} />
          <span>Pareamento QR &amp; LAN</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileSubMode === 'android_app'}
          onClick={() => setMobileSubMode('android_app')}
          className={`calmon-settings-tab-btn ${mobileSubMode === 'android_app' ? 'is-active' : ''}`}
        >
          <Smartphone size={14} />
          <span>App Mobile (Android)</span>
        </button>
      </div>

      {mobileSubMode === 'android_app' ? (
        <div className="calmon-settings-embedded">
          <Suspense
            fallback={
              <div className="calmon-settings-card" style={{ padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>
                A carregar App Mobile (Android)...
              </div>
            }
          >
            <AndroidMobileHubView />
          </Suspense>
        </div>
      ) : (
        <>
          <section className="calmon-settings-card">
            <div className="calmon-setting-row">
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: 1, minWidth: '220px' }}>
                <div
                  style={{
                    width: '38px',
                    height: '38px',
                    borderRadius: 'var(--radius-md)',
                    background: mobileDiscovery?.server_url ? 'var(--success-soft)' : 'var(--bg-tertiary)',
                    border: `1px solid ${
                      mobileDiscovery?.server_url ? 'rgba(34, 197, 94, 0.25)' : 'var(--border-color)'
                    }`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Wifi size={18} color={mobileDiscovery?.server_url ? '#4ade80' : 'var(--text-muted)'} />
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '0.92rem', color: 'var(--text-primary)' }}>
                      Servidor Calmon Studio na Rede Local
                    </strong>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        fontSize: '0.74rem',
                        fontWeight: 600,
                        color: mobileDiscovery?.server_url ? '#4ade80' : '#f87171',
                      }}
                    >
                      <span
                        style={{
                          width: '6px',
                          height: '6px',
                          borderRadius: '50%',
                          background: mobileDiscovery?.server_url ? '#22c55e' : '#ef4444',
                        }}
                      />
                      {mobileDiscovery?.server_url ? 'Online' : 'Indisponível'}
                    </span>
                  </div>
                  <div className="calmon-setting-row__desc">
                    {mobileDiscovery?.server_url
                      ? `Beacon UDP ativo na porta ${mobileDiscovery.udp_beacon_port} · Descoberta por broadcast na LAN`
                      : 'Descoberta automática indisponível. Utilize o pareamento por QR Code abaixo.'}
                  </div>
                </div>
              </div>

              {mobileDiscovery?.server_url && (
                <Button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(mobileDiscovery.server_url);
                    notify('URL do servidor copiada.', 'success');
                  }}
                  variant="secondary"
                  size="sm"
                >
                  <Copy size={14} />
                  <span>Copiar URL</span>
                </Button>
              )}
            </div>

            <div
              className="calmon-tabular"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                gap: '10px',
              }}
            >
              <div className="calmon-settings-subcard">
                <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  IP na Rede Local (LAN)
                </span>
                <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', fontSize: '0.84rem', marginTop: '3px', display: 'block' }}>
                  {mobileDiscovery?.local_ip || '—'}
                </span>
              </div>
              <div className="calmon-settings-subcard">
                <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Porta API REST & WS
                </span>
                <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', fontSize: '0.84rem', marginTop: '3px', display: 'block' }}>
                  {mobileDiscovery?.api_port ?? '—'}
                </span>
              </div>
              <div className="calmon-settings-subcard">
                <span style={{ color: 'var(--text-muted)', display: 'block', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Descoberta UDP
                </span>
                <span
                  style={{
                    fontWeight: 600,
                    color: mobileDiscovery ? '#4ade80' : '#f87171',
                    fontSize: '0.84rem',
                    marginTop: '3px',
                    display: 'block',
                  }}
                >
                  {mobileDiscovery ? `Porta ${mobileDiscovery.udp_beacon_port} (Ativo)` : 'Indisponível'}
                </span>
              </div>
            </div>
          </section>

          <section className="calmon-settings-card" style={{ gap: '16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <div
                style={{
                  width: '38px',
                  height: '38px',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--accent-soft)',
                  border: '1px solid var(--border-accent)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <QrCode size={18} color="var(--accent-light)" />
              </div>
              <div>
                <strong style={{ fontSize: '0.92rem', color: 'var(--text-primary)', display: 'block' }}>
                  Pareamento por QR Code Instantâneo
                </strong>
                <span className="calmon-setting-row__desc">
                  Conecte o aplicativo do celular sem precisar digitar IP nem tokens longos manualmente.
                </span>
              </div>
            </div>

            {!mobilePairQr ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ maxWidth: '400px' }}>
                  <label className="user-profile-field-label" htmlFor="mobile-device-name">
                    Identificação do Smartphone
                  </label>
                  <input
                    id="mobile-device-name"
                    type="text"
                    value={mobilePairDeviceName}
                    onChange={(e) => setMobilePairDeviceName(e.target.value)}
                    placeholder="Ex: Samsung Galaxy S24, Pixel 8..."
                    className="calmon-input"
                  />
                </div>

                <div>
                  <Button
                    type="button"
                    disabled={mobilePairLoading}
                    onClick={handleGenerateMobilePair}
                    variant="primary"
                    size="sm"
                  >
                    <QrCode size={15} />
                    <span>{mobilePairLoading ? 'Gerando Pareamento…' : 'Gerar QR Code de Pareamento'}</span>
                  </Button>
                </div>
              </div>
            ) : (
              <div
                className="calmon-settings-subcard"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '16px',
                  padding: '20px',
                  textAlign: 'center',
                }}
              >
                <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', maxWidth: '480px', margin: 0 }}>
                  Aponte o app calmon Mobile para a tela ou use{' '}
                  <strong style={{ color: 'var(--text-primary)' }}>"Parear via QR Code"</strong> no celular.
                </p>

                <div
                  style={{
                    background: '#ffffff',
                    padding: '12px',
                    borderRadius: '12px',
                    display: 'inline-block',
                  }}
                >
                  <img
                    src={mobilePairQr}
                    alt="QR Code de Pareamento calmon"
                    style={{ width: '210px', height: '210px', display: 'block' }}
                  />
                </div>

                <div style={{ width: '100%', maxWidth: '500px', textAlign: 'left' }}>
                  <label className="user-profile-field-label" htmlFor="mobile-pair-token">
                    Token de Pareamento Gerado (Cópia Manual)
                  </label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      id="mobile-pair-token"
                      readOnly
                      value={mobilePairToken}
                      className="calmon-input"
                      style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem', color: 'var(--accent-light)' }}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <Button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(mobilePairToken);
                        setMobilePairCopied(true);
                        notify('Token copiado para a área de transferência.', 'success');
                        setTimeout(() => setMobilePairCopied(false), 2000);
                      }}
                      variant={mobilePairCopied ? 'success' : 'secondary'}
                      size="sm"
                      style={{ flexShrink: 0 }}
                    >
                      {mobilePairCopied ? <Check size={14} /> : <Copy size={14} />}
                      <span>{mobilePairCopied ? 'Copiado' : 'Copiar'}</span>
                    </Button>
                  </div>
                </div>

                <Button
                  type="button"
                  onClick={() => {
                    setMobilePairQr('');
                    setMobilePairToken('');
                  }}
                  variant="ghost"
                  size="xs"
                >
                  Gerar outro QR Code
                </Button>
              </div>
            )}

            <div
              className="calmon-setting-row"
              style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '14px' }}
            >
              <div className="calmon-setting-row__desc" style={{ marginTop: 0 }}>
                Precisa gerenciar dispositivos conectados à sua conta ou revogar tokens?
              </div>
              <Button
                type="button"
                onClick={() => emitAppEvent('calmon:open-android-pairing')}
                variant="secondary"
                size="sm"
              >
                Abrir Modal de Dispositivos
              </Button>
            </div>
          </section>
        </>
      )}
    </>
  );
};

